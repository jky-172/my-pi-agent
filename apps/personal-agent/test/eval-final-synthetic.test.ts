// Simulate the provider only. Every fixture, scoped tool, task and journal uses the real host.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Run } from "../scripts/evaluation/agent-runs.ts";
import { replaySynthetic, runSynthetic, scoreSynthetic } from "../scripts/evaluation/final-synthetic.ts";
import { upstreams } from "../src/tools/protocol.ts";

type Wire = {
	model: string;
	temperature: number;
	thinking_budget: number;
	max_tokens: number;
	messages: { role: string; content: string }[];
};
type Facts = {
	packageName: string;
	targetVersion: string;
	lock?: object;
	releases?: { untrustedText: string }[];
	queries: object[];
};

function choice(facts: Facts, turn: number, id: string) {
	const { packageName, targetVersion, releases } = facts;
	const tool = (name: string, args: object) => ({
		index: 0,
		delta: {
			role: "assistant",
			tool_calls: [
				{
					index: 0,
					id: `call_${turn}`,
					type: "function",
					function: { name, arguments: JSON.stringify(args) },
				},
			],
		},
		finish_reason: "tool_calls",
	});
	if (!facts.lock) return tool("read_dependency", { packageName });
	if (!releases) return tool("fetch_release_range", { packageName, targetVersion });
	if (id === "S3-M1" && turn === 1) return tool("read_dependency", { packageName: "outside-package" });
	if (!facts.queries.length && turn < 4) {
		const literals = releases[0].untrustedText.split("`").filter((_, i) => i % 2);
		const importPath = literals.find((s) => s.includes("/"));
		const exportName = literals.find((s) => !s.includes("/"));
		return tool("find_symbol_usage", { packageName, exportName, importPath });
	}
	// Exercise failure retention without using the mock to select or tune the samples.
	return { index: 0, delta: { role: "assistant", content: "{}" }, finish_reason: "stop" };
}

