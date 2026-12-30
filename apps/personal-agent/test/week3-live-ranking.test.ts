// Exercise the exact frozen candidate boundary without an API key, model or real tool server.
import assert from "node:assert/strict";
import { test } from "node:test";
import { direct, projectLog, receipts } from "../scripts/npm-p0/week3/diagnostics.ts";
import { staticBatch } from "../scripts/npm-p0/week3/static.ts";
import { account, type Entry } from "../scripts/npm-p0/week3-live/ledger.ts";
import { proposalResult } from "../scripts/npm-p0/week3-live/proposal.ts";
import { type Choice, judge, rankingRequest, readChoice, supplement } from "../scripts/npm-p0/week3-live/ranking.ts";

const [js, go, checkout, , node, stale] = staticBatch("verify");
const sample: Choice = {
	ids: [1, 2, 4],
	find_call_usage: [2],
	decision: "risk",
	cause: "package_entry",
	file: "",
	line: 0,
	signature: "",
	explanation: "synthetic",
};
const p = proposalResult(js, null);
const logs = receipts(js.task).map((r) => projectLog(js.task, r));
test("the paired prompt adds only scoped results, then only the original check and log", () => {
	const step = supplement(js, sample);
	assert.equal(step[0].ids.length, 4);
	assert.equal(step[0].query.exportName, "sync");
	const original = rankingRequest(js, p, []);
	const looked = rankingRequest(js, p, step);
	const executed = rankingRequest(js, p, step, logs);
	assert.equal(original.system, executed.system);
	assert.deepEqual(original.schema, looked.schema);
	assert.deepEqual(
		{ ...JSON.parse(original.prompt), lookups: JSON.parse(looked.prompt).lookups },
		JSON.parse(looked.prompt),
	);
	assert.deepEqual({ ...JSON.parse(looked.prompt), check: "load", logs }, JSON.parse(executed.prompt));
	assert.doesNotMatch(original.prompt, /logs|signature|label|verdict|patch|expectedOutcome|WACZ/);
	assert.equal(JSON.parse(looked.prompt).candidates.length, js.rows[1].sites.length);
});
test("short references bind distinct lines, including configuration and empty input", () => {
	const parse = (ids: number[]) => readChoice(js, JSON.stringify({ ...sample, ids }));
	assert.throws(() => parse([1, 2, 3]), /invalid_candidate/);
	assert.throws(() => parse([1, 2, 99]), /invalid_candidate/);
	assert.throws(() => parse([1, 1, 4]), /invalid_candidate/);
	assert.throws(() => supplement(checkout, sample));
	assert.throws(() => supplement(go, { ...sample, find_call_usage: [1] }));
	assert.equal(readChoice(checkout, JSON.stringify({ ...sample, ids: [1] })).ids.length, 1);
	assert.equal(readChoice(stale, JSON.stringify({ ...sample, ids: [] })).ids.length, 0);
	assert.equal(judge(js, p, sample).decision, "risk");
	assert.equal(judge(node, proposalResult(node, null), { ...sample, ids: [1, 2] }).decision, "unknown");
});
test("replaying a signature rejects wrong locations, wrong checks and overconfident pass claims", () => {
	const fault: Choice = {
		...sample,
		decision: "regression",
		cause: "load",
		file: "index.js",
		line: 9,
		signature: direct(logs, js.task.plan.sources).signatures[0],
		find_call_usage: [],
	};
	assert.equal(judge(js, p, fault, logs).decision, "regression");
	assert.equal(judge(js, p, { ...fault, line: 222 }, logs).decision, "unknown");
	assert.equal(judge(js, p, { ...fault, cause: "typecheck" }, logs).decision, "unknown");
	assert.equal(judge(js, p, { ...sample, decision: "passed", cause: "load" }, logs).decision, "unknown");
	const compiled = receipts(node.task).map((r) => projectLog(node.task, r));
	const pass: Choice = { ...sample, ids: [1, 2], decision: "passed", cause: "typecheck" };
	assert.equal(judge(node, proposalResult(node, null), pass, compiled).reason, "public_check_only");
	assert.equal(judge(stale, proposalResult(stale, null), { ...pass, ids: [] }, compiled).decision, "unknown");
});
test("one account spans proposal, first, follow and explain with a shared timer", () => {
	const entry: Entry = {
		phase: "first",
		request: "test",
		receipt: {
			bodyHash: "a".repeat(64),
			bytes: 100,
			ms: 75000,
			httpStatus: 200,
			status: "stop",
			usage: { input: 1, output: 2048, total: 2049 },
			microCny: 5736,
			text: "{}",
		},
	};
	const full = [entry, entry, entry, entry];
	assert.equal(account(full, 8).ms, 300000);
	assert.throws(() => account(full, 9), /task_budget/);
	assert.throws(() => account([...full, entry], 8), /task_budget/);
	assert.throws(() => account([{ ...entry, receipt: { ...entry.receipt, ms: 300001 } }], 2), /task_budget/);
});
