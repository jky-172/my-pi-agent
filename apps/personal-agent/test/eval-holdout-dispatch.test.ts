// Fully offline Flash dispatch checks. No source records or holdout decisions enter the test fixtures.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { type Sample, sha } from "../scripts/evaluation/inputs.ts";
import { dispatchHoldout, preflightHoldout, replayHoldout } from "../scripts/holdout/dispatch.ts";
import { flashModel } from "../src/agent/model.ts";
import { InstanceBusyError } from "../src/runtime/instance-guard.ts";

const freeze = "1".repeat(64);
const prior = 9_527_215;
const reserve = 149_914;
const tariff = [
	["input", "0.000800"],
	["cached-input", "0.000230"],
	["output", "0.002800"],
].map(([side, price]) => ({
	playgroundName: flashModel,
	componentCode: `${side}-tokens`,
	realTimePriceCnyUnit: price,
	unitZhCnName: "K tokens",
}));

function prepare(t: TestContext) {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network"));
	const dir = mkdtempSync(join(tmpdir(), "pa-holdout-"));
	t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
	const samples = Array.from({ length: 200 }, (_, i): Sample => {
		const id = `H${String(i + 1).padStart(3, "0")}`;
		const repository = `test/demo-${id}`;
		const release = {
			repository,
			releaseId: i + 1,
			tagName: "v2.0.0",
			rawBody: `## ${id}\n- Removed handle.`,
			releaseUrl: `https://github.com/${repository}/releases/tag/v2.0.0`,
			publishedAt: "2024-02-01T00:00:00Z",
			collectedAt: "2024-02-01T12:00:00Z",
		};
		return {
			id,
			cohort: "public",
			evidence: {
				repository,
				installedVersion: "1.0.0",
				targetVersion: "2.0.0",
				packageName: `demo-${id}`,
				queries: [],
				releases: [{ ref: "r1", release, version: "2.0.0", snapshotRef: sha(JSON.stringify(release)) }],
			},
		};
	});
	return { samples, dir, wire: join(dir, "wire.jsonl"), network };
}

const normal = {
	prompt_tokens: 100,
	completion_tokens: 10,
	total_tokens: 110,
	prompt_tokens_details: { cached_tokens: 50 },
	completion_tokens_details: { reasoning_tokens: 3 },
};
const max = {
	prompt_tokens: 65_536,
	completion_tokens: 34_816,
	total_tokens: 100_352,
	completion_tokens_details: { reasoning_tokens: 32_768 },
};
function stream(usage: object = normal, line = 2, model = flashModel, end = "[DONE]") {
	const content = JSON.stringify({
		reviewed: ["r1"],
		changes: [{ evidenceRef: "r1", line, changeType: "removal", exportName: "handle", importPath: null }],
	});
	const frame = {
		model,
		usage,
		choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
	};
	const final = end ? `data: ${end}\n\n` : "";
	return new Response(`data: ${JSON.stringify(frame)}\n\n${final}`, {
		headers: { "Content-Type": "text/event-stream" },
	});
}

test("offline preflight exercises every real payload and rejects oversized input without using the network", async (t) => {
	const { samples, network } = prepare(t);
	const result = await preflightHoldout(samples, freeze);
	assert.equal(result.requests, 200);
	assert(result.maxBytes > 0 && result.maxBytes <= 32768);
	samples[0].evidence.releases[0].release.rawBody = "x".repeat(32768);
	await assert.rejects(preflightHoldout(samples, freeze), /holdout_worker_interrupted/);
	assert.equal(network.mock.callCount(), 0);
});

