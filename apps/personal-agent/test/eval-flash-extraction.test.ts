// Every Flash response is projected through both verification versions without further inference.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	replayFlashExtraction,
	replayPreviousHost,
	runFlashExtraction,
} from "../scripts/evaluation/flash-extraction.ts";
import { flashModel } from "../src/agent/model.ts";

test("old GLM outputs isolate the host fix on the same release twice", async () => {
	const regressions = await replayPreviousHost();
	assert.equal(regressions.length, 2);
	for (const row of regressions) {
		assert.equal(row.beforeLost - row.afterLost, 1);
		assert.deepEqual(
			row.changes.map((c) => c.id),
			["clipboardy"],
		);
		const [change] = row.changes;
		assert.deepEqual(change.before, { tp: 0, fp: 0, fn: 1 });
		assert.deepEqual(change.after, { tp: 1, fp: 0, fn: 0 });
		assert.equal(change.accepted?.[0].evidenceLevel, "insufficient");
	}
});

test("paired extraction preserves prompts, failures and versions, then rejects changed inputs", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => {
		throw new Error("network forbidden");
	});
	const root = mkdtempSync(join(tmpdir(), "pa-flash-extraction-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	const directory = join(root, "batch");
	const calls: string[] = [];
	const requestForRun =
		(id: string): typeof fetch =>
		async (_url, init) => {
			assert(typeof init?.body === "string");
			assert(Buffer.byteLength(init.body) <= 32768);
			assert.doesNotMatch(
				init.body,
				/expectedOutcome|annotationReason|ground_truth|SILICONFLOW_API_KEY|Bearer sk-|DO_NOT_EXPORT/,
			);
			const body = JSON.parse(init.body);
			assert.equal(body.model, flashModel);
			assert.equal(body.max_tokens, 2048);
			assert.equal(body.temperature, 0);
			assert.equal(body.enable_thinking, false);
			assert.equal(body.thinking_budget, id.startsWith("optimized-") ? 1024 : undefined);
			assert.equal(body.response_format.type, "json_schema");
			assert(body.response_format.json_schema.schema.properties.changes.items.properties.evidenceSnippet.pattern);
			calls.push(id);
			const changes = id.endsWith("clipboardy")
				? [
						{
							changeType: "breaking",
							evidenceRef: "r1",
							evidenceSnippet: "- Require Node.js 18  d417dc0",
							exportName: null,
							importPath: null,
							releaseId: 126198348,
						},
					]
				: [];
			const content = id === "baseline-200" ? "{}" : JSON.stringify({ changes, locations: [], reviewed: ["r1"] });
			const chunks = [
				{
					model: flashModel,
					choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
				},
				{ model: flashModel, choices: [], usage: { prompt_tokens: 17, completion_tokens: 2, total_tokens: 19 } },
			];
			return new Response(
				[...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}`), "data: [DONE]", ""].join("\n\n"),
				{ headers: { "Content-Type": "text/event-stream" } },
			);
		};
	const result = await runFlashExtraction(directory, "DO_NOT_EXPORT", requestForRun);
	assert.equal(calls.length, 20);
	assert.equal(new Set(calls).size, 20);
	assert.deepEqual(calls.slice(0, 4), ["baseline-200", "optimized-200", "optimized-110", "baseline-110"]);
	for (const arm of [result.baseline, result.optimized]) {
		assert.equal(arm.legacy.falseRejectionRate, 1);
		assert.equal(arm.revised.falseRejectionRate, 0);
		assert.equal(arm.revised.sealed.status, "not_run");
		assert.equal(arm.revised.groups[0].arms[1].planned, arm.legacy.groups[0].arms[0].planned);
	}
	assert.equal(result.baseline.legacy.rows[0].status, "failed");
	assert.equal(result.optimized.revised.rows[0].status, "completed");
	assert.deepEqual(await replayFlashExtraction(directory), result);
	await assert.rejects(runFlashExtraction(directory, "DO_NOT_EXPORT", requestForRun), /EEXIST/);
	const path = join(directory, "attempts.jsonl");
	const raw = readFileSync(path, "utf8");
	assert.doesNotMatch(raw, /DO_NOT_EXPORT/);
	const lines = raw.trimEnd().split("\n");
	lines[1] = JSON.stringify({ ...JSON.parse(lines[1]), inputSha256: "a".repeat(64) });
	writeFileSync(path, `${lines.join("\n")}\n`);
	await assert.rejects(replayFlashExtraction(directory), /Flash input or schema changed/);
	assert.equal(network.mock.callCount(), 0);
});
