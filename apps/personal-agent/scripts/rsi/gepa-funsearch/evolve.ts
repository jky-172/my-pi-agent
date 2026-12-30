// Run one bounded practice search. Only the G arm can start with a previously learned instruction.
import assert from "node:assert/strict";
import { assess, type Evaluate } from "./fitness.ts";
import { type Instruction, initial, proposeRule, reflect } from "./instruction.ts";
import type { Sample } from "./practice.ts";
import { credit, type Failure, feedback, type Guidance, retain } from "./reflection.ts";
import type { Rule } from "./rules.ts";
import { type Candidate, compare, explored, identity, seed, shortlist, singleEdit } from "./search.ts";

export type Arm = { kind: "F" } | { kind: "G"; prior: Instruction } | { kind: "reset" };
export type RecordEvent = (event: { kind: string; [field: string]: unknown }) => void;

export const rounds = 3;

/** Freeze both parents before each round, and finish all proposals before any selection input is available. */
export async function evolve(
	arm: Arm,
	practice: Sample[],
	evaluate: Evaluate,
	record: RecordEvent,
	remaining: () => number,
	startRule: Rule = seed,
) {
	const start = arm.kind === "G" ? arm.prior : initial;
	const baseline = await assess(evaluate, practice, startRule, remaining());
	const base = baseline.fitness;
	assert(!base.rejection, "invalid_practice_control");
	record({ kind: "start", rule: startRule, instruction: start, counts: base.counts, usage: baseline.usage });
	let pool: Candidate[] = [{ id: 0, rule: startRule, fitness: base }];
	let credited = 0n;
	const seen = new Set([identity(startRule)]);
	let guides: Guidance[] = [{ instruction: start, recovered: 0n, reranked: 0n }];
	let failures: Failure[] = [];
	let firstGain: number | null = null;
	let attempts = 0;
	for (let round = 1; round <= rounds; round++) {
		const parents = [pool[0], pool[1] ?? pool[0]];
		const incumbent = guides[0];
		let challenger = guides[1] ?? incumbent;
		if (arm.kind !== "F") {
			const summary = feedback(practice, parents[0].fitness, failures, round);
			const proposal = reflect(incumbent.instruction, summary);
			if (proposal !== incumbent.instruction) {
				const existing = guides.find((g) => g.instruction.every((edit, i) => edit === proposal[i]));
				challenger = existing ?? { instruction: proposal, recovered: 0n, reranked: 0n };
			}
			record({ kind: "reflect", round, summary, parent: incumbent.instruction, proposal });
		}
		failures = [];
		for (const [slot, parent] of parents.entries()) {
			remaining();
			const guide = slot === 0 ? challenger : incumbent;
			const visited = explored(parent.rule, seen);
			const id = ++attempts;
			const instruction = guide.instruction;
			record({ kind: "reserve", round, id, parent: parent.id, instruction });
			const proposal = proposeRule(instruction, parent.rule, visited);
			const change = singleEdit(proposal, parent.rule);
			if (change.kind === "invalid" || seen.has(change.key)) {
				record({
					kind: "reject",
					id,
					reason: change.kind === "invalid" ? change.reason : "duplicate",
					edit: change.edit,
				});
				continue;
			}
			seen.add(change.key);
			const { rule, edit } = change;
			const { fitness, usage } = await assess(evaluate, practice, rule, remaining(), parent.fitness);
			const candidate = { id, rule, fitness };
			let reason: string | null = fitness.rejection;
			if (fitness.rejection) {
				const wrong = fitness.rejection === "new_false_positive" || fitness.rejection === "false_risk";
				failures.push({ index: fitness.counts.checked - 1, kind: wrong ? "wrong" : "lost", edit });
			} else if (compare(candidate, parent) >= 0) reason = "parent_preferred";
			else {
				credited = credit(guide, practice, parent.fitness, fitness, credited);
				if (fitness.counts.top3 > base.counts.top3) firstGain ??= id;
				pool = shortlist([...pool, candidate]);
				if (!pool.includes(candidate)) reason = "pool_limit";
			}
			record({
				kind: "practice",
				id,
				edit,
				rule,
				counts: fitness.counts,
				reason,
				usage,
				pool: pool.map((c) => c.id),
			});
		}
		guides = retain(guides.includes(challenger) ? guides : [...guides, challenger]);
		record({ kind: "retain", round, guides: guides.map((g) => g.instruction) });
	}
	const finalists = pool
		.filter((c) => c.id !== 0)
		.sort((a, b) => a.id - b.id)
		.map(({ id, rule }) => ({ id, rule }));
	record({ kind: "freeze", finalists });
	return {
		finalists,
		practiceWinner: pool[0].rule,
		instruction: guides[0].instruction,
		firstGain,
		attempts,
		reflections: arm.kind === "F" ? 0 : rounds,
	};
}