test("200 public requests use the line schema, reserve before sending, cap concurrency and resume without replaying a single ID", async (t) => {
	const { samples, dir, wire } = prepare(t);
	let active = 0,
		peak = 0,
		confirmedTariff = 0;
	const posts = new Set<string>();
	const count = { completed: 0, failed: 0, remaining: 200 };
	const request: typeof fetch = async (url, init) => {
		if (url === "https://www.siliconflow.cn/pricing") {
			assert.equal(init?.headers, undefined);
			confirmedTariff++;
			return Response.json(tariff);
		}
		assert.equal(url, "https://api.siliconflow.cn/v1/chat/completions");
		assert.equal(init?.redirect, "error");
		const body = JSON.parse(String(init?.body));
		assert.equal(body.model, flashModel);
		assert.equal(body.max_tokens, 2048);
		assert.equal(body.thinking_budget, 1024);
		assert.equal(body.temperature, 0);
		assert.equal(body.tools, undefined);
		assert.equal(body.response_format.json_schema.name, "release_lines");
		const { repository, releases } = JSON.parse(body.messages[1].content);
		const id = repository.split("-").at(-1);
		assert.deepEqual(releases[0].lines, [
			[1, `## ${id}`],
			[2, "- Removed handle."],
		]);
		assert(!posts.has(id));
		const latest = JSON.parse(readFileSync(wire, "utf8").trimEnd().split("\n").at(-1) ?? "");
		assert.equal(latest.id, id);
		assert.equal(latest.kind, "reserved");
		assert.equal(latest.bodySha256, sha(String(init?.body)));
		assert(latest.spentBeforeMicroCny + reserve <= 20_000_000);
		posts.add(id);
		peak = Math.max(peak, ++active);
		await new Promise((resolve) => setTimeout(resolve, id === "H001" ? 12 : 1));
		active--;
		if (id === "H007") return stream(normal, 90);
		return stream();
	};
	const summary = await dispatchHoldout(dir, samples, "fake-secret", freeze, {
		request,
		concurrency: 5,
		onProgress: (p) => Object.assign(count, p),
	});
	assert.equal(summary.stop, null);
	assert.equal(peak, 5);
	assert.equal(posts.size, 200);
	assert.deepEqual(count, { completed: 199, failed: 1, remaining: 0 });
	assert.deepEqual(
		summary.records.map((r) => r.id),
		samples.map((s) => s.id),
	);
	assert.equal(summary.records[6].reason, "invalid_evidence_line");
	assert.equal(summary.records[0].candidate?.changes[0].evidenceSnippet, "- Removed handle.");
	assert.deepEqual(summary.budget, {
		initialMicroCny: prior,
		capMicroCny: 20_000_000,
		estimatedMicroCny: 200 * 80,
		heldMicroCny: 0,
		budgetUsedMicroCny: prior + 200 * 80,
		input: 20_000,
		output: 2000,
		cachedInput: 10_000,
		reasoning: 600,
		knownTokens: 22_000,
		requests: 200,
		knownRequests: 200,
		billedCny: null,
	});
	assert.deepEqual(replayHoldout(dir, samples, freeze), summary);
	assert.deepEqual(await dispatchHoldout(dir, samples, "fake-secret", freeze, { request }), summary);
	assert.equal(confirmedTariff, 1);
	const saved = readFileSync(wire, "utf8");
	assert.doesNotMatch(saved, /fake-secret|Authorization|Bearer|reasoning_content/);
	assert.throws(() => replayHoldout(dir, samples, "2".repeat(64)), /holdout_plan_drift/);
	writeFileSync(wire, saved.replace('"microCny":80', '"microCny":1'));
	assert.throws(() => replayHoldout(dir, samples, freeze), /holdout_journal_drift/);
	writeFileSync(wire, saved.replace('"evidenceSnippet":"- Removed handle."', '"evidenceSnippet":"invented"'));
	assert.throws(() => replayHoldout(dir, samples, freeze), /line_evidence_mismatch/);
});

test("the next maximum-cost reservation cannot cross 20 CNY even with eight simultaneous requests", async (t) => {
	const { samples, dir } = prepare(t);
	let posts = 0;
	const request: typeof fetch = async (_url, init) => {
		if (!init?.method) return Response.json(tariff);
		posts++;
		return stream(max);
	};
	const result = await dispatchHoldout(dir, samples, "fake", freeze, { request, concurrency: 8 });
	const limit = Math.floor((20_000_000 - prior) / reserve);
	assert.equal(result.stop, "insufficient_headroom");
	assert.equal(result.budget.requests, limit);
	assert.equal(result.budget.budgetUsedMicroCny, prior + limit * reserve);
	assert.equal(result.records.filter((r) => r.status === "not_run").length, 200 - limit);
	assert.deepEqual(await dispatchHoldout(dir, samples, "fake", freeze, { request }), result);
	assert.equal(posts, limit);
});

