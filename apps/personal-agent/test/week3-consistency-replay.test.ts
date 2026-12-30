import assert from "node:assert/strict";
import { test } from "node:test";
import { audit } from "../scripts/npm-p0/week3-consistency/audit.ts";
import { replay } from "../scripts/npm-p0/week3-consistency/replay.ts";

test("reject an altered manifest before running the analysis", async () => {
	await assert.rejects(audit("verify", "0".repeat(64)), /wrong_review_seal/);
});
test("keep all 24 replies, previous decisions, first errors and genuinely absent independent denominator", async () => {
	const { report, initial, followUp, rows } = await replay();
	assert.equal(report.reviewed, 24);
	assert.equal(report.additionalRequests, 0);
	assert.equal(report.independent.accuracy, null);
	const [original, previous, candidate, final] = report.scores;
	assert.equal(original.text.falseBlocks.numerator, 4);
	assert.equal(original.text.missedConflicts.numerator, 2);
	assert.equal(previous.text.pendingShown.numerator, 7);
	assert.equal(candidate.text.review.conflict, 1);
	assert.equal(final.text.review.review, 8);
	assert.equal(final.combined.shown, 14);
	assert.equal(final.eligible.missedConflicts.value, null);
	assert.equal(final.alreadyRejected, 2);
	assert.deepEqual(
		initial.rows.map((r) => r.id),
		followUp.rows.map((r) => r.id),
	);
	assert.equal(initial.passed, 7);
	assert.equal(initial.leaked, 3);
	assert.equal(followUp.passed, 12);
	assert.equal(followUp.leaked, 0);
	assert.equal(followUp.pairs, 14);
	for (const row of rows) {
		assert.equal(row.display.host.source, "host");
		assert.equal(row.evidence.logs === null, row.stage === "static");
		assert.equal(
			row.display.modelExplanation,
			row.accepted && row.verdicts.revised === "consistent" ? row.explanation : null,
		);
		if (!row.accepted) assert.equal(row.display.decision, "unknown");
	}
});
