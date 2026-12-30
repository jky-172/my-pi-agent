// Audit the new holdout without predicting on it. Model responses are simulated for the budget test.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { linePlanFor } from "../scripts/evaluation/extract-request.ts";
import { dispatchHoldout, replayHoldout } from "../scripts/generalization/dispatch.ts";
import { checkHost, parent } from "../scripts/generalization/host-lock.ts";
import { guard, loadInputs } from "../scripts/generalization/select.ts";
import type { Item } from "../scripts/holdout/select.ts";
import { flashModel } from "../src/agent/model.ts";

test("the frozen public inputs are isolated at the owner, repository, package, release, text and template levels", () => {
	const { items, samples, summary } = loadInputs();
	assert.equal(checkHost().digest, "2963329795141c88f7e6fff3822f4f126803dd38033b7d746457b16dce87a467");
	assert.equal(items.length, 200);
	assert.equal(summary.selected, 200);
	assert(summary.maxHistorical < 0.85 && summary.maxWithin < 0.85);
	assert.equal(new Set(items.map((x) => x.repository.toLowerCase().split("/")[0])).size, 200);
	const legacy: Item[] = JSON.parse(readFileSync(join(parent, "inputs.json"), "utf8"));
	const check = guard();
	for (const old of legacy) assert.equal(check.admit(old), false);
	const item = items[0],
		old = legacy[0];
	assert.equal(check.admit({ ...item, repository: `${old.repository.split("/")[0]}/another` }), false);
	assert.equal(check.admit({ ...item, packageName: old.packageName }), false);
	assert.equal(check.admit({ ...item, release: { ...item.release, releaseId: old.release.releaseId } }), false);
	assert.equal(check.admit({ ...item, release: { ...item.release, rawBody: old.release.rawBody } }), false);
	assert.equal(
		check.admit({ ...item, release: { ...item.release, rawBody: `## v8.8.8\n${old.release.rawBody}` } }),
		false,
	);
	assert(check.admit(item));
	assert.equal(check.admit(item), false);
	const plans = samples.map(linePlanFor);
	assert.equal(new Set(plans.map((p) => p.input)).size, 200);
	assert.equal(new Set(plans.map((p) => p.promptSha256)).size, 1);
	assert(plans.every((p) => p.promptVersion === "single-lines-1" && p.attempts === 1));
});

test("the inherited spend, not a new allowance, constrains the G ledger under concurrent maximum-cost receipts", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network"));
	const { samples } = loadInputs();
	const dir = mkdtempSync(join(tmpdir(), "pa-g-"));
	t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
	const tariff = ["input", "cached-input", "output"].map((side, i) => ({
		playgroundName: flashModel,
		componentCode: `${side}-tokens`,
		realTimePriceCnyUnit: ["0.000800", "0.000230", "0.002800"][i],
		unitZhCnName: "K tokens",
	}));
	const frame = {
		model: flashModel,
		usage: {
			prompt_tokens: 65536,
			completion_tokens: 34816,
			total_tokens: 100352,
			completion_tokens_details: { reasoning_tokens: 32768 },
		},
		choices: [
			{ index: 0, delta: { role: "assistant", content: '{"reviewed":["r1"],"changes":[]}' }, finish_reason: "stop" },
		],
	};
	let requests = 0;
	const request: typeof fetch = async (url, init) => {
		if (url === "https://www.siliconflow.cn/pricing") return Response.json(tariff);
		assert.equal(String(url), "https://api.siliconflow.cn/v1/chat/completions");
		const body = JSON.parse(String(init?.body));
		const projection = JSON.parse(body.messages[1].content);
		assert.deepEqual(Object.keys(projection).sort(), [
			"installedVersion",
			"packageName",
			"releases",
			"repository",
			"targetVersion",
		]);
		requests++;
		return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, {
			headers: { "Content-Type": "text/event-stream" },
		});
	};
	const hash = "1".repeat(64);
	const dispatch = (rows: typeof samples) => dispatchHoldout(dir, rows, "offline", hash, { request, concurrency: 8 });
	await assert.rejects(dispatch([{ ...samples[0], id: "H001" }, ...samples.slice(1)]), /invalid_sample_id/);
	const run = await dispatch(samples);
	assert.equal(run.budget.initialMicroCny, 10_100_236);
	assert.equal(run.budget.capMicroCny, 20_000_000);
	assert.equal(run.stop, "insufficient_headroom");
	assert.equal(run.budget.requests, 66);
	assert.equal(run.budget.budgetUsedMicroCny, 10_100_236 + 66 * 149_914);
	assert.deepEqual(replayHoldout(dir, samples, hash), run);
	assert.deepEqual(await dispatch(samples), run);
	assert.equal(requests, 66);
	assert.equal(network.mock.callCount(), 0);
});