test("a busy writer, tariff change, duplicate ID or non-public sample cannot trigger a paid post", async (t) => {
	const { samples, dir } = prepare(t);
	let posts = 0;
	const seen = Promise.withResolvers<void>();
	const waiting = Promise.withResolvers<Response>();
	const request: typeof fetch = async (_url, init) => {
		if (init?.method) posts++;
		seen.resolve();
		return waiting.promise;
	};
	const opened = dispatchHoldout(dir, samples, "fake", freeze, { request });
	await seen.promise;
	await assert.rejects(dispatchHoldout(dir, samples, "fake", freeze, { request }), InstanceBusyError);
	waiting.resolve(Response.json(tariff.slice(1)));
	await assert.rejects(opened, /unconfirmed_flash_tariff/);
	await assert.rejects(
		dispatchHoldout(dir, samples, "fake", freeze, { request: async () => new Response(null, { status: 503 }) }),
		/tariff_unavailable/,
	);
	const duplicate = [samples[1], ...samples.slice(1)];
	await assert.rejects(dispatchHoldout(dir, duplicate, "fake", freeze, { request }), /invalid_sample_id/);
	samples[0].cohort = "development";
	await assert.rejects(dispatchHoldout(dir, samples, "fake", freeze, { request }), /public_only/);
	assert.equal(posts, 0);
});

test("timeout or stream uncertainty keeps all reservations, three failures pause and a crash cannot replay any slot", async (t) => {
	const { samples, dir, wire } = prepare(t);
	let posts = 0;
	const request: typeof fetch = async (_url, init) => {
		if (!init?.method) return Response.json(tariff);
		switch (++posts) {
			case 1:
				throw new Error("private-server-error");
			case 2:
				return stream(normal, 2, flashModel, "");
			case 3:
				return new Response("private-server-error", { status: 503 });
			default:
				return new Response("private-server-error", { status: 401 });
		}
	};
	const options = { request, concurrency: 1 };
	const first = await dispatchHoldout(dir, samples, "fake", freeze, options);
	assert.equal(first.stop, "consecutive_failures");
	assert.equal(posts, 3);
	assert.equal(first.budget.heldMicroCny, 3 * reserve);
	const saved = readFileSync(wire, "utf8");
	assert.doesNotMatch(saved, /private-server-error/);
	// Lose the third receipt only, as if the process had died after the transport started.
	writeFileSync(wire, `${saved.trimEnd().split("\n").slice(0, -1).join("\n")}\n`);
	const partial = replayHoldout(dir, samples, freeze);
	assert.equal(partial.records[2].reason, "interrupted");
	assert.equal(partial.budget.heldMicroCny, 3 * reserve);
	const again = await dispatchHoldout(dir, samples, "fake", freeze, options);
	assert.equal(again.stop, "provider_blocked");
	assert.equal(posts, 4);
	assert.equal(again.records[2].reason, "interrupted");
	assert.equal(again.records[3].httpStatus, 401);
	assert.equal(again.budget.heldMicroCny, 4 * reserve);
});

test("wrong model, absent terminal usage and impossible receipts halt on the first response", async (t) => {
	for (const reply of [
		() => stream(normal, 2, "another-model"),
		() => stream({}),
		() => stream({ ...normal, total_tokens: 23 }),
		() => stream({ ...normal, prompt_tokens: 100000, total_tokens: 100010 }),
	]) {
		const { samples, dir } = prepare(t);
		const request: typeof fetch = async (_url, init) => (init?.method ? reply() : Response.json(tariff));
		const result = await dispatchHoldout(dir, samples, "fake", freeze, { request, concurrency: 1 });
		assert.equal(result.stop, "provider_blocked");
		assert.equal(result.budget.requests, 1);
		assert.equal(result.budget.heldMicroCny, reserve);
		assert.equal(result.records[0].status, "failed");
	}
});
