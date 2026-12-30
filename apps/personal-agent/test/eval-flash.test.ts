// Reproduce Flash measurements without credentials and cross-check the independent transport ledger.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compareFlash } from "../scripts/evaluation/compare-flash.ts";

test("archived Flash policies use matched tasks, two host projections and one cumulative allowance", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => {
		throw new Error("network forbidden");
	});
	const result = await compareFlash();
	const { billing, usage, agent, extraction } = result;
	assert.equal(billing.initialMicroCny, 7_906_536);
	assert.equal(billing.billedCny, null);
	assert.equal(billing.budgetUsedMicroCny, billing.initialMicroCny + billing.estimatedMicroCny + billing.heldMicroCny);
	assert(billing.budgetUsedMicroCny <= 10_000_000);
	assert.equal(
		usage.reduce((n, r) => n + r.tokens, 0),
		billing.knownTokens,
	);
	assert.equal(
		usage.reduce((n, r) => n + r.known, 0),
		billing.knownRequests,
	);
	assert.equal(
		usage.reduce((n, r) => n + r.requests, 0),
		billing.requests,
	);
	assert.equal(agent.pairs.length, 12);
	for (const arm of agent.arms) {
		assert.equal(arm.wins + arm.losses + arm.ties, 6);
		assert.equal(arm.results[1].strict - arm.results[0].strict, arm.wins - arm.losses);
	}
	assert.equal(extraction.summary.length, 4);
	assert.equal(result.diagnostic.pairs.length, 9);
	assert.equal(result.diagnostic.diagnostic.planned, 9);
	assert.deepEqual(
		result.timers.map((probe) => probe.outcome),
		["expired", "completed", "expired", "expired", "expired"],
	);
	for (const variant of ["baseline", "optimized"] as const) {
		const { legacy, revised } = extraction[variant];
		assert.equal(legacy.rows.length, 10);
		assert.deepEqual(
			legacy.rows.map((r) => r.raw),
			revised.rows.map((r) => r.raw),
		);
		assert.equal(revised.sealed.status, "not_run");
		assert.equal(legacy.groups.find((g) => g.name === "public")?.arms[2].planned, 15);
	}
	assert.equal(network.mock.callCount(), 0);
});

test("a changed observation cannot be reconciled by updating its outer checksum", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pa-flash-replay-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	cpSync(join(import.meta.dirname, "../experiments/glm-53-flash"), root, { recursive: true });
	const name = "extraction/attempts.jsonl";
	const path = join(root, name);
	const data = readFileSync(path, "utf8").replace(/"bodySha256":"[0-9a-f]{64}"/, `"bodySha256":"${"a".repeat(64)}"`);
	writeFileSync(path, data);
	await assert.rejects(compareFlash(root), /Archive drift/);
	const sums = join(root, "checksums.json");
	const hashes = JSON.parse(readFileSync(sums, "utf8"));
	hashes[name] = createHash("sha256").update(data).digest("hex");
	writeFileSync(sums, JSON.stringify(hashes));
	await assert.rejects(compareFlash(root), /Wire body mismatch/);
});
