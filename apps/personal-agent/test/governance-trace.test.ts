import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { createSqliteTelemetry } from "@earendil-works/chord/telemetry-sqlite";
import { fauxAssistantMessage as answer, fauxToolCall as call, getCurrentTools } from "@earendil-works/pi-ai";
import { runTraceCase, scenarios } from "../scripts/governance-traces.ts";
import { scriptedModel, settings, siliconFlow } from "../src/agent/model.ts";
import { demoRequest, freezeInput } from "../src/analysis/snapshots.ts";
import { withAgent } from "../src/runtime/startup.ts";
import { toolContext } from "./tool-context.ts";

for (const scenario of scenarios)
	test(`query and export a redacted trace after reopen • ${scenario}`, { timeout: 30000 }, async () => {
		const { trace } = await runTraceCase(scenario);
		if (scenario === "normal") assert.partialDeepStrictEqual(trace.verification, { checked: true, verified: true });
		if (scenario === "bad_evidence")
			assert.partialDeepStrictEqual(trace.verification, { checked: true, verified: false });
		if (scenario === "invalid")
			assert.partialDeepStrictEqual(trace.verification, { checked: false, verified: false });
	});

test("unexpected span attributes, errors and event names cannot escape through the trace reader", async (t) => {
	const { directory } = toolContext(t);
	const input = { ...freezeInput(directory, demoRequest("redaction")), agent: settings("faux", "prepared", {}) };
	const trace = await withAgent(
		directory,
		async (host) => {
			const { taskId } = await host.submitAnalysis(input);
			host.harness.resume();
			await host.harness.waitForTask(taskId, context);
			return host.traceTask("demo", taskId);
		},
		{ tools: { resolveModel: () => scriptedModel([answer('{"reviewed":["r1"],"changes":[],"locations":[]}')]) } },
	);
	assert(trace);
	const secret = "sk-FAKE-TRACE-WIRE";
	// Simulate data written by another recorder, using only the public Chord telemetry API.
	const db = await openNodeSqliteDatabase(join(directory, "trace.sqlite"));
	try {
		const store = await createSqliteTelemetry(db);
		try {
			const startedMs = Date.now();
			store.ingest({
				metrics: [],
				spans: [
					{
						id: randomUUID(),
						traceId: trace.traceId,
						name: "personal.analysis.phase",
						startedMs,
						endedMs: startedMs + 1,
						attributes: {
							executionId: trace.runs[0].id,
							phase: "agent_analysis",
							outcome: "failed",
							next: secret,
							evidenceCount: 0,
							authorization: secret,
						},
						status: { status: "error", error: { name: "Error", message: secret } },
						links: [],
						events: [
							{ name: secret, timeMs: 0, attributes: {} },
							{ name: "failed", timeMs: 1, attributes: { prompt: secret } },
						],
					},
				],
			});
		} finally {
			await store.close();
		}
	} finally {
		await db.close();
	}
	const result = await withAgent(directory, (host) => host.traceAnalysis("demo", input.analysisId));
	assert(result);
	assert.equal(result.phases.length, trace.phases.length + 1);
	assert.equal(result.status, "completed");
	assert.equal(result.reportId, trace.reportId);
	assert.deepEqual(result.budget, trace.budget);
	assert(!JSON.stringify(result).includes(secret));
});

test("task creation, narrower tool grant after reopen, and cross-owner trace lookup", async (t) => {
	const { directory } = toolContext(t);
	const input = { ...freezeInput(directory, demoRequest("scope")), agent: settings("faux", "prepared", {}) };
	await withAgent(
		directory,
		async (host) => {
			await assert.rejects(host.submitAnalysis(input), { code: "scope_denied" });
			assert.equal(await host.lookupAnalysis("demo", "scope"), undefined);
		},
		{ tools: { allowRepository: () => false } },
	);
	const { taskId } = await withAgent(directory, (host) => host.submitAnalysis(input), {
		tools: { allowedTools: ["read_dependency", "fetch_release_range"] },
	});
	let advertised: string[] = [];
	await withAgent(
		directory,
		async (host) => {
			host.harness.resume();
			await host.harness.waitForTask(taskId, context);
			const trace = await host.traceAnalysis("demo", "scope");
			assert(trace);
			assert.equal(trace.tools.at(-1)?.status, "scope_denied");
			assert.equal(trace.budget.rejected, 1);
			assert.equal(await host.traceTask("another", taskId), undefined);
			assert.deepEqual(advertised, ["read_dependency", "fetch_release_range"]);
		},
		{
			tools: {
				resolveModel: () =>
					scriptedModel([
						({ messages }) => {
							advertised = getCurrentTools(messages).map((t) => t.name);
							return answer(call("find_symbol_usage", { packageName: "example-sdk", exportName: "parse" }), {
								stopReason: "toolUse",
							});
						},
						answer('{"reviewed":["r1"],"changes":[],"locations":[]}'),
					]),
			},
		},
	);
});

