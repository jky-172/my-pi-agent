// Exercise the real Pi adapter against an injected, local HTTP boundary only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hash } from "../scripts/npm-p0/projects.ts";
import { reserveMicroCny, send, verifyReceipt } from "../scripts/npm-p0/week3-live/transport.ts";
import { flashModel } from "../src/agent/model.ts";

const input = { system: "return JSON", prompt: "one", schema: { type: "json_object" } };
const key = "synthetic-secret";
const wireUsage = {
	prompt_tokens: 100,
	completion_tokens: 2200,
	total_tokens: 2300,
	prompt_tokens_details: { cached_tokens: 50 },
	completion_tokens_details: { reasoning_tokens: 2000 },
};
function stream(text: string) {
	const chunks = [
		{ delta: { role: "assistant", reasoning_content: "private-trace" }, finish_reason: null },
		{ delta: { content: text }, finish_reason: null },
		{ delta: {}, finish_reason: "stop" },
	].map((part, i) => ({ model: flashModel, choices: [{ index: 0, ...part }], ...(i === 2 && { usage: wireUsage }) }));
	return `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`;
}
const output = '{"ids":["one"]}';

test("Pi reserves before HTTP and charges only one cumulative usage including cached and reasoning tokens", async () => {
	let reserved: string | undefined,
		bytes = 0,
		sends = 0;
	const receipt = await send(
		input,
		5000,
		(h, b) => {
			reserved = h;
			bytes = b;
		},
		{
			key,
			request: async (url, init) => {
				sends++;
				assert.equal(String(url), "https://api.siliconflow.cn/v1/chat/completions");
				assert.equal(init?.redirect, "error");
				assert(typeof init?.body === "string");
				assert.equal(hash(init.body), reserved);
				assert.equal(Buffer.byteLength(init.body), bytes);
				assert.partialDeepStrictEqual(JSON.parse(init.body), {
					temperature: 0,
					model: flashModel,
					max_tokens: 2048,
					enable_thinking: false,
					thinking_budget: 1024,
					stream: true,
					response_format: input.schema,
				});
				return new Response(stream(output), { headers: { "content-type": "text/event-stream" } });
			},
		},
	);
	assert.equal(sends, 1);
	assert.equal(receipt.status, "stop");
	assert.equal(receipt.text, output);
	assert.equal(receipt.microCny, 6212);
	assert.deepEqual(receipt.usage, { input: 100, output: 2200, total: 2300, cachedInput: 50, reasoning: 2000 });
	assert.doesNotMatch(JSON.stringify(receipt), /private-trace|synthetic-secret/);
	verifyReceipt(receipt);
	assert.throws(() => verifyReceipt({ ...receipt, microCny: 0 }));
	assert.throws(() => verifyReceipt({ ...receipt, usage: null }));
	assert.throws(() => verifyReceipt({ ...receipt, bodyHash: null }));
});

test("unconfirmed sends hold the full reservation and never retry or record error text", async () => {
	assert.equal(reserveMicroCny, 149914);
	for (const fake of [
		() => new Response("private-error", { status: 429 }),
		() => {
			throw new Error("private-error");
		},
		() => new Response(stream(output).replace("data: [DONE]", "")),
		() => new Response(stream(output).replace('"cached_tokens":50', '"cached_tokens":101')),
		() => new Response(stream(output).replace(flashModel, "another")),
		() => new Response(stream(output).replace("2300", "2301")),
	]) {
		let reserved = 0,
			posts = 0;
		const r = await send(
			input,
			5000,
			() => {
				reserved++;
			},
			{
				key,
				request: async () => {
					posts++;
					return fake();
				},
			},
		);
		assert.equal(posts, 1);
		assert.equal(reserved, 1);
		assert.equal(r.usage, null);
		assert.equal(r.text, null);
		assert.equal(r.microCny, reserveMicroCny);
		assert.doesNotMatch(JSON.stringify(r), /private-error/);
		assert.throws(() => verifyReceipt({ ...r, status: "stop", text: output }));
	}
});

test("denied reservation, expired task and oversized requests spend nothing", async () => {
	let sends = 0;
	const fake = {
		key,
		request: async () => {
			sends++;
			return new Response("bad");
		},
	};
	for (const [prompt, ms] of [
		["one", 0],
		["one", 5000],
		["x".repeat(32768), 5000],
	] as const) {
		const r = await send(
			{ ...input, prompt },
			ms,
			() => {
				throw new Error("denied");
			},
			fake,
		);
		assert.equal(r.status, "not_sent");
		assert.equal(r.microCny, 0);
		assert.equal(r.bodyHash, null);
		verifyReceipt(r);
	}
	assert.equal(sends, 0);
});

test("unusable final content still pays for the confirmed response", async () => {
	const r = await send(input, 5000, () => {}, { key, request: async () => new Response(stream("private-error")) });
	assert.equal(r.status, "invalid_json");
	assert.equal(r.text, null);
	assert.equal(r.microCny, 6212);
});

test("a stalled stream aborts without a second send and keeps its hold", async () => {
	let sends = 0;
	const r = await send(input, 100, () => {}, {
		key,
		request: async (_url, init) => {
			sends++;
			return new Response(
				new ReadableStream({
					start(controller) {
						init?.signal?.addEventListener("abort", () => controller.error(new Error("discard")));
					},
				}),
			);
		},
	});
	assert.equal(r.status, "timeout");
	assert.equal(r.microCny, reserveMicroCny);
	assert.equal(sends, 1);
});
