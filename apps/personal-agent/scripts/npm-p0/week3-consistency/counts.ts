// The reference is an assistant's development assessment, never an independent ground truth.
import assert from "node:assert/strict";
import type { Verdict } from "./guard.ts";

export type Rating = "supported" | "conflict" | "review";
export type Assessment = { id: string; blindRead: Rating; assessment: Rating; quote: string; basis: string };
type Unit = { id: string; accepted: boolean; assessment: Rating; verdict: Verdict };

export function attach<T extends { id: string; explanation: string }>(predictions: T[], notes: Assessment[]) {
	const ids = new Set(predictions.map((p) => p.id));
	assert(ids.size === predictions.length && notes.length === ids.size, "incomplete_review");
	const indexed = new Map(notes.map((n) => [n.id, n]));
	assert(indexed.size === ids.size, "duplicate_review");
	return predictions.map((p) => {
		const note = indexed.get(p.id);
		assert(note, "misbound_review");
		assert(note.quote.trim() && note.basis.trim() && p.explanation.includes(note.quote), "misbound_review");
		assert(
			[note.assessment, note.blindRead].every((r) => ["supported", "conflict", "review"].includes(r)),
			"invalid_rating",
		);
		return { ...p, ...note };
	});
}

export function measure(rows: Unit[]) {
	assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, "duplicate_answer");
	const accepted = rows.filter((r) => r.accepted);
	return {
		text: tally(rows),
		alreadyRejected: rows.length - accepted.length,
		eligible: tally(accepted),
		combined: tally(rows.map((r) => ({ ...r, verdict: r.accepted ? r.verdict : ("structural" as const) }))),
	};
}

function tally(rows: { assessment: Rating; verdict: Verdict | "structural" }[]) {
	function bucket(rating: Rating) {
		const matches = rows.filter((r) => r.assessment === rating);
		const count = (verdict: Verdict | "structural") => matches.filter((r) => r.verdict === verdict).length;
		return {
			total: matches.length,
			shown: count("consistent"),
			conflict: count("conflict"),
			review: count("review"),
			structural: count("structural"),
		};
	}
	const supported = bucket("supported"),
		conflict = bucket("conflict"),
		review = bucket("review");
	const rate = (n: number, d: number) => ({ numerator: n, denominator: d, value: d ? n / d : null });
	return {
		total: rows.length,
		shown: supported.shown + conflict.shown + review.shown,
		supported,
		conflict,
		review,
		falseBlocks: rate(supported.total - supported.shown, supported.total),
		missedConflicts: rate(conflict.shown, conflict.total),
		pendingShown: rate(review.shown, review.total),
	};
}
