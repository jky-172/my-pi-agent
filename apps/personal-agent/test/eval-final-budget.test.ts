// Exercise live-budget invariants with a local fake stream and disposable journals.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import {
	openFinalBudget,
	openReviewBudget,
	replayFinalBudget,
	replayReviewBudget,
} from "../scripts/evaluation/final-budget.ts";
import { withoutQuotePattern } from "../src/agent/candidate-payload.ts";
import { requireCandidate } from "../src/agent/verification.ts";

const model = "zai-org/GLM-5.3-Flash";
const url = "https://api.siliconflow.cn/v1/chat/completions";
const tariff = [
	["cached-input", "0.000230"],
	["input", "0.000800"],
	["output", "0.002800"],
]
	.map(([side, price]) =>
		JSON.stringify({
			playgroundName: model,
			componentCode: `${side}-tokens`,
			realTimePriceCnyUnit: price,
			unitZhCnName: "K tokens",
		}),
	)
	.join(",");
const settings = {
	model,
	temperature: 0,
	enable_thinking: false,
	thinking_budget: 1024,
	max_tokens: 2048,
	stream: true,
	stream_options: { include_usage: true },
	messages: [{ role: "user", content: "private-request" }],
};
function payload(extra: object = {}): RequestInit {
	return {
		method: "POST",
		redirect: "error",
		headers: { Authorization: "Bearer dummy-secret" },
		body: JSON.stringify({ ...settings, ...extra }),
	};
}
const turn = payload();
const final = payload(withoutQuotePattern({}));
const usage = {
	prompt_tokens: 100,
	completion_tokens: 2200,
	total_tokens: 2300,
	prompt_tokens_details: { cached_tokens: 50 },
	completion_tokens_details: { reasoning_tokens: 2000 },
};
const sample = `data: ${JSON.stringify({ model, usage, delta: "private-reply" })}\r\n\r\ndata: [DONE]\r\n\r\n`;
const prior = 8_610_702;
const reserve = 149_914;
function temporary(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "pa-final-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("frozen settings, task IDs, final schema, one opening per batch and journal replay", async (t) => {
	const root = temporary(t);
	const wire = join(root, "ledger/agent/wire.jsonl");
	let posts = 0;
	const fake: typeof fetch = async (endpoint, init) => {
		if (!init?.method) {
			assert.equal(endpoint, "https://www.siliconflow.cn/pricing");
			return new Response(tariff);
		}
		if (!posts) assert.match(readFileSync(wire, "utf8"), /"spentBeforeMicroCny":8610702/);
		posts++;
		return new Response(sample);
	};
	await assert.rejects(
		openFinalBudget(root, "agent", async () => new Response(tariff.replace("0.002800", "0.002900"))),
		/unconfirmed_flash_tariff/,
	);
	await assert.rejects(openFinalBudget(root, "public", fake), /agent_first/);
	const tasks = await openFinalBudget(root, "agent", fake);
	await assert.rejects(openFinalBudget(root, "synthetic", fake));
	const send = tasks.requestForRun("T1-M0");
	for (const invalid of [
		final,
		payload({ model: "zai-org/GLM-5.3" }),
		payload({ max_tokens: 5000 }),
		payload({ temperature: 1 }),
		payload({ enable_thinking: true }),
		payload({ thinking_budget: undefined }),
		payload({ n: 2 }),
		payload({ stream: false }),
		payload({ stream_options: {} }),
		payload({ ground_truth: [] }),
		payload({ image_url: "test" }),
		payload({ text: "x".repeat(32768) }),
	])
		await assert.rejects(send(url, invalid));
	await assert.rejects(tasks.requestForRun("optimized-T1-M0")(url, turn));
	await assert.rejects(send("https://example.org", turn));
	for (let i = 0; i < 3; i++) {
		await assert.rejects(send(url, final), /wrong_schema_round/);
		await (await send(url, turn)).text();
	}
	await assert.rejects(send(url, turn), /wrong_schema_round/);
	await assert.rejects(send(url, payload(requireCandidate({}))), /wrong_flash_schema/);
	await (await send(url, final)).text();
	await assert.rejects(send(url, turn), /request_limit/);
	assert.equal((await tasks.finish()).microCny, 4 * 6212);
	await assert.rejects(tasks.requestForRun("T6-M1")(url, turn));
	await assert.rejects(openFinalBudget(root, "agent", fake));
	const claims = await openFinalBudget(root, "public", fake);
	await assert.rejects(claims.requestForRun("P09")(url, final));
	await assert.rejects(claims.requestForRun("P08")(url, turn));
	await (await claims.requestForRun("P08")(url, final)).text();
	await assert.rejects(claims.requestForRun("P08")(url, final), /request_limit/);
	await claims.finish();
	await assert.rejects(openFinalBudget(root, "public", fake));
	const synthetic = await openFinalBudget(root, "synthetic", fake);
	await assert.rejects(synthetic.requestForRun("S5-M1")(url, turn));
	await (await synthetic.requestForRun("S4-M1")(url, turn)).text();
	await assert.rejects(synthetic.requestForRun("S4-M1")(url, final), /wrong_schema_round/);
	await synthetic.finish();
	const result = replayFinalBudget(root);
	assert.equal(posts, 6);
	assert.equal(result.budgetUsedMicroCny, prior + 6212 * 6);
	assert.deepEqual(
		result.batches.map((b) => b.batch),
		["agent", "public", "synthetic"],
	);
	assert.equal(result.knownTokens, 2300 * 6);
	assert.equal(result.reasoning, 2000 * 6);
	assert.equal(result.cachedInput, 50 * 6);
	assert.equal(result.heldMicroCny, 0);
	assert.equal(result.billedCny, null);
	const receipt = result.batches[0].receipts[3];
	assert.equal(receipt.attempt, 4);
	assert.equal(receipt.sequence, 4);
	assert.equal(receipt.structured, true);
	assert.equal(receipt.thinkingBudget, 1024);
	assert.match(receipt.bodySha256, /^[a-f0-9]{64}$/);
	assert.equal(new Date(receipt.time).toISOString(), receipt.time);
	const original = readFileSync(wire, "utf8");
	assert.doesNotMatch(original, /private-|dummy-secret/);
	writeFileSync(wire, original.replace("8610702", "0"));
	assert.throws(() => replayFinalBudget(root));
	writeFileSync(wire, original.replace('"microCny":6212', '"microCny":0'));
	assert.throws(() => replayFinalBudget(root));
	writeFileSync(wire, `${original.split("\n")[0]}\n`);
	assert.throws(() => replayFinalBudget(root), /missing_receipt/);
});

