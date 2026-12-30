// Synthetic private rosters exercise the preflight boundary without a ledger, model or project archive.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { test } from "node:test";
import {
	checkRoster,
	firstArm,
	materials,
	type Roster,
	type TrialCase,
} from "../scripts/rsi/gepa-funsearch/independence.ts";

function fixture(): Roster {
	let sequence = 0;
	const id = () => hash("sha256", `synthetic-${sequence++}`);
	const seed = id();
	const quota = { positive: 1, ordinary: 1, boundary: 1 };
	function cases(at: number): TrialCase[] {
		return (["positive", "ordinary", "boundary"] as const).map((category) => ({
			snapshot: id(),
			upstream: id(),
			repository: id(),
			lineage: id(),
			source: id(),
			releasePair: id(),
			category,
			at,
		}));
	}
	return {
		excluded: [id(), id()],
		a: { holdout: id(), window: { start: 0, end: 10 }, quota, cases: cases(9) },
		b: {
			holdout: id(),
			seed,
			windows: [
				{ start: 10, end: 20, groups: 1 },
				{ start: 20, end: 30, groups: 2 },
			],
			practice: { ...quota },
			evaluation: { ...quota },
			groups: [0, 1, 1].map((window, i) => ({
				id: id(),
				window,
				first: firstArm(seed, i),
				practice: cases(10 + window * 10),
				evaluation: cases(19 + window * 10),
			})),
		},
	};
}

test("small rosters use registered denominators and separate claims for A and both sides of B", () => {
	const plan = fixture();
	checkRoster(plan);
	plan.b.windows.pop();
	plan.b.groups.splice(1);
	checkRoster(plan);
	const { a, b } = materials(plan);
	const [group] = plan.b.groups;
	assert.equal(a.length, 1 + 3 * 6);
	assert.equal(b.length, 2 + 2 * 3 * 6);
	assert.equal(a[0], plan.a.holdout);
	assert.deepEqual(b.slice(0, 2), [plan.b.holdout, group.id]);
	assert(a.includes(plan.a.cases[0].snapshot));
	assert(b.includes(group.practice[0].snapshot) && b.includes(group.evaluation[0].snapshot));
	assert(!a.some((id) => b.includes(id)));
	assert(!plan.excluded.some((id) => a.includes(id) || b.includes(id)));
});

test("no source identity can recur across development, A, practice, hidden cases or distinct groups", () => {
	for (const field of ["snapshot", "upstream", "repository", "lineage", "source", "releasePair"] as const) {
		const plan = fixture();
		const [one, two] = plan.b.groups;
		const rows = [plan.a.cases[0], plan.a.cases[1], one.practice[0], one.evaluation[0], two.evaluation[2]];
		for (const [i, row] of rows.entries()) {
			const fresh = row[field];
			row[field] = i ? rows[i - 1][field] : plan.excluded[0];
			assert.throws(() => checkRoster(plan), /shared_material/);
			row[field] = fresh;
		}
	}
	const plan = fixture();
	plan.b.groups[0].evaluation[0].repository = plan.a.cases[0].upstream;
	assert.throws(() => checkRoster(plan), /shared_material/);
});

test("batch and group identities are also protected, and the exclusion register cannot be empty", () => {
	const plan = fixture();
	const [first, second] = plan.b.groups;
	for (const occupied of [plan.excluded[0], plan.a.holdout, plan.b.holdout, second.id, first.practice[0].lineage]) {
		first.id = occupied;
		assert.throws(() => checkRoster(plan), /shared_material/);
	}
	const fresh = fixture();
	assert.throws(() => checkRoster({ ...fresh, excluded: [] }), /invalid_roster/);
	assert.throws(
		() => checkRoster({ ...fresh, excluded: [...fresh.excluded, fresh.excluded[0]] }),
		/duplicate_exclusion/,
	);
	fresh.a.holdout = fresh.b.holdout;
	assert.throws(() => checkRoster(fresh), /shared_material/);
});

test("A requires both control categories and B checks each split's quota per group", () => {
	const plan = fixture();
	plan.a.cases[1].category = "positive";
	assert.throws(() => checkRoster(plan), /case_quota/);
	plan.a.quota = { positive: 2, ordinary: 0, boundary: 1 };
	assert.throws(() => checkRoster(plan), /missing_control_category/);
	plan.a.quota = { positive: 0, ordinary: 2, boundary: 1 };
	assert.throws(() => checkRoster(plan), /missing_positive_or_control/);
	for (const split of ["practice", "evaluation"] as const) {
		const first = fixture();
		first.b.groups[1][split].pop();
		assert.throws(() => checkRoster(first), /case_quota/);
		const second = fixture();
		second.b.groups[0][split][0].category = "ordinary";
		second.b.groups[1][split][1].category = "positive";
		assert.throws(() => checkRoster(second), /case_quota/);
		const small = fixture();
		small.b[split].boundary = 0;
		for (const group of small.b.groups) group[split].pop();
		checkRoster(small);
		small.b[split] = { positive: 2, ordinary: 0, boundary: 0 };
		for (const group of small.b.groups) group[split][1].category = "positive";
		assert.throws(() => checkRoster(small), /missing_positive_or_control/);
	}
});

test("ordered half-open windows reject overlap, displaced cases and quota shifts with unchanged total N", () => {
	const plan = fixture();
	plan.b.windows[0].start = 9;
	assert.throws(() => checkRoster(plan), /invalid_window/);
	plan.b.windows[0].start = 10;
	plan.b.windows[1].start = 19;
	assert.throws(() => checkRoster(plan), /invalid_window/);
	plan.b.windows[1].start = 20;
	plan.b.windows[0].groups++;
	plan.b.windows[1].groups--;
	assert.throws(() => checkRoster(plan), /window_quota/);
	const fresh = fixture();
	fresh.b.groups[0].evaluation[2].at = fresh.b.windows[0].end;
	assert.throws(() => checkRoster(fresh), /outside_window/);
	fresh.b.groups[0].evaluation[2].at--;
	fresh.b.groups[1].practice[0].at--;
	assert.throws(() => checkRoster(fresh), /outside_window/);
	const extra = fixture();
	extra.b.windows[1].groups--;
	assert.throws(() => checkRoster(extra), /window_quota/);
});

test("a frozen seed alternates the paired search order without resetting at window boundaries", () => {
	for (const seed of ["0".repeat(64), "f".repeat(64)]) {
		const plan = fixture();
		plan.b.seed = seed;
		for (const [i, group] of plan.b.groups.entries()) group.first = firstArm(seed, i);
		checkRoster(plan);
		const [a, b, c] = plan.b.groups;
		assert.equal(a.first, seed[0] === "0" ? "initial" : "inherited");
		assert.equal(c.first, a.first);
		assert.notEqual(b.first, a.first);
		b.first = a.first;
		assert.throws(() => checkRoster(plan), /pair_order/);
	}
});

test("the private file accepts only complete digests, integer quotas and the declared roster fields", () => {
	const plan = fixture();
	for (const value of [null, {}, { ...plan, answers: [] }, { ...plan, excluded: ["A".repeat(64)] }])
		assert.throws(() => checkRoster(value), /invalid_roster/);
	plan.a.quota.positive = 1.5;
	assert.throws(() => checkRoster(plan), /invalid_roster/);
	plan.a.quota.positive = 1;
	plan.b.windows[1].groups = 0;
	assert.throws(() => checkRoster(plan), /invalid_roster/);
	plan.b.windows[1].groups = 2;
	plan.b.groups[0].practice[0].snapshot = "a".repeat(63);
	assert.throws(() => checkRoster(plan), /invalid_roster/);
});
