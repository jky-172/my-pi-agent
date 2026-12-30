// Compare sealed development predictions to the original rows before counting a case.
import assert from "node:assert/strict";
import { join } from "node:path";
import { type Prediction, type Site, score } from "../../npm-p0/week3/score.ts";
import { filePin, read, verify } from "../archive.ts";
import type { Expected, Group } from "../fixtures.ts";
import { type Cell, judge } from "../judge.ts";
import {
	actions,
	budget,
	enable,
	type Input,
	type learn,
	type Observation,
	order,
	type Policy,
	p0,
	policyId,
} from "../policy.ts";
import { controls } from "../validation/competition.ts";

type Case = { snapshot: string; name: string };
type Reader = (arm: number, index: number) => Observation;
type Complete = Extract<Cell, { kind: "complete" }>;

/** Run only after sealing. Neither reference labels nor old predictions go to the worker. */
export function scoreReplay(dataset: "dev45" | "multi", archive: string, cases: Case[], rows: Reader) {
	assert.equal(new Set(cases.map((c) => c.snapshot)).size, cases.length, "duplicate_snapshot");
	return dataset === "dev45" ? calls(archive, cases, rows) : competition(archive, cases, rows);
}

type Reference = {
	caseId: string;
	from: string;
	to: string;
	category: string;
	sites: Site[];
	gap: string | null;
};

function callTotals() {
	return {
		knownTop3: 0,
		knownSites: 0,
		completeTop3: 0,
		strict: { tp: 0, fp: 0, fn: 0 },
		controls: ["普通反例", "边界反例"].map((category) => ({ category, total: 0, falsePositiveCases: 0 })),
	};
}

function calls(archive: string, cases: Case[], rows: Reader) {
	const dir = join(archive, "predictions");
	verify(dir, "601603cdb8702dffd3e6f24e12fc977e9f44ca66eeb6193178b23a16fd0bf231");
	const original = ["baseline", "candidate"].map((key) => {
		const { result } = read<{ result: Complete }>(dir, `cell-${key}.json`);
		assert.equal(result.rows.length, cases.length);
		return result.rows;
	});
	const vault = join(archive, "private");
	verify(vault, "105bf410eeeca086fee9d0068c532336cb6aaaf9f56398912006a5149a636c05");
	const refs = read<Reference[]>(vault, "reference-calls.json");
	assert.equal(refs.length, cases.length);
	const positives = refs.filter((r) => r.sites.length).length;
	const summary = {
		dataset: "dev45" as const,
		count: refs.length,
		matched: refs.length * original.length,
		positives,
		controls: refs.length - positives,
		knownCalls: refs.reduce((n, ref) => n + ref.sites.length, 0),
		completeCases: 0,
		completePositives: 0,
		base: callTotals(),
		next: callTotals(),
		gained: 0,
		lost: 0,
		lostSites: 0,
		addedErrorsOnComplete: 0,
	};
	for (const [i, { caseId, from, to, sites, gap, category }] of refs.entries()) {
		assert.equal(caseId, cases[i].snapshot, "reference_order");
		const predictions = (["B", "R"] as const).map((group, arm): Prediction => {
			const row = rows(arm, i);
			assert.deepEqual(row, original[arm][i], `prediction_drift:${arm}/${i}`);
			return {
				caseId,
				group,
				sites: row.sites,
				decision: "unknown",
				status: "completed",
				claims: [],
				reason: null,
				ms: null,
				microCny: 0,
			};
		});
		const result = score([{ caseId, from, to, upstream: cases[i].name }], predictions, [
			{
				caseId,
				sites,
				complete: gap ? [] : ["call"],
				outcome: "insufficient",
				review: "pending",
				independent: false,
				evidence: [],
			},
		]);
		const pair = result.pairs.find((p) => p.pair === "R/B");
		assert(pair && pair.planned.bothCompleted === 1);
		summary.completeCases += pair.planned.errorsScored;
		summary.completePositives += pair.planned.eligible;
		summary.lostSites += pair.rows[0].lostSites.length;
		summary.addedErrorsOnComplete += pair.planned.addedErrors;
		// Partial reviews count known hits, never extras or missed unknown calls.
		const [before, after] = predictions.map(({ group }) => {
			const arm = group === "B" ? summary.base : summary.next;
			const loc = result.rows.find((r) => r.group === group)?.locations.find((l) => l.kind === "call");
			assert(loc);
			arm.knownTop3 += Number(loc.knownTop.length > 0);
			arm.knownSites += loc.known.length;
			arm.completeTop3 += Number(loc.top3);
			if (loc.strict) {
				arm.strict.tp += loc.strict.tp;
				arm.strict.fp += loc.strict.fp;
				arm.strict.fn += loc.strict.fn;
			}
			const control = arm.controls.find((c) => c.category === category);
			if (control) {
				assert(loc.strict && loc.top3 === null);
				control.total++;
				control.falsePositiveCases += Number(loc.strict.fp > 0);
			}
			return loc.knownTop.length > 0;
		});
		summary.gained += Number(!before && after);
		summary.lost += Number(before && !after);
	}
	return summary;
}

