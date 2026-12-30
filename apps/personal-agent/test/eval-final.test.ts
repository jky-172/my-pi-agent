// Check the published data through the offline entry, with outbound transport disabled.
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compareFinal } from "../scripts/evaluation/compare-final.ts";
import { digestFile, finalArchive } from "../scripts/evaluation/final-freeze.ts";

test("offline final comparison covers every planned run and every reservation", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected external request"));
	const result = await compareFinal();
	assert.equal(result.model, "zai-org/GLM-5.3-Flash");
	assert.equal(result.formalHoldout, "not_run");
	assert.equal(result.freeze.files, 116);
	assert.deepEqual(
		result.tasks.map((r) => r.n),
		[6, 6, 6, 6, 4, 4],
	);
	assert.deepEqual(
		result.tasks.slice(0, 4).map((r) => r.steps),
		[1, 4, 5, 4],
	);
	for (const row of result.tasks) {
		assert(row.steps <= row.strict && row.strict <= row.completed && row.completed <= row.n);
		assert.equal(row.valid + row.invalid, row.proposed);
	}
	for (const pair of [result.steps.repeat, result.steps.synthetic]) {
		assert.equal(pair.pairs.length, pair.wins + pair.losses + pair.ties);
		assert.equal(new Set(pair.pairs.map((p) => p.id)).size, pair.pairs.length);
	}
	assert.equal(result.releases.rows.length, 8);
	assert(result.postHocHost.control.retained);
	assert.equal(result.postHocHost.synthetic.length, 4);
	assert.equal(result.postHocHost.releases.length, 5);
	assert(!result.postHocHost.releases.some((r) => r.id === "P03"));
	for (const item of result.postHocHost.synthetic) {
		if (item.sentence) assert(item.line.evidenceSnippet.startsWith(item.sentence.evidenceSnippet));
	}
	assert.deepEqual(
		result.releases.rows.filter((r) => r.pending).map((r) => r.id),
		["P03"],
	);
	for (const a of result.releases.primary.arms) {
		assert.equal(a.tp + a.fn, 5);
		assert.equal(a.negatives, 3);
	}
	const b = result.billing;
	assert.equal(
		b.requests,
		result.tasks.slice(2).reduce((n, row) => n + row.requests, 8),
	);
	assert.equal(b.budgetUsedMicroCny, 8610702 + b.estimatedMicroCny + b.heldMicroCny);
	assert(b.budgetUsedMicroCny <= 20000000 && b.billedCny === null);
	assert.equal(network.mock.callCount(), 0);
});

test("tampered data fail before scoring and a relabelled receipt fails even after rehashing", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pa-final-copy-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	cpSync(finalArchive, root, { recursive: true });
	const name = "public/attempts.jsonl";
	const file = join(root, name);
	const original = readFileSync(file, "utf8");
	appendFileSync(file, "\n");
	await assert.rejects(compareFinal(root), /Archive drift/);
	const hex = "0".repeat(64);
	writeFileSync(file, original.replace(/"bodySha256":"[0-9a-f]{64}"/, `"bodySha256":"${hex}"`));
	const manifest = join(root, "checksums.json");
	const hashes = JSON.parse(readFileSync(manifest, "utf8"));
	hashes[name] = digestFile(file);
	writeFileSync(manifest, JSON.stringify(hashes));
	await assert.rejects(compareFinal(root), /Expected values to be strictly equal/);
});
