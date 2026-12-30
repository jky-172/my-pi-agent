// Exercise practice feedback, instruction survival and the same six proposal slots with the offline predictor.
import assert from "node:assert/strict";
import { test } from "node:test";
import { development } from "../scripts/rsi/gepa-funsearch/development.ts";
import { type Arm, evolve, type RecordEvent } from "../scripts/rsi/gepa-funsearch/evolve.ts";
import { assess, type Evaluate } from "../scripts/rsi/gepa-funsearch/fitness.ts";
import { initial, readInstruction } from "../scripts/rsi/gepa-funsearch/instruction.ts";
import { type Sample, samples } from "../scripts/rsi/gepa-funsearch/practice.ts";
import {
	coverage,
	credit,
	type Failure,
	feedback,
	type Guidance,
	retain,
} from "../scripts/rsi/gepa-funsearch/reflection.ts";
import { explored, identity, seed } from "../scripts/rsi/gepa-funsearch/search.ts";
import { evaluate as local } from "./rsi-gepa-local.ts";

type Event = Parameters<RecordEvent>[0];

test("feedback distinguishes a missing pool entry from a late hit despite format bits and repeated columns", async () => {
	const batch = development(1, "practice");
	const base = await assess(local, batch, seed, 5000);
	assert.deepEqual(coverage(batch, base.fitness), { missing: 0b01110000n, late: 0b10000000n, top: 0b00001000n });
	const next = await assess(local, batch, { bindings: ["var"], order: "callsFirst" }, 5000);
	assert.deepEqual(coverage(batch, next.fitness), { missing: 0b01100000n, late: 0n, top: 0b10011000n });
	const unsafe = await assess(local, batch, { bindings: ["direct"], order: "rank" }, 5000);
	assert.equal(unsafe.fitness.rejection, "new_false_positive");
	assert.throws(() => feedback(batch, unsafe.fitness, [], 1), /incomplete_feedback/);
});

test("all four counts survive the two-example cap and sampling rotates across practice projects", async () => {
	const batch = [...development(1, "practice"), ...development(2, "practice"), ...samples("practice")];
	const { fitness } = await assess(local, batch, seed, 5000);
	const failures: Failure[] = [
		{ index: 1, kind: "wrong", edit: "var" },
		{ index: 2, kind: "wrong", edit: "direct" },
		{ index: 3, kind: "lost", edit: "order" },
		{ index: 9, kind: "wrong", edit: "alias" },
		{ index: 11, kind: "lost", edit: "var" },
		{ index: 22, kind: "lost", edit: "direct" },
	];
	for (const round of [1, 2]) {
		const { examples, ...counts } = feedback(batch, fitness, failures, round);
		assert.deepEqual(counts, { missing: 8, late: 3, wrong: 3, lost: 3 });
		for (const row of examples) assert.deepEqual(Object.keys(row).sort(), ["edit", "kind"]);
		const edits = (kind: (typeof examples)[number]["kind"]) =>
			examples.filter((e) => e.kind === kind).map((e) => e.edit);
		assert.deepEqual(edits("wrong"), round === 1 ? ["var", "direct"] : ["direct", "alias"]);
		assert.deepEqual(edits("lost"), ["order", "var"]);
		assert.deepEqual(edits("missing"), [null, null]);
		assert.deepEqual(edits("late"), ["order", "order"]);
	}
});

test("a second route to the same project only earns credit for its new top-three gains", async () => {
	const batch = development(1, "practice");
	const { fitness: base } = await assess(local, batch, seed, 5000);
	const { fitness: binding } = await assess(local, batch, { bindings: ["var"], order: "rank" }, 5000);
	const { fitness: both } = await assess(local, batch, { bindings: ["var"], order: "callsFirst" }, 5000);
	const first: Guidance = { instruction: initial, recovered: 0n, reranked: 0n };
	const other: Guidance = { instruction: ["order", "var", "alias", "direct"], recovered: 0n, reranked: 0n };
	const covered = credit(first, batch, base, binding, 0n);
	assert.equal(covered, 1n << 4n);
	assert.equal(first.recovered, covered);
	assert.equal(credit(other, batch, base, both, covered), covered | (1n << 7n));
	assert.equal(other.recovered, 0n);
	assert.equal(other.reranked, 1n << 7n);
});

test("seen neighbors include a rule reached through a different parent", () => {
	const seen = new Set([identity(seed), identity({ bindings: ["var", "alias"], order: "rank" })]);
	assert.deepEqual(explored({ bindings: ["var"], order: "rank" }, seen), ["var", "alias"]);
	assert.deepEqual(explored({ bindings: ["alias"], order: "rank" }, seen), ["var", "alias"]);
	assert.deepEqual(explored({ bindings: ["var", "alias"], order: "callsFirst" }, seen), ["order"]);
});

