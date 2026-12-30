// Public sample provenance, input projection and the transport budget.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import {
	glm,
	glmMicroCny,
	glmReserve,
	openBudget,
	verifyGlmTariff,
	verifyTariff,
} from "../scripts/evaluation/budget.ts";
import { archive, loadStudy, projectPrompt, publicInputs, verifySplit } from "../scripts/evaluation/inputs.ts";
import { settings, siliconFlow } from "../src/agent/model.ts";

test("only the five in-range upstream inputs reach extraction, one prompt each", async () => {
	const { samples, downstream, locations } = await loadStudy();
	assert.equal(samples.length, 10);
	assert.equal(downstream.length, 10);
	assert.equal(new Set(downstream).size, 5);
	assert.equal(downstream[5], "150");
	for (const sample of samples)
		assert.doesNotMatch(
			JSON.stringify(projectPrompt(sample.evidence)),
			/expectedOutcome|localName|projectSnapshot|annotation|caseId|scenario|parseLegacy/,
		);
	assert.deepEqual(
		locations.map((l) => l.lockVersion),
		[2, 3],
	);
	assert.partialDeepStrictEqual(locations[0].index.imports[1], {
		line: 3,
		column: 3,
		exportName: "defaultExchanges",
		importPath: "@urql/core",
	});
	assert(locations[1].index.gaps.some((g) => g.reason === "namespace_import"));
	assert.throws(() => verifySplit(["A/B"], ["a/b"]), /both splits/);
});

test("tampered text, provenance, lockfile, split and missing samples fail closed", () => {
	const read = (file: string) => JSON.parse(readFileSync(new URL(file, archive), "utf8"));
	const raw = read("releases.json"),
		meta = read("sources.json");
	assert.throws(() => publicInputs(raw.slice(1), meta));
	assert.throws(() => publicInputs(raw, { ...meta, scope: "holdout" }));
	for (const patch of [
		{ targetVersion: "1.0.0" },
		{ url: "https://example.org/" },
		{ expectedOutcome: "affected" },
		{ release: { ...raw[0].release, rawBody: "edited" } },
	])
		assert.throws(() => publicInputs([{ ...raw[0], ...patch }, ...raw.slice(1)], meta));
	meta.swe.excerpts[0].lock.lockfileVersion = 1;
	assert.throws(() => publicInputs(raw, meta));
});

const tariff = ["input", "output"]
	.map((side) =>
		JSON.stringify({
			playgroundName: "Qwen/Qwen3-8B",
			componentCode: `${side}-tokens`,
			realTimePriceCnyUnit: "0.000000",
			unitZhCnName: "K tokens",
		}),
	)
	.join(",");
test("no price, paid rate or changed model locks out live inference", () => {
	for (const page of ["", tariff.replace("0.000000", "0.000001"), tariff.replaceAll("3-8B", "3-4B")])
		assert.throws(() => verifyTariff(page));
});
test("wire journal reserves before I/O, omits secrets, refuses retries and reused roots", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pa-ledger-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	let posts = 0;
	const wire = join(dir, "extraction", "wire.jsonl");
	const transport: typeof fetch = async (_url, init) => {
		if (!init?.method) return new Response(tariff);
		posts++;
		assert.match(readFileSync(wire, "utf8"), /reserved/);
		return new Response(
			'data: {"model":"Qwen/Qwen3-8B","usage":{"prompt_tokens":12,"completion_tokens":3,"total_tokens":15}}\n\ndata: [DONE]\n\n',
			{ headers: { "content-type": "text/event-stream" } },
		);
	};
	const ledger = await openBudget("extraction", dir, transport);
	await assert.rejects(openBudget("extraction", dir, transport));
	const runtime = siliconFlow(settings("siliconflow", "prepared", {}), "dummy-secret", ledger.requestForRun("x"));
	for (let i = 0; i < 2; i++) {
		const result = await runtime.stream(
			runtime.model,
			normalizeContext({ messages: [{ role: "user", timestamp: 1, content: "opaque-message" }] }),
		);
		await result.result();
	}
	assert.equal(posts, 1);
	assert.deepEqual(await ledger.finish(), { count: 1, stopped: false });
	const log = readFileSync(wire, "utf8");
	assert.match(log, /"total":15/);
	assert.doesNotMatch(log, /opaque-message|dummy-secret/);
});

const url = "https://api.siliconflow.cn/v1/chat/completions";
const payload = {
	method: "POST",
	redirect: "error",
	body: JSON.stringify({
		model: "Qwen/Qwen3-8B",
		temperature: 0,
		enable_thinking: false,
		max_tokens: 2048,
		stream: true,
		stream_options: { include_usage: true },
	}),
} satisfies RequestInit;
const partial =
	'data: {"model":"Qwen/Qwen3-8B","usage":{"prompt_tokens":15,"completion_tokens":6,"total_tokens":21}}\n\n';

test("an SSE stream ending after usage but without DONE stops the campaign", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pa-eof-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	let sent = 0;
	const transport: typeof fetch = async (_url, init) => {
		if (!init?.method) return new Response(tariff);
		sent++;
		return new Response(partial);
	};
	const ledger = await openBudget("extraction", dir, transport);
	await (await ledger.requestForRun("a")(url, payload)).text();
	await assert.rejects(ledger.requestForRun("b")(url, payload), /batch_stopped/);
	assert.deepEqual(await ledger.finish(), { count: 1, stopped: true });
	assert.match(readFileSync(join(dir, "extraction/wire.jsonl"), "utf8"), /"kind":"unconfirmed"/);
	await assert.rejects(openBudget("bfcl", dir, transport), /unfinished_batch/);
	assert.equal(sent, 1);
});

