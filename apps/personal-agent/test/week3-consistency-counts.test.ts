import assert from "node:assert/strict";
import { test } from "node:test";
import { type Assessment, attach, measure } from "../scripts/npm-p0/week3-consistency/counts.ts";

test("a structurally rejected contradiction remains a text miss but adds no second block", () => {
	const rows = [
		{ id: "one", assessment: "conflict", accepted: false, verdict: "consistent" },
		{ id: "two", assessment: "supported", accepted: true, verdict: "review" },
		{ id: "three", assessment: "review", accepted: true, verdict: "consistent" },
		{ id: "four", assessment: "supported", accepted: true, verdict: "consistent" },
	] as const;
	const m = measure([...rows]);
	assert.equal(m.text.missedConflicts.value, 1);
	assert.equal(m.text.falseBlocks.value, 0.5);
	assert.equal(m.eligible.missedConflicts.value, null);
	assert.equal(m.combined.conflict.structural, 1);
	assert.equal(m.combined.missedConflicts.value, 0);
	assert.equal(m.combined.pendingShown.value, 1);
	assert.equal(m.combined.shown, 2);
	assert.throws(() => measure([rows[0], rows[0]]), /duplicate_answer/);
});

test("developer notes require unique aligned IDs and exact nonempty quotes", () => {
	const p = [
		{ id: "a", explanation: "A first" },
		{ id: "b", explanation: "B second" },
	];
	const a: Assessment = {
		id: "a",
		blindRead: "review",
		assessment: "review",
		quote: "first",
		basis: "context unclear",
	};
	const b: Assessment = { ...a, id: "b", quote: "second" };
	assert.equal(attach(p, [b, a])[0].quote, a.quote);
	assert.throws(() => attach(p, [a]), /incomplete/);
	assert.throws(() => attach(p, [a, a]), /duplicate/);
	assert.throws(() => attach(p, [a, { ...b, id: "c" }]), /misbound/);
	assert.throws(() => attach(p, [a, { ...b, quote: "first" }]), /misbound/);
	assert.throws(() => attach(p, [a, { ...b, quote: " " }]), /misbound/);
});
