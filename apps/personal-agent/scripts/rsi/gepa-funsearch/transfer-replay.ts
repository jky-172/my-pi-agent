// Verify one paired practice journal against the registered H and instruction, without opening any project.
import assert from "node:assert/strict";
import { arr, compile, int, obj, oneOf } from "@earendil-works/pi-schema";
import { rounds } from "./evolve.ts";
import type { Quota } from "./independence.ts";
import { initial, readInstruction, reflect } from "./instruction.ts";
import type { Usage } from "./isolate-rule.ts";
import { account, emptyCost, wallMs } from "./pilot.ts";
import { type Rule, readRule } from "./rules.ts";
import { explored, identity, singleEdit } from "./search.ts";
import type { Side, Training, transfer } from "./transfer.ts";

type Plan = Parameters<typeof transfer>[0];
type Entry = Record<string, unknown>;
type Candidate = { id: number; rule: Rule; counts: ReturnType<typeof receipt> };

const total = int({ minimum: 0, maximum: 10_000 });
const summarySchema = compile(
	obj({
		missing: total,
		late: total,
		wrong: total,
		lost: total,
		examples: arr(
			obj({
				kind: oneOf(["missing", "late", "wrong", "lost"]),
				edit: oneOf(["var", "alias", "direct", "order", null]),
			}),
			{ maxItems: 8 },
		),
	}),
);

/** Reject reordered, incomplete or over-budget searches and reconcile each frozen rule with its receipts. */
export function verifyTransfer(plan: Plan, quota: Quota, events: unknown[], result: Record<Side, Training>): void {
	assert.notEqual(plan.order[0], plan.order[1], "duplicate_side");
	assert(Number.isSafeInteger(plan.wallMs) && plan.wallMs > 0 && plan.wallMs <= wallMs, "wall_budget");
	let cursor = 0;
	const starts = plan.order.map((side) => {
		function read(kind: string) {
			const event = events[cursor++];
			fields(event);
			assert(event.side === side && event.kind === kind, "event_order");
			if (kind !== "practice" && kind !== "start") assert(!("usage" in event), "unexpected_receipt");
			return event;
		}
		return verifySide(plan, side, quota, read, result[side]);
	});
	assert.equal(cursor, events.length, "foreign_event");
	assert.deepEqual(starts[0], starts[1], "different_baseline");
}

function verifySide(plan: Plan, side: Side, quota: Quota, read: (kind: string) => Entry, training: Training) {
	const count = quota.positive + quota.boundary + quota.ordinary;
	const cost = emptyCost();
	const start = read("start");
	let guides = [side === "initial" ? initial : plan.inherited];
	assert.deepEqual(start.instruction, guides[0], "starting_instruction");
	assert.deepEqual(start.rule, plan.human, "starting_rule");
	const base = receipt(start, cost, count);
	assert(base.checked === count && base.positives > 0 && base.positives < count && !base.errors, "invalid_baseline");
	assert.deepEqual(
		{ positive: base.positives, ordinary: base.ordinary, boundary: base.boundary },
		quota,
		"practice_quota",
	);
	// Parent zero is always H. Verify every child against its registered parent before accepting a score.
	let pool: Candidate[] = [{ id: 0, rule: plan.human, counts: base }];
	const seen = new Set([identity(plan.human)]);
	let firstGain: number | null = null;
	let attempts = 0;
	for (let round = 1; round <= rounds; round++) {
		const reflection = read("reflect");
		assert.equal(reflection.round, round, "reflection_order");
		assert.deepEqual(reflection.parent, guides[0], "instruction_parent");
		const proposal = readInstruction(reflection.proposal);
		const { summary } = reflection;
		assert(summarySchema.check(summary), "invalid_feedback");
		const unhit = base.positives - pool[0].counts.top3;
		const failures = summary.wrong + summary.lost;
		assert(
			failures <= (round === 1 ? 0 : 2) &&
				summary.missing + summary.late <= unhit &&
				summary.missing + summary.late + failures >= unhit,
			"feedback_counts",
		);
		for (const kind of ["missing", "late", "wrong", "lost"] as const)
			assert.equal(
				summary.examples.filter((e) => e.kind === kind).length,
				Math.min(summary[kind], 2),
				"feedback_examples",
			);
		assert.deepEqual(proposal, reflect(guides[0], summary), "reflection_drift");
		const same = proposal.every((edit, i) => edit === guides[0][i]);
		const challenger = same ? (guides[1] ?? guides[0]) : proposal;
		const parents = [pool[0], pool[1] ?? pool[0]];
		for (const [slot, parent] of parents.entries()) {
			const id = ++attempts;
			const instruction = slot === 0 ? challenger : guides[0];
			const reserve = read("reserve");
			assert.partialDeepStrictEqual(reserve, { id, round, parent: parent.id }, "reservation_drift");
			assert.deepEqual(reserve.instruction, instruction, "reservation_drift");
			const visited = explored(parent.rule, seen);
			const edit = instruction.find((item) => !visited.includes(item));
			if (!edit) {
				assert.partialDeepStrictEqual(read("reject"), { id, reason: "duplicate", edit: null }, "invalid_rejection");
				continue;
			}
			const event = read("practice");
			const rule = readRule(event.rule);
			const change = singleEdit(rule, parent.rule);
			assert(
				change.kind === "valid" && change.edit === edit && event.edit === edit && event.id === id,
				"edit_drift",
			);
			seen.add(change.key);
			const counts = receipt(event, cost, count);
			const candidate = { id, rule, counts };
			if (preferred(candidate, parent, base, event.reason)) {
				if (counts.top3 > base.top3) firstGain ??= id;
				pool = retained([...pool, candidate], event.pool);
				assert.equal(pool.includes(candidate), event.reason === null, "pool_limit_drift");
			} else {
				assert.deepEqual(
					event.pool,
					pool.map((c) => c.id),
					"rejected_candidate",
				);
			}
		}
		const retain = read("retain");
		const list = retain.guides;
		assert(retain.round === round && Array.isArray(list) && list.length >= 1 && list.length <= 2, "invalid_guides");
		const available = [...guides, challenger];
		guides = list.map(readInstruction);
		if (guides.length === 2) assert.notDeepEqual(guides[0], guides[1], "duplicate_guide");
		for (const guide of guides)
			assert(
				available.some((prior) => prior.every((edit, i) => guide[i] === edit)),
				"foreign_instruction",
			);
	}
	const finalists = pool
		.filter((c) => c.id !== 0)
		.sort((a, b) => a.id - b.id)
		.map(({ id, rule }) => ({ id, rule }));
	assert.deepEqual(read("freeze").finalists, finalists, "freeze_drift");
	assert.equal(training.attempts, attempts, "candidate_count");
	assert.equal(training.reflections, rounds, "reflection_count");
	assert.equal(training.firstGain, firstGain, "first_gain_drift");
	assert.deepEqual(training.rule, firstGain === null ? plan.human : pool[0].rule, "winner_drift");
	assert(
		Number.isFinite(training.cost.wallMs) &&
			cost.wallMs <= training.cost.wallMs &&
			training.cost.wallMs <= plan.wallMs,
		"wall_budget",
	);
	assert.deepEqual(training.cost, { ...cost, wallMs: training.cost.wallMs }, "cost_drift");
	return base;
}

