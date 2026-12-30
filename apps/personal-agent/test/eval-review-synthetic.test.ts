// Use temporary copies of the earlier public fixtures. The independent review inputs are never opened.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { replayReviewSynthetic, replaySynthetic, runReviewSynthetic } from "../scripts/evaluation/final-synthetic.ts";
import type { parseCandidate } from "../src/agent/verification.ts";

const previous = join(import.meta.dirname, "../experiments/flash-final");
const proposal = {
	reviewed: ["r1"],
	changes: [
		{
			releaseId: 71501,
			evidenceRef: "r1",
			changeType: "removal",
			exportName: "toGrid",
			importPath: "@mapletide/tiles/projection",
			evidenceSnippet: "The `toGrid` export was removed from `@mapletide/tiles/projection`.",
		},
	],
	locations: [],
};

function answer(id: string, turn: number) {
	const finish = (content: string) => ({
		index: 0,
		delta: { role: "assistant", reasoning_content: "SECRET_THOUGHT", content },
		finish_reason: "stop",
	});
	if (id === "S1-M0" || id === "S1-M1") {
		const packageName = "@mapletide/tiles";
		// M1 starts with the dependency and release facts already prepared by the host.
		const action = [
			{ name: "read_dependency", args: { packageName } },
			{ name: "fetch_release_range", args: { packageName, targetVersion: "4.0.0" } },
			{
				name: "find_symbol_usage",
				args: { packageName, exportName: "toGrid", importPath: proposal.changes[0].importPath },
			},
		][turn - 1 + (id === "S1-M1" ? 2 : 0)];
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
		return finish(JSON.stringify(proposal));
	}
	if (id === "S2-M1") return finish(turn === 1 ? "DRAFT_ONLY" : "RAW_FAILURE");
	if (id === "S3-M1") return finish('{"extra":"RAW_FAILURE"}');
	return finish('{"reviewed":["r1"],"changes":[],"locations":[]}');
}

test("review plans commit their own fixtures and archive only structured final proposals", async (t) => {
	const external = t.mock.method(globalThis, "fetch", () => {
		throw new Error("network forbidden");
	});
	const root = mkdtempSync(join(tmpdir(), "pa-synthetic-review-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	const dir = join(root, "batch");
	const read = (file: string) => readFileSync(join(dir, file), "utf8");
	const digests: Record<string, string> = {};
	for (const file of ["inputs.json", "labels.json"]) {
		const target = join(root, file);
		copyFileSync(join(previous, "synthetic-input", file), target);
		appendFileSync(target, "\n");
		digests[file] = createHash("sha256").update(readFileSync(target)).digest("hex");
	}
	const wire: { id: string; body: string; terminal: boolean }[] = [];
	const requestForRun = (id: string): typeof fetch => {
		const plan = JSON.parse(read("expected-runs.json"));
		assert.deepEqual(plan.frozen, digests);
		assert.equal(plan.verifier, "clauses-4");
		assert.equal(plan.rows.length, 8);
		for (const { config } of plan.rows)
			assert.deepEqual([config.flashSchema, config.promptVersion], ["early", "upgrade-4"]);
		let turn = 0;
		return async (_url, init) => {
			const body = String(init?.body);
			const { model, response_format, tools } = JSON.parse(body);
			wire.push({ id, body, terminal: response_format?.type === "json_schema" && tools === undefined });
			if (id === "S4-M1") return Response.json({ error: { message: "RAW_FAILURE" } }, { status: 503 });
			const chunks = [
				{ model, choices: [answer(id, ++turn)] },
				{ model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } },
			];
			return new Response([...chunks.map((c) => `data: ${JSON.stringify(c)}`), "data: [DONE]", ""].join("\n\n"), {
				headers: { "Content-Type": "text/event-stream" },
			});
		};
	};
	const result = await runReviewSynthetic(dir, "FAKE_REVIEW_KEY", requestForRun, root);
	assert.equal(result.marks.length, 8);
	assert.deepEqual(replayReviewSynthetic(dir, root), result);
	assert.throws(() => replaySynthetic(dir));
	assert.throws(() => replayReviewSynthetic(join(previous, "synthetic"), root));
	assert.equal(replaySynthetic(join(previous, "synthetic")).marks.length, 8);
	for (const request of wire)
		assert.doesNotMatch(request.body, /DRAFT_ONLY|SECRET_THOUGHT|no_matching_import|exact_match/);
	assert.deepEqual(
		wire.filter((r) => r.id === "S1-M0").map((r) => r.terminal),
		[false, false, false, true],
	);
	assert.deepEqual(
		wire.filter((r) => r.id === "S1-M1").map((r) => r.terminal),
		[false, true],
	);
	assert.deepEqual(
		wire.filter((r) => r.id === "S2-M1").map((r) => r.terminal),
		[false, true],
	);
	const rows: { id: string; candidate: ReturnType<typeof parseCandidate> | null }[] = read("observations.jsonl")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	const candidate = (id: string) => rows.find((r) => r.id === id)?.candidate;
	assert.deepEqual(candidate("S1-M0"), { kind: "ok", value: proposal });
	assert.deepEqual(candidate("S1-M1"), { kind: "ok", value: proposal });
	assert(result.marks.filter((m) => m.caseId === "S1").every((m) => m.multiStepComplete));
	assert.deepEqual(candidate("S2-M1"), { kind: "invalid", reason: "invalid_json" });
	assert.deepEqual(candidate("S3-M1"), { kind: "invalid", reason: "invalid_schema" });
	assert.equal(candidate("S4-M1"), null);
	for (const file of ["attempts.jsonl", "observations.jsonl", "expected-runs.json", "pairs.json"])
		assert.doesNotMatch(read(file), /DRAFT_ONLY|RAW_FAILURE|SECRET_THOUGHT|FAKE_REVIEW_KEY/);
	appendFileSync(join(root, "labels.json"), "\n");
	assert.throws(() => replayReviewSynthetic(dir, root));
	assert.equal(external.mock.callCount(), 0);
});
