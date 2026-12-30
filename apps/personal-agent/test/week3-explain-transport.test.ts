// Run real Pi serialization and stream handling entirely against injected responses.
import assert from "node:assert/strict";
import { test } from "node:test";
import { glm } from "../scripts/evaluation/budget.ts";
import { hash } from "../scripts/npm-p0/projects.ts";
import { config, reserve, send, type Variant, verifyReceipt } from "../scripts/npm-p0/week3-explain/transport.ts";
import { flashModel } from "../src/agent/model.ts";

const key = "synthetic-key";
const input = {
	system: "Only JSON",
	prompt: '保留模型原文 {"model":"zai-org/GLM-5.3"}',
	schema: {
		type: "json_schema",
		json_schema: {
			name: "choices",
			strict: true,
			schema: { type: "object", properties: {}, required: [], additionalProperties: false },
		},
	},
};
const variants = ["flash", "glm"] as const;
const wire = {
	prompt_tokens: 100,
	completion_tokens: 2200,
	total_tokens: 2300,
	prompt_tokens_details: { cached_tokens: 50 },
	completion_tokens_details: { reasoning_tokens: 2000 },
};
function stream(model: string, content = "{}") {
	const chunks = [
		{ delta: { role: "assistant", reasoning_content: "hidden-trace" }, finish_reason: null },
		{ delta: { content }, finish_reason: null },
		{ delta: {}, finish_reason: "stop" },
	].map((part, i) => ({ model, choices: [{ index: 0, ...part }], ...(i === 2 && { usage: wire }) }));
	return `${chunks.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("")}data: [DONE]\n\n`;
}
function mock(data: string) {
	return new Response(data, { headers: { "content-type": "text/event-stream" } });
}

test("same raw request after removing only model, independent tariff settlement and no retries", async () => {
	assert.deepEqual({ ...config("flash"), modelId: glm }, config("glm"));
	assert.equal(config("flash").promptVersion, "upgrade-4");
	assert.equal(config("glm").requestTimeoutMs, 90000);
	assert.equal(reserve("glm"), 1499136);
	assert.equal(reserve("flash"), 149914);
	async function run(variant: Variant, prompt: string) {
		const id = variant === "flash" ? flashModel : glm;
		let payload = "",
			bodyHash = "",
			bytes = 0,
			sends = 0;
		const r = await send(
			variant,
			{ ...input, prompt },
			5000,
			(h, b) => {
				bodyHash = h;
				bytes = b;
			},
			{
				key,
				request: async (url, init) => {
					sends++;
					assert.equal(String(url), "https://api.siliconflow.cn/v1/chat/completions");
					assert.equal(init?.redirect, "error");
					assert(typeof init?.body === "string");
					payload = init.body;
					assert.equal(hash(payload), bodyHash);
					assert.equal(Buffer.byteLength(payload), bytes);
					return mock(stream(id));
				},
			},
		);
		assert.equal(sends, 1);
		assert.equal(r.status, "stop");
		assert.equal(r.text, "{}");
		assert.equal(r.bodyHash, bodyHash);
		assert.equal(r.bytes, bytes);
		const { model, ...body } = JSON.parse(payload);
		assert.equal(model, id);
		assert.equal(r.strippedHash, hash(JSON.stringify(body)));
		assert.equal(body.promptVersion, undefined);
		assert.partialDeepStrictEqual(body, {
			temperature: 0,
			max_tokens: 2048,
			enable_thinking: false,
			thinking_budget: 1024,
			stream: true,
			stream_options: { include_usage: true },
			response_format: input.schema,
		});
		assert.equal(body.messages[1].content, prompt);
		assert.deepEqual(r.usage, { input: 100, output: 2200, total: 2300, cachedInput: 50, reasoning: 2000 });
		assert.equal(r.microCny, variant === "flash" ? 6212 : 62100);
		assert.doesNotMatch(JSON.stringify(r), /hidden-trace|synthetic-key/);
		verifyReceipt(variant, r);
		assert.throws(() => verifyReceipt(variant, { ...r, strippedHash: null }));
		assert.throws(() => verifyReceipt(variant, { ...r, strippedHash: bodyHash }));
		assert.throws(() => verifyReceipt(variant, { ...r, microCny: r.microCny + 1 }));
		assert.throws(() => verifyReceipt(variant === "flash" ? "glm" : "flash", r));
		return r;
	}
	const a = await run("flash", input.prompt);
	const b = await run("glm", input.prompt);
	assert.notEqual(a.bodyHash, b.bodyHash);
	assert.equal(a.strippedHash, b.strippedHash);
	assert.notEqual(a.strippedHash, (await run("glm", "changed")).strippedHash);
});