function preferred(candidate: Candidate, parent: Candidate, base: Candidate["counts"], reason: unknown) {
	const { counts } = candidate;
	if (reason !== null && reason !== "pool_limit" && reason !== "parent_preferred") {
		const vetoes = ["new_false_positive", "false_risk", "lost_top3", "lost_risk", "lost_strict"];
		assert(
			vetoes.some((r) => r === reason),
			"invalid_rejection",
		);
		assert.equal(counts.errors > 0, reason === "new_false_positive", "error_drift");
		return false;
	}
	assert(counts.checked === base.checked && !counts.errors, "incomplete_practice");
	for (const key of ["positives", "sites", "ordinary", "boundary"] as const)
		assert.equal(counts[key], base[key], "practice_drift");
	for (const key of ["top3", "strict", "format"] as const) assert(counts[key] >= parent.counts[key], "lost_hit");
	const better = rank(candidate, parent) < 0;
	assert.equal(better, reason !== "parent_preferred", "preference_drift");
	return better;
}

// The journal omits private hit masks. Only the leading candidate is determined by aggregate rank.
function retained(candidates: Candidate[], ids: unknown) {
	assert(Array.isArray(ids) && ids.length > 0 && ids.length <= 4 && new Set(ids).size === ids.length, "invalid_pool");
	const pool = ids.map((id: unknown) => {
		const item = candidates.find((c) => c.id === id);
		assert(item, "foreign_candidate");
		return item;
	});
	assert.equal(pool[0], candidates.sort(rank)[0], "winner_drift");
	return pool;
}

function rank(a: Candidate, b: Candidate) {
	return (
		b.counts.top3 - a.counts.top3 ||
		b.counts.strict - a.counts.strict ||
		a.rule.bindings.length +
			Number(a.rule.order !== "rank") -
			b.rule.bindings.length -
			Number(b.rule.order !== "rank") ||
		a.id - b.id
	);
}

function fields(value: unknown): asserts value is Entry {
	assert(value && typeof value === "object" && !Array.isArray(value), "invalid_entry");
}

function receipt(event: Entry, cost: Training["cost"], count: number) {
	const { usage, counts } = event;
	fields(usage);
	fields(counts);
	const checked = counts.checked;
	assert(
		typeof checked === "number" &&
			Number.isSafeInteger(checked) &&
			checked > 0 &&
			checked <= count &&
			checked === usage.count,
		"count_drift",
	);
	fields(usage.peak);
	assert(typeof usage.wallMs === "number" && Number.isFinite(usage.wallMs), "invalid_usage");
	// The archive supplies the wire receipt. account checks the probe, mandatory measurements and peak total.
	account(cost, usage as Usage);
	cost.wallMs += usage.wallMs;
	function total(value: unknown) {
		assert(typeof value === "number" && Number.isSafeInteger(value) && value >= 0, "invalid_count");
		return value;
	}
	const positives = total(counts.positives);
	const ordinary = total(counts.ordinary);
	const boundary = total(counts.boundary);
	const top3 = total(counts.top3);
	const strict = total(counts.strict);
	const sites = total(counts.sites);
	const format = total(counts.format);
	const errors = total(counts.errors);
	const ordinaryErrors = total(counts.ordinaryErrors);
	const boundaryErrors = total(counts.boundaryErrors);
	assert(
		positives + ordinary + boundary === checked &&
			top3 <= positives &&
			strict <= sites &&
			format <= checked &&
			ordinaryErrors <= ordinary &&
			boundaryErrors <= boundary &&
			ordinaryErrors + boundaryErrors <= errors,
		"invalid_count",
	);
	return { checked, positives, ordinary, boundary, top3, strict, sites, format, errors };
}
