// Reconcile the serial worker receipts with the group costs and the rules locked before evaluation.
import assert from "node:assert/strict";
import type { RecordEvent } from "./evolve.ts";
import type { Usage } from "./isolate-rule.ts";
import { account, checkColdStart, emptyCost, type Final, lockedRules, wallMs } from "./pilot.ts";
import { identity } from "./search.ts";

type Entry = Parameters<RecordEvent>[0] & {
	usage?: Usage;
	counts?: { checked: number; top3: number };
};

/** Check the same complete journal before publication and when reading a pinned archive. */
export function verifyLedger(
	journal: string,
	chosen: readonly Final[],
	selectionCost: Final["cost"],
	elapsedMs: number,
) {
	const events: Entry[] = journal
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.equal(events[0].kind, "registered", "missing_registration");
	const lock = events.findIndex((e) => e.kind === "lock");
	assert.deepEqual(events[lock]?.rules, lockedRules(chosen), "lock_drift");
	assert.equal(events.length - lock - 1, chosen.length, "evaluation_count");
	const selection = events.findIndex((e) => e.kind === "selection");
	assert(selection > 0 && selection < lock, "missing_selection");
	const ratings = events.slice(selection, lock);
	assert(
		ratings.every((e) => e.kind === "selection"),
		"selection_order",
	);
	checkCost(ratings, selectionCost);

	const practice = events.slice(1, selection);
	let consumed = 0;
	let total = selectionCost.wallMs;
	const searches = chosen.map(({ batch, arm, rule, cost, attempts, reflections, firstGain }, i) => {
		const rows = practice.filter((e) => e.batch === batch && e.arm === arm);
		consumed += rows.length;
		const evaluation = events[lock + i + 1];
		assert.partialDeepStrictEqual(
			evaluation,
			{ kind: "evaluation", batch, arm, key: identity(rule) },
			"evaluation_drift",
		);
		if (arm === "H") assert(!rows.length, "human_search");
		else {
			assert(rows[0]?.kind === "start" && rows.at(-1)?.kind === "freeze", "incomplete_search");
			assert.equal(rows.filter((e) => e.kind === "reserve").length, attempts, "candidate_count");
			assert.equal(rows.filter((e) => e.kind === "reflect").length, reflections, "reflection_count");
			const baseline = rows[0].counts;
			assert(baseline, "missing_baseline");
			const gain = rows.find(
				(e) =>
					e.kind === "practice" &&
					(e.reason === null || e.reason === "pool_limit") &&
					e.counts &&
					e.counts.top3 > baseline.top3,
			);
			assert.equal(gain?.id ?? null, firstGain, "first_gain_drift");
		}
		checkCost([...rows, evaluation], cost);
		total += cost.wallMs;
		return { batch, arm, rows };
	});
	assert.equal(consumed, practice.length, "foreign_event");
	// Same starting instruction and practice inputs must yield the same decisions, independent of runtime cost.
	checkColdStart(searches, ({ rows }) => rows.map(({ arm, usage, ...decision }) => decision));
	assert(Number.isFinite(elapsedMs) && elapsedMs >= total, "elapsed_drift");
}

function checkCost(rows: Entry[], cost: Final["cost"]) {
	const actual = emptyCost();
	for (const { kind, usage, counts } of rows) {
		const prediction = kind === "start" || kind === "practice" || kind === "selection" || kind === "evaluation";
		if (!prediction) {
			assert(!usage, "unexpected_receipt");
			continue;
		}
		assert(usage && Number.isSafeInteger(usage.count) && usage.count > 0, "missing_settlement");
		if (kind !== "evaluation") assert.equal(usage.count, counts?.checked, "count_drift");
		account(actual, usage);
		actual.wallMs += usage.wallMs;
	}
	assert(actual.workers > 0 && actual.wallMs <= cost.wallMs && cost.wallMs <= wallMs, "wall_budget");
	assert.deepEqual({ ...actual, wallMs: cost.wallMs }, cost, "cost_drift");
}
