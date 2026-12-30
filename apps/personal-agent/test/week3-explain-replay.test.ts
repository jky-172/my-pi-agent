import assert from "node:assert/strict";
import { test } from "node:test";
import { audit } from "../scripts/npm-p0/week3-explain/audit.ts";
import { replay } from "../scripts/npm-p0/week3-explain/replay.ts";

test("an untrusted archive is rejected before interpreting its receipts", async () => {
	await assert.rejects(audit("verify", "0".repeat(64)), /wrong_archive/);
});
test("rebuilds the dual-model comparison and all older batches without network, no answer rewriting", async () => {
	const { bill, comparison, results, paired, engineering, blind, development } = await replay();
	assert.equal(comparison.rows.length, 24);
	assert.equal(bill.all.requests, comparison.rows.filter((r) => r.attempted).length);
	assert.equal(
		bill.all.estimatedMicroCny,
		bill.byModel.reduce((n, m) => n + m.estimatedMicroCny, 0),
	);
	assert.equal(blind.length, comparison.rows.filter((r) => r.status === "completed").length);
	assert(blind.every((r) => r.review === "pending" && !Object.hasOwn(r, "model") && !Object.hasOwn(r, "verdict")));
	assert(comparison.rows.every((r) => !r.after || (r.before && r.verdict === "consistent")));
	assert(results.every((r) => r.groups.every((g) => g.impact.coverage.denominator === 0)));
	assert(bill.rows.every((r) => r.elapsedOverMs === 0));
	assert.deepEqual(
		paired.map((p) => p.planned.eligible),
		[2, 2, 1],
	);
	const old = engineering.find((r) => r.caseId === "js-wacz" && r.stage === "public");
	assert(old?.before && !old.after && old.decision === "regression" && old.check.status === "conflict");
	assert.equal(development.rows.length, comparison.rows.length);
	for (const r of development.rows) {
		const sealed = comparison.rows.find((c) => r.caseId === c.caseId && r.model === c.model && r.stage === c.stage);
		assert(
			sealed && sealed.verdict === r.frozen && sealed.after === r.previouslyShown && sealed.decision === r.decision,
		);
		if (!r.accepted) assert.equal(r.summary.status, "rejected");
	}
	const changed = development.rows.filter((r) => r.review?.status !== r.frozen);
	assert.equal(changed.filter((r) => r.frozen === "conflict").length, 4);
	assert.equal(changed.filter((r) => r.review?.status === "conflict" && !r.accepted).length, 2);
	assert.equal(changed.filter((r) => r.review?.status === "review").length, 1);
});
