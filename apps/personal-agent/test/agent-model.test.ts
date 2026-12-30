// Exercise Pi's real OpenAI-compatible adapter with an in-memory HTTP boundary.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Agent } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, normalizeContext } from "@earendil-works/pi-ai";
import { candidatePayload, quoteField } from "../src/agent/candidate-payload.ts";
import { lineSchema } from "../src/agent/line-evidence.ts";
import { flashModel, requestDeadline, scriptedModel, settings, siliconFlow } from "../src/agent/model.ts";
import { parseCandidate, requireCandidate } from "../src/agent/verification.ts";

const config = settings("siliconflow", "prepared", {});
const flash = settings("siliconflow", "prepared", { PA_MODEL_ID: flashModel });

test("model and budget allowlists reject invalid input and missing credentials before I/O", () => {
	assert.throws(() => siliconFlow(config, ""), /missing_siliconflow_key/);
	for (const env of [
		{ PA_MODEL_ID: "unknown" },
		{ PA_MAX_ATTEMPTS: "5" },
		{ PA_MAX_TOOLS: "0" },
		{ PA_TIMEOUT_MS: "NaN" },
		{ PA_MAX_OUTPUT: "2049" },
		{ PA_MODEL_ID: flashModel, PA_GLM_POLICY: "invalid" },
		{ PA_MODEL_ID: flashModel, PA_FLASH_SCHEMA: "invalid" },
		{ PA_MODEL_ID: flashModel, PA_PROMPT_VERSION: "upgrade-3", PA_FLASH_SCHEMA: "lines" },
		{ PA_MODEL_ID: flashModel, PA_PROMPT_VERSION: "upgrade-3", PA_FLASH_SCHEMA: "upstream" },
		{ PA_MODEL_ID: flashModel, PA_PROMPT_VERSION: "upgrade-3", PA_FLASH_SCHEMA: "semantic" },
		{ PA_MODEL_ID: flashModel, PA_TIMEOUT_MS: "120001" },
	])
		assert.throws(() => settings("siliconflow", "prepared", env), /invalid_model_settings/);
	assert.throws(() => settings("unknown"), /invalid_model_settings/);
	assert.equal(settings("siliconflow", "discover", { PA_MODEL_ID: "Qwen/Qwen3-8B" }).modelId, "Qwen/Qwen3-8B");
	assert.equal(settings("siliconflow", "prepared", { PA_MODEL_ID: "zai-org/GLM-5.3" }).modelId, "zai-org/GLM-5.3");
	assert.equal(config.modelId, "Qwen/Qwen3-8B");
});

test("the new Flash verifier retains the archived numbered response schema", () => {
	const explicit = settings("siliconflow", "prepared", { PA_MODEL_ID: flashModel, PA_FLASH_SCHEMA: "semantic" });
	assert.deepEqual(flash, explicit);
	for (const schema of ["lines", "upstream"]) {
		const archived = settings("siliconflow", "prepared", { PA_MODEL_ID: flashModel, PA_FLASH_SCHEMA: schema });
		assert.deepEqual(candidatePayload(flash)({}), candidatePayload(archived)({}));
	}
	assert.deepEqual(candidatePayload(flash)({}).response_format.json_schema.schema, lineSchema);
	const old = settings("siliconflow", "prepared", { PA_MODEL_ID: flashModel, PA_PROMPT_VERSION: "upgrade-3" });
	assert(old.modelId === flashModel && old.flashSchema === "grounded");
});

test("archived Flash wire omits the regex, and the local parser still rejects blank evidence", () => {
	const original = requireCandidate({}).response_format.json_schema.schema;
	const main = settings("siliconflow", "prepared", { PA_MODEL_ID: flashModel, PA_FLASH_SCHEMA: "original" });
	const baseline = settings("siliconflow", "prepared", { PA_MODEL_ID: flashModel, PA_GLM_POLICY: "baseline" });
	for (const model of [
		config,
		baseline,
		main,
		settings("siliconflow", "prepared", { PA_MODEL_ID: "zai-org/GLM-5.3" }),
	]) {
		assert.deepEqual(candidatePayload(model)({}).response_format.json_schema.schema, original);
	}
	const changed = structuredClone(original);
	delete quoteField(changed).pattern;
	const grounded = settings("siliconflow", "prepared", { PA_MODEL_ID: flashModel, PA_FLASH_SCHEMA: "grounded" });
	assert.deepEqual(candidatePayload(grounded)({}).response_format.json_schema.schema, changed);
	assert.equal(quoteField(original).pattern, "\\S");
	const value = {
		reviewed: ["r1"],
		changes: [
			{
				releaseId: 1,
				evidenceRef: "r1",
				changeType: "breaking",
				exportName: null,
				importPath: null,
				evidenceSnippet: "  ",
			},
		],
		locations: [],
	};
	assert.equal(parseCandidate(JSON.stringify(value)).kind, "invalid");
});

