import assert from "node:assert/strict";
import { test } from "node:test";
import { parseBallot } from "../scripts/npm-p0/week3-owner/ballot.ts";

const sheet = "ab12".repeat(16);
const header = `第三周开发复核签认 ${sheet}`;
const cards = [
	{ ticket: "A", packet: "packet-a" },
	{ ticket: "B", packet: "packet-b" },
	{ ticket: "C", packet: "packet-c" },
];
const entries = "C 证据不足\nA 支持\nB 冲突";
const ballot = `${header}\n${entries}`;

test("binds shuffled answers to the original packets, preserving ambiguity and sheet order", () => {
	const expected = [
		{ ticket: "A", packet: "packet-a", assessment: "supported" },
		{ ticket: "B", packet: "packet-b", assessment: "conflict" },
		{ ticket: "C", packet: "packet-c", assessment: "review" },
	];
	assert.deepEqual(parseBallot(ballot, sheet, cards), expected);
	assert.deepEqual(parseBallot(`${ballot.replaceAll("\n", " \t\r\n")}  \r\n`, sheet, cards), expected);
});

test("requires an explicit signature for the exact lowercase sheet digest", () => {
	for (const text of [
		entries,
		`草稿\n${ballot}`,
		`${header} 草稿\n${entries}`,
		ballot.replace("签认", "确认"),
		ballot.replace(sheet, "c".repeat(64)),
	]) {
		assert.throws(() => parseBallot(text, sheet, cards), /missing_or_mismatched_signature/);
	}
	for (const invalid of [sheet.toUpperCase(), sheet.slice(1), `${sheet}0`, "g".repeat(64)]) {
		assert.throws(() => parseBallot(ballot.replace(sheet, invalid), invalid, cards), /invalid_sheet_digest/);
	}
});

test("rejects missing, repeated, and foreign tickets even when the entry count matches", () => {
	assert.throws(() => parseBallot(header, sheet, cards), /incomplete_ballot/);
	assert.throws(() => parseBallot(`${header}\nA 支持\nC 证据不足`, sheet, cards), /incomplete_ballot/);
	for (const text of [`${ballot}\nA 支持`, ballot.replace("B 冲突", "A 冲突"), ballot.replace("A 支持", "D 支持")]) {
		assert.throws(() => parseBallot(text, sheet, cards), /unknown_or_duplicate_ticket/);
	}
	assert.throws(() => parseBallot(header, sheet, []), /invalid_sheet_tickets/);
	assert.throws(() => parseBallot(ballot, sheet, [...cards, cards[0]]), /invalid_sheet_tickets/);
});

test("rejects placeholders, annotations, blank lines, and other content anywhere in the ballot", () => {
	for (const invalid of ["A", "A 待定", "A 支持/冲突", "A 支持 备注", " A 支持", "A  支持", "A\t支持", ""]) {
		assert.throws(() => parseBallot(ballot.replace("A 支持", invalid), sheet, cards), /invalid_ballot_entry/);
	}
	for (const suffix of ["\n草稿", "\n\n", "\n其他说明"]) {
		assert.throws(() => parseBallot(ballot + suffix, sheet, cards), /invalid_ballot_entry/);
	}
});
