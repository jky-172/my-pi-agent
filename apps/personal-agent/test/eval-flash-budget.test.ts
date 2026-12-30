// Exercise live-budget invariants with a local fake stream and disposable journals.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { openFlashBudget, replayFlashBudget, verifyFlashTariff } from "../scripts/evaluation/flash-budget.ts";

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
const baseline = payload();
const optimized = payload({ thinking_budget: 1024 });
const usage = {
	prompt_tokens: 100,
	completion_tokens: 2200,
	total_tokens: 2300,
	prompt_tokens_details: { cached_tokens: 50 },
	completion_tokens_details: { reasoning_tokens: 2000 },
};
const sample = `data: ${JSON.stringify({ model, usage, delta: "private-reply" })}\r\n\r\ndata: [DONE]\r\n\r\n`;
const prior = 7_906_536;
const reserve = 149_914;
function temporary(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "pa-flash-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("all three Flash rates must match the pricing page exactly", () => {
	assert.equal(verifyFlashTariff(tariff.replaceAll('"', '\\"')).model, model);
	for (const page of [
		"",
		tariff.replaceAll("-Flash", ""),
		tariff.replace("0.000230", "0.000300"),
		tariff.replace("input", "other"),
		tariff + tariff.replace("0.002800", "0.002801"),
	])
		assert.throws(() => verifyFlashTariff(page), /unconfirmed_flash_tariff/);
});

test("Flash reserves before sending, binds treatment, rounds up cached usage and carries forward one prior charge", async (t) => {
	const root = temporary(t);
	const wire = join(root, "ledger/extraction/wire.jsonl");
	let posts = 0;
	const fake: typeof fetch = async (endpoint, init) => {
		if (!init?.method) {
			assert.equal(endpoint, "https://www.siliconflow.cn/pricing");
			return new Response(tariff);
		}
		if (!posts) assert.match(readFileSync(wire, "utf8"), /"spentBeforeMicroCny":7906536/);
		posts++;
		return new Response(sample);
	};
	const first = await openFlashBudget(root, "extraction", fake);
	await assert.rejects(openFlashBudget(root, "agent", fake));
	for (const invalid of [
		optimized,
		payload({ model: "zai-org/GLM-5.3" }),
		payload({ max_tokens: 5000 }),
		payload({ temperature: 1 }),
		payload({ enable_thinking: true }),
		payload({ n: 2 }),
		payload({ stream: false }),
		payload({ stream_options: {} }),
		payload({ ground_truth: [] }),
		payload({ image_url: "test" }),
		payload({ text: "x".repeat(32768) }),
	])
		await assert.rejects(first.requestForRun("baseline-X")(url, invalid));
	await assert.rejects(first.requestForRun("optimized-X")(url, baseline));
	await assert.rejects(first.requestForRun("baseline-X")("https://example.org", baseline));
	await (await first.requestForRun("baseline-X")(url, baseline)).text();
	await assert.rejects(first.requestForRun("baseline-X")(url, baseline), /request_limit/);
	assert.equal((await first.finish()).microCny, 6212);
	await assert.rejects(first.requestForRun("optimized-X")(url, optimized));
	await assert.rejects(openFlashBudget(root, "extraction", fake));
	assert.doesNotMatch(readFileSync(wire, "utf8"), /private-|dummy-secret/);
	const second = await openFlashBudget(root, "agent", fake);
	for (let i = 0; i < 4; i++) await (await second.requestForRun("optimized-T1-M0")(url, optimized)).text();
	await assert.rejects(second.requestForRun("optimized-T1-M0")(url, optimized), /request_limit/);
	await second.finish();
	const result = replayFlashBudget(root);
	assert.equal(posts, 5);
	assert.equal(result.budgetUsedMicroCny, prior + 6212 * 5);
	assert.deepEqual(
		result.batches.map((b) => b.batch),
		["extraction", "agent"],
	);
	assert.equal(result.knownTokens, 2300 * 5);
	assert.equal(result.reasoning, 2000 * 5);
	assert.equal(result.cachedInput, 50 * 5);
	assert.equal(result.heldMicroCny, 0);
	assert.equal(result.billedCny, null);
	const original = readFileSync(wire, "utf8");
	writeFileSync(wire, original.replace("7906536", "0"));
	assert.throws(() => replayFlashBudget(root));
	writeFileSync(wire, original.replace("6212", "0"));
	assert.throws(() => replayFlashBudget(root));
	writeFileSync(wire, `${original.split("\n")[0]}\n`);
	assert.throws(() => replayFlashBudget(root), /missing_receipt/);
});