test("retention keeps stable ties and only a complementary second instruction", () => {
	const first: Guidance = { instruction: initial, recovered: 3n, reranked: 0n };
	const redundant: Guidance = { instruction: ["alias", "var", "direct", "order"], recovered: 3n, reranked: 0n };
	const ranked: Guidance = { instruction: ["order", "var", "direct", "alias"], recovered: 0n, reranked: 4n };
	const third: Guidance = { instruction: ["direct", "var", "order", "alias"], recovered: 8n, reranked: 0n };
	assert.deepEqual(retain([first, redundant]), [first]);
	assert.deepEqual(retain([first, redundant, ranked, third]), [first, ranked]);
	assert.deepEqual(retain([ranked, first, third]), [first, ranked]);
});

async function run(arm: Arm, practice: Sample[]) {
	const events: Event[] = [];
	const inputs = practice.map((item) => item.input);
	const scored = new Set<number>();
	const evaluate: Evaluate = (rule, rows, ms, accept) => {
		assert.deepEqual(rows, inputs);
		assert(!scored.has(identity(rule)), "a duplicate must not reach prediction");
		scored.add(identity(rule));
		return local(rule, rows, ms, accept);
	};
	const result = await evolve(
		arm,
		practice,
		evaluate,
		(row) => events.push(row),
		() => 5000,
	);
	const of = (kind: string) => events.filter((event) => event.kind === kind);
	const reservations = of("reserve");
	const reflections = of("reflect");
	const retained = of("retain");
	assert.equal(events.at(-1)?.kind, "freeze");
	assert.equal(of("freeze").length, 1);
	assert.equal(result.attempts, 6);
	assert.deepEqual(
		reservations.map((e) => e.id),
		[1, 2, 3, 4, 5, 6],
	);
	assert.deepEqual(
		reservations.map((e) => e.round),
		[1, 1, 2, 2, 3, 3],
	);
	assert.deepEqual(
		reflections.map((e) => e.round),
		arm.kind === "F" ? [] : [1, 2, 3],
	);
	assert.equal(result.reflections, reflections.length);
	assert.deepEqual(
		retained.map((e) => e.round),
		[1, 2, 3],
	);
	for (const { guides } of retained) {
		assert(Array.isArray(guides) && guides.length > 0 && guides.length <= 2);
		for (const guide of guides) readInstruction(guide);
	}
	assert.equal(scored.size, 1 + of("practice").length);
	assert.equal(of("practice").length + of("reject").length, 6);
	assert.doesNotMatch(JSON.stringify(events), /@synthetic|snapshot|expected|require\(|\.cjs|\.mjs/);
	return { result, events, reflections, reservations, retained, rejected: of("reject") };
}

test("a useful instruction survives competing edits and transfers without the previous rule or examples", async () => {
	const practice = development(1, "practice");
	const first = await run({ kind: "G", prior: initial }, practice);
	const reset = await run({ kind: "reset" }, practice);
	assert.deepEqual(first.events, reset.events);
	assert.equal(first.result.firstGain, 1);
	const learned = readInstruction(first.result.instruction);
	assert.deepEqual(learned, ["var", "alias", "order", "direct"]);
	assert.partialDeepStrictEqual(first.reflections[1].summary, { wrong: 1 });
	assert.deepEqual(first.retained[1].guides, [initial, learned]);
	assert.deepEqual(first.retained[2].guides, [learned, initial]);

	const fresh = development(2, "practice");
	const warm = await run({ kind: "G", prior: learned }, fresh);
	const cold = await run({ kind: "reset" }, fresh);
	assert.deepEqual(warm.events[0].instruction, learned);
	assert.deepEqual(cold.events[0].instruction, initial);
	assert.deepEqual(warm.events[0].counts, cold.events[0].counts);
	assert.deepEqual(
		warm.reservations.slice(0, 2).map((e) => e.parent),
		[0, 0],
	);
	assert.deepEqual(warm.reservations[1].instruction, learned);
	assert.deepEqual(cold.reservations[1].instruction, initial);
	assert.deepEqual(warm.reflections[0].summary, cold.reflections[0].summary);
	assert.notDeepEqual(warm.reflections[0].proposal, learned);
});

test("fixed and reflective searches exhaust the same six slots even when all neighbors are already scored", async () => {
	const practice = development(2, "practice").slice(0, 4);
	for (const kind of ["F", "reset"] as const) {
		const { result, reservations, rejected } = await run({ kind }, practice);
		assert.equal(result.firstGain, null);
		assert.deepEqual(result.finalists, []);
		for (const slot of reservations) assert.deepEqual(slot.instruction, initial);
		assert.deepEqual(
			rejected.map((e) => [e.id, e.reason]),
			[
				[5, "duplicate"],
				[6, "duplicate"],
			],
		);
	}
});

test("exhausting the deadline after a reservation cannot score a proposal or freeze a shortlist", async () => {
	const events: Event[] = [];
	let predictions = 0;
	const evaluate: Evaluate = (...args) => {
		predictions++;
		return local(...args);
	};
	function remaining() {
		assert(!events.some((e) => e.kind === "reserve"), "wall_budget");
		return 5000;
	}
	await assert.rejects(
		evolve({ kind: "reset" }, development(1, "practice"), evaluate, (event) => events.push(event), remaining),
		/wall_budget/,
	);
	assert.equal(predictions, 1);
	assert.deepEqual(
		events.map((e) => e.kind),
		["start", "reflect", "reserve"],
	);
});
