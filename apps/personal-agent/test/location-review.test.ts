// Exercise fresh Pi turns, scope changes and reserved final slots with no provider.
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { fauxToolCall, getCurrentTools, fauxAssistantMessage as reply } from "@earendil-works/pi-ai";
import { type ReviewInput, requestView, reviewLocations, startReview } from "../src/agent/location-review.ts";
import { scriptedModel, settings } from "../src/agent/model.ts";
import { rank, scanClient } from "../src/analysis/call-index.ts";
import { lookup, validateChoice } from "../src/tools/call-usage.ts";
import type { ToolContext } from "../src/tools/protocol.ts";

function demo(t: TestContext) {
	t.mock.method(globalThis, "fetch", () => assert.fail("network"));
	const ctx: ToolContext = {
		directory: "unused",
		input: {
			projectId: "client",
			packageName: "example-sdk",
			ownerId: "demo",
			targetVersion: "2.0.0",
			projectSnapshotRef: "b".repeat(64),
		},
		authorize: () => true,
	};
	const { projectId, projectSnapshotRef: parent, packageName } = ctx.input;
	const snapshot = "a".repeat(64);
	const scan = scanClient(packageName, {
		files: [{ file: "demo.mjs", source: 'import * as a from "example-sdk/ui"; a.draw();' }],
		snapshot,
		gaps: [],
	});
	const { ranked, top } = rank(scan, []);
	const pool = { ranked, snapshot, parent, projectId, packageName, gaps: scan.gaps };
	const input: ReviewInput = { pool, changes: [], locked: "1.2.3", target: "2.0.0" };
	const state = startReview(ctx, "demo", "seal", settings("faux", "prepared", {}));
	const query = { packageName, exportName: "draw", importPath: "example-sdk/ui" };
	const answer = reply(JSON.stringify({ ids: top }));
	const call = reply([fauxToolCall("find_call_usage", query)], { stopReason: "toolUse" });
	return { ctx, input, pool, state, query, answer, call, top };
}
test("invalid, duplicate, cross-snapshot, path and impact suggestions fail closed", (t) => {
	const { ctx, pool, query, top } = demo(t);
	for (const value of [
		{ ids: top, impact: "high" },
		{ ids: top, line: 5 },
		{ ids: [top[0], top[1], top[1]] },
		{ ids: [...top.slice(0, 2), "f".repeat(24)] },
	])
		assert.throws(() => validateChoice(value, pool));
	for (const value of [
		{ ...query, file: "x" },
		{ ...query, projectId: "other" },
		{ ...query, importPath: "example-sdk/b" },
		{ ...query, importPath: "../x" },
		{ ...query, packageName: "other" },
	])
		assert.throws(() => lookup(value, ctx, pool, [], 2, 4));
	assert.throws(() => lookup(query, ctx, { ...pool, snapshot: "b".repeat(64) }, [], 2, 4));
	assert.throws(() => lookup(query, ctx, { ...pool, parent: "x" }, [], 2, 4));
	assert.throws(() => lookup(query, ctx, pool, [], 2, 0), /budget/);
	ctx.allowTool = (_, name) => name !== "find_symbol_usage";
	assert.throws(() => lookup(query, ctx, pool, [], 2, 1), /denied/);
});
test("Pi reuses a repeated lookup, charges both calls and removes tools on last attempt", async (t) => {
	const { ctx, state, input, answer, call, top } = demo(t);
	const runtime = scriptedModel([
		answer,
		call,
		call,
		({ messages }) => {
			assert.equal(getCurrentTools(messages).length, 0);
			return answer;
		},
	]);
	await reviewLocations(input, state, ctx, runtime, async () => {});
	assert.deepEqual(state.same, top);
	assert.deepEqual(state.final, top);
	assert.deepEqual(
		state.queries.map((q) => [q.ids.length, q.reused]),
		[
			[2, false],
			[2, true],
		],
	);
	await reviewLocations(input, state, ctx, runtime, async () => {});
	assert.equal(state.journal.attempts.length, 4);
});
test("revocation at reservation prevents even the initial send, resumption keeps the debit", async (t) => {
	const { ctx, state, input, answer } = demo(t);
	let allowed = true;
	ctx.authorize = () => allowed;
	let sent = 0;
	await assert.rejects(
		reviewLocations(
			input,
			state,
			ctx,
			scriptedModel([
				() => {
					sent++;
					return answer;
				},
			]),
			async () => {
				allowed = false;
			},
		),
		/denied/,
	);
	assert.equal(sent, 0);
	allowed = true;
	await reviewLocations(input, state, ctx, scriptedModel([answer, answer]), async () => {});
	assert.deepEqual(
		state.journal.attempts.map((a) => a.status),
		["unknown", "stop", "stop"],
	);
});
test("no request can consume the only reserved final opportunity", async (t) => {
	const { ctx, state, input } = demo(t);
	state.config.maxModelAttempts = 1;
	await reviewLocations(input, state, ctx, scriptedModel([]), async () => {});
	assert.equal(state.stop, "model_budget_exhausted");
	assert.equal(state.journal.attempts.length, 0);
});
test("exhausted tool budget excludes lookup from Pi even when model proposes it", async (t) => {
	const { ctx, state, input, answer, call } = demo(t);
	state.config.maxToolCalls = 2;
	await reviewLocations(input, state, ctx, scriptedModel([answer, call]), async () => {});
	assert.equal(state.stop, "tools_disabled");
	assert.equal(state.denied?.[0].reason, "tools_disabled");
	assert.equal(state.queries.length, 0);
});
test("an otherwise valid oversized tool batch keeps the final answer, with no additional lookup", async (t) => {
	const { ctx, state, input, answer, query, top } = demo(t);
	state.config.maxToolCalls = 3;
	const batch = reply(
		[fauxToolCall("find_call_usage", query), fauxToolCall("find_call_usage", { ...query, exportName: "other" })],
		{ stopReason: "toolUse" },
	);
	await reviewLocations(
		input,
		state,
		ctx,
		scriptedModel([
			answer,
			batch,
			({ messages }) => {
				assert.equal(getCurrentTools(messages).length, 0);
				return answer;
			},
		]),
		async () => {},
	);
	assert.equal(state.queries.length, 1);
	assert.equal(state.denied?.length, 1);
	assert.equal(state.denied?.[0].reason, "tool_budget_exhausted");
	assert.equal(state.denied?.[0].slotsBefore, 0);
	assert.equal(state.denied?.[0].ordinal, 2);
	assert.deepEqual(state.final, top);
});
test("preparation failures are classified individually, without leaking names, secrets or host paths", async (t) => {
	const { ctx, state, input, query, answer, top } = demo(t);
	const batch = reply(
		[
			fauxToolCall("sensitiveUnknown", query),
			fauxToolCall("find_call_usage", { ...query, file: "sensitiveHost" }),
			fauxToolCall("find_call_usage", { ...query, exportName: 5 }),
			fauxToolCall("find_call_usage", { ...query, packageName: "sensitive-other" }),
			fauxToolCall("find_call_usage", { ...query, importPath: "example-sdk/sensitive" }),
			fauxToolCall("find_call_usage", { ...query, apiKey: "sensitiveKey" }),
		],
		{ stopReason: "toolUse" },
	);
	const checkpoints: number[] = [];
	await reviewLocations(
		input,
		state,
		ctx,
		scriptedModel([
			answer,
			batch,
			({ messages }) => {
				assert.equal(getCurrentTools(messages).length, 0);
				assert.doesNotMatch(JSON.stringify(messages), /sensitive/);
				return answer;
			},
		]),
		async () => {
			checkpoints.push(state.denied?.length ?? 0);
		},
	);
	assert.deepEqual(
		state.denied?.map((d) => d.reason),
		["unknown_tool", "host_override", "invalid_parameters", "package_mismatch", "unknown_entry", "host_override"],
	);
	assert.deepEqual(
		state.denied?.map((d) => d.ordinal),
		[1, 2, 3, 4, 5, 6],
	);
	assert.deepEqual(
		state.turns?.map((r) => r.proposed),
		[0, 6, 0],
	);
	assert.equal(state.queries.length, 0);
	assert.doesNotMatch(JSON.stringify(state), /sensitive/);
	assert(checkpoints.includes(6));
	assert.deepEqual(state.final, top);
});
test("a short remaining task deadline removes optional tools before the final request", async (t) => {
	const { ctx, state, input, answer } = demo(t);
	state.deadline = Date.now() + state.config.requestTimeoutMs + 1000;
	await reviewLocations(
		input,
		state,
		ctx,
		scriptedModel([
			answer,
			({ messages }) => {
				assert.equal(getCurrentTools(messages).length, 0);
				return answer;
			},
		]),
		async () => {},
	);
	assert(state.final);
});
test("a rejected call followed by a permitted call retains only authorized results and closes the tool phase", async (t) => {
	const { ctx, state, input, answer, query } = demo(t);
	const batch = reply(
		[fauxToolCall("find_call_usage", { ...query, exportName: "bad!" }), fauxToolCall("find_call_usage", query)],
		{ stopReason: "toolUse" },
	);
	await reviewLocations(input, state, ctx, scriptedModel([answer, batch, answer]), async () => {});
	assert.deepEqual(
		state.turns?.map((r) => r.canQuery),
		[false, true, false],
	);
	assert.equal(state.denied?.[0].reason, "invalid_parameters");
	assert.equal(state.queries.length, 1);
	assert(state.final);
});
test("a large lookup result cannot displace candidates or consume the last turn", async (t) => {
	const { ctx, state, input, answer, call, top } = demo(t);
	const promptBytes = Buffer.byteLength(requestView(input, { ...state, same: top }).prompt);
	input.pool.gaps.push("x".repeat(24000 - promptBytes - 10));
	await reviewLocations(
		input,
		state,
		ctx,
		scriptedModel([
			answer,
			call,
			({ messages }) => {
				assert.equal(getCurrentTools(messages).length, 0);
				return answer;
			},
		]),
		async () => {},
	);
	assert.equal(state.queries.length, 1);
	assert.deepEqual(state.final, top);
	const view = requestView(input, state);
	assert.match(view.prompt, /补查明细过长/);
	assert(Buffer.byteLength(view.prompt) <= 24000);
	for (const item of input.pool.ranked) assert(view.prompt.includes(item.id));
});