test("the review starts at the archived closing balance and cannot reopen a structured task", async (t) => {
	const archive = join(import.meta.dirname, "../experiments/flash-final");
	const previous = replayFinalBudget(archive);
	assert.equal(previous.initialMicroCny, prior);
	assert.equal(previous.budgetUsedMicroCny, 8_770_917);
	assert.throws(() => replayReviewBudget(archive), /review_batch_order/);

	const root = temporary(t);
	let posts = 0;
	const fake: typeof fetch = async (_url, init) => {
		if (!init?.method) return new Response(tariff);
		posts++;
		return new Response(sample);
	};
	await assert.rejects(openReviewBudget(root, "public", fake), /review_batch_order/);
	const tasks = await openReviewBudget(root, "synthetic", fake);
	await assert.rejects(tasks.requestForRun("T1-M0")(url, turn));
	await assert.rejects(tasks.requestForRun("S5-M1")(url, turn));
	for (const [id, rounds] of [
		["S1-M1", 2],
		["S3-M0", 3],
		["S4-M1", 4],
	] as const) {
		const send = tasks.requestForRun(id);
		await assert.rejects(send(url, final), /wrong_schema_round/);
		for (let i = 1; i < rounds; i++) await (await send(url, turn)).text();
		if (rounds === 4) await assert.rejects(send(url, turn), /wrong_schema_round/);
		await assert.rejects(send(url, payload(requireCandidate({}))), /wrong_flash_schema/);
		await assert.rejects(send(url, payload({ ...withoutQuotePattern({}), tools: [] })), /wrong_flash_schema/);
		await (await send(url, final)).text();
		await assert.rejects(tasks.requestForRun(id)(url, turn), /batch_or_run_stopped/);
	}
	assert.equal((await tasks.finish()).budgetUsedMicroCny, previous.budgetUsedMicroCny + 9 * 6212);
	await assert.rejects(openReviewBudget(root, "synthetic", fake), /review_batch_order/);
	const claims = await openReviewBudget(root, "public", fake);
	await assert.rejects(claims.requestForRun("P09")(url, final));
	await assert.rejects(claims.requestForRun("P01")(url, turn), /wrong_schema_round/);
	await (await claims.requestForRun("P01")(url, final)).text();
	await assert.rejects(claims.requestForRun("P01")(url, final));
	await claims.finish();
	assert.equal(posts, 10);
	await assert.rejects(openReviewBudget(root, "public", fake), /review_batch_order/);
	assert.throws(() => replayFinalBudget(root), /agent_first/);
	const result = replayReviewBudget(root);
	assert.equal(result.initialMicroCny, previous.budgetUsedMicroCny);
	assert.equal(result.budgetUsedMicroCny, previous.budgetUsedMicroCny + 10 * 6212);
	assert.deepEqual(
		result.batches.map((b) => b.batch),
		["synthetic", "public"],
	);
	assert.deepEqual(
		result.batches[0].receipts.filter((r) => r.structured).map((r) => r.attempt),
		[2, 3, 4],
	);
	const wire = join(root, "ledger/synthetic/wire.jsonl");
	const original = readFileSync(wire, "utf8");
	const lines = original.split("\n");
	// Claim the second request of the three-round case was terminal, while retaining its third attempt.
	for (const i of [6, 7]) lines[i] = lines[i].replace('"structured":false', '"structured":true');
	writeFileSync(wire, lines.join("\n"));
	assert.throws(() => replayReviewBudget(root), /batch_or_run_stopped/);
});

