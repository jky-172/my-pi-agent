// Owner signatures on previously seen development answers never increase independent coverage.
import assert from "node:assert/strict";
import { measure, type Rating } from "../week3-consistency/counts.ts";
import type { Verdict } from "../week3-consistency/guard.ts";

type Version = "frozen" | "previous" | "candidate" | "revised";

export type Signed = {
	ticket: string;
	assessment: Rating;
	accepted: boolean;
	verdicts: Record<Version, Verdict>;
};

/** Score all four versions on the same signed subset, keeping unsigned tickets out of review. */
export function summarize(planned: readonly string[], signed: readonly Signed[]) {
	const tickets = new Set(planned);
	assert.equal(tickets.size, planned.length, "duplicate_planned_ticket");
	for (const ticket of tickets) assert(ticket.trim() && ticket === ticket.trim(), "invalid_ticket");

	const seen = new Set<string>();
	const assessments = { supported: 0, conflict: 0, review: 0 };
	for (const { ticket, assessment } of signed) {
		assert(tickets.has(ticket), "unplanned_ticket");
		assert(!seen.has(ticket), "duplicate_signature");
		seen.add(ticket);
		assessments[assessment]++;
	}

	return {
		planned: planned.length,
		signed: signed.length,
		unsigned: planned.length - signed.length,
		assessments,
		independentDenominator: 0,
		versions: compare(signed.map(({ ticket, ...row }) => ({ ...row, id: ticket }))),
	};
}

/** Apply the same frozen denominator rules to any one explicitly labelled cohort. */
export function compare(rows: readonly (Omit<Signed, "ticket"> & { id: string })[]) {
	function score(version: Version) {
		const result = measure(
			rows.map(({ id, assessment, accepted, verdicts }) => ({
				id,
				assessment,
				accepted,
				verdict: verdicts[version],
			})),
		);
		// A missing historical verdict would silently count as a block in the rate calculation.
		const { supported, conflict, review } = result.text;
		const accounted = [supported, conflict, review].reduce((n, row) => n + row.shown + row.conflict + row.review, 0);
		assert.equal(accounted, rows.length, "incomplete_signed_comparison");
		return result;
	}

	return {
		frozen: score("frozen"),
		previous: score("previous"),
		candidate: score("candidate"),
		revised: score("revised"),
	};
}
