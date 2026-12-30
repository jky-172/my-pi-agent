// Offline proposal instructions can reorder four fixed edits but cannot describe a project or supply code.
import assert from "node:assert/strict";
import { humanPairs, type Rule } from "./rules.ts";

export type Edit = Rule["bindings"][number] | "order";
export type Instruction = readonly [Edit, Edit, Edit, Edit];
export type Feedback = {
	missing: number;
	late: number;
	wrong: number;
	lost: number;
	examples: { kind: "missing" | "late" | "wrong" | "lost"; edit: Edit | null }[];
};

/** Fixed and reset searches start in the rule language's declared order. */
export const initial: Instruction = ["var", "direct", "alias", "order"];

/** An archived instruction must be an exact permutation, with no free-form fields. */
export function readInstruction(value: unknown): Instruction {
	assert(Array.isArray(value) && value.length === initial.length, "instruction_size");
	assert.deepEqual(Object.keys(value), ["0", "1", "2", "3"], "instruction_fields");
	const order: Instruction = [value[0], value[1], value[2], value[3]];
	assert(
		initial.every((edit) => order.includes(edit)),
		"instruction_edits",
	);
	return order;
}

const guidance: Record<Edit, string> = {
	var: "切换唯一初始化的 var 变量补查",
	direct: "切换直接调用模块成员的补查",
	alias: "切换同文件一跳别名补查",
	order: "在原顺序与同风险级别下调用优先之间切换",
};

/** Render only host-written guidance, in the same order used by the offline proposer. */
export function instructionText(instruction: Instruction): string {
	return `只执行当前父版尚未尝试的第一项。全部试过后保留父版。\n${instruction.map((edit) => guidance[edit]).join("\n")}`;
}

/** Move at most one guideline. Safety regressions take precedence over improving recall. */
export function reflect(parent: Instruction, feedback: Feedback): Instruction {
	const { wrong, lost, missing, late, examples } = feedback;
	if (wrong || lost) {
		const edit = strongest(examples.filter((e) => e.kind === "wrong" || e.kind === "lost"));
		return edit ? move(parent, edit, "last") : parent;
	}
	if (missing === late) return parent;
	if (late > missing) return move(parent, "order", "first");
	const bindings = examples.filter((e) => e.kind === "missing" && e.edit !== null && e.edit !== "order");
	// Reranking cannot recover absent sites. Without attribution, keep the relative order of all binding edits.
	if (!bindings.length) return move(parent, "order", "last");
	const edit = strongest(bindings);
	return edit ? move(parent, edit, "first") : parent;
}

function strongest(examples: Feedback["examples"]) {
	const [first, second] = initial
		.map((edit) => ({ edit, votes: examples.filter((e) => e.edit === edit).length }))
		.sort((a, b) => b.votes - a.votes);
	return first.votes > second.votes ? first.edit : null;
}

function move(parent: Instruction, edit: Edit, position: "first" | "last"): Instruction {
	if (parent[position === "first" ? 0 : 3] === edit) return parent;
	const [a, b, c] = parent.filter((item) => item !== edit);
	return position === "first" ? [edit, a, b, c] : [a, b, c, edit];
}

/** Toggle one untried condition and preserve the interpreter's canonical binding order. */
export function proposeRule(instruction: Instruction, parent: Rule, tried: readonly Edit[]): Rule {
	const edit = instruction.find((item) => !tried.includes(item));
	if (!edit) return parent;
	const { bindings, order } = parent;
	if (edit === "order") return { bindings, order: order === "rank" ? "callsFirst" : "rank" };
	const kinds = humanPairs[1].primary.rule.bindings;
	return { bindings: kinds.filter((kind) => (kind === edit) !== bindings.includes(kind)), order };
}
