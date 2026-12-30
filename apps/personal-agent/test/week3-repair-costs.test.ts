// Verify the cost boundary when matched reranks share the initial send and a failed query has no follow-up.
import assert from "node:assert/strict";
import { test } from "node:test";
import { reserveMicroCny } from "../scripts/npm-p0/week3-live/transport.ts";
import { costs } from "../scripts/npm-p0/week3-repair/costs.ts";
import type { Entry, Slot } from "../scripts/npm-p0/week3-repair/ledger.ts";

function entry(slot: Slot): Entry {
	return {
		slot,
		request: "a".repeat(64),
		receipt: {
			text: "{}",
			httpStatus: 200,
			status: "stop",
			ms: 20,
			bytes: 110,
			bodyHash: "b".repeat(64),
			usage: { input: 100, cachedInput: 0, output: 100, total: 200, reasoning: 50 },
			microCny: 360,
		},
	};
}
test("control is counted once and independent even if the tool is denied before the paid follow-up", () => {
	const rows = costs([
		{ caseId: "denied", tools: 3, entries: [entry("first"), entry("control")], control: "independent" },
		{
			caseId: "paired",
			tools: 4,
			entries: [entry("first"), entry("lookup"), entry("control"), entry("explain")],
			control: "independent",
		},
		{ caseId: "empty", tools: 2, entries: [entry("first"), entry("control"), entry("explain")], control: "shared" },
	]);
	assert.deepEqual(
		rows.rows.map((r) => r.main.requests),
		[1, 3, 3],
	);
	assert.equal(rows.main.estimatedMicroCny, 2520);
	assert.equal(rows.extraControl.estimatedMicroCny, 720);
	assert.equal(rows.all.estimatedMicroCny, 3240);
	assert.equal(rows.all.requests, 9);
	assert.equal(rows.all.ms, 180);
	assert.equal(rows.all.reasoning, 450);
});
test("unknown usage holds the maximum and forged prices, duplicate slots and overlapping branches fail", () => {
	const lost = entry("lookup");
	lost.receipt = {
		...lost.receipt,
		status: "timeout",
		text: null,
		httpStatus: null,
		usage: null,
		microCny: reserveMicroCny,
	};
	const account = { caseId: "lost", tools: 3, entries: [entry("first"), lost], control: "independent" as const };
	const report = costs([account]);
	assert.equal(report.all.heldMicroCny, reserveMicroCny);
	assert.equal(report.all.estimatedMicroCny, 360);
	assert.throws(() => costs([{ ...account, control: "shared" }]), /shared_lookup/);
	assert.throws(() => costs([account, account]), /duplicate_case/);
	assert.throws(() => costs([{ ...account, entries: [lost, lost] }]), /duplicate_charge/);
	account.entries[0].receipt.microCny = 0;
	assert.throws(() => costs([account]), /receipt_price/);
});
