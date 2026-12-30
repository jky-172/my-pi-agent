// Verify that the final comparison is offline and every score uses its own pre-inference labels.
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compareReview } from "../scripts/evaluation/compare-review.ts";
import { digestFile } from "../scripts/evaluation/final-freeze.ts";
import { reviewRoot } from "../scripts/evaluation/review-freeze.ts";

test("same proposals on both hosts, paired tasks and every paid request replay without network", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected external request"));
	const result = await compareReview();
	assert.equal(result.formalHoldout, "not_run");
	assert.deepEqual(
		result.tasks.map((g) => g.n),
		[4, 4, 4, 4],
	);
	assert.deepEqual(
		result.tasks.slice(0, 2).map((g) => g.steps),
		[0, 0],
	);
	for (const g of result.tasks) {
		assert(g.steps <= g.strict && g.strict <= g.outputs && g.outputs <= g.n);
		assert(g.steps <= g.ordered);
	}
	assert.equal(result.synthetic.pairs.length, 4);
	assert.equal(new Set(result.upstream.map((u) => u.id)).size, 8);
	for (const u of result.upstream) {
		assert(u.drafts >= 0);
		assert.equal(u.parsed, u.before !== null && u.after !== null);
	}
	const { before, after, consensus } = result.releases;
	assert.equal(consensus.length, 8);
	assert.deepEqual(before.arms.slice(0, 2), after.arms.slice(0, 2));
	for (const [i, row] of after.rows.entries()) {
		assert.equal(row.id, consensus[i].id);
		assert.deepEqual(row.observation.B, before.rows[i].observation.B);
		assert.deepEqual(row.B, before.rows[i].B);
		assert.equal(row.C.tp + row.C.fn, consensus[i].targets.length);
	}
	const b = result.billing;
	assert.equal(
		b.requests,
		result.tasks.slice(2).reduce((n, r) => n + r.sent, 8),
	);
	assert.equal(b.budgetUsedMicroCny, 8770917 + b.estimatedMicroCny + b.heldMicroCny);
	assert(b.budgetUsedMicroCny <= 20000000 && b.billedCny === null);
	assert.equal(network.mock.callCount(), 0);
});

test("changing a review after inference fails even when the outer archive is rehashed", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pa-review-copy-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	cpSync(reviewRoot, root, { recursive: true });
	const name = "public/review-b.json";
	const file = join(root, name);
	appendFileSync(file, "\n");
	await assert.rejects(compareReview(root), /Archive drift/);
	const manifest = join(root, "checksums.json");
	const hashes = JSON.parse(readFileSync(manifest, "utf8"));
	hashes[name] = digestFile(file);
	writeFileSync(manifest, JSON.stringify(hashes));
	await assert.rejects(compareReview(root), assert.AssertionError);
});