test("only optimized GLM requests add a thinking budget and retain the structured response schema", async () => {
	assert.equal(flash.modelId, "zai-org/GLM-5.3-Flash");
	const baseline = settings("siliconflow", "prepared", { PA_MODEL_ID: flashModel, PA_GLM_POLICY: "baseline" });
	const glm = settings("siliconflow", "prepared", { PA_MODEL_ID: "zai-org/GLM-5.3" });
	for (const model of [config, baseline, glm, flash]) {
		const optimized: boolean = model === glm || model === flash;
		assert.equal(model.requestTimeoutMs, optimized ? 90000 : 45000);
		let payload: Record<string, unknown> = {};
		const runtime = siliconFlow(model, "synthetic-secret", async (_url, init) => {
			payload = JSON.parse(String(init?.body));
			return Response.json({ error: { message: "rejected" } }, { status: 400 });
		});
		const stream = await runtime.stream(
			runtime.model,
			normalizeContext({ messages: [{ role: "user", content: "test", timestamp: 1 }] }),
			{ onPayload: candidatePayload(model) },
		);
		assert.equal((await stream.result()).stopReason, "error");
		assert.partialDeepStrictEqual(payload, {
			model: model.modelId,
			temperature: 0,
			stream: true,
			max_tokens: 2048,
			enable_thinking: false,
			response_format: {
				type: "json_schema",
				json_schema: { name: model === flash ? "release_lines" : "release_candidate", strict: true },
			},
		});
		assert.equal(payload.thinking_budget, optimized ? 1024 : undefined);
	}
});

test("only one SiliconFlow HTTP attempt even on 429 and 503, bounded body and credential scope", async () => {
	for (const status of [429, 503]) {
		let count = 0;
		let payload: unknown;
		let options: RequestInit | undefined;
		const runtime = siliconFlow(config, "synthetic-secret", async (_url, init) => {
			count++;
			payload = JSON.parse(String(init?.body));
			options = init;
			return Response.json({ error: { message: "rejected" } }, { status });
		});
		const stream = await runtime.stream(
			runtime.model,
			normalizeContext({ messages: [{ role: "user", content: "test", timestamp: 1 }] }),
			{ maxRetries: 5, maxTokens: 9000 },
		);
		assert.equal((await stream.result()).stopReason, "error");
		assert.equal(count, 1);
		assert.partialDeepStrictEqual(payload, {
			model: config.modelId,
			max_tokens: 2048,
			stream: true,
			enable_thinking: false,
			stream_options: { include_usage: true },
		});
		assert.doesNotMatch(JSON.stringify(payload), /synthetic-secret|max_completion_tokens/);
		assert.equal(options?.redirect, "error");
		assert.equal(new Headers(options?.headers).get("authorization"), "Bearer synthetic-secret");
	}
});

test("a fresh Pi Agent consumes the isolated Faux provider", async () => {
	const runtime = scriptedModel([fauxAssistantMessage("ok")]);
	const agent = new Agent({ initialState: { model: runtime.model }, streamFn: runtime.stream });
	await agent.prompt("test");
	assert.equal(agent.state.errorMessage, undefined);
	assert.equal(agent.state.messages.at(-1)?.role, "assistant");
});

test("zero output expires at 45s, shorter overrides and baseline requests keep their own deadlines", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const short = settings("siliconflow", "prepared", { PA_MODEL_ID: flashModel, PA_TIMEOUT_MS: "5000" });
	const baseline = settings("siliconflow", "prepared", {
		PA_MODEL_ID: flashModel,
		PA_GLM_POLICY: "baseline",
		PA_TIMEOUT_MS: "60000",
	});
	for (const [model, ms] of [
		[flash, 45000],
		[short, 5000],
		[baseline, 60000],
	] as const) {
		const expire = t.mock.fn();
		const deadline = requestDeadline(model, expire);
		t.mock.timers.tick(ms - 1);
		deadline.progress(0);
		assert.equal(expire.mock.callCount(), 0);
		t.mock.timers.tick(1);
		assert.equal(expire.mock.callCount(), 1);
		deadline.progress(1);
		t.mock.timers.tick(90000);
		assert.equal(expire.mock.callCount(), 1);
	}
});

test("only increasing output refreshes the idle timer and never extends the 90s hard deadline", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const timers = t.mock.method(globalThis, "setTimeout");
	const expire = t.mock.fn();
	const deadline = requestDeadline(flash, expire);
	const idle = timers.mock.calls.find((c) => c.arguments[1] === 45000)?.result;
	const hard = timers.mock.calls.find((c) => c.arguments[1] === 90000)?.result;
	assert(idle && hard);
	// Node 24's mock refresh does not reschedule. Suppress the idle callback to isolate the hard limit.
	const refresh = t.mock.method(idle, "refresh", () => clearTimeout(idle));
	const extend = t.mock.method(hard, "refresh");
	t.mock.timers.tick(30000);
	deadline.progress(0);
	assert.equal(refresh.mock.callCount(), 0);
	deadline.progress(8);
	t.mock.timers.tick(30000);
	deadline.progress(8);
	deadline.progress(7);
	assert.equal(refresh.mock.callCount(), 1);
	deadline.progress(9);
	assert.equal(refresh.mock.callCount(), 2);
	assert.equal(extend.mock.callCount(), 0);
	t.mock.timers.tick(29999);
	assert.equal(expire.mock.callCount(), 0);
	t.mock.timers.tick(1);
	assert.equal(expire.mock.callCount(), 1);
	deadline.progress(10);
	assert.equal(refresh.mock.callCount(), 2);
});

test("closing an active GLM request clears both timers and ignores late output", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const timers = t.mock.method(globalThis, "setTimeout");
	const clears = t.mock.method(globalThis, "clearTimeout");
	const expire = t.mock.fn();
	const deadline = requestDeadline(flash, expire);
	deadline.close();
	assert.equal(timers.mock.callCount(), 2);
	for (const { result } of timers.mock.calls)
		assert(result && clears.mock.calls.some((c) => c.arguments[0] === result));
	deadline.progress(1);
	t.mock.timers.tick(120000);
	assert.equal(expire.mock.callCount(), 0);
});