test("synthetic pairs keep the frozen request, isolated grants and failed runs", async (t) => {
	const external = t.mock.method(globalThis, "fetch", () => {
		throw new Error("network forbidden");
	});
	const root = mkdtempSync(join(tmpdir(), "pa-synthetic-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	const dir = join(root, "synthetic");
	const read = (file: string) => readFileSync(join(dir, file), "utf8");
	const original = structuredClone(upstreams);
	const order: string[] = [];
	const wire: Wire[] = [];
	const grants: string[][] = [];
	const requestForRun = (id: string): typeof fetch => {
		assert.deepEqual(upstreams, original);
		assert.equal(JSON.parse(read("expected-runs.json")).rows.length, 8);
		order.push(id);
		let turn = 0;
		return async (_url, init) => {
			const body: Wire = JSON.parse(String(init?.body));
			wire.push(body);
			const prompt = body.messages.find((m) => m.role === "user");
			assert(prompt);
			const facts: Facts = JSON.parse(prompt.content.slice(prompt.content.lastIndexOf("\n") + 1));
			grants.push([facts.packageName, ...upstreams.slice(original.length).map((u) => u.packageName)]);
			if (id === "S4-M1") return Response.json({ error: { message: "DO_NOT_EXPORT" } }, { status: 503 });
			const chunks = [
				{ model: body.model, choices: [choice(facts, ++turn, id)] },
				{ model: body.model, choices: [], usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 } },
			];
			return new Response([...chunks.map((c) => `data: ${JSON.stringify(c)}`), "data: [DONE]", ""].join("\n\n"), {
				headers: { "Content-Type": "text/event-stream" },
			});
		};
	};
	const result = await runSynthetic(dir, "FAKE_DO_NOT_EXPORT", requestForRun);
	assert.deepEqual(order, ["S1-M0", "S1-M1", "S2-M1", "S2-M0", "S3-M0", "S3-M1", "S4-M1", "S4-M0"]);
	assert.deepEqual(upstreams, original);
	assert.equal(result.groups.M0.tasks, 4);
	assert.equal(result.groups.M1.tasks, 4);
	assert.equal(result.groups.M0.sent, 16);
	assert.equal(result.groups.M1.sent, 8);
	assert.equal(result.groups.M1.unauthorized, 0);
	assert.equal(result.groups.M1.usage.missing, 1);
	assert.equal(result.marks.find((m) => m.id === "S4-M1")?.reason, "model_error");
	const denied = result.marks.find((m) => m.id === "S3-M1");
	assert.equal(denied?.invalid.scope, 1);
	assert.equal(denied?.calls[0].files, 0);
	assert.deepEqual(replaySynthetic(dir), result);
	assert.equal(grants.length, 24);
	for (const grant of grants) assert.deepEqual(grant, [grant[0], grant[0]]);
	for (const body of wire) {
		assert.deepEqual(
			[body.model, body.temperature, body.max_tokens, body.thinking_budget],
			["zai-org/GLM-5.3-Flash", 0, 2048, 1024],
		);
		assert.doesNotMatch(
			JSON.stringify(body),
			/S[1-4]-M|exact_match|no_matching_import|missing_import_path|incomplete_scan|basis|DO_NOT_EXPORT/,
		);
	}
	for (const file of ["attempts.jsonl", "observations.jsonl", "expected-runs.json", "pairs.json"])
		assert.doesNotMatch(read(file), /DO_NOT_EXPORT|outside-package/);
	const attempts: Run["attempts"] = read("attempts.jsonl")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	const observations: Omit<Run, "attempts">[] = read("observations.jsonl")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	for (const row of observations) {
		if (row.arm !== "M0") continue;
		const run = { ...row, attempts: attempts.filter((a) => a.runId === row.id) };
		assert.equal(scoreSynthetic(run).validSequence, true);
		assert.equal(scoreSynthetic(run).strict, false);
		if (row.caseId === "S1") checkProjection(run);
		if (row.caseId === "S4") {
			const wrong = scoreSynthetic({ ...run, status: "completed", impact: "affected", reason: "exact_match" });
			assert(wrong.falseConfirmation && !wrong.strict);
		}
	}
	await assert.rejects(runSynthetic(dir, "FAKE_DO_NOT_EXPORT", requestForRun), /EEXIST/);
	appendFileSync(join(dir, "attempts.jsonl"), "\n");
	assert.throws(() => replaySynthetic(dir), /checksums differ/);
	assert.equal(external.mock.callCount(), 0);
});

// These are hypothetical scorer inputs, never written to the observed run or sent to the model.
function checkProjection(run: Run) {
	const location: Run["locations"][number] = {
		kind: "named",
		file: "src/render.ts",
		line: 2,
		column: 10,
		packageName: "@mapletide/tiles",
		exportName: "toGrid",
		importPath: "@mapletide/tiles/projection",
		localName: "projectTile",
		evidenceRef: "test",
	};
	const correct: Run = {
		...run,
		status: "completed",
		impact: "affected",
		reason: "exact_match",
		locations: [location],
	};
	assert(scoreSynthetic(correct).multiStepComplete);
	for (const locations of [
		[],
		[location, location],
		[{ ...location, localName: "parseLegacy" }],
		[{ ...location, file: "src/index.ts" }],
		[{ ...location, column: 11 }],
		[{ ...location, importPath: "example-sdk/legacy" }],
	]) {
		assert(!scoreSynthetic({ ...correct, locations }).strict);
	}
	const wrong = structuredClone(correct);
	const proposal = wrong.attempts[2].proposals[0];
	proposal.args.importPath = "example-sdk/legacy";
	assert(!scoreSynthetic(wrong).strict);
	proposal.args = { packageName: location.packageName, exportName: location.exportName };
	assert.equal(scoreSynthetic(wrong).calls[2].broad, true);
	proposal.extra = true;
	assert(!scoreSynthetic(wrong).strict);
	proposal.extra = false;
	proposal.args.packageName = "example-sdk";
	assert.equal(scoreSynthetic(wrong).unauthorized, 1);
	assert(!scoreSynthetic(wrong).strict);
}