test("a pending send prevents parallel requests and early closure", async (t) => {
	const root = temporary(t);
	const first = Promise.withResolvers<Response>();
	const sending = Promise.withResolvers<void>();
	let posts = 0;
	const fake: typeof fetch = async (_url, init) => {
		if (!init?.method) return new Response(tariff);
		posts++;
		sending.resolve();
		return first.promise;
	};
	const budget = await openFinalBudget(root, "agent", fake);
	const pending = budget.requestForRun("T1-M0")(url, turn);
	await sending.promise;
	await assert.rejects(budget.requestForRun("T2-M0")(url, turn), /batch_in_flight_or_closed/);
	await assert.rejects(budget.finish(), /batch_in_flight_or_closed/);
	assert.throws(() => replayFinalBudget(root), /missing_receipt/);
	first.resolve(new Response(sample));
	await (await pending).text();
	await budget.finish();
	assert.equal(posts, 1);
	assert.equal(replayFinalBudget(root).requests, 1);
});

test("network errors, interrupted streams and transient HTTP responses keep the reserve, with no retry", async (t) => {
	const root = temporary(t);
	const controller = new AbortController();
	let posts = 0;
	const fake: typeof fetch = async (_url, init) => {
		if (!init?.method) return new Response(tariff);
		switch (++posts) {
			case 1:
				throw new Error("private-error");
			case 2:
				return new Response(sample.replace("[DONE]", ""));
			case 3:
				return new Response("private-error", { status: 503 });
			case 4:
				return new Response(
					new ReadableStream({
						start(s) {
							controller.signal.addEventListener("abort", () => s.error(controller.signal.reason));
						},
					}),
				);
			default:
				return new Response(sample);
		}
	};
	const budget = await openFinalBudget(root, "agent", fake);
	await assert.rejects(budget.requestForRun("T1-M0")(url, turn), /provider_unavailable/);
	await (await budget.requestForRun("T2-M0")(url, turn)).text();
	assert.equal((await budget.requestForRun("T3-M0")(url, turn)).status, 503);
	const stream = await budget.requestForRun("T4-M0")(url, { ...turn, signal: controller.signal });
	controller.abort();
	await assert.rejects(stream.text());
	for (let i = 1; i <= 4; i++)
		await assert.rejects(budget.requestForRun(`T${i}-M0`)(url, turn), /batch_or_run_stopped/);
	await (await budget.requestForRun("T5-M0")(url, turn)).text();
	assert.equal((await budget.finish()).stopped, false);
	const result = replayFinalBudget(root);
	assert.equal(result.heldMicroCny, 4 * reserve);
	assert.equal(result.estimatedMicroCny, 6212);
	assert.equal(posts, 5);
	assert.deepEqual(
		result.batches[0].receipts.map((r) => r.kind),
		["unknown", "unknown", "failed", "timeout", "settled"],
	);
	assert.doesNotMatch(readFileSync(join(root, "ledger/agent/wire.jsonl"), "utf8"), /private-|dummy-secret/);
});