test("missing terminator, wrong or absent model, malformed usage and network failures hold one full reservation", async () => {
	for (const variant of variants) {
		const id = config(variant).modelId;
		const raw = stream(id);
		for (const fake of [
			() => mock(raw.replace("data: [DONE]", "")),
			() => mock(raw.replace("data: [DONE]", 'data: {"choices":[]}\n\ndata: [DONE]')),
			() => mock(`${raw}data: {}\n\n`),
			() => mock(raw.replace(id, variant === "flash" ? glm : flashModel)),
			() => mock(raw.replaceAll(`"model":"${id}",`, "")),
			() => mock(raw.replace('"cached_tokens":50', '"cached_tokens":101')),
			() => mock(raw.replace('"reasoning_tokens":2000', '"reasoning_tokens":0')),
			() => mock(raw.replace('"total_tokens":2300', '"total_tokens":2299')),
			() => new Response("private-error", { status: 429 }),
			() => {
				throw new Error("private-error");
			},
		]) {
			let sends = 0,
				reservations = 0;
			const r = await send(
				variant,
				input,
				5000,
				() => {
					reservations++;
				},
				{
					key,
					request: async () => {
						sends++;
						return fake();
					},
				},
			);
			assert.equal(sends, 1);
			assert.equal(reservations, 1);
			assert.equal(r.microCny, reserve(variant));
			assert.equal(r.usage, null);
			assert.equal(r.text, null);
			assert(r.strippedHash);
			assert.doesNotMatch(JSON.stringify(r), /private-error/);
			assert.throws(() => verifyReceipt(variant, { ...r, microCny: 0 }));
		}
	}
});

test("rejected reservation, expired timer, forbidden material and oversized bytes never reach HTTP", async () => {
	for (const variant of variants) {
		let calls = 0,
			attempts = 0;
		for (const [prompt, ms] of [
			["ordinary", 0],
			["打印".repeat(6000), 5000],
			["ground_truth", 5000],
			["otherwise valid", 5000],
		] as const) {
			const r = await send(
				variant,
				{ ...input, prompt },
				ms,
				() => {
					attempts++;
					throw new Error("no grant");
				},
				{
					key,
					request: async () => {
						calls++;
						return mock("unused");
					},
				},
			);
			assert.equal(r.status, "not_sent");
			assert.equal(r.microCny, 0);
			assert.equal(r.strippedHash, null);
		}
		assert.equal(calls, 0);
		assert.equal(attempts, 1);
	}
});

test("verified usage is billed for malformed answers, a stalled stream holds the full GLM amount", async () => {
	const invalid = await send("glm", input, 5000, () => {}, {
		key,
		request: async () => mock(stream(glm, "not JSON")),
	});
	assert.equal(invalid.status, "invalid_json");
	assert.equal(invalid.microCny, 62100);
	assert.equal(invalid.text, null);
	const timeout = await send("glm", input, 150, () => {}, {
		key,
		request: async (_url, init) =>
			new Response(
				new ReadableStream({
					start(controller) {
						init?.signal?.addEventListener("abort", () => controller.error(new Error("discard")));
					},
				}),
				{ headers: { "content-type": "text/event-stream" } },
			),
	});
	assert.equal(timeout.status, "timeout");
	assert.equal(timeout.microCny, reserve("glm"));
});
