// Only a complete, explicitly signed ballot for this sheet can supply owner assessments.
import assert from "node:assert/strict";
import type { Rating } from "../week3-consistency/counts.ts";

const choices = new Map<string, Rating>([
	["支持", "supported"],
	["冲突", "conflict"],
	["证据不足", "review"],
]);

/** Bind each answer to its original packet and return the complete ballot in sheet order. */
export function parseBallot(text: string, sheet: string, cards: readonly { ticket: string; packet: string }[]) {
	assert(/^[a-f0-9]{64}$/.test(sheet), "invalid_sheet_digest");
	const lines = text.split(/\r?\n/);
	if (lines.at(-1) === "") lines.pop();
	assert(lines.shift()?.trimEnd() === `第三周开发复核签认 ${sheet}`, "missing_or_mismatched_signature");

	const remaining = new Set(cards.map(({ ticket }) => ticket));
	assert(cards.length > 0 && remaining.size === cards.length, "invalid_sheet_tickets");
	const answers = new Map<string, Rating>();
	for (const line of lines) {
		const fields = line.trimEnd().split(" ");
		const [ticket, choice] = fields;
		const assessment = choices.get(choice);
		assert(fields.length === 2 && assessment, "invalid_ballot_entry");
		assert(ticket && remaining.delete(ticket), "unknown_or_duplicate_ticket");
		answers.set(ticket, assessment);
	}
	return cards.map(({ ticket, packet }) => {
		const assessment = answers.get(ticket);
		assert(assessment, "incomplete_ballot");
		return { ticket, packet, assessment };
	});
}
