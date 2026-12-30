// Validate the custodian's private sample roster before either experiment can claim new material.
import assert from "node:assert/strict";
import { arr, compile, int, obj, oneOf, type Static } from "@earendil-works/pi-schema";
import { digest } from "../../../src/tools/protocol.ts";

const count = int({ minimum: 0, maximum: 10_000 });
const timestamp = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const bounds = { start: timestamp, end: timestamp };
const windowSchema = obj(bounds);
const quota = obj({ positive: count, ordinary: count, boundary: count });
const trialCase = obj({
	snapshot: digest,
	upstream: digest,
	repository: digest,
	lineage: digest,
	source: digest,
	releasePair: digest,
	category: oneOf(["positive", "ordinary", "boundary"]),
	at: timestamp,
});
const cases = arr(trialCase, { minItems: 2, maxItems: 10_000 });
const taskGroup = obj({
	id: digest,
	window: count,
	first: oneOf(["initial", "inherited"]),
	practice: cases,
	evaluation: cases,
});
const roster = obj({
	excluded: arr(digest, { minItems: 1 }),
	a: obj({ holdout: digest, window: windowSchema, quota, cases }),
	b: obj({
		holdout: digest,
		seed: digest,
		windows: arr(obj({ ...bounds, groups: int({ minimum: 1, maximum: 10_000 }) }), {
			minItems: 1,
			maxItems: 10_000,
		}),
		practice: quota,
		evaluation: quota,
		groups: arr(taskGroup, { minItems: 1, maxItems: 10_000 }),
	}),
});
const valid = compile(roster);

export type TrialCase = Static<typeof trialCase>;
export type Quota = Static<typeof quota>;
export type Window = Static<typeof windowSchema>;
export type TaskGroup = Static<typeof taskGroup>;
export type Roster = Static<typeof roster>;

/** Check fixed denominators, chronological windows, pair order and all cross-experiment exclusions. */
export function checkRoster(value: unknown): asserts value is Roster {
	assert(valid.check(value), "invalid_roster");
	const { a, b, excluded } = value;
	assert(a.window.start < a.window.end, "invalid_window");
	assert(a.quota.ordinary && a.quota.boundary, "missing_control_category");
	checkCases(a.cases, a.quota, a.window);
	let end = a.window.end;
	let index = 0;
	for (const [i, window] of b.windows.entries()) {
		assert(end <= window.start && window.start < window.end, "invalid_window");
		end = window.end;
		for (let offset = 0; offset < window.groups; offset++) {
			const group = b.groups[index];
			assert(group && group.window === i, "window_quota");
			assert.equal(group.first, firstArm(b.seed, index), "pair_order");
			checkCases(group.practice, b.practice, window);
			checkCases(group.evaluation, b.evaluation, window);
			index++;
		}
	}
	assert.equal(index, b.groups.length, "window_quota");
	const seen = new Set(excluded);
	assert.equal(seen.size, excluded.length, "duplicate_exclusion");
	const claims = materials(value);
	for (const list of [claims.a, claims.b]) {
		for (const id of list) {
			assert(!seen.has(id), "shared_material");
			seen.add(id);
		}
	}
}

function checkCases(rows: TrialCase[], expected: Quota, window: Window) {
	assert(expected.positive && expected.ordinary + expected.boundary, "missing_positive_or_control");
	const actual: Quota = { positive: 0, ordinary: 0, boundary: 0 };
	for (const row of rows) {
		assert(window.start <= row.at && row.at < window.end, "outside_window");
		actual[row.category]++;
	}
	assert.deepEqual(actual, expected, "case_quota");
}

/** The custodian freezes a random seed before sampling. Alternate globally, including across windows. */
export function firstArm(seed: string, index: number): TaskGroup["first"] {
	const bit = Number.parseInt(seed.slice(-1), 16) & 1;
	return bit === (index & 1) ? "initial" : "inherited";
}

/** Separate ledger claims let the host reserve A without consuming any B material. */
export function materials({ a, b }: Roster) {
	const left = [a.holdout];
	const right = [b.holdout];
	// Both repository roles share one identity scheme. Lineage includes renamed forks and template families.
	function add(target: string[], rows: TrialCase[]) {
		for (const row of rows)
			target.push(row.snapshot, row.upstream, row.repository, row.lineage, row.source, row.releasePair);
	}
	add(left, a.cases);
	for (const group of b.groups) {
		right.push(group.id);
		add(right, group.practice);
		add(right, group.evaluation);
	}
	return { a: left, b: right };
}
