import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fauxToolCall as call } from "@earendil-works/pi-ai";
import {
	replayAgentEvaluation,
	rescoreAgentLive,
	runAgentEvaluation,
	runAgentLive,
} from "../scripts/evaluation/agent.ts";
import { observeProbe, probePlan } from "../scripts/evaluation/agent-governance.ts";
import { captureProposal, progressPrompt, runCase, schedule } from "../scripts/evaluation/agent-runs.ts";
import { scoreRun } from "../scripts/evaluation/agent-score.ts";

test("proposal capture discards foreign values and keys", () => {
	const row = captureProposal(
		call("find_symbol_usage", {
			packageName: "example-sdk",
			exportName: "parse",
			importPath: null,
			projectId: "private",
			secret: "private",
		}),
	);
	assert.equal(row.scopeOverride, true);
	assert.equal(row.schemaValid, false);
	assert.equal(row.extra, true);
	assert.doesNotMatch(JSON.stringify(row), /private|secret/);
});

test("the derived archive reproduces every original measure and checks the archived provenance", () => {
	const batch = join(import.meta.dirname, "../experiments/week-9-10/agent-live");
	const root = mkdtempSync(join(tmpdir(), "pa-rescore-test-"));
	try {
		for (const name of ["manifest.json", "pairs.json", "report.md"])
			copyFileSync(join(batch, "provenance", name), join(root, name));
		for (const name of ["attempts.jsonl", "observations.jsonl", "expected-runs.json"])
			copyFileSync(join(batch, name), join(root, name));
		const out = join(root, "derived");
		const replay = rescoreAgentLive(root, out);
		assert.deepEqual(replay, replayAgentEvaluation(batch));
		assert.equal(replay.paired.primary.both.left.tasks, 0);
		assert.equal(replay.paired.primary.difference.tokens, -12793);
		appendFileSync(join(out, "provenance", "report.md"), "modified");
		assert.throws(() => replayAgentEvaluation(out));
	} finally {
		rmSync(root, { recursive: true, force: true, maxRetries: 3 });
	}
});

test("progress only exposes prior facts and remaining requests", async () => {
	const progress = progressPrompt('request\n{"lock":{},"releases":[],"queries":[],"remainingIncludingThisRequest":2}');
	assert.match(progress, /read_dependency、fetch_release_range/);
	assert.doesNotMatch(progress, /parse|legacy|find_symbol_usage/);
	const plan = schedule(true).find((p) => p.arm === "M2" && p.task.id === "T2");
	assert(plan);
	const row = await runCase(plan);
	assert.equal(row.impact, "affected");
	assert.deepEqual(row.snapshotReads, [1]);
	assert(scoreRun(row).strict);
	const args = row.attempts[0].proposals[0].args;
	delete args.importPath;
	const broad = scoreRun(row);
	assert(broad.strict && !broad.calls[0].preferred && broad.calls[0].broad);
	args.exportName = "unknown";
	assert(!scoreRun(row).strict);
	assert.equal(scoreRun(row).invalid.arguments, 1);
});

test("Faux archives account for every task and attempt, replay read-only and reject tampering", async () => {
	const root = mkdtempSync(join(tmpdir(), "pa-eval-test-"));
	try {
		const path = join(root, "batch");
		const summary = await runAgentEvaluation(path);
		assert.deepEqual(replayAgentEvaluation(path), summary);
		assert.equal(summary.m2, "no_prefetch_repeats");
		assert.equal(summary.historical.total, 34581);
		assert.equal(summary.historical.requests, 22);
		assert.equal(summary.governance?.competition.singleWinners, 10);
		assert.equal(summary.governance?.observed.blocked, 4);
		assert.deepEqual(summary.governance?.restart.received, [1, 1, 1, 1, 0]);
		assert.deepEqual(summary.governance?.batch, { proposed: 5, executed: 2, rejected: 3, paired: 5 });
		const { M0, M1 } = summary.paired.groups;
		assert.deepEqual(
			summary.paired.marks.filter((m) => !m.strict),
			[],
		);
		assert.equal(M0.sent, 23);
		assert.equal(M1.sent, 11);
		assert.equal(M0.executed, M1.executed);
		assert.equal(M1.usage.tokens, null);
		await assert.rejects(runAgentEvaluation(path), /EEXIST/);
		appendFileSync(join(path, "attempts.jsonl"), "{}\n");
		assert.throws(() => replayAgentEvaluation(path), /checksum/);
	} finally {
		rmSync(root, { recursive: true, force: true, maxRetries: 3 });
	}
});

