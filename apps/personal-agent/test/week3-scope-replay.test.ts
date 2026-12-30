import assert from "node:assert/strict";
import { test } from "node:test";
import { audit } from "../scripts/npm-p0/week3-scope/audit.ts";
import { replay } from "../scripts/npm-p0/week3-scope/replay.ts";

test("refuse a different archive before consulting any reference", async () => {
	await assert.rejects(audit("verify", "0".repeat(64)), /wrong_scope_seal/);
});

test("compare on identical cases without granting independent coverage or overriding structural rejections", async () => {
	const { rows, metrics } = await replay();
	assert.deepEqual(metrics.independent, { total: 0, accuracy: null });
	assert.equal(metrics.additionalRequests, 0);
	assert.equal(metrics.additionalMicroCny, 0);
	assert.equal(rows.length, 24);
	const [baseline, strict, scoped] = metrics.groups.mixedDevelopment;
	assert.deepEqual(
		[baseline, strict, scoped].map((v) => v.text.falseBlocks.numerator),
		[1, 8, 0],
	);
	for (const v of [baseline, strict, scoped]) {
		assert.equal(v.text.falseBlocks.denominator, 22);
		assert.deepEqual(v.text.missedConflicts, { numerator: 0, denominator: 2, value: 0 });
		assert.equal(v.eligible.missedConflicts.value, null);
		assert.equal(v.alreadyRejected, 2);
	}
	assert.equal(scoped.combined.shown, 22);
	assert.equal(metrics.groups.owner[2].text.missedConflicts.value, null);
	assert.deepEqual(metrics.groups.developerOnly[2].combined, metrics.groups.developerOnly[0].combined);
	const recovered = rows.filter((r) => r.result.status === "consistent" && r.result.baseline !== "consistent");
	assert.deepEqual(
		recovered.map((r) => (r.source.kind === "owner" ? r.source.ticket : null)),
		["EFCE61"],
	);
	for (const { accepted, display, source, result } of rows) {
		if (source.kind === "owner") {
			assert.equal(display.limits.length, 1);
			assert(display.explanation);
			assert.equal(result.strict, "review");
		}
		if (!accepted) {
			assert.equal(display.explanation, null);
			assert.equal(result.status, "conflict");
		}
	}
	assert.deepEqual(metrics.historical[2].failed, ["require-entry", "named-import"]);
	assert.equal(metrics.historical[2].negativeShown, 0);
	assert.equal(metrics.targeted[2].negativeShown, 0);
	assert.equal(metrics.targeted[2].passed, 12);
	assert.equal(metrics.targeted[2].negativeReview, 6);
	assert.equal(metrics.targeted[2].negativeConflict, 6);
});