test("wrong model, impossible billing and authorization failures stop all later sends", async (t) => {
	for (const make of [
		() => new Response(sample.replace(model, "different")),
		() => new Response(sample.replace("2300", "2100")),
		() => new Response(sample.replace("2000", "0")),
		() => new Response("private-error", { status: 401 }),
	]) {
		const root = temporary(t);
		const fake: typeof fetch = async (_url, init) => (init?.method ? make() : new Response(tariff));
		const budget = await openFinalBudget(root, "agent", fake);
		await (await budget.requestForRun("T1-M0")(url, turn)).text();
		await assert.rejects(budget.requestForRun("T2-M0")(url, turn));
		assert.equal((await budget.finish()).stopped, true);
		assert.equal(replayFinalBudget(root).heldMicroCny, reserve);
		await assert.rejects(openFinalBudget(root, "public", fake), /unfinished_batch/);
	}
});

const maximum = {
	prompt_tokens: 65536,
	completion_tokens: 34816,
	total_tokens: 100352,
	completion_tokens_details: { reasoning_tokens: 32768 },
};
const maximumStream = `data: ${JSON.stringify({ model, usage: maximum })}\n\ndata: [DONE]\n\n`;

test("the 76th reservation at the maximum tariff cannot cross the cumulative ceiling", async (t) => {
	const root = temporary(t);
	let posts = 0;
	const fake: typeof fetch = async (_url, init) => {
		if (!init?.method) return new Response(tariff);
		posts++;
		return new Response(maximumStream);
	};
	for (const batch of ["agent", "synthetic"] as const) {
		const budget = await openFinalBudget(root, batch, fake);
		const count = batch === "agent" ? 48 : 27;
		for (let i = 0; i < count; i++) {
			const id = `${batch === "agent" ? "T" : "S"}${1 + Math.floor(i / 8)}-M${Math.floor(i / 4) % 2}`;
			await (await budget.requestForRun(id)(url, i % 4 === 3 ? final : turn)).text();
		}
		if (batch === "synthetic")
			await assert.rejects(budget.requestForRun("S4-M0")(url, final), /insufficient_headroom/);
		assert.equal((await budget.finish()).stopped, batch === "synthetic");
	}
	assert.equal(posts, 75);
	const result = replayFinalBudget(root);
	assert.equal(result.budgetUsedMicroCny, prior + 75 * reserve);
	assert(result.budgetUsedMicroCny <= 20_000_000);
	assert(result.budgetUsedMicroCny + reserve > 20_000_000);
});

test("the entire review fits the cumulative cap at maximum usage even with all public streams interrupted", async (t) => {
	const root = temporary(t);
	const tasks = await openReviewBudget(
		root,
		"synthetic",
		async (_url, init) => new Response(init?.method ? maximumStream : tariff),
	);
	for (let i = 0; i < 8; i++) {
		const send = tasks.requestForRun(`S${1 + Math.floor(i / 2)}-M${i % 2}`);
		for (const request of [turn, turn, turn, final]) await (await send(url, request)).text();
	}
	await tasks.finish();
	const claims = await openReviewBudget(
		root,
		"public",
		async (_url, init) => new Response(init?.method ? sample.replace("[DONE]", "") : tariff),
	);
	for (let i = 1; i <= 8; i++) await (await claims.requestForRun(`P0${i}`)(url, final)).text();
	await claims.finish();
	const result = replayReviewBudget(root);
	assert.equal(result.requests, 40);
	assert.equal(result.estimatedMicroCny, 32 * reserve);
	assert.equal(result.heldMicroCny, 8 * reserve);
	assert.equal(result.budgetUsedMicroCny, 8_770_917 + 40 * reserve);
	assert.equal(result.capMicroCny, 20_000_000);
	assert(result.budgetUsedMicroCny <= result.capMicroCny);
});