test("a graceful close cancels the transport but leaves work resumable, distinct from user abort", async (t) => {
	const { directory } = toolContext(t);
	const input = { ...freezeInput(directory, demoRequest("shutdown")), agent: settings("faux", "prepared", {}) };
	const started = Promise.withResolvers<void>();
	let closed = false;
	const { taskId } = await withAgent(
		directory,
		async (host) => {
			const receipt = await host.submitAnalysis(input);
			host.harness.resume();
			await started.promise;
			return receipt;
		},
		{
			tools: {
				resolveModel: () =>
					scriptedModel([
						async (_, opts) => {
							started.resolve();
							await new Promise<void>((resolve) =>
								opts?.signal?.addEventListener("abort", () => resolve(), { once: true }),
							);
							closed = true;
							return answer("lost");
						},
					]),
			},
		},
	);
	assert(closed);
	await withAgent(
		directory,
		async (host) => {
			const pending = await host.traceTask("demo", taskId);
			assert.equal(pending?.status, "pending");
			assert.equal(pending.phases.at(-1)?.outcome, "shutdown");
			host.harness.resume();
			await host.harness.waitForTask(taskId, context);
			const result = await host.traceTask("demo", taskId);
			assert.equal(result?.status, "completed");
			assert.equal(result.budget.attempts, 2);
			assert.equal(result.budget.unknown, 1);
		},
		{ tools: { resolveModel: () => scriptedModel([answer('{"reviewed":["r1"],"changes":[],"locations":[]}')]) } },
	);
});

test("Pi's actual OpenAI-compatible stream records only raw usage from a local SSE reply, even with broken listeners", async (t) => {
	const { directory } = toolContext(t);
	const fake = "sk-FAKE-CREDENTIAL-OBSERVATION";
	const input = { ...freezeInput(directory, demoRequest(fake)), agent: settings("siliconflow", "prepared", {}) };
	const warnings = t.mock.method(console, "error", () => {});
	let sent = 0;
	await withAgent(
		directory,
		async (host) => {
			const { taskId } = await host.submitAnalysis(input);
			host.harness.resume();
			await host.harness.waitForTask(taskId, context);
			const result = await host.traceTask("demo", taskId);
			assert.equal(result?.status, "completed");
			assert.equal(sent, 1);
			assert.deepEqual(result.budget.tokens, { known: 1, missing: 0, input: 20, output: 10, total: 30 });
			assert.equal(result.attempts[0].usage?.cachedInput, 3);
			assert(warnings.mock.callCount() > 0);
			assert(!JSON.stringify([result, warnings.mock.calls.map((c) => c.arguments)]).includes(fake));
		},
		{
			onTrace() {
				throw new Error(fake);
			},
			tools: {
				observeCandidate() {
					throw new Error(fake);
				},
				resolveModel: (config) =>
					siliconFlow(config, fake, async () => {
						sent++;
						const frame = {
							choices: [
								{
									index: 0,
									delta: { role: "assistant", content: '{"reviewed":["r1"],"changes":[],"locations":[]}' },
									finish_reason: "stop",
								},
							],
							usage: {
								prompt_tokens: 20,
								completion_tokens: 10,
								total_tokens: 30,
								prompt_tokens_details: { cached_tokens: 3 },
							},
						};
						return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, {
							headers: { "Content-Type": "text/event-stream" },
						});
					}),
			},
		},
	);
});
