// Turn practice scores into bounded feedback. Project bits are local to one search and never enter an instruction.
import assert from "node:assert/strict";
import type { Fitness } from "./fitness.ts";
import type { Edit, Feedback, Instruction } from "./instruction.ts";
import type { Sample } from "./practice.ts";

export type Failure = { index: number; kind: "wrong" | "lost"; edit: Edit };
export type Guidance = { instruction: Instruction; recovered: bigint; reranked: bigint };

/** Decode the scorer's top-three, format and exact-column bits once per practice case. */
export function coverage(batch: Sample[], fitness: Fitness) {
	assert(!fitness.rejection && fitness.counts.checked === batch.length, "incomplete_feedback");
	let hits = fitness.hits;
	let missing = 0n;
	let late = 0n;
	let top = 0n;
	for (const [i, sample] of batch.entries()) {
		const bit = 1n << BigInt(i);
		const count = BigInt(sample.expected.calls.length);
		const locations = (hits >> 2n) & ((1n << count) - 1n);
		if (hits & 1n) top |= bit;
		else if (locations) late |= bit;
		else if (count) missing |= bit;
		hits >>= count + 2n;
	}
	return { missing, late, top };
}

/** Sample different projects in successive rounds. Never reveal a snapshot, path, label or source fragment. */
export function feedback(batch: Sample[], best: Fitness, failures: Failure[], round: number): Feedback {
	const { missing, late } = coverage(batch, best);
	const result: Feedback = { missing: 0, late: 0, wrong: 0, lost: 0, examples: [] };
	function add(kind: Feedback["examples"][number]["kind"], edit: Edit | null) {
		if (++result[kind] <= 2) result.examples.push({ kind, edit });
	}
	for (let offset = 0; offset < batch.length; offset++) {
		const index = (offset + 2 * (round - 1)) % batch.length;
		const bit = 1n << BigInt(index);
		const failure = failures.find((entry) => entry.index === index);
		if (failure) {
			// Two rejected edits on one project do not identify a unique cause.
			const conflict = failures.some((f) => f.index === index && f.edit !== failure.edit);
			const wrong = failures.some((f) => f.index === index && f.kind === "wrong");
			add(wrong ? "wrong" : "lost", conflict ? null : failure.edit);
		} else if (missing & bit) add("missing", null);
		else if (late & bit) add("late", "order");
	}
	return result;
}

/** Credit only safe gains over the chosen parent, without counting a repeated project twice. */
export function credit(guidance: Guidance, batch: Sample[], before: Fitness, after: Fitness, credited = 0n) {
	const previous = coverage(batch, before);
	const next = coverage(batch, after);
	guidance.recovered |= previous.missing & next.top & ~credited;
	guidance.reranked |= previous.late & next.top & ~credited;
	return credited | guidance.recovered | guidance.reranked;
}

function size(bits: bigint) {
	let count = 0;
	for (let remaining = bits; remaining; remaining &= remaining - 1n) count++;
	return count;
}

/** Stable ties keep the incumbent. Keep a second instruction only for complementary recoveries. */
export function retain(guides: Guidance[]) {
	const ranked = guides.map((guide) => ({ guide, score: size(guide.recovered | guide.reranked) }));
	ranked.sort((a, b) => b.score - a.score);
	const first = ranked[0].guide;
	const other = ranked.find(
		({ guide }) => (guide.recovered & ~first.recovered) !== 0n || (guide.reranked & ~first.reranked) !== 0n,
	);
	return other ? [first, other.guide] : [first];
}
