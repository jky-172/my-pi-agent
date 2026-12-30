// Prove the prefix of an interrupted extraction run before sending any remaining input.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Observation, replayBfcl } from "./bfcl.ts";
import { glmMicroCny } from "./budget.ts";
import type { ResponseRecord } from "./extract-request.ts";
import { replayExtraction } from "./extraction.ts";
import { sha } from "./inputs.ts";

export async function initialExtraction(root: string) {
	const initial = join(root, "interruption");
	if (!existsSync(initial)) return;
	const directory = join(initial, "extraction");
	await replayExtraction(directory);
	const log = readFileSync(join(initial, "ledger/extraction/wire.jsonl"), "utf8");
	const raw = readFileSync(join(directory, "attempts.jsonl"), "utf8");
	// These are the original receipts, including the anomalous fifth settlement and local refusals.
	assert.equal(sha(log), "388ad0d8f2f25f98e3402a9035145cee429130db5a3085d9285b23454b2a71f8");
	assert.equal(sha(raw), "6f4493696c3a746d01acf7d6c7d64b70a8a9a6b3107131f647391e531a52dd4c");
	const wire = log
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	const rows: ResponseRecord[] = raw
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	const prefix = rows.slice(0, 5);
	assert.equal(wire.length, 2 * prefix.length);
	let microCny = 0;
	for (const [i, row] of prefix.entries()) {
		const start = wire[2 * i],
			end = wire[2 * i + 1];
		assert.equal(start.id, row.id);
		assert.equal(start.spentBeforeMicroCny, microCny);
		assert.equal(end.id, row.id);
		assert.equal(end.kind, i === 4 ? "unconfirmed" : "settled");
		assert(end.modelSeen && !end.mismatch && end.status === 200);
		assert(row.status === "completed" && row.usage);
		assert.deepEqual(row.usage, end.usage);
		microCny += glmMicroCny(row.usage);
	}
	for (const row of rows.slice(5)) assert(row.httpStatus === null && row.usage === null && row.candidate === null);
	assert.equal(microCny, 185656);
	const timeout = join(root, "timeout");
	if (existsSync(timeout)) {
		await replayExtraction(join(timeout, "extraction"));
		const transport = readFileSync(join(timeout, "ledger/extraction/wire.jsonl"), "utf8");
		const application = readFileSync(join(timeout, "extraction/attempts.jsonl"), "utf8");
		assert.equal(sha(transport), "98a27b64239e6351bf46e860243db50a2b2d9ec46780bbf5678052c6b1559b50");
		assert.equal(sha(application), "7018d3c9a3a309ff043e5f4085067fae79b4f89aef9a644736a1b5e129a181d5");
		const attempts: ResponseRecord[] = application
			.trimEnd()
			.split("\n")
			.map((line) => JSON.parse(line));
		assert.deepEqual(attempts.slice(0, 5), prefix);
		const [start, end] = transport
			.trimEnd()
			.split("\n")
			.map((line) => JSON.parse(line));
		assert.equal(start.spentBeforeMicroCny, microCny);
		assert.equal(start.id, attempts[5].id);
		assert.equal(end.kind, "unknown");
		assert.equal(attempts[5].reason, "timeout");
		prefix.push(attempts[5]);
		// No retry or partial-usage discount. Carry the full original reservation.
		microCny += start.reserveMicroCny;
	}
	return { prefix, ids: prefix.map((row) => row.id), microCny };
}

// This owner-supplied total applies to exactly these 53 requests. Never transfer it to a fresh run.
export async function settledCampaign(root: string) {
	const initial = await initialExtraction(root);
	assert(initial && initial.prefix.length === 6);
	for (const [path, digest] of [
		["ledger/agent/wire.jsonl", "0d185d29bde1d6cc54fb781a099ab403d5611901097686e2c66141dcb7cdb569"],
		["ledger/bfcl/wire.jsonl", "e374447c85540f395dd01bd11d1d3f7e2422e73d68c3ebc4c38c4b550dd22aba"],
		["bfcl/observations.jsonl", "f6576c2e82c6190cdcbffcce151b11061f0a22e89192d808ba1f0353aeb61f9d"],
	])
		assert.equal(sha(readFileSync(join(root, path), "utf8")), digest);
	const prior = replayBfcl(join(root, "bfcl"));
	assert.equal(prior.attempts, 13);
	const rows: Observation[] = readFileSync(join(root, "bfcl/observations.jsonl"), "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert(rows.slice(13).every((r) => r.output.status === "not_run" && r.http === null));
	const bfclPrefix = rows.slice(0, 13);
	// Keep a seven-fen buffer for rounding. All new batches share the same ledger.
	return {
		...initial,
		microCny: 1_500_000,
		bfclPrefix,
		settled: { bfclIds: bfclPrefix.map((r) => r.id), priorRequests: 53, userReportedMicroCny: 1_430_000 },
	};
}
