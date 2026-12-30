// Mutate one receipt at a time after both local practice searches have finished.
import assert from "node:assert/strict";
import { test } from "node:test";
import { development } from "../scripts/rsi/gepa-funsearch/development.ts";
import type { RecordEvent } from "../scripts/rsi/gepa-funsearch/evolve.ts";
import { initial } from "../scripts/rsi/gepa-funsearch/instruction.ts";
import { humanPairs } from "../scripts/rsi/gepa-funsearch/rules.ts";
import { transfer } from "../scripts/rsi/gepa-funsearch/transfer.ts";
import { verifyTransfer } from "../scripts/rsi/gepa-funsearch/transfer-replay.ts";
import { evaluate } from "./rsi-gepa-local.ts";

type Event = Parameters<RecordEvent>[0];
const plan = {
	human: humanPairs[0].alternate.rule,
	inherited: ["direct", "alias", "var", "order"],
	order: ["inherited", "initial"],
	wallMs: 60_000,
} as const;

async function archive(practice = development(1, "practice"), registration: Parameters<typeof transfer>[0] = plan) {
	const events: Event[] = [];
	const result = await transfer(registration, practice, evaluate, (event) => events.push(event));
	const quota = { positive: 0, ordinary: 0, boundary: 0 };
	for (const sample of practice) quota[sample.category]++;
	verifyTransfer(registration, quota, events, result);
	function corrupt(kind: string, change: Partial<Event>, reason: RegExp) {
		const altered = events.slice();
		const index = events.findIndex((e) => e.kind === kind);
		assert(index >= 0);
		altered[index] = { ...events[index], ...change };
		assert.throws(() => verifyTransfer(registration, quota, altered, result), reason);
	}
	return { events, quota, result, corrupt };
}

test("replay anchors each side to the registered order, instruction and human rule", async () => {
	const { events, quota, result, corrupt } = await archive();
	const swapped = { ...plan, order: ["initial", "inherited"] } as const;
	const other = { ...plan, human: humanPairs[0].primary.rule };
	assert.throws(() => verifyTransfer(swapped, quota, events, result), /event_order/);
	assert.throws(() => verifyTransfer(other, quota, events, result), /starting_rule/);
	assert.throws(() => verifyTransfer(plan, quota, events.slice(0, -1), result), /invalid_entry/);
	assert.throws(() => verifyTransfer(plan, quota, [...events, events[0]], result), /foreign_event/);
	corrupt("start", { instruction: initial }, /starting_instruction/);
	corrupt("start", { rule: other.human }, /starting_rule/);
	corrupt("reflect", { round: 2 }, /reflection_order/);
	corrupt("reserve", { parent: 1 }, /reservation_drift/);
	corrupt("practice", { edit: "order" }, /edit_drift/);
	corrupt("retain", { guides: [] }, /invalid_guides/);
	corrupt("retain", { guides: [plan.inherited, plan.inherited] }, /duplicate_guide/);
});

test("a frozen rule cannot be swapped for a winner from the other side", async () => {
	const practice = [...development(2, "practice"), development(1, "practice")[7]];
	const registration = {
		...plan,
		human: humanPairs[0].primary.rule,
		inherited: ["var", "alias", "order", "direct"],
	} as const;
	const { events, quota, result } = await archive(practice, registration);
	assert.notDeepEqual(result.initial.rule, result.inherited.rule);
	const inherited = { ...result.inherited, rule: result.initial.rule };
	assert.throws(() => verifyTransfer(registration, quota, events, { ...result, inherited }), /winner_drift/);
});

test("unsafe proposals never enter the pool and only the best frozen practice rule can win", async () => {
	const { events, quota, result, corrupt } = await archive();
	assert.equal(result.inherited.firstGain, 2);
	corrupt("practice", { reason: null }, /incomplete_practice/);
	corrupt("practice", { pool: [1] }, /rejected_candidate/);
	corrupt("freeze", { finalists: [] }, /freeze_drift/);
	const inherited = result.inherited;
	for (const [patch, reason] of [
		[{ rule: plan.human }, /winner_drift/],
		[{ firstGain: 1 }, /first_gain_drift/],
		[{ attempts: 5 }, /candidate_count/],
		[{ reflections: 2 }, /reflection_count/],
	] as const)
		assert.throws(
			() => verifyTransfer(plan, quota, events, { ...result, inherited: { ...inherited, ...patch } }),
			reason,
		);
});

test("an unproductive search falls back to H even with cheaper finalists or duplicate attempts", async () => {
	const practice = development(2, "practice").slice(0, 4);
	const { events, quota, result } = await archive(practice);
	const human = humanPairs[0].primary.rule;
	assert.equal(result.initial.firstGain, null);
	const initial = { ...result.initial, rule: human };
	assert.throws(() => verifyTransfer(plan, quota, events, { ...result, initial }), /winner_drift/);
	const duplicate = await archive(practice, { ...plan, human, order: ["initial", "inherited"] });
	duplicate.corrupt("reject", { reason: "invalid_rule" }, /invalid_rejection/);
});

test("each receipt settles exactly once within the registered per-side time and cost", async () => {
	const { events, quota, result, corrupt } = await archive();
	const usage = events[0].usage;
	assert(usage && typeof usage === "object");
	corrupt("start", { usage: { ...usage, isolation: null } }, /isolation_failed/);
	corrupt("start", { usage: { ...usage, workerBytes: 0 } }, /missing_settlement/);
	corrupt(
		"start",
		{ usage: { ...usage, count: quota.positive + quota.ordinary + quota.boundary - 1 } },
		/count_drift/,
	);
	corrupt("reserve", { usage }, /unexpected_receipt/);
	assert.throws(
		() => verifyTransfer(plan, { ...quota, positive: quota.positive + 1 }, events, result),
		/invalid_baseline/,
	);
	const { cost } = result.initial;
	for (const [patch, reason] of [
		[{ wallMs: cost.workers - 1 }, /wall_budget/],
		[{ wallMs: plan.wallMs + 1 }, /wall_budget/],
		[{ rows: cost.rows - 1 }, /cost_drift/],
		[{ cpuUs: cost.cpuUs + 1 }, /cost_drift/],
		[{ combinedKiB: cost.combinedKiB + 1 }, /cost_drift/],
	] as const) {
		const initial = { ...result.initial, cost: { ...cost, ...patch } };
		assert.throws(() => verifyTransfer(plan, quota, events, { ...result, initial }), reason);
	}
});
