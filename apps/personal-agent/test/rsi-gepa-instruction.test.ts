// Exercise the bounded instruction language, offline reflection and proposal edits without model access.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type Feedback,
	initial,
	instructionText,
	proposeRule,
	readInstruction,
	reflect,
} from "../scripts/rsi/gepa-funsearch/instruction.ts";
import { humanPairs, readRule } from "../scripts/rsi/gepa-funsearch/rules.ts";

const empty: Feedback = { missing: 0, late: 0, wrong: 0, lost: 0, examples: [] };

test("the instruction boundary accepts only a complete permutation and no project-specific data", () => {
	for (const value of [
		null,
		{ edits: initial, file: "client.js" },
		Object.assign([...initial], { line: 7 }),
		initial.slice(1),
		[...initial, "order"],
		["alias", "alias", "direct", "order"],
		["var", "direct", "alias", { code: "run()" }],
		["var", "direct", "alias", "client.js:7"],
	]) {
		assert.throws(() => readInstruction(value), /instruction_/);
	}
	const input = ["order", "alias", "direct", "var"];
	const instruction = readInstruction(input);
	input[0] = "external";
	assert.deepEqual(instruction, ["order", "alias", "direct", "var"]);
	assert.match(instructionText(instruction).split("\n")[1], /调用优先/);
});

test("absent sites defer ranking without guessing a binding, while late sites promote ranking", () => {
	const late = reflect(initial, { ...empty, late: 2, missing: 1 });
	assert.deepEqual(late, ["order", "var", "direct", "alias"]);
	assert.deepEqual(reflect(late, { ...empty, missing: 1, examples: [{ kind: "missing", edit: null }] }), initial);
	const alias = reflect(late, { ...empty, missing: 1, examples: [{ kind: "missing", edit: "alias" }] });
	assert.deepEqual(alias, ["alias", "order", "var", "direct"]);
	assert.deepEqual(proposeRule(alias, humanPairs[0].primary.rule, []), { bindings: ["alias"], order: "rank" });
});

test("a single safety edit moves behind the others even when a recall problem is more frequent", () => {
	for (const kind of ["wrong", "lost"] as const) {
		const feedback: Feedback = { ...empty, [kind]: 1, late: 3, examples: [{ kind, edit: "direct" }] };
		const instruction = reflect(initial, feedback);
		assert.deepEqual(instruction, ["var", "alias", "order", "direct"]);
		const parent = humanPairs[0].primary.rule;
		assert.deepEqual(proposeRule(initial, parent, ["var"]).bindings, ["direct"]);
		assert.deepEqual(proposeRule(instruction, parent, ["var"]).bindings, ["alias"]);
	}
});

test("tied or unattributed regressions never break ties by edit name or example order", () => {
	assert.equal(reflect(initial, empty), initial);
	assert.equal(reflect(initial, { ...empty, late: 2, missing: 2 }), initial);
	assert.equal(reflect(initial, { ...empty, wrong: 1, examples: [{ kind: "wrong", edit: null }] }), initial);
	const examples: Feedback["examples"] = [
		{ kind: "lost", edit: "alias" },
		{ kind: "wrong", edit: "direct" },
	];
	assert.equal(reflect(initial, { ...empty, lost: 1, wrong: 1, examples }), initial);
	examples.push({ kind: "lost", edit: "direct" });
	assert.deepEqual(reflect(initial, { ...empty, lost: 2, wrong: 1, examples }), ["var", "alias", "order", "direct"]);
});

test("all sixteen parents support exactly one reversible edit per proposal and a duplicate on exhaustion", () => {
	const kinds = humanPairs[1].primary.rule.bindings;
	const instruction = readInstruction(["alias", "order", "direct", "var"]);
	for (let mask = 0; mask < 16; mask++) {
		const bindings = kinds.filter((_, i) => mask & (1 << i));
		const parent = readRule({ bindings, order: mask & 8 ? "callsFirst" : "rank" });
		for (const [i, edit] of instruction.entries()) {
			const tried = instruction.slice(0, i);
			const next = proposeRule(instruction, parent, tried);
			assert.deepEqual(readRule(next), next);
			assert.equal(next.order !== parent.order, edit === "order");
			for (const kind of kinds)
				assert.equal(next.bindings.includes(kind) !== bindings.includes(kind), kind === edit);
			assert.deepEqual(proposeRule(instruction, next, tried), parent);
		}
		assert.equal(proposeRule(instruction, parent, instruction), parent);
	}
});
