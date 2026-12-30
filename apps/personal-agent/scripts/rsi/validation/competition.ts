// Read-only development replay of sealed real PRs against the locked week-five optimizer.
import assert from "node:assert/strict";
import { join } from "node:path";
import type { rank } from "../../../src/analysis/call-index.ts";
import { reorder } from "../../../src/evolution/static.ts";
import { read, verify } from "../archive.ts";
import type { Expected, Group } from "../fixtures.ts";
import { type Cell, judge } from "../judge.ts";
import { replay } from "../main.ts";
import { actions, budget, enable, type Input, type learn, order, type Policy, p0, policyId } from "../policy.ts";

type Trial = { id: string; primary: Group["primary"]; dev: string[]; test: string[] };
type Receipt = Extract<Cell, { kind: "complete" }> & { policy: Policy };
type Plan = {
	seed: string;
	budget: typeof budget;
	model: ReturnType<typeof learn>;
	trials: Trial[];
	cases: { id: string; repoId: number; snapshot: string }[];
};
type Grid = { registration: string; isolation: Record<string, unknown>; wallMs: number; cells: Receipt[] };
type Menu = "original" | "changedOrder";
type Truth = Record<string, Expected>;

// All fixed controls use at most two enhancements. No score-dependent choice among them.
export const controls = [
	p0,
	...actions.flatMap((a, i) => {
		const single = enable(p0, a);
		return [single, ...actions.slice(i + 1).map((b) => enable(single, b))];
	}),
];