test("a timed out run never retries, keeps its full hold and leaves other runs available", async (t) => {
	const root = temporary(t);
	const controller = new AbortController();
	let posts = 0;
	const fake: typeof fetch = async (_url, init) => {
		if (!init?.method) return new Response(tariff);
		if (++posts > 1) return new Response(sample);
		return new Response(
			new ReadableStream({
				start(s) {
					controller.signal.addEventListener("abort", () => s.error(controller.signal.reason));
				},
			}),
		);
	};
	const budget = await openFlashBudget(root, "agent", fake);
	const stream = await budget.requestForRun("baseline-T1-M0")(url, { ...baseline, signal: controller.signal });
	controller.abort();
	await assert.rejects(stream.text());
	await assert.rejects(budget.requestForRun("baseline-T1-M0")(url, baseline));
	await (await budget.requestForRun("optimized-T1-M0")(url, optimized)).text();
	assert.equal((await budget.finish()).stopped, false);
	const result = replayFlashBudget(root);
	assert.equal(result.heldMicroCny, reserve);
	assert.equal(result.estimatedMicroCny, 6212);
	assert.equal(posts, 2);
	assert.deepEqual(
		result.batches[0].receipts.map((r) => r.kind),
		["timeout", "settled"],
	);
});

test("missing stream terminator, changed model and malformed usage stop the campaign with no discount", async (t) => {
	for (const raw of [
		sample.replace("[DONE]", ""),
		sample.replace(model, "different"),
		sample.replace("2300", "2100"),
		sample.replace("2000", "0"),
		sample + sample,
	]) {
		const root = temporary(t);
		const fake: typeof fetch = async (_url, init) => new Response(init?.method ? raw : tariff);
		const budget = await openFlashBudget(root, "extraction", fake);
		await (await budget.requestForRun("baseline-X")(url, baseline)).text();
		await assert.rejects(budget.requestForRun("optimized-X")(url, optimized));
		assert.equal((await budget.finish()).stopped, true);
		assert.equal(replayFlashBudget(root).heldMicroCny, reserve);
		await assert.rejects(openFlashBudget(root, "agent", fake), /unfinished_batch/);
	}
});

test("HTTP and transport failures stop new sends, do not expose errors and retain the unresolved cost", async (t) => {
	for (const status of [null, 429]) {
		const root = temporary(t);
		const fake: typeof fetch = async (_url, init) => {
			if (!init?.method) return new Response(tariff);
			if (status === null) throw new Error("private-error");
			return new Response("private-error", { status });
		};
		const budget = await openFlashBudget(root, "extraction", fake);
		const request = budget.requestForRun("baseline-X")(url, baseline);
		if (status === null) await assert.rejects(request, /provider_unavailable/);
		else assert.equal((await request).status, status);
		assert.equal((await budget.finish()).stopped, true);
		const replay = replayFlashBudget(root);
		assert.equal(replay.heldMicroCny, reserve);
		assert.equal(replay.batches[0].receipts[0].status, status);
		assert.doesNotMatch(readFileSync(join(root, "ledger/extraction/wire.jsonl"), "utf8"), /private-|dummy-secret/);
	}
});

test("the optional quote diagnostic can only consume unused slots after both primary batches", async (t) => {
	const root = temporary(t);
	const fake: typeof fetch = async (_url, init) => new Response(init?.method ? sample : tariff);
	await assert.rejects(openFlashBudget(root, "diagnostic", fake));
	const tasks = await openFlashBudget(root, "agent", fake);
	await (await tasks.requestForRun("optimized-T1-M0")(url, optimized)).text();
	await tasks.finish();
	const claims = await openFlashBudget(root, "extraction", fake);
	for (let i = 0; i < 20; i++) await (await claims.requestForRun(`baseline-X${i}`)(url, baseline)).text();
	await claims.finish();
	const extra = await openFlashBudget(root, "diagnostic", fake);
	await assert.rejects(extra.requestForRun("baseline-X")(url, baseline));
	for (let i = 0; i < 9; i++) await (await extra.requestForRun(`optimized-X${i}`)(url, optimized)).text();
	await assert.rejects(extra.requestForRun("optimized-X9")(url, optimized), /request_limit/);
	await extra.finish();
	assert.equal(replayFlashBudget(root).requests, 30);
});

test("a maximum-price response cannot free funds for a reservation above the campaign cap", async (t) => {
	const root = temporary(t);
	let posts = 0;
	const fake: typeof fetch = async (_url, init) => {
		if (!init?.method) return new Response(tariff);
		posts++;
		const maximum = {
			prompt_tokens: 65536,
			completion_tokens: 34816,
			total_tokens: 100352,
			completion_tokens_details: { reasoning_tokens: 32768 },
		};
		return new Response(`data: ${JSON.stringify({ model, usage: maximum })}\n\ndata: [DONE]\n\n`);
	};
	const budget = await openFlashBudget(root, "extraction", fake);
	for (let i = 0; i < 13; i++) await (await budget.requestForRun(`baseline-X${i}`)(url, baseline)).text();
	await assert.rejects(budget.requestForRun("baseline-X13")(url, baseline), /insufficient_headroom/);
	assert.equal((await budget.finish()).stopped, true);
	assert.equal(posts, 13);
	const result = replayFlashBudget(root);
	assert.equal(result.budgetUsedMicroCny, prior + 13 * reserve);
	assert(result.budgetUsedMicroCny <= 10_000_000);
	assert(result.budgetUsedMicroCny + reserve > 10_000_000);
});