type Grid = { registration: string; cells: (Complete & { policy: Policy })[] };
type Plan = {
	model: ReturnType<typeof learn>;
	budget: typeof budget;
	cases: { id: string; snapshot: string }[];
	trials: { primary: Group["primary"]; dev: string[]; test: string[] }[];
};

function competition(archive: string, cases: Case[], rows: Reader) {
	const dir = join(archive, "grid");
	verify(dir, "fecb79b93872f77d008d6035d0a5c5a279dc2347b9691f02f1c4e746c6bd569f");
	const grid = read<Grid>(dir, "observations.json");
	assert.deepEqual(
		grid.cells.map((c) => c.policy),
		controls,
	);
	for (const cell of grid.cells) assert.equal(cell.rows.length, cases.length);
	// The input reader already checked the large inputs. Recheck only the scoring material.
	const registration = join(archive, "registration");
	assert.equal(filePin(registration, "seal.json"), grid.registration);
	const { files } = read<{ files: Record<string, string> }>(registration, "seal.json");
	for (const name of ["plan.json", "labels.json"])
		assert.equal(filePin(registration, name), files[name], "archive_drift");
	const plan = read<Plan>(registration, "plan.json");
	const truth = read<Record<string, Expected>>(registration, "labels.json");
	assert.deepEqual(plan.budget, budget);
	assert.deepEqual(
		plan.cases.map((c) => c.snapshot),
		cases.map((c) => c.snapshot),
		"reference_order",
	);
	assert.deepEqual(Object.keys(truth).sort(), cases.map((c) => c.snapshot).sort());
	const ids = plan.cases.map((c) => c.id);
	assert.deepEqual(plan.trials.flatMap((t) => [...t.dev, ...t.test]).sort(), [...ids].sort(), "non_disjoint");
	const fixed = controls.map((policy) => ({
		id: policyId(policy),
		callTop3: 0,
		strict: { tp: 0, fp: 0, fn: 0 },
		controlErrors: 0,
		formatHits: 0,
		falseWarnings: 0,
		original: 0,
		reverse: 0,
	}));
	const original = { M0: 0, M1: 0 },
		reverse = { M0: 0, M1: 0 };
	for (const { primary, dev, test } of plan.trials) {
		const left = panel(primary, dev),
			right = panel(primary, test);
		for (const [split, practice, evaluation, passed] of [
			["original", left, right, original],
			["reverse", right, left, reverse],
		] as const) {
			for (const key of ["M0", "M1"] as const) {
				const policy = practice.select(key === "M1" ? plan.model : undefined);
				passed[key] += Number(evaluation.grade(p0, policy).outcome === "accepted");
			}
			// Each half is evaluated once. The two directions are not independent trials.
			for (const [i, policy] of controls.entries()) {
				const result = evaluation.grade(p0, policy);
				const total = fixed[i];
				total[split] += Number(result.outcome === "accepted");
				for (const { next, risk } of result.rows) {
					total.callTop3 += Number(next.top3);
					total.strict.tp += next.strict.tp;
					total.strict.fp += next.strict.fp;
					total.strict.fn += next.strict.fn;
					total.controlErrors += Number(next.top3 === null && next.strict.fp > 0);
					total.formatHits += Number(risk && next.risk);
					total.falseWarnings += Number(!risk && next.risk);
				}
			}
		}
	}
	const labels = Object.values(truth);
	const positives = labels.filter((l) => l.calls.length).length;
	return {
		dataset: "multi" as const,
		count: cases.length,
		matched: cases.length * grid.cells.length,
		positives,
		controls: cases.length - positives,
		knownCalls: labels.reduce((n, l) => n + l.calls.length, 0),
		formatPositives: labels.filter((l) => l.risk).length,
		groups: plan.trials.length,
		original,
		reverse,
		fixed,
	};

	function panel(primary: Group["primary"], subset: string[]) {
		const indexes = subset.map((id) => ids.indexOf(id));
		// The frozen judge only reads the name and snapshot. Never reload source to grade.
		const inputs = indexes.map(
			(i): Input => ({
				name: cases[i].name,
				client: { snapshot: cases[i].snapshot, files: [], gaps: [] },
				before: [],
				after: [],
				bodies: [],
			}),
		);
		const cells = grid.cells.map((old, arm) => ({
			...old,
			rows: indexes.map((i) => {
				const row = rows(arm, i);
				assert.deepEqual(row, old.rows[i], `prediction_drift:${arm}/${i}`);
				return row;
			}),
		}));
		function cell(policy: Policy) {
			const found = cells.find((c) => actions.every((a) => c.policy[a] === policy[a]));
			assert(found);
			return found;
		}
		function grade(parent: Policy, policy: Policy) {
			const result = judge(primary, inputs, truth, cell(parent), cell(policy));
			assert(result.outcome !== "incomplete" && !result.reasons.includes("missing_positive_or_control"));
			return result;
		}
		function select(model?: Plan["model"]) {
			const eligible = actions.filter((a) => cells[0].rows.some((row) => row.applicable.includes(a)));
			const ordered = order(eligible, eligible.includes("commonJsCalls") ? "require_gap" : "other", model);
			let policy = p0;
			for (const action of ordered.slice(0, budget.candidates)) {
				const candidate = enable(policy, action);
				if (grade(policy, candidate).outcome === "accepted") policy = candidate;
			}
			return policy;
		}
		return { grade, select };
	}
}
