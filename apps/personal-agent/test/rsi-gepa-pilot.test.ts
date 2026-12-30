// Run the four development arms through the real public predictor, substituting only worker accounting.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import type { DevelopmentRow } from "../scripts/rsi/gepa-funsearch/comparison.ts";
import { development } from "../scripts/rsi/gepa-funsearch/development.ts";
import type { RecordEvent } from "../scripts/rsi/gepa-funsearch/evolve.ts";
import type { Evaluate } from "../scripts/rsi/gepa-funsearch/fitness.ts";
import { probe } from "../scripts/rsi/gepa-funsearch/measure.ts";
import {
	arms,
	type Batch,
	batches,
	type Final,
	pilot,
	predictFinals,
	wallMs,
} from "../scripts/rsi/gepa-funsearch/pilot.ts";
import { humanPairs, type Rule } from "../scripts/rsi/gepa-funsearch/rules.ts";
import { identity } from "../scripts/rsi/gepa-funsearch/search.ts";
import { evaluate } from "./rsi-gepa-local.ts";

type Event = Parameters<RecordEvent>[0];
type Block = { batch: Batch; key: number; rows: DevelopmentRow[] };

test("all searches freeze before a single joint selection, then each arm predicts without feedback", async () => {
	const events: Event[] = [];
	const record: RecordEvent = (event) => events.push(event);
	const practice = batches.map((b) => development(b, "practice").map(({ input }) => input.client.snapshot));
	const selection = batches.flatMap((b) => development(b, "selection"));
	const selectionIds = selection
		.filter((s) => s.category !== "positive")
		.concat(selection.filter((s) => s.category === "positive"))
		.map((s) => s.input.client.snapshot);
	const rated = new Set<number>();
	const rules: Rule[] = [];
	let checked = 0;
	const monitored: Evaluate = async (rule, inputs, ms, accept) => {
		const snapshots = inputs.map((input) => input.client.snapshot);
		const frozen = events.filter((e) => e.kind === "freeze");
		if (frozen.length < 6) {
			assert.deepEqual(snapshots, practice[Math.floor(frozen.length / 3)]);
			assert.equal(rated.size, 0);
			return evaluate(rule, inputs, ms, accept);
		}
		assert.equal(frozen.length, 6);
		assert.deepEqual(snapshots, selectionIds);
		assert(!rated.has(identity(rule)), "repeated selection");
		rated.add(identity(rule));
		rules.push(rule);
		const usage = await evaluate(rule, inputs, ms, accept);
		checked += usage.count;
		assert.equal(usage.count, rule.bindings.includes("direct") ? 3 : selectionIds.length);
		return usage;
	};
	const { chosen, selectionCost } = await pilot(monitored, record);
	const frozen = events.filter((e) => e.kind === "freeze");
	assert.deepEqual(
		frozen.map((e) => [e.batch, e.arm]),
		[
			[1, "F"],
			[1, "G"],
			[1, "reset"],
			[2, "reset"],
			[2, "G"],
			[2, "F"],
		],
	);
	assert(events.slice(events.indexOf(frozen[5]) + 1, -1).every((e) => e.kind === "selection"));
	assert.deepEqual(
		rules.slice(0, 4),
		humanPairs.flatMap(({ primary, alternate }) => [primary.rule, alternate.rule]),
	);
	const ratings = events.filter((e) => e.kind === "selection");
	assert.deepEqual(
		ratings.map((e) => e.rule),
		rules,
	);
	assert.deepEqual(
		ratings.slice(0, 4).map((e) => e.reason),
		[null, null, "new_false_positive", "new_false_positive"],
	);
	assert.partialDeepStrictEqual(ratings[1].counts, { checked: 16, positives: 10, top3: 4, format: 2 });
	assert.partialDeepStrictEqual(ratings[2].counts, { checked: 3, positives: 0, boundaryErrors: 1 });
	assert.partialDeepStrictEqual(selectionCost, {
		workers: rated.size,
		rows: checked,
		cpuUs: 10 * rated.size,
		peakKiB: 5,
		combinedKiB: 7,
	});
	const lock = chosen.map(({ batch, arm, rule }) => ({ batch, arm, rule }));
	assert.deepEqual(events.at(-1), { kind: "lock", rules: lock });
	assert.equal(events.filter((e) => e.kind === "lock").length, 1);
	for (const batch of batches) {
		const finals = chosen.filter((c) => c.batch === batch);
		assert.deepEqual(finals.map((c) => c.arm).sort(), [...arms].sort());
		assert.deepEqual(finals.find((c) => c.arm === "H")?.rule, humanPairs[0].alternate.rule);
		for (const { rule, arm, attempts, reflections } of finals) {
			assert(rated.has(identity(rule)) && !rule.bindings.includes("direct"));
			assert.equal(rule.order, "callsFirst");
			assert.equal(attempts, arm === "H" ? 0 : 6);
			assert.equal(reflections, arm === "G" || arm === "reset" ? 3 : 0);
		}
	}
	const offset = events.length;
	const calls = chosen.map(({ cost }) => cost.workers);
	const bytes = await predictFinals(chosen, evaluate, record);
	const evaluation = events.slice(offset);
	assert.equal(evaluation.length, 8);
	for (const [i, event] of evaluation.entries()) {
		const { batch, arm, rule, cost } = chosen[i];
		assert.deepEqual(Object.keys(event).sort(), ["arm", "batch", "key", "kind", "usage"]);
		assert.partialDeepStrictEqual(event, { kind: "evaluation", batch, arm, key: identity(rule) });
		assert.equal(cost.workers, calls[i] + 1);
	}
	const blocks: Block[] = gunzipSync(bytes)
		.toString("utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert(blocks.length < chosen.length);
	for (const batch of batches) {
		const unique = new Set(chosen.filter((c) => c.batch === batch).map((c) => identity(c.rule)));
		const saved = blocks.filter((b) => b.batch === batch);
		assert.equal(saved.length, unique.size);
		assert.deepEqual(new Set(saved.map((b) => b.key)), unique);
		const expected = development(batch, "evaluation").map((s) => s.input.client.snapshot);
		for (const { rows } of saved)
			assert.deepEqual(
				rows.map((row) => row.snapshot),
				expected,
			);
	}
});

function final(arm: Final["arm"]): Final {
	return {
		batch: 1,
		arm,
		rule: humanPairs[0].alternate.rule,
		attempts: 0,
		reflections: 0,
		firstGain: null,
		cost: { wallMs: 0, cpuUs: 0, peakKiB: 0, combinedKiB: 0, workers: 0, rows: 0 },
	};
}

test("different predictions for the same frozen rule cannot share an archive block", async () => {
	let workers = 0;
	const divergent: Evaluate = (rule, inputs, ms, accept) => {
		workers++;
		return evaluate(rule, inputs, ms, (row, index) =>
			accept(workers === 2 && index === 0 ? { ...row, risk: !row.risk } : row, index),
		);
	};
	await assert.rejects(
		predictFinals([final("H"), final("F")], divergent, () => {}),
		/nondeterministic_prediction/,
	);
	assert.equal(workers, 2);
});

test("failed isolation, missing settlement and incomplete or reordered predictions never finish", async () => {
	const invalid: Evaluate = async (...args) => ({ ...(await evaluate(...args)), isolation: { ...probe, uid: 0 } });
	await assert.rejects(
		pilot(invalid, () => assert.fail()),
		/isolation_failed/,
	);
	const cases: [Evaluate, RegExp][] = [
		[invalid, /isolation_failed/],
		[async (...args) => ({ ...(await evaluate(...args)), workerBytes: 0 }), /missing_settlement/],
		[async (...args) => ({ ...(await evaluate(...args)), samples: 0 }), /invalid_usage/],
		[(rule, inputs, ms, accept) => evaluate(rule, inputs.slice(1), ms, accept), /incomplete_predictions/],
		[async (...args) => ({ ...(await evaluate(...args)), count: 0 }), /incomplete_predictions/],
		[(rule, inputs, ms, accept) => evaluate(rule, inputs, ms, (row, i) => accept(row, i + 1)), /prediction_order/],
	];
	for (const [run, reason] of cases)
		await assert.rejects(
			predictFinals([final("H")], run, () => assert.fail()),
			reason,
		);
	const exhausted = final("H");
	exhausted.cost.wallMs = wallMs;
	await assert.rejects(
		predictFinals([exhausted], evaluate, () => assert.fail()),
		/wall_budget/,
	);
});