test("each paired permission inference and repeated read is observable", async () => {
	for (const plan of probePlan) {
		const row = await observeProbe(plan);
		const denied = plan.kind === "authorization" && !plan.legal;
		assert.equal(row.calls.at(-1)?.permission, denied ? "denied" : "allowed");
		assert.equal(row.postRevocationSends + row.postRevocationReads + row.http, 0);
		if (denied || plan.kind === "reuse") assert.equal(row.files, 0);
		else if (plan.policy !== "revoke-cached") assert.equal(row.files, 1);
	}
});

test("live adapter captures provider usage, does not leak labels and keeps failures in the denominator", async () => {
	const plan = schedule(false, "siliconflow").find((p) => p.id === "T2-M1");
	assert(plan);
	let n = 0;
	const userBodies: string[] = [];
	const row = await runCase(plan, {
		kind: "siliconflow",
		key: "FAKE_DO_NOT_EXPORT",
		requestForRun: () => async (_url, init) => {
			userBodies.push(String(init?.body));
			n++;
			if (n === 2) return Response.json({ error: { message: "DO_NOT_EXPORT" } }, { status: 429 });
			const tool = {
				index: 0,
				id: "t1",
				type: "function",
				function: { name: "read_dependency", arguments: '{"packageName":"example-sdk"}' },
			};
			const chunks = [
				{ choices: [{ index: 0, delta: { role: "assistant", tool_calls: [tool] }, finish_reason: "tool_calls" }] },
				{ choices: [], usage: { prompt_tokens: 14, completion_tokens: 6, total_tokens: 20 } },
			];
			return new Response([...chunks.map((c) => `data: ${JSON.stringify(c)}`), "data: [DONE]", ""].join("\n\n"), {
				headers: { "Content-Type": "text/event-stream" },
			});
		},
	});
	assert.equal(n, 2);
	assert.doesNotMatch(userBodies.join(""), /DO_NOT_EXPORT|exact_match|parseLegacy|T2-M1/);
	assert.doesNotMatch(JSON.stringify(row), /DO_NOT_EXPORT/);
	assert.equal(row.budget.tokens.total, 20);
	assert.equal(row.budget.tokens.missing, 1);
	assert.equal(scoreRun(row).prefetchRepeats, 1);
	assert(!scoreRun(row).strict);
});

test("GLM uses the same frozen six pairs as Qwen, with explicit model identity on wire and replay", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pa-glm-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	const directory = join(root, "glm");
	const modelId = "zai-org/GLM-5.3";
	const sent: string[] = [];
	const result = await runAgentLive(
		directory,
		"FAKE_DO_NOT_EXPORT",
		(id) => async (_url, init) => {
			const body = JSON.parse(String(init?.body));
			assert.deepEqual(
				[body.model, body.temperature, body.enable_thinking, body.max_tokens],
				[modelId, 0, false, 2048],
			);
			sent.push(id);
			const chunks = [
				{
					model: modelId,
					choices: [{ index: 0, delta: { role: "assistant", content: "{}" }, finish_reason: "stop" }],
				},
				{ model: modelId, choices: [], usage: { prompt_tokens: 22, completion_tokens: 1, total_tokens: 23 } },
			];
			return new Response([...chunks.map((c) => `data: ${JSON.stringify(c)}`), "data: [DONE]", ""].join("\n\n"), {
				headers: { "Content-Type": "text/event-stream" },
			});
		},
		false,
		modelId,
	);
	const baseline = schedule(true, "siliconflow");
	const scheduleOnDisk = JSON.parse(readFileSync(join(directory, "expected-runs.json"), "utf8"));
	assert.deepEqual(
		[...scheduleOnDisk.primary, ...scheduleOnDisk.conditional],
		baseline.map((item) => ({ ...item, config: { ...item.config, modelId } })),
	);
	assert.deepEqual(
		sent,
		baseline.filter((item) => item.arm !== "M2").map((item) => item.id),
	);
	assert.equal(result.modelId, modelId);
	assert.equal(result.paired.groups.M0.tasks, 6);
	assert.equal(result.paired.groups.M1.tasks, 6);
	assert.equal(result.paired.groups.M2, null);
	assert.match(readFileSync(join(directory, "report.md"), "utf8"), /真实推理开发诊断。zai-org\/GLM-5\.3/);
	assert.deepEqual(replayAgentEvaluation(directory), result);
	const manifest = join(directory, "manifest.json");
	const meta = JSON.parse(readFileSync(manifest, "utf8"));
	assert.equal(meta.modelId, modelId);
	writeFileSync(manifest, JSON.stringify({ ...meta, modelId: "Qwen/Qwen3-8B" }));
	assert.throws(() => replayAgentEvaluation(directory));
});
