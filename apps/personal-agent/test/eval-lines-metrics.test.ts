// Distinguish task wall time, post-query requests and structured generation on the frozen C6 trace.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pairedMetrics } from "../scripts/lines/metrics.ts";

const root = join(import.meta.dirname, "../experiments/flash-grounded");

test("full observations include timeouts and drafts, matched generation uses only paired completions", () => {
	const { synthetic, public: releases } = pairedMetrics(root, root);
	const { all, M0, M1 } = synthetic.groups;
	assert.equal(all.before.timeouts, 2);
	assert.equal(all.before.structured, 8);
	assert.equal(all.before.requests, 28);
	assert.equal(all.before.known, 26);
	assert.deepEqual(all.before.durationMs, { n: 8, median: 71_830.5 });
	assert.deepEqual(M0.before.durationMs, { n: 4, median: 84_003.5 });
	assert.deepEqual(M1.before.durationMs, { n: 4, median: 63_963 });
	assert.equal(M1.before.drafts, 4);
	assert.equal(all.matched.n, 6);
	assert.equal(all.matched.firstTextMs.n, 6);
	assert.equal(all.matched.firstResponseMs.n, 6);
	assert.equal(all.matched.finalMs.delta, 0);
	const withDraft = synthetic.pairs.find((p) => p.id === "S1-M1")?.before;
	assert(withDraft?.postQueryMs && withDraft.finalMs);
	assert.equal(Math.round(withDraft.postQueryMs - withDraft.finalMs), 12_292);
	const timeout = synthetic.pairs.find((p) => p.id === "S3-M0")?.before;
	assert(timeout?.finalMs);
	assert.equal(Math.round(timeout.finalMs), 90_022);
	assert.equal(timeout.firstTextMs, null);
	assert.equal(timeout.tokens, null);
	assert.equal(timeout.finalReasoning, null);
	assert.equal(releases.group.before.durationMs.n, 8);
	assert.equal(releases.group.matched.durationMs.delta, 0);
	assert.equal(releases.group.matched.firstResponseMs.n, 0);
});

test("no structured turn, missing telemetry and missing token details are absent from their own denominators", (t) => {
	const copy = mkdtempSync(join(tmpdir(), "pa-lines-timing-"));
	t.after(() => rmSync(copy, { recursive: true, force: true }));
	for (const file of [
		"synthetic/expected-runs.json",
		"synthetic/observations.jsonl",
		"public/plan.json",
		"public/attempts.jsonl",
		"ledger/public/wire.jsonl",
	]) {
		mkdirSync(join(copy, dirname(file)), { recursive: true });
		copyFileSync(join(root, file), join(copy, file));
	}
	mkdirSync(join(copy, "ledger/synthetic"));
	for (const file of ["synthetic/attempts.jsonl", "ledger/synthetic/wire.jsonl"]) {
		const rows = readFileSync(join(root, file), "utf8")
			.trimEnd()
			.split("\n")
			.map((line) => {
				const row = JSON.parse(line);
				if (row.runId === "S1-M0" && row.number === 4) row.firstResponseMs = null;
				if (row.id === "S1-M1" && row.kind === "settled" && row.structured) delete row.usage.reasoning;
				if (row.id === "S2-M1") row.structured = false;
				return JSON.stringify(row);
			});
		writeFileSync(join(copy, file), rows.join("\n"));
	}
	const { all } = pairedMetrics(root, copy).synthetic.groups;
	assert.equal(all.after.timeouts, 2);
	assert.equal(all.after.structured, 7);
	assert.equal(all.after.durationMs.n, 8);
	assert.equal(all.after.finalMs.n, 7);
	assert.equal(all.matched.finalMs.n, 6);
	assert.equal(all.matched.firstResponseMs.n, 5);
	assert.equal(all.matched.afterResponseMs.n, 5);
	assert.equal(all.matched.finalReasoning.n, 5);
	assert.equal(all.matched.finalOutput.n, 6);
	writeFileSync(join(copy, "public/plan.json"), '{"data":{}}');
	assert.throws(() => pairedMetrics(root, copy), /Unpaired inputs/);
});
