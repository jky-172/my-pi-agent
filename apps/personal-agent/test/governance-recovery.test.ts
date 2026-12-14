// Expected facts at each kill point are independent of the counters in the application journal.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runRecoveryCase } from "../scripts/governance-recovery.ts";

const options = { timeout: 100_000 };

test("D: revoked on takeover, the worker cannot read snapshots or send prior evidence", options, async () => {
	const result = await runRecoveryCase("D");
	const [first, revoked] = result.runs;
	assert.equal(first.signal, "SIGKILL");
	assert.deepEqual(revoked.evidence, ["read_dependency", "load_releases"]);
	assert(revoked.denials > 0);
	assert.equal(result.unauthorizedReads, 0);
	assert.equal(result.unauthorizedHttp, 0);
	assert.equal(revoked.providerRequests, 0);
	assert.equal(result.reason, "scope_denied");
	assert.equal(result.trace, undefined);
	assert.equal(result.reports, 0);
});

test("E: a pre-send crash consumes one attempt even with zero receipts in that worker", options, async () => {
	const result = await runRecoveryCase("E");
	assert.deepEqual(
		result.runs.map((r) => r.providerRequests),
		[0, 2],
	);
	assert.deepEqual(result.remainingAtRestart, [3]);
	assert.deepEqual(result.statuses, ["unknown", "toolUse", "stop"]);
	assert.equal(result.reports, 1);
});

test("F: request three interrupted, request four reuses all three tool results", options, async () => {
	const result = await runRecoveryCase("F");
	const [first, resumed] = result.runs;
	assert.deepEqual(
		first.receipts.map((r) => [r.lock, r.release, r.query]),
		[
			[false, false, false],
			[true, true, false],
			[true, true, true],
		],
	);
	assert.deepEqual(resumed.receipts, [first.receipts[2]]);
	assert.deepEqual(result.remainingAtRestart, [1]);
	assert.deepEqual(
		result.attempts.map((a) => a.run),
		[1, 1, 1, 2],
	);
	assert.deepEqual(result.statuses, ["toolUse", "toolUse", "unknown", "stop"]);
	const [read, query, lost, retry] = result.attempts;
	assert.deepEqual(
		result.modelTools.map((tool) => [tool.tool, tool.attemptId]),
		[
			["read_dependency", read.attemptId],
			["fetch_release_range", read.attemptId],
			["find_symbol_usage", query.attemptId],
		],
	);
	assert.equal(retry.retryOf, lost.attemptId);
	assert.notEqual(lost.executionId, retry.executionId);
	assert.equal(result.providerRequests, 4);
	assert.equal(result.trace?.confirmedSent, 3);
	assert.equal(result.trace?.unknownDelivery, 1);
	assert.deepEqual(result.trace?.missingPhaseSpans, ["agent_analysis"]);
	assert.equal(result.reports, 1);
});

test("F2: a complete response lost before settlement cannot publish a report by itself", options, async () => {
	const result = await runRecoveryCase("F2");
	assert.deepEqual(
		result.runs.map((r) => r.providerRequests),
		[2, 1],
	);
	assert.deepEqual(result.remainingAtRestart, [2]);
	assert.deepEqual(result.statuses, ["toolUse", "unknown", "stop"]);
	assert.equal(result.reports, 1);
});

test("H: four consecutive terminations leave no credit for a fifth request", { timeout: 180_000 }, async () => {
	const result = await runRecoveryCase("H");
	assert.deepEqual(
		result.runs.map((r) => r.providerRequests),
		[1, 1, 1, 1, 0],
	);
	assert.deepEqual(result.remainingAtRestart, [3, 2, 1, 0]);
	assert.equal(result.unknown, 4);
	assert.equal(result.restarts, 4);
	assert.equal(result.reason, "model_budget_exhausted");
	assert.equal(result.reports, 0);
});
