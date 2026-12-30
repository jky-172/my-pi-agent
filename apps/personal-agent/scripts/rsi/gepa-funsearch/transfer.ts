// Experiment B trains two isolated searches on one practice group. Only the starting instruction may differ.
import assert from "node:assert/strict";
import { type Arm, evolve, type RecordEvent } from "./evolve.ts";
import type { Evaluate } from "./fitness.ts";
import type { Instruction } from "./instruction.ts";
import { type Final, meter } from "./pilot.ts";
import type { Sample } from "./practice.ts";
import type { Rule } from "./rules.ts";

export type Side = "initial" | "inherited";
export type Training = Pick<Final, "rule" | "cost" | "firstGain" | "attempts" | "reflections">;
type Plan = { human: Rule; inherited: Instruction; order: readonly [Side, Side]; wallMs: number };

/** Select one rule per side from practice alone. Never return an updated instruction to the next group. */
export async function transfer(plan: Plan, practice: Sample[], evaluate: Evaluate, record: RecordEvent) {
	const [first, second] = plan.order;
	assert.notEqual(first, second, "duplicate_side");
	const controls = practice.filter((s) => s.category !== "positive");
	const positives = practice.filter((s) => s.category === "positive");
	assert(controls.length && positives.length, "missing_positive_or_control");
	assert.equal(new Set(practice.map((s) => s.input.client.snapshot)).size, practice.length, "duplicate_snapshot");
	const ordered = controls.concat(positives);

	async function train(side: Side): Promise<Training> {
		const arm: Arm = side === "initial" ? { kind: "reset" } : { kind: "G", prior: plan.inherited };
		const { cost, run, remaining, finish } = meter(evaluate, undefined, plan.wallMs);
		const { practiceWinner, firstGain, attempts, reflections } = await evolve(
			arm,
			ordered,
			run,
			(event) => record({ ...event, side }),
			remaining,
			plan.human,
		);
		finish();
		// A secondary score or a simpler rule alone does not improve H's top-three coverage.
		const rule = firstGain === null ? plan.human : practiceWinner;
		return { rule, firstGain, attempts, reflections, cost };
	}

	const a = await train(first);
	const b = await train(second);
	return first === "initial" ? { initial: a, inherited: b } : { initial: b, inherited: a };
}