function competition(dir: string, pin: string) {
	const gridDir = join(dir, "grid"),
		registration = join(dir, "registration");
	verify(gridDir, pin);
	const grid = read<Grid>(gridDir, "observations.json");
	verify(registration, grid.registration);
	const plan = read<Plan>(registration, "plan.json");
	const inputs = read<Input[]>(registration, "inputs.json");
	const history = replay(join(dir, "../rsi-select45/seed/synthetic-02"), plan.seed);
	assert(history.m1Locked);
	assert.deepEqual(plan.model, history.m1);
	assert.deepEqual(plan.budget, budget);
	assert.deepEqual(
		grid.cells.map((c) => c.policy),
		controls,
	);
	const { node, ...isolation } = grid.isolation;
	assert.equal(typeof node, "string");
	assert.deepEqual(isolation, {
		uid: 65534,
		network: "ENETUNREACH",
		write: "EROFS",
		child: "EPERM",
		credentials: "empty",
		hostFiles: "absent",
	});
	assert(grid.wallMs > 0 && grid.wallMs <= budget.wallMs, "budget_exceeded");
	assert(grid.cells.reduce((n, c) => n + c.wallMs, 0) <= grid.wallMs);
	const ids = plan.cases.map((c) => c.id);
	assert.equal(ids.length, inputs.length);
	assert.equal(new Set(ids).size, inputs.length);
	assert.equal(new Set(plan.cases.map((c) => c.repoId)).size, ids.length);
	assert.equal(new Set(plan.cases.map((c) => c.snapshot)).size, ids.length);
	assert.deepEqual(
		inputs.map((i) => i.client.snapshot),
		plan.cases.map((c) => c.snapshot),
	);
	assert.deepEqual(plan.trials.flatMap((t) => [...t.dev, ...t.test]).sort(), [...ids].sort(), "non_disjoint");
	for (const cell of grid.cells) {
		assert(cell.kind === "complete" && cell.wallMs > 0 && cell.cpuUs > 0 && cell.peakKiB > 0);
		assert.equal(cell.rows.length, ids.length);
		for (const [i, row] of cell.rows.entries()) assert.deepEqual(row.applicable, grid.cells[0].rows[i].applicable);
	}
	const truth = read<Truth>(registration, "labels.json");
	assert.deepEqual(Object.keys(truth).sort(), plan.cases.map((c) => c.snapshot).sort());
	for (const t of Object.values(truth)) assert(typeof t.risk === "boolean" && Array.isArray(t.calls), "unknown_truth");
	// The alternative filter can inspect only P0 and the public release, never a trial result.
	const reordered = ids.map((_, i) => {
		const pool = grid.cells[0].rows[i].sites as ReturnType<typeof rank>["ranked"];
		assert(pool.every((s) => typeof s.id === "string" && (s.risk === null || typeof s.risk === "string")));
		const result = reorder({ pool, bodies: inputs[i].bodies });
		return result.ids.some((id, j) => id !== pool[j].id);
	});
	const paired = [];
	for (const split of ["original", "reverse"] as const) {
		for (const menu of ["original", "changedOrder"] as const) {
			const choices = plan.trials.map(({ id, primary, dev, test }) => {
				const development = panel(primary, split === "original" ? dev : test);
				const M0 = choose(development, menu),
					M1 = choose(development, menu, plan.model);
				assert.deepEqual(new Set(M0.ordered), new Set(M1.ordered));
				assert.equal(M0.attempts.length, M1.attempts.length);
				return { id, primary, dev: development.ids, test: split === "original" ? test : dev, M0, M1 };
			});
			const pairs = choices.map(({ M0, M1, ...trial }) => {
				const test = panel(trial.primary, trial.test);
				const evaluate = (choice: ReturnType<typeof choose>) => ({
					...choice,
					one: test.grade(p0, choice.one),
					result: test.grade(p0, choice.policy),
				});
				return {
					...trial,
					M0: evaluate(M0),
					M1: evaluate(M1),
					fixed: controls.map((policy) => ({ id: policyId(policy), result: test.grade(p0, policy) })),
				};
			});
			const success = pairs.map((p) => ({
				id: p.id,
				M0: p.M0.result.outcome === "accepted",
				M1: p.M1.result.outcome === "accepted",
			}));
			paired.push({ split, menu, success, pairs });
		}
	}
	return {
		scope: "development",
		independent: false,
		formal: "not_run",
		published: false,
		retained: "M0",
		live: "P0",
		pin,
		registration: grid.registration,
		budget,
		model: plan.model,
		learningCost: history.learningCost,
		isolation: grid.isolation,
		wallMs: grid.wallMs,
		cost: grid.cells.map(({ rows, ...cost }) => cost),
		changed: ids.filter((_, i) => reordered[i]),
		paired,
	};

	function cell(policy: Policy) {
		const result = grid.cells.find((c) => actions.every((a) => c.policy[a] === policy[a]));
		assert(result);
		return result;
	}
	function panel(primary: Trial["primary"], subset: string[]) {
		const indexes = subset.map((id) => ids.indexOf(id));
		const samples = indexes.map((i) => inputs[i]);
		const slice = (policy: Policy) => {
			const c = cell(policy);
			return { ...c, rows: indexes.map((i) => c.rows[i]) };
		};
		const eligible = actions.filter((action) =>
			indexes.some((i) => grid.cells[0].rows[i].applicable.includes(action)),
		);
		function grade(parent: Policy, policy: Policy) {
			const result = judge(primary, samples, truth, slice(parent), slice(policy));
			assert(result.outcome !== "incomplete");
			assert(!result.reasons.includes("missing_positive_or_control"));
			return result;
		}
		return { ids: subset, eligible, changed: indexes.some((i) => reordered[i]), grade };
	}
}

type Panel = {
	eligible: (typeof actions)[number][];
	changed: boolean;
	grade: (parent: Policy, policy: Policy) => Exclude<ReturnType<typeof judge>, { outcome: "incomplete" }>;
};

function choose(development: Panel, menu: Menu, model?: Plan["model"]) {
	const eligible = development.eligible.filter(
		(a) => menu === "original" || a !== "releaseOrder" || development.changed,
	);
	const ordered = order(eligible, eligible.includes("commonJsCalls") ? "require_gap" : "other", model);
	let policy = p0,
		one = p0,
		first: number | null = null;
	const attempts = [];
	for (const action of ordered.slice(0, budget.candidates)) {
		const candidate = enable(policy, action);
		const result = development.grade(policy, candidate);
		attempts.push({ action, parent: policyId(policy), candidate: policyId(candidate), result });
		if (result.outcome === "accepted") {
			assert.equal(development.grade(p0, candidate).outcome, "accepted");
			first ??= attempts.length;
			policy = candidate;
		}
		if (attempts.length === 1) one = policy;
	}
	return { ordered, first, attempts, one, policy, selected: policyId(policy) };
}

if (import.meta.main) {
	const [dir, pin] = process.argv.slice(2);
	console.log(JSON.stringify(competition(dir, pin), null, 2));
}
