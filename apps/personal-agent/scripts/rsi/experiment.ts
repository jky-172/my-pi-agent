// Runs development search, freezes the optimizer choice, then scores paired synthetic holdouts.
import assert from "node:assert/strict";
import type { Expected, Group } from "./fixtures.ts";
import { type Cell, judge } from "./judge.ts";
import { actions, budget, enable, type History, learn, order, p0, policyId, type Signal } from "./policy.ts";
import { cost, runPolicy, type trial } from "./trial.ts";

type Run = ReturnType<typeof trial>["run"];
type Model = ReturnType<typeof learn>;
type Labels = (split: "development" | "heldOut") => Record<string, Expected>;

export function experiment(
	groups: Group[],
	run: Run,
	labels: Labels,
	checkpoint: (name: "optimizer-lock" | "holdout-grid", entry: unknown) => void,
) {
	const development = () => labels("development");
	const historyRuns = groups
		.filter((g) => g.batch === "history")
		.map((group) => historyRound(group, run, development));
	const m1 = learn(historyRuns.flatMap((round) => round.history));
	const learningCost = cost(historyRuns.flatMap((round) => round.cells));
	const calibration = groups
		.filter((g) => g.batch === "calibration")
		.map((group) => {
			const m0 = search(group, run, development);
			const learned = search(group, run, development, m1);
			return { group: group.id, M0: m0, M1: learned };
		});
	const m1Locked =
		learningCost.cpuUs !== null &&
		calibration.filter((g) => g.M1.first !== null).length > calibration.filter((g) => g.M0.first !== null).length &&
		calibration.every((g) => comparable(g.M0, g.M1));
	checkpoint("optimizer-lock", {
		M0: actions,
		M1: m1Locked ? m1 : null,
		calibration: calibration.map((g) => ({
			group: g.group,
			M0: g.M0.first,
			M1: g.M1.first,
		})),
	});
	const controls = [
		{ arm: "B", policy: p0 },
		{ arm: "R", policy: enable(p0, "releaseOrder") },
		{ arm: "calls", policy: enable(p0, "commonJsCalls") },
		{ arm: "format", policy: enable(p0, "formatRisk") },
		{ arm: "calls+format", policy: enable(enable(p0, "formatRisk"), "commonJsCalls") },
	];
	const sealed = groups
		.filter((g) => g.batch === "aligned" || g.batch === "shifted")
		.map((group) => {
			const m0 = search(group, run, development);
			const learned = m1Locked ? search(group, run, development, m1) : null;
			const reference = runPolicy(run, `${group.id}-held-reference`, group.heldOut, p0);
			const m0Held = runPolicy(run, `${group.id}-held-M0`, group.heldOut, m0.policy);
			const m1Held = learned && runPolicy(run, `${group.id}-held-M1`, group.heldOut, learned.policy);
			const fixed = controls.map(({ arm, policy }) => ({
				arm,
				cell: runPolicy(run, `${group.id}-held-fixed`, group.heldOut, policy),
			}));
			return { group, m0, learned, reference, m0Held, m1Held, fixed };
		});
	checkpoint(
		"holdout-grid",
		sealed.map(({ group, m0, learned }) => ({
			group: group.id,
			M0: policyId(m0.policy),
			M1: learned && policyId(learned.policy),
		})),
	);
	// No held-out labels are read until the complete paired grid has been written.
	const privateLabels = labels("heldOut");
	const pairs = sealed.map(({ group, m0, learned, reference, m0Held, m1Held, fixed }) => {
		const grade = (cell: Cell) => judge(group.primary, group.heldOut, privateLabels, reference, cell);
		const arm = (dev: typeof m0, cell: Cell) => {
			const heldOut = grade(cell);
			return {
				dev,
				heldOut,
				cost: cost([reference, cell]),
				success: !dev.incomplete && dev.first !== null && heldOut.outcome === "accepted",
			};
		};
		return {
			group: group.id,
			batch: group.batch,
			primary: group.primary,
			M0: arm(m0, m0Held),
			M1: learned && m1Held ? arm(learned, m1Held) : null,
			fixed: fixed.map(({ arm, cell }) => ({ arm, result: grade(cell), cost: cost([cell]) })),
		};
	});
	const summary = [
		pairs,
		pairs.filter((row) => row.batch === "aligned"),
		pairs.filter((row) => row.batch === "shifted"),
	].map((rows, i) => ({
		cohort: ["all", "aligned", "shifted"][i],
		planned: rows.length,
		M0: rows.filter((r) => r.M0.success).length,
		M1: m1Locked ? rows.filter((r) => r.M1?.success).length : null,
		m1Only: m1Locked ? rows.filter((r) => !r.M0.success && r.M1?.success).length : null,
		m0Only: m1Locked ? rows.filter((r) => r.M0.success && !r.M1?.success).length : null,
		both: m1Locked ? rows.filter((r) => r.M0.success && r.M1?.success).length : null,
		neither: m1Locked ? rows.filter((r) => !r.M0.success && !r.M1?.success).length : null,
	}));
	const overall = summary[0];
	const complete = pairs.every(
		(row) =>
			row.M1 &&
			comparable(row.M0.dev, row.M1.dev) &&
			row.M0.heldOut.outcome !== "incomplete" &&
			row.M1.heldOut.outcome !== "incomplete" &&
			row.fixed.every((control) => control.result.outcome !== "incomplete"),
	);
	// This decision is scoped to the synthetic search. It cannot change a live pointer.
	const retained = m1Locked && complete && overall.M1 !== null && overall.M1 > overall.M0 ? "M1" : "M0";
	return {
		scope: "synthetic",
		budget,
		m1,
		m1Locked,
		retained,
		learningCost,
		history: historyRuns.map(({ group, history, assessments, unsafeDemo }) => ({
			group,
			history,
			assessments,
			unsafeDemo,
		})),
		calibration,
		pairs,
		summary,
	};
}

