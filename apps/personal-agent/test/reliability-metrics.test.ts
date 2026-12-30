// Validate the pairing and failure denominators against disposable real interruptions, not generated counters.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cases, distribution, readMetrics, score } from "../scripts/reliability/metrics.ts";
import { collect } from "../scripts/reliability/supplement.ts";

test("each checkpoint balances order, incomplete observations cannot shrink either denominator", () => {
	const pairs = cases.filter((s) => s.kind === "R1");
	for (const point of new Set(pairs.map((s) => s.point)))
		assert.deepEqual(
			pairs.filter((s) => s.point === point).map((s) => s.order),
			["AB", "BA", "BA", "AB"],
		);
	const failed = { id: cases[0].id, attempts: [], failure: "missed fault" };
	const result = score([failed]);
	assert.deepEqual(result.summary.R1, { planned: 24, passed: 0 });
	assert.deepEqual(result.summary.R2, { planned: 9, passed: 0 });
	assert.equal(result.failures.length, 33);
	assert.equal(result.failures[0].reason, "missed fault");
	assert.equal(result.failures[1].reason, "not_run");
	assert.throws(() => score([failed, failed]), /duplicate/);
	assert.throws(() => score([{ ...failed, id: "replacement" }]), /unplanned/);
});

test("nearest rank P95 excludes undersized groups and preserves the median", () => {
	assert.deepEqual(distribution([]), { n: 0, median: null, p95: null });
	assert.deepEqual(distribution([7, 4, 2, 8]), { n: 4, median: 5.5, p95: null });
	assert.deepEqual(distribution(Array.from({ length: 24 }, (_, i) => 24 - i)), { n: 24, median: 12.5, p95: 23 });
});

test("the published archive can be scored from its raw observations, including all predeclared IDs", () => {
	const result = readMetrics("experiments/week-9-10/recovery/supplement");
	assert.deepEqual(result.failures, []);
	assert.deepEqual(result.summary.R1, { planned: 24, passed: 24 });
	assert.deepEqual(result.summary.R2, { planned: 9, passed: 9 });
	assert.equal(result.summary.A.repeated, 4 * (1 + 2 + 2 + 3 + 2 + 3));
	assert.equal(result.summary.B.repeated, 0);
	assert.equal(result.summary.A.necessary, result.summary.B.necessary);
	assert.equal(result.summary.A.receipts, result.summary.B.receipts);
});

test("real AB and BA trials score by role and reject bad roles, missing clocks, duplicate reads or notifications", async () => {
	const ab = await collect(cases[0]);
	const ba = await collect(cases[17]);
	const result = score([ba, ab]);
	assert.deepEqual(
		result.failures.filter((f) => f.reason !== "not_run"),
		[],
	);
	assert.deepEqual(
		result.pairs.map((p) => [p.order, p.A.repeated, p.B.repeated, p.B.necessary]),
		[
			["AB", 1, 0, 2],
			["BA", 2, 0, 1],
		],
	);
	const missing = structuredClone(ab);
	delete missing.attempts[1].sample?.readable;
	const wrong = structuredClone(ba);
	wrong.attempts[1].role = "A";
	const duplicated = structuredClone(ab);
	duplicated.attempts[2].sample?.tools.push("read_dependency");
	const changed = structuredClone(ba);
	const usage = changed.attempts[1].sample?.evidence?.find((e) => e.kind === "find_usage");
	assert(usage);
	usage.value.queries[0].query.importPath = "example-sdk";
	const extra = structuredClone(ba);
	const inbox = extra.attempts[1].sample?.after?.inbox;
	assert(inbox);
	inbox.push(inbox[0]);
	for (const row of [missing, wrong, duplicated, extra, changed]) assert.equal(score([row]).summary.R1.passed, 0);
});

test("a settled second response can still require a new request to finish the phase", async () => {
	const spec = cases.find((s) => s.point === "settled");
	assert(spec);
	const row = await collect(spec);
	const result = score([row]);
	assert.deepEqual(
		result.failures.filter((f) => f.reason !== "not_run"),
		[],
	);
	assert.deepEqual(result.windows[0].receipts, [2, 1]);
	assert.equal(result.windows[0].retry, "interrupted_phase");
	assert.equal(result.windows[0].unknown, 0);
	const retry = row.attempts[1].sample?.retries?.[2];
	assert(retry);
	retry.retryReason = "interrupted_request";
	assert.equal(score([row]).summary.R2.passed, 0);
});
