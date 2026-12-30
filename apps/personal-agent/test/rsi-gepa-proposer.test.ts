// Inspect the real fixed-instruction request with a local tariff and synthetic provider streams.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hash } from "../scripts/npm-p0/projects.ts";
import { modelPlan, openProposer, type ProposalInput } from "../scripts/rsi/gepa-funsearch/proposer.ts";

const tariff = Object.entries({ input: "0.0008", "cached-input": "0.00023", output: "0.0028" }).map(
	([side, price]) => ({
		playgroundName: modelPlan.model,
		componentCode: `${side}-tokens`,
		realTimePriceCnyUnit: price,
		unitZhCnName: "K tokens",
	}),
);
const page = JSON.stringify(tariff);
const input: ProposalInput = {
	parent: { bindings: ["direct"], order: "rank" },
	top3: 1,
	strict: 2,
	positives: 3,
	sites: 5,
	attempt: 1,
	tried: ["var"],
};
const answer = '{"bindings":["direct"],"order":"callsFirst"}';
const usage = {
	prompt_tokens: 100,
	completion_tokens: 200,
	total_tokens: 300,
	prompt_tokens_details: { cached_tokens: 50 },
};

function stream(content: string, totals = usage) {
	const chunk = {
		model: modelPlan.model,
		choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
		usage: totals,
	};
	return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
		headers: { "content-type": "text/event-stream" },
	});
}

test("a fixed instruction exposes only the parent and practice counts and charges invalid answers", async () => {
	const payloads: string[] = [];
	const reservations: string[] = [];
	const proposer = await openProposer("test-secret", 5000, async (url, init) => {
		assert.equal(init?.redirect, "error");
		if (url === "https://www.siliconflow.cn/pricing") {
			assert(!init?.headers && !init?.body);
			return new Response(page);
		}
		assert.equal(url, "https://api.siliconflow.cn/v1/chat/completions");
		assert.equal(init?.method, "POST");
		assert(typeof init.body === "string");
		assert.equal(reservations[payloads.length], hash(init.body));
		payloads.push(init.body);
		return stream(payloads.length === 1 ? answer : "private-error");
	});
	assert.equal(proposer.pricingHash, hash(page));
	assert.equal(modelPlan.tokens, 100352);
	assert.equal(modelPlan.microCny, 149914);
	for (const attempt of [1, 2]) {
		const row = { ...input, attempt, snapshot: "private-source", truth: "private-label" };
		const result = await proposer.propose(row, 5000, (bodyHash) => reservations.push(bodyHash));
		assert.equal(payloads.length, attempt);
		const payload = payloads[attempt - 1];
		assert.doesNotMatch(payload, /test-secret|private-/);
		const body = JSON.parse(payload);
		assert.equal(body.tools, undefined);
		assert.equal(body.model, modelPlan.model);
		assert.equal(body.temperature, modelPlan.temperature);
		assert.equal(body.max_tokens, modelPlan.maxTokens);
		assert.equal(body.thinking_budget, modelPlan.thinkingBudget);
		assert.equal(body.messages.length, 2);
		const [system, user] = body.messages;
		assert.equal(
			hash(JSON.stringify({ system: system.content, schema: body.response_format })),
			modelPlan.instructionHash,
		);
		assert.deepEqual(JSON.parse(user.content), { ...input, attempt });
		assert.deepEqual(result, {
			kind: "settled",
			status: attempt === 1 ? "stop" : "invalid_json",
			tokens: 300,
			microCny: 612,
			bodyHash: hash(payload),
			text: attempt === 1 ? answer : null,
		});
	}
});

test("reject changed tariffs and expired or out-of-scope input before making any model request", async () => {
	let gets = 0;
	const fake: typeof fetch = async (url) => {
		assert.equal(url, "https://www.siliconflow.cn/pricing");
		return new Response(++gets === 1 ? page.replace("0.0008", "0.0009") : page);
	};
	await assert.rejects(openProposer("key", 0, fake), /expired/);
	await assert.rejects(openProposer("key", 5000, fake), /unconfirmed_flash_tariff/);
	const { propose } = await openProposer("key", 5000, fake);
	const parent = { ...input.parent, path: "private-file" };
	await assert.rejects(propose({ ...input, parent }, 5000), /rule_fields/);
	await assert.rejects(propose({ ...input, sites: 1 }, 5000), /invalid_counts/);
	assert.deepEqual(await propose(input, 0), { kind: "unsettled", status: "not_sent", bodyHash: null });
	assert.equal(gets, 2);
});

test("unverified usage and provider failures stop all subsequent proposals without retries or leaked text", async () => {
	for (const reply of [
		() => stream(answer, { ...usage, total_tokens: 299 }),
		() => new Response("private-message", { status: 429 }),
		() => {
			throw new Error("private-message");
		},
	]) {
		let sends = 0;
		const { propose } = await openProposer("key", 5000, async (_url, init) => {
			if (!init?.method) return new Response(page);
			sends++;
			return reply();
		});
		const result = await propose(input, 5000);
		assert.equal(result.kind, "unsettled");
		assert(result.bodyHash);
		assert.doesNotMatch(JSON.stringify(result), /private-|callsFirst/);
		await assert.rejects(propose(input, 5000), /unsettled/);
		assert.equal(sends, 1);
	}
});

test("a stalled stream aborts within its reservation", async () => {
	const { propose } = await openProposer("key", 5000, async (_url, init) => {
		if (!init?.method) return new Response(page);
		return new Response(
			new ReadableStream({
				start(controller) {
					init.signal?.addEventListener("abort", () => controller.error(new Error("private-message")));
				},
			}),
			{ headers: { "content-type": "text/event-stream" } },
		);
	});
	const result = await propose(input, 250);
	assert.equal(result.kind, "unsettled");
	assert.equal(result.status, "timeout");
	assert(result.bodyHash);
});
