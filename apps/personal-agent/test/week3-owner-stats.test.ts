import assert from "node:assert/strict";
import { test } from "node:test";
import { type Signed, summarize } from "../scripts/npm-p0/week3-owner/stats.ts";

const supported: Signed = {
	ticket: "a",
	assessment: "supported",
	accepted: true,
	verdicts: { frozen: "review", previous: "conflict", candidate: "consistent", revised: "consistent" },
};

test("unsigned tickets contribute only to coverage, with null rates for empty denominators", () => {
	const summary = summarize(["a", "b"], []);
	assert.equal(summary.planned, 2);
	assert.equal(summary.signed, 0);
	assert.equal(summary.unsigned, 2);
	assert.deepEqual(summary.assessments, { supported: 0, conflict: 0, review: 0 });
	assert.equal(summary.independentDenominator, 0);
	for (const version of Object.values(summary.versions)) {
		for (const stage of [version.text, version.eligible, version.combined]) {
			assert.equal(stage.total, 0);
			for (const rate of [stage.falseBlocks, stage.missedConflicts, stage.pendingShown]) {
				assert.deepEqual(rate, { numerator: 0, denominator: 0, value: null });
			}
		}
	}
});

test("a signed ambiguity stays separate from unsigned tickets across all four comparisons", () => {
	const conflict: Signed = {
		ticket: "b",
		assessment: "conflict",
		accepted: true,
		verdicts: { frozen: "consistent", previous: "consistent", candidate: "conflict", revised: "review" },
	};
	const review: Signed = {
		ticket: "c",
		assessment: "review",
		accepted: true,
		verdicts: { frozen: "consistent", previous: "review", candidate: "consistent", revised: "review" },
	};
	const summary = summarize(["a", "b", "c", "d"], [review, supported, conflict]);
	assert.equal(summary.signed, 3);
	assert.equal(summary.unsigned, 1);
	assert.deepEqual(summary.assessments, { supported: 1, conflict: 1, review: 1 });
	assert.equal(summary.independentDenominator, 0);
	const { frozen, previous, candidate, revised } = summary.versions;
	for (const version of Object.values(summary.versions)) {
		assert.equal(version.text.total, 3);
		assert.equal(version.combined.review.total, 1);
		assert.equal(version.combined.pendingShown.denominator, 1);
	}
	assert.equal(frozen.text.supported.review, 1);
	assert.equal(frozen.text.missedConflicts.value, 1);
	assert.equal(previous.text.supported.conflict, 1);
	assert.equal(previous.text.pendingShown.value, 0);
	assert.equal(candidate.text.conflict.conflict, 1);
	assert.equal(candidate.text.pendingShown.value, 1);
	assert.equal(revised.text.conflict.review, 1);
	assert.equal(revised.text.pendingShown.value, 0);
});

test("a structural rejection affects final display but does not change the historical text verdict", () => {
	const rejected = { ...supported, ticket: "b", accepted: false };
	const summary = summarize(["a", "b"], [supported, rejected]);
	assert.equal(summary.unsigned, 0);
	assert.equal(summary.independentDenominator, 0);
	const { text, alreadyRejected, eligible, combined } = summary.versions.revised;
	assert.equal(text.shown, 2);
	assert.equal(alreadyRejected, 1);
	assert.deepEqual(eligible.falseBlocks, { numerator: 0, denominator: 1, value: 0 });
	assert.equal(combined.supported.structural, 1);
	assert.deepEqual(combined.falseBlocks, { numerator: 1, denominator: 2, value: 0.5 });
	assert.equal(combined.missedConflicts.value, null);
});

test("reject duplicate, empty and unplanned tickets before counting", () => {
	assert.throws(() => summarize(["a", "a"], []), /duplicate_planned_ticket/);
	assert.throws(() => summarize([" "], []), /invalid_ticket/);
	assert.throws(() => summarize(["b"], [supported]), /unplanned_ticket/);
	assert.throws(() => summarize(["a", "b"], [supported, supported]), /duplicate_signature/);
});

test("a missing historical verdict cannot stand in for a block", () => {
	const incomplete = structuredClone(supported);
	Reflect.deleteProperty(incomplete.verdicts, "previous");
	assert.throws(() => summarize(["a"], [incomplete]), /incomplete_signed_comparison/);
});
