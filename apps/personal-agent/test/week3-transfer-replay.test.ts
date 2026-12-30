import assert from "node:assert/strict";
import { test } from "node:test";
import { replay } from "../scripts/npm-p0/week3-transfer/replay.ts";

test("signed transfer keeps the observed regression and never fills an empty denominator with probes", async () => {
	const { metrics, synthetic, independent, pending } = await replay();
	assert.equal(independent, 0);
	assert.equal(pending, 0);
	assert.deepEqual(metrics.all.changed, ["A34C78"]);
	assert.equal(metrics.all.projects, 6);
	assert.equal(metrics.all.answers, 12);
	assert.deepEqual(
		metrics.original.results.map((r) => r.eligible.falseBlocks.numerator),
		[1, 1],
	);
	assert.deepEqual(
		metrics.detail.results.map((r) => r.eligible.falseBlocks.numerator),
		[4, 5],
	);
	assert.deepEqual(
		metrics.all.results.map((r) => r.combined.shown),
		[7, 6],
	);
	for (const r of metrics.all.results) {
		assert.equal(r.alreadyRejected, 0);
		assert.equal(r.eligible.supported.total, 12);
		assert.deepEqual(r.eligible.missedConflicts, { numerator: 0, denominator: 0, value: null });
	}
	for (const s of synthetic) {
		assert.equal(s.pairs, 12);
		assert.equal(s.distinctClaims, 6);
		assert.equal(s.strictPairs, 12);
	}
});
