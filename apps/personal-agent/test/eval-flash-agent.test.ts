// Exercise the paired Flash adapter with a simulated transport and tampered copies of its outputs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { replayFlashAgent, runFlashAgent } from "../scripts/evaluation/flash-agent.ts";

function answerPositive(turn: number) {
	const packageName = "example-sdk";
	const importPath = "example-sdk/legacy";
	const action = [
		{ name: "read_dependency", args: { packageName } },
		{ name: "fetch_release_range", args: { packageName, targetVersion: "2.0.0" } },
		{ name: "find_symbol_usage", args: { packageName, importPath, exportName: "parse" } },
	][turn - 1];
	if (action)
		return {
			index: 0,
			delta: {
				role: "assistant",
				tool_calls: [
					{
						index: 0,
						id: `call_${turn}`,
						type: "function",
						function: { name: action.name, arguments: JSON.stringify(action.args) },
					},
				],
			},
			finish_reason: "tool_calls",
		};
	const content = JSON.stringify({
		reviewed: ["r1"],
		changes: [
			{
				releaseId: 200,
				evidenceRef: "r1",
				changeType: "removal",
				exportName: "parse",
				importPath,
				evidenceSnippet: "Removed `parse` from `example-sdk/legacy`.",
			},
		],
		locations: [],
	});
	return { index: 0, delta: { role: "assistant", content }, finish_reason: "stop" };
}

test("Flash uses identical first inputs, alternates policies and counts failures in the paired tasks", async (t) => {
	const external = t.mock.method(globalThis, "fetch", () => {
		throw new Error("network forbidden");
	});
	const root = mkdtempSync(join(tmpdir(), "pa-flash-pairs-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	const dir = join(root, "batch");
	const calls: string[] = [];
	const model = "zai-org/GLM-5.3-Flash";
	const observed: {
		model: string;
		temperature: number;
		max_tokens: number;
		enable_thinking: boolean;
		thinking_budget?: number;
		stream: boolean;
		stream_options: { include_usage: boolean };
	}[] = [];
	const requestForRun =
		(id: string): typeof fetch =>
		async (_url, init) => {
			const body = JSON.parse(String(init?.body));
			observed.push(body);
			calls.push(id);
			if (id === "baseline-T1-M0") return Response.json({ error: { message: "DO_NOT_EXPORT" } }, { status: 503 });
			const choice = id.endsWith("-T2-M0")
				? answerPositive(calls.filter((runId) => runId === id).length)
				: { index: 0, delta: { role: "assistant", content: "{}" }, finish_reason: "stop" };
			const chunks = [
				{ model, choices: [choice] },
				{
					model,
					choices: [],
					usage: {
						prompt_tokens: 17,
						completion_tokens: 2,
						total_tokens: 19,
						completion_tokens_details: { reasoning_tokens: 1 },
					},
				},
			];
			return new Response(
				[...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}`), "data: [DONE]", ""].join("\n\n"),
				{ headers: { "Content-Type": "text/event-stream" } },
			);
		};
	const result = await runFlashAgent(dir, "FAKE_DO_NOT_EXPORT", requestForRun);
	assert.equal(result.pairs.length, 12);
	assert.equal(calls.length, 30);
	assert.equal(new Set(calls).size, 24);
	assert.deepEqual(calls.slice(0, 4), ["baseline-T1-M0", "optimized-T1-M0", "optimized-T1-M1", "baseline-T1-M1"]);
	assert.equal(result.baseline.groups.M0.tasks, 6);
	assert.equal(result.optimized.groups.M1.tasks, 6);
	assert.equal(result.baseline.groups.M0.usage.missing, 1);
	assert.equal(result.optimized.groups.M0.usage.missing, 0);
	assert.equal(result.pairs[0].baseline.strict, false);
	assert.equal(result.pairs[0].baseline.reason, "model_error");
	assert.equal(result.pairs[0].optimized.reason, "invalid_schema");
	for (const arm of [result.baseline, result.optimized]) {
		assert.equal(arm.groups.M0.multiStepComplete, 1);
		assert.equal(arm.groups.M0.preferredArguments, 3);
		assert.equal(arm.groups.M0.sent, 9);
	}
	for (const [i, body] of observed.entries()) {
		assert.deepEqual([body.model, body.temperature, body.max_tokens], [model, 0, 2048]);
		assert.deepEqual([body.enable_thinking, body.stream, body.stream_options.include_usage], [false, true, true]);
		assert.equal(body.thinking_budget, calls[i].startsWith("optimized-") ? 1024 : undefined);
	}
	assert.doesNotMatch(JSON.stringify(observed), /DO_NOT_EXPORT|no_matching_import|exact_match|T1-M0/);
	const read = (file: string) => readFileSync(join(dir, file), "utf8");
	for (const file of ["attempts.jsonl", "observations.jsonl", "expected-runs.json", "pairs.json"])
		assert.doesNotMatch(read(file), /DO_NOT_EXPORT/);
	const plan = JSON.parse(read("expected-runs.json"));
	assert.deepEqual(
		plan.rows.slice(0, 2).map((r: { config: { requestTimeoutMs: number } }) => r.config.requestTimeoutMs),
		[45000, 90000],
	);
	assert.deepEqual(replayFlashAgent(dir), result);
	await assert.rejects(runFlashAgent(dir, "FAKE_DO_NOT_EXPORT", requestForRun), /EEXIST/);
	assert.equal(calls.length, 30);
	const file = "observations.jsonl";
	const rows = read(file).trimEnd().split("\n");
	rows[0] = JSON.stringify({ ...JSON.parse(rows[0]), firstInputSha256: "f".repeat(64) });
	const contents = `${rows.join("\n")}\n`;
	writeFileSync(join(dir, file), contents);
	assert.throws(() => replayFlashAgent(dir), /checksums differ/);
	const sums = JSON.parse(read("checksums.json"));
	sums[file] = createHash("sha256").update(contents).digest("hex");
	writeFileSync(join(dir, "checksums.json"), JSON.stringify(sums));
	assert.throws(() => replayFlashAgent(dir), /Initial prompts or tools differ/);
	assert.equal(external.mock.callCount(), 0);
});