function comparable(left: ReturnType<typeof search>, right: ReturnType<typeof search>) {
	if (left.incomplete || right.incomplete) return false;
	assert.equal(left.signal, right.signal, "signal_drift");
	assert.deepEqual(new Set(left.order), new Set(right.order), "action_drift");
	assert.equal(left.attempts.length, right.attempts.length, "unequal_search_budget");
	return true;
}

function applicable(cell: Cell) {
	return actions.filter(
		(action) => cell.kind === "complete" && cell.rows.some((row) => row.applicable.includes(action)),
	);
}

function signalOf(candidates: ReturnType<typeof applicable>): Signal {
	return candidates.includes("commonJsCalls") ? "require_gap" : "other";
}

function historyRound(group: Group, run: Run, labels: () => Record<string, Expected>) {
	const key = `${group.id}-history`;
	const input = group.development;
	const base = runPolicy(run, key, input, p0);
	const candidates = applicable(base);
	const trials = candidates.map((action) => ({ action, cell: runPolicy(run, key, input, enable(p0, action)) }));
	const assessments = trials.map(({ action, cell }) => ({
		action,
		result: judge(group.primary, input, labels(), base, cell),
	}));
	const history: History[] = assessments.map(({ action, result }, i) => ({
		group: group.id,
		action,
		signal: signalOf(candidates),
		applicable: candidates,
		outcome: result.outcome,
		improved: result.outcome === "incomplete" ? 0 : result.improved,
		degraded: result.outcome === "incomplete" ? 0 : result.degraded,
		wallMs: base.wallMs + trials[i].cell.wallMs,
	}));
	// Inject one wrong binding into a separate scoring-only demonstration.
	const correct = trials.find(({ action }) => action === "commonJsCalls")?.cell;
	let unsafeDemo: ReturnType<typeof judge> | undefined;
	if (group.id === "h-alias" && correct?.kind === "complete") {
		const observed = correct.rows[0].sites.find((site) => site.kind === "call");
		if (observed) {
			// The original demonstration copies a binding from the wrong snapshot.
			const mistake = { ...observed, line: 1, column: 82 };
			const rows = [
				correct.rows[0],
				{
					...correct.rows[1],
					sites: [...correct.rows[1].sites, mistake],
				},
			];
			unsafeDemo = judge(group.primary, input, labels(), base, { ...correct, rows });
		}
	}
	return { group: group.id, history, assessments, unsafeDemo, cells: [base, ...trials.map(({ cell }) => cell)] };
}

function search(group: Group, run: Run, labels: () => Record<string, Expected>, model?: Model) {
	const key = `${group.id}-dev-${model?.id ?? "M0"}`;
	const inputs = group.development;
	let policy = p0;
	let parent = runPolicy(run, key, inputs, policy);
	const cells = [parent];
	const attempts = [];
	let first: { attempt: number; wallMs: number } | null = null;
	const eligible = applicable(parent);
	const signal = signalOf(eligible);
	const ordered = order(eligible, signal, model);
	for (const action of ordered.slice(0, budget.candidates)) {
		const candidate = enable(policy, action);
		const remaining = budget.wallMs - cost(cells).wallMs;
		if (remaining <= 0) break;
		const cell = runPolicy(run, key, inputs, candidate, remaining);
		cells.push(cell);
		const result = judge(group.primary, inputs, labels(), parent, cell);
		attempts.push({ action, parent: policyId(policy), candidate: policyId(candidate), result });
		if (result.outcome === "incomplete") break;
		if (result.outcome === "accepted") {
			if (parent !== cells[0])
				assert.equal(
					judge(group.primary, inputs, labels(), cells[0], cell).outcome,
					"accepted",
					"baseline_regression",
				);
			first ??= { attempt: attempts.length, wallMs: cost(cells).wallMs };
			parent = cell;
			policy = candidate;
		}
	}
	const total = cost(cells);
	const incomplete =
		cells.some((cell) => cell.kind === "failed") ||
		total.wallMs > budget.wallMs ||
		attempts.length !== Math.min(ordered.length, budget.candidates);
	return { signal, order: ordered, first, policy: incomplete ? p0 : policy, attempts, incomplete, cost: total };
}
