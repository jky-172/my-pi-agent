// Replay real public diagnostics and historical answer shapes offline, without credentials or a provider.
import assert from "node:assert/strict";
import { test } from "node:test";
import { projectLog, receipts } from "../scripts/npm-p0/week3/diagnostics.ts";
import { staticBatch } from "../scripts/npm-p0/week3/static.ts";
import { proposalResult } from "../scripts/npm-p0/week3-live/proposal.ts";
import { judge, rankingRequest, supplement } from "../scripts/npm-p0/week3-live/ranking.ts";
import { send } from "../scripts/npm-p0/week3-live/transport.ts";
import { parseRank, type RepairChoice, rankRequest, verifyRank } from "../scripts/npm-p0/week3-repair/ranking.ts";

const [js, go, checkout, python, node, stale] = staticBatch("verify");
const first: RepairChoice = {
	ids: [1, 2, 4],
	find_call_usage: [2],
	decision: "risk",
	cause: "package_entry",
	check: "none",
	file: "",
	line: 0,
	signature: "",
	explanation: "入口风险尚未经过运行检查。",
};
const p = proposalResult(js, null);
const logs = receipts(js.task).map((r) => projectLog(js.task, r));

test("Pi preserves the strict response schema for all six clients at the injected offline HTTP boundary", async () => {
	for (const item of [js, go, checkout, python, node, stale]) {
		const proposal = proposalResult(item, null);
		const publicLogs = receipts(item.task).map((r) => projectLog(item.task, r));
		const queries = item === python ? supplement(python, { ...first, find_call_usage: [2, 13, 8] }) : [];
		for (const request of [
			rankRequest(item, proposal, "first", []),
			rankRequest(item, proposal, "rerank", queries),
			rankRequest(item, proposal, "explain", queries, publicLogs),
		]) {
			let format: unknown;
			const r = await send(request, 5000, () => {}, {
				key: "synthetic-secret",
				request: async (_url, init) => {
					assert(typeof init?.body === "string");
					format = JSON.parse(init.body).response_format;
					return new Response("", { status: 400 });
				},
			});
			assert.equal(r.httpStatus, 400);
			assert.deepEqual(format, request.schema);
			assert(r.bytes > 0 && r.bytes <= 32768);
		}
	}
});

test("reranks differ only by lookups and execution adds only the public check and logs", () => {
	const lookups = supplement(js, first);
	const original = rankRequest(js, p, "first", []);
	const control = rankRequest(js, p, "rerank", []);
	const withTools = rankRequest(js, p, "rerank", lookups);
	const executed = rankRequest(js, p, "explain", lookups, logs);
	assert.equal(original.prompt, rankingRequest(js, p, []).prompt);
	assert.equal(control.prompt, original.prompt);
	assert.equal(control.system, withTools.system);
	assert.equal(withTools.system, executed.system);
	assert.deepEqual(control.schema, withTools.schema);
	assert.deepEqual(withTools.schema, executed.schema);
	assert.deepEqual(
		{ ...JSON.parse(control.prompt), lookups: [{ query: lookups[0].query, ids: [2, 3, 5, 6] }] },
		JSON.parse(withTools.prompt),
	);
	assert.deepEqual({ ...JSON.parse(withTools.prompt), logs, check: "load" }, JSON.parse(executed.prompt));
	assert.doesNotMatch(control.prompt, /logs|signature|label|verdict|patch|explanation|expectedOutcome/);
	assert.throws(() => rankRequest(js, p, "first", lookups), /stage_mismatch/);
	assert.throws(() => rankRequest(js, p, "rerank", [], logs), /stage_mismatch/);
	assert.throws(() => rankRequest(js, p, "explain", []), /stage_mismatch/);
	assert.throws(() => rankRequest(js, p, "explain", [], logs.slice(1)), /wrong_log/);
	assert.throws(() => rankRequest(js, p, "rerank", [{ ...lookups[0], ids: [] }]), /lookup_ids/);
});

test("schema and parser enforce the exact number of distinct representative line IDs", () => {
	const wire = JSON.parse(JSON.stringify(rankRequest(js, p, "first", []).schema)).json_schema.schema.properties;
	assert.deepEqual(wire.ids, {
		type: "array",
		items: { type: "integer", enum: [1, 2, 4, 5] },
		minItems: 3,
		maxItems: 3,
		uniqueItems: true,
	});
	assert.deepEqual(wire.find_call_usage.items.enum, [2, 5]);
	const parse = (ids: number[]) => parseRank(js, "first", JSON.stringify({ ...first, ids }));
	for (const ids of [
		[1, 2],
		[1, 2, 3],
		[1, 3, 4],
		[1, 1, 4],
		[1, 2, 0],
		[1, 2, 7],
		[1, 2, 4, 5],
	])
		assert.throws(() => parse(ids));
	assert.deepEqual(parse([1, 2, 4]), first);
	assert.equal(verifyRank(js, p, first).decision, "risk");
	assert.equal(verifyRank(js, p, { ...first, check: "load" }).decision, "unknown");
	assert.throws(() => parseRank(js, "first", JSON.stringify({ ...first, unsupported: true })));
});