test("the next batch must fit in the campaign limit and cannot reuse a closed sender", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pa-total-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const transport: typeof fetch = async (_url, init) =>
		new Response(init?.method ? `${partial}data: [DONE]\n\n` : tariff);
	const agent = await openBudget("agent", dir, transport);
	for (let n = 0; n < 72; n++) {
		const response = await agent.requestForRun(String(Math.floor(n / 4)))(url, payload);
		await response.text();
	}
	assert.deepEqual(await agent.finish(), { count: 72, stopped: false });
	await assert.rejects(agent.requestForRun("new")(url, payload), /batch_stopped/);
	const extraction = await openBudget("extraction", dir, transport);
	await (await extraction.requestForRun("one")(url, payload)).text();
	await extraction.finish();
	await assert.rejects(openBudget("bfcl", dir, transport), /campaign_limit/);
});

const prices = [
	["cached-input", "0.002000"],
	["input", "0.008000"],
	["output", "0.028000"],
]
	.map(([component, price]) =>
		JSON.stringify({
			playgroundName: glm,
			componentCode: `${component}-tokens`,
			realTimePriceCnyUnit: price,
			unitZhCnName: "K tokens",
		}),
	)
	.join(",");
const glmBody = { ...payload, body: payload.body.replace("Qwen/Qwen3-8B", glm) };

test("paid inference requires the exact tariff, and cached tokens count only once", () => {
	assert.equal(verifyGlmTariff(prices).model, glm);
	assert.throws(() => verifyGlmTariff(prices.replace("0.028000", "0.030000")));
	assert.throws(() => verifyGlmTariff(prices.replace("cached-input", "discount")));
	assert.throws(() => verifyTariff(prices));
	assert.equal(glmMicroCny({ input: 100, cachedInput: 50, output: 10 }), 780);
	assert.equal(glmMicroCny({ input: 448, cachedInput: 320, output: 3401, reasoning: 3292 }), 96892);
	assert.throws(() => glmMicroCny({ input: 448, output: 3401, reasoning: 1100 }));
	assert.throws(() => glmMicroCny({ input: 1, cachedInput: 2, output: 10 }));
});

test("GLM reserves before sending and charges previous batches against the same cap", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pa-glm-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	let sent = 0;
	const request: typeof fetch = async (_url, init) => {
		if (!init?.method) return new Response(prices);
		const wire = readFileSync(join(dir, sent === 0 ? "extraction" : "agent", "wire.jsonl"), "utf8");
		const last = JSON.parse(wire.trimEnd().split("\n").at(-1) ?? "");
		assert.equal(last.reserveMicroCny, glmReserve);
		assert.equal(last.spentBeforeMicroCny, sent * 480028);
		sent++;
		return new Response(
			'data: {"model":"zai-org/GLM-5.3","usage":{"prompt_tokens":60000,"completion_tokens":1,"total_tokens":60001}}\n\ndata: [DONE]\n\n',
		);
	};
	const first = await openBudget("extraction", dir, request, glm);
	await assert.rejects(first.requestForRun("q")(url, payload), /invalid_wire_settings/);
	await (await first.requestForRun("x")(url, glmBody)).text();
	await first.finish();
	const second = await openBudget("agent", dir, request, glm);
	for (let i = 0; i < 17; i++) await (await second.requestForRun(String(i))(url, glmBody)).text();
	await assert.rejects(second.requestForRun("z")(url, glmBody), /insufficient_headroom/);
	assert.deepEqual(await second.finish(), { count: 17, stopped: true });
	assert.equal(sent, 18);
});

test("unsettled GLM requests retain the entire reservation and block subsequent sends", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pa-glm-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const request: typeof fetch = async (_url, init) => new Response(init?.method ? partial : prices);
	const ledger = await openBudget("extraction", dir, request, glm);
	await (await ledger.requestForRun("x")(url, glmBody)).text();
	await assert.rejects(ledger.requestForRun("y")(url, glmBody), /batch_stopped/);
	await ledger.finish();
	assert.equal(JSON.parse(readFileSync(join(dir, "extraction/closed.json"), "utf8")).microCny, glmReserve);
});

test("GLM abort after headers retains the output reserve and never resends a previously attempted input", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pa-glm-abort-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const timeout = new AbortController();
	let posts = 0;
	const request: typeof fetch = async (_url, init) => {
		if (!init?.method) return new Response(prices);
		posts++;
		return new Response(
			new ReadableStream({
				start(controller) {
					timeout.signal.addEventListener("abort", () => controller.error(timeout.signal.reason));
				},
			}),
		);
	};
	const ledger = await openBudget("extraction", dir, request, glm, { ids: ["original"], microCny: 1 });
	await assert.rejects(ledger.requestForRun("original")(url, glmBody), /already_sent/);
	const result = await ledger.requestForRun("next")(url, { ...glmBody, signal: timeout.signal });
	timeout.abort();
	await assert.rejects(result.text());
	await assert.rejects(ledger.requestForRun("next")(url, glmBody), /request_limit/);
	assert.deepEqual(await ledger.finish(), { count: 1, stopped: false });
	assert.equal(posts, 1);
	const log = JSON.parse(readFileSync(join(dir, "extraction/closed.json"), "utf8"));
	assert.equal(log.microCny, glmReserve);
	assert.equal(log.initialMicroCny, 1);
});
