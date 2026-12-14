// Exercise Pi's real OpenAI-compatible adapter with an in-memory HTTP boundary.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Agent } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, normalizeContext } from "@earendil-works/pi-ai";
import { scriptedModel, settings, siliconFlow } from "../src/agent/model.ts";

const config = settings("siliconflow", "prepared", {});

test("model and budget allowlists reject invalid input and missing credentials before I/O", () => {
	assert.throws(() => siliconFlow(config, ""), /missing_siliconflow_key/);
	for (const env of [
		{ PA_MODEL_ID: "unknown" },
		{ PA_MAX_ATTEMPTS: "5" },
		{ PA_MAX_TOOLS: "0" },
		{ PA_TIMEOUT_MS: "NaN" },
		{ PA_MAX_OUTPUT: "2049" },
	])
		assert.throws(() => settings("siliconflow", "prepared", env), /invalid_model_settings/);
	assert.throws(() => settings("unknown"), /invalid_model_settings/);
	assert.equal(settings("siliconflow", "discover", { PA_MODEL_ID: "Qwen/Qwen3-8B" }).modelId, "Qwen/Qwen3-8B");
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
