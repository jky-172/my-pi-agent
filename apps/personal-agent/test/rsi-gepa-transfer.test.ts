// Run paired practice searches locally with the production rule interpreter and synthetic receipts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { development } from "../scripts/rsi/gepa-funsearch/development.ts";
import type { RecordEvent } from "../scripts/rsi/gepa-funsearch/evolve.ts";
import type { Evaluate } from "../scripts/rsi/gepa-funsearch/fitness.ts";
import { initial } from "../scripts/rsi/gepa-funsearch/instruction.ts";
import { humanPairs } from "../scripts/rsi/gepa-funsearch/rules.ts";
import { type Side, transfer } from "../scripts/rsi/gepa-funsearch/transfer.ts";
import { evaluate } from "./rsi-gepa-local.ts";

type Event = Parameters<RecordEvent>[0];
const plan = {
	human: humanPairs[0].primary.rule,
	inherited: ["var", "alias", "order", "direct"],
	order: ["initial", "inherited"],
	wallMs: 200_000,
} as const;

test("two late hits compete with the last missing binding under equal budgets in either registered order", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected_network"));
	const practice = [...development(2, "practice"), development(1, "practice")[7]];
	const inputs = practice.map((sample) => sample.input);
	const orders: [Side, Side][] = [
		["initial", "inherited"],
		["inherited", "initial"],
	];
	for (const order of orders) {
		const events: Event[] = [];
		const monitored: Evaluate = async (rule, rows, ms, accept) => {
			assert.deepEqual(rows, inputs);
			assert(ms <= plan.wallMs);
			return { ...(await evaluate(rule, rows, ms, accept)), wallMs: 25_000 };
		};
		const pair = await transfer({ ...plan, order }, practice, monitored, (event) => events.push(event));
		assert.deepEqual(pair.initial.rule, { bindings: ["var", "direct"], order: "callsFirst" });
		assert.deepEqual(pair.inherited.rule, { bindings: ["var", "alias"], order: "callsFirst" });
		assert.deepEqual(
			events.filter((e) => e.kind === "start" || e.kind === "freeze").map((e) => e.side),
			[order[0], order[0], order[1], order[1]],
		);
		for (const side of order) {
			const rows = events.filter((e) => e.side === side);
			const start = side === "initial" ? initial : plan.inherited;
			assert.partialDeepStrictEqual(rows[0], { kind: "start", instruction: start, counts: { top3: 1 } });
			const proposals = rows.filter((e) => e.kind === "reserve");
			assert.deepEqual(
				proposals.map((e) => e.id),
				[1, 2, 3, 4, 5, 6],
			);
			assert.deepEqual(
				proposals.slice(0, 2).map((e) => e.parent),
				[0, 0],
			);
			assert.deepEqual(
				rows.filter((e) => e.kind === "reflect").map((e) => e.round),
				[1, 2, 3],
			);
			assert.partialDeepStrictEqual(pair[side], { attempts: 6, reflections: 3, firstGain: 1 });
			const workers = 1 + rows.filter((e) => e.kind === "practice").length;
			const { cost } = pair[side];
			assert.partialDeepStrictEqual(cost, {
				workers,
				rows: workers * practice.length,
				cpuUs: 10 * workers,
				peakKiB: 5,
				combinedKiB: 7,
			});
			assert(cost.wallMs >= 25_000 * workers && cost.wallMs <= plan.wallMs);
		}
		assert.doesNotMatch(JSON.stringify({ events, pair }), /@synthetic|snapshot|expected|require\(|\.cjs|\.mjs/);
	}
	assert.equal(network.mock.callCount(), 0);
});

test("both searches start from a frozen non-default H and charge unsafe attempts before the first gain", async () => {
	const human = humanPairs[0].alternate.rule;
	const practice = development(1, "practice");
	const inputs = practice.map((s) => s.input);
	const mixed = [...practice.slice(3), ...practice.slice(0, 3)];
	const events: Event[] = [];
	let baselines = 0;
	const monitored: Evaluate = async (rule, rows, ms, accept) => {
		assert.deepEqual(rows, inputs);
		if (rule === human) baselines++;
		const usage = await evaluate(rule, rows, ms, accept);
		if (rule.bindings.includes("direct")) assert.equal(usage.count, 3);
		return usage;
	};
	const pair = await transfer(
		{ ...plan, human, inherited: ["direct", "alias", "var", "order"] },
		mixed,
		monitored,
		(e) => events.push(e),
	);
	assert.equal(baselines, 2);
	assert.equal(mixed[0].category, "positive");
	assert.equal(pair.initial.firstGain, 1);
	assert.equal(pair.inherited.firstGain, 2);
	for (const side of plan.order) {
		assert.deepEqual(pair[side].rule, { bindings: ["var", "alias"], order: "callsFirst" });
		const attempt = events.find((e) => e.side === side && e.kind === "practice" && e.edit === "direct");
		assert.partialDeepStrictEqual(attempt, { reason: "new_false_positive", counts: { checked: 3 } });
	}
});

test("no new top-three hit falls back to H even when a simpler rule ties it", async () => {
	const practice = development(2, "practice").slice(0, 4);
	const human = humanPairs[0].alternate.rule;
	const events: Event[] = [];
	const pair = await transfer({ ...plan, human }, practice, evaluate, (e) => events.push(e));
	for (const side of plan.order) {
		assert(events.some((e) => e.side === side && e.kind === "practice" && e.edit === "order" && !e.reason));
		assert.deepEqual(pair[side].rule, human);
		assert.equal(pair[side].firstGain, null);
		assert.equal(pair[side].attempts, 6);
	}
});

test("an invalid pairing, missing controls or repeated snapshots cannot start a worker", async () => {
	const practice = development(2, "practice");
	const unused: Evaluate = async () => assert.fail("unexpected_worker");
	const record = () => assert.fail("unexpected_event");
	await assert.rejects(
		transfer({ ...plan, order: ["initial", "initial"] }, practice, unused, record),
		/duplicate_side/,
	);
	for (const group of [practice.slice(0, 3), practice.slice(3)])
		await assert.rejects(transfer(plan, group, unused, record), /missing_positive_or_control/);
	await assert.rejects(transfer(plan, [...practice, practice[0]], unused, record), /duplicate_snapshot/);
	await assert.rejects(transfer({ ...plan, wallMs: 0 }, practice, unused, record), /wall_budget/);
});

test("invalid H, failed receipts and exhaustion midway through a side cannot yield a pair", async () => {
	const practice = development(1, "practice");
	const human = humanPairs[1].primary.rule;
	await assert.rejects(
		transfer({ ...plan, human }, practice, evaluate, () => {}),
		/invalid_practice_control/,
	);
	const unsettled: Evaluate = async (...args) => ({ ...(await evaluate(...args)), workerBytes: 0 });
	await assert.rejects(
		transfer(plan, practice, unsettled, () => {}),
		/missing_settlement/,
	);
	const events: Event[] = [];
	const over: Evaluate = async (...args) => ({ ...(await evaluate(...args)), wallMs: plan.wallMs / 2 + 1 });
	await assert.rejects(
		transfer(plan, practice, over, (e) => events.push(e)),
		/wall_budget/,
	);
	assert.deepEqual(
		events.map((e) => e.kind),
		["start", "reflect", "reserve"],
	);
});