test("tool selection uses independent full-pool call numbers, only on the first turn", () => {
	const parse = (find_call_usage: number[]) => parseRank(go, "first", JSON.stringify({ ...first, find_call_usage }));
	// The second call on installer.ts:484 is selectable for lookup, not as its line representative.
	assert.deepEqual(parse([12, 2, 8]).find_call_usage, [12, 2, 8]);
	assert.throws(() => parseRank(go, "first", JSON.stringify({ ...first, ids: [1, 2, 12] })));
	for (const ids of [[], [1], [3], [12, 12], [0], [16], [2, 4, 6, 8]]) assert.throws(() => parse(ids));
	assert.throws(
		() => parseRank(python, "first", JSON.stringify({ ...first, find_call_usage: [2, 5] })),
		/duplicate_symbol/,
	);
	for (const stage of ["rerank", "explain"] as const) assert.throws(() => parseRank(js, stage, JSON.stringify(first)));
	for (const [item, ids] of [
		[checkout, [1]],
		[stale, []],
	] as const) {
		const value = { ...first, ids, find_call_usage: [], decision: "unknown", cause: "insufficient" };
		assert.deepEqual(parseRank(item, "first", JSON.stringify(value)), value);
		assert.throws(() => parseRank(item, "first", JSON.stringify({ ...value, find_call_usage: [1] })));
		assert.throws(() => parseRank(item, "first", JSON.stringify({ ...value, ids: [1, 2] })));
	}
	assert.deepEqual(parseRank(node, "first", JSON.stringify({ ...first, ids: [1, 2] })).ids, [1, 2]);
});

test("JS package entry regression needs both the exact repeated diagnostic and an explicit matching check", () => {
	const fault = parseRank(
		js,
		"explain",
		JSON.stringify({
			...first,
			find_call_usage: [],
			decision: "regression",
			check: "load",
			file: "index.js",
			line: 9,
			signature: "SyntaxError: The requested module 'glob' does not provide an export named 'default'",
			explanation: "两次目标锁均因缺少默认导出无法加载。",
		}),
	);
	assert.equal(judge(js, p, fault, logs).decision, "unknown");
	const result = verifyRank(js, p, fault, logs);
	assert.equal(result.decision, "regression");
	assert.equal(result.claims.length, 1);
	assert.equal(fault.cause, "package_entry");
	for (const change of [
		{ check: "none" },
		{ check: "typecheck" },
		{ signature: "SyntaxError" },
		{ file: "index.test.js" },
		{ line: 222 },
		{ cause: "release" },
		{ cause: "install" },
		{ ids: [2, 4, 5] },
	] as const) {
		const bad = parseRank(js, "explain", JSON.stringify({ ...fault, ...change }));
		const rejected = verifyRank(js, p, bad, logs);
		assert.equal(rejected.decision, "unknown");
		assert.deepEqual(rejected.claims, []);
		assert.equal(rejected.sites.length, 3);
	}
	assert.throws(() => parseRank(js, "explain", JSON.stringify({ ...fault, check: undefined })));
	assert.throws(() => parseRank(js, "explain", JSON.stringify({ ...fault, cause: "load" })));
});

test("setup-python unassigned cause allows a public typecheck pass, never a fabricated check or diagnosis", () => {
	const proposal = proposalResult(python, null);
	const compiled = receipts(python.task).map((r) => projectLog(python.task, r));
	const pass = parseRank(
		python,
		"explain",
		JSON.stringify({
			...first,
			ids: [2, 13, 53],
			find_call_usage: [],
			decision: "passed",
			cause: "insufficient",
			check: "typecheck",
			explanation: "两次基线和目标检查均通过，仅限本次类型检查。",
		}),
	);
	assert.equal(judge(python, proposal, pass, compiled).decision, "unknown");
	assert.equal(verifyRank(python, proposal, pass, compiled).reason, "public_check_only");
	assert.equal(verifyRank(python, proposal, { ...pass, check: "load" }, compiled).decision, "unknown");
	assert.equal(verifyRank(python, proposal, { ...pass, cause: "package_entry" }, compiled).decision, "unknown");
	assert.equal(verifyRank(python, proposal, { ...pass, signature: "fabricated" }, compiled).decision, "unknown");
	assert.equal(verifyRank(python, proposal, pass, compiled.slice(0, 2)).reason, "unsupported_log");
	assert.equal(verifyRank(python, proposal, pass, logs).reason, "unsupported_log");
	const install = receipts(checkout.task).map((r) => projectLog(checkout.task, r));
	const abstain: RepairChoice = { ...pass, ids: [1], decision: "unknown", cause: "install" };
	assert.equal(verifyRank(checkout, proposalResult(checkout, null), abstain, install).reason, "abstain");
	assert.equal(verifyRank(python, proposal, { ...abstain, ids: pass.ids }, compiled).reason, "unsupported_cause");
});
