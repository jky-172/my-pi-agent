// Compare simulated Flash requests under both schemas, retaining failures in the planned cohort.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { replayFlashDiagnostic, runFlashDiagnostic } from "../scripts/evaluation/flash-diagnostic.ts";
import { runFlashExtraction } from "../scripts/evaluation/flash-extraction.ts";
import { sha } from "../scripts/evaluation/inputs.ts";
import { flashModel } from "../src/agent/model.ts";

test("the Flash diagnostic uses only the nine optimized inputs and restores the exact primary schema", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => {
		throw new Error("network forbidden");
	});
	const root = mkdtempSync(join(tmpdir(), "pa-flash-diagnostic-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	const primary = join(root, "extraction");
	const probe = join(root, "diagnostic");
	const calls: string[] = [];
	const diagnosticBodies: string[] = [];
	const requestForRun =
		(id: string): typeof fetch =>
		async (_url, init) => {
			assert(typeof init?.body === "string");
			const body = JSON.parse(init.body);
			const field = body.response_format.json_schema.schema.properties.changes.items.properties.evidenceSnippet;
			const diagnostic = field.pattern === undefined;
			if (diagnostic) {
				assert.equal(body.thinking_budget, 1024);
				assert.equal(body.model, flashModel);
				assert.equal(body.max_tokens, 2048);
				assert.doesNotMatch(init.body, /DO_NOT_EXPORT|expectedOutcome|annotationReason/);
				calls.push(id);
				diagnosticBodies.push(sha(init.body));
			}
			const changes = id.endsWith("-clipboardy")
				? [
						{
							changeType: "breaking",
							releaseId: 126198348,
							evidenceRef: "r1",
							evidenceSnippet: diagnostic ? "- Require Node.js 18  d417dc0" : "R",
							exportName: null,
							importPath: null,
						},
					]
				: [];
			const content =
				diagnostic && id === "optimized-120" ? "{}" : JSON.stringify({ reviewed: ["r1"], changes, locations: [] });
			const chunks = [
				{
					model: flashModel,
					choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
				},
				{ model: flashModel, choices: [], usage: { prompt_tokens: 17, completion_tokens: 2, total_tokens: 19 } },
			];
			return new Response([...chunks.map((c) => `data: ${JSON.stringify(c)}`), "data: [DONE]", ""].join("\n\n"), {
				headers: { "Content-Type": "text/event-stream" },
			});
		};
	await runFlashExtraction(primary, "DO_NOT_EXPORT", requestForRun);
	const primaryPath = join(primary, "attempts.jsonl");
	const saved = readFileSync(primaryPath, "utf8");
	const result = await runFlashDiagnostic(probe, "DO_NOT_EXPORT", requestForRun);
	assert.deepEqual(
		calls,
		["200", "110", "120", "150", "387316667", "urql", "rest-hooks", "clipboardy", "octokit"].map(
			(id) => `optimized-${id}`,
		),
	);
	assert.deepEqual(
		result.pairs.map((p) => p.bodySha256),
		diagnosticBodies,
	);
	assert.equal(result.original.parsed, 9);
	assert.equal(result.diagnostic.parsed, 8);
	assert.equal(result.original.singleCharacter, 1);
	assert.equal(result.diagnostic.singleCharacter, 0);
	assert.equal(result.matched.ids.length, 8);
	assert.equal(result.diagnostic.legacy.lost, 1);
	assert.equal(result.diagnostic.revised.lost, 0);
	assert.equal(result.diagnostic.revised.rows.length, 9);
	assert.equal(result.diagnostic.revised.rows[2].reason, "invalid_schema");
	assert.equal(result.original.legacy.rows[7].raw?.fp, 1);
	assert.equal(result.diagnostic.revised.rows[7].checked?.tp, 1);
	assert.equal(result.diagnostic.revised.sealed.status, "not_run");
	assert.deepEqual(await replayFlashDiagnostic(probe), result);
	assert.equal(readFileSync(primaryPath, "utf8"), saved);
	await assert.rejects(runFlashDiagnostic(probe, "DO_NOT_EXPORT", requestForRun), /EEXIST/);
	const path = join(probe, "attempts.jsonl");
	const raw = readFileSync(path, "utf8");
	assert.doesNotMatch(raw, /DO_NOT_EXPORT/);
	const lines = raw.trimEnd().split("\n");
	lines[0] = JSON.stringify({ ...JSON.parse(lines[0]), inputSha256: "a".repeat(64) });
	writeFileSync(path, `${lines.join("\n")}\n`);
	await assert.rejects(replayFlashDiagnostic(probe), /input drift/);
	const main = saved.trimEnd().split("\n");
	main[1] = JSON.stringify({ ...JSON.parse(main[1]), bodySha256: "b".repeat(64) });
	writeFileSync(primaryPath, `${main.join("\n")}\n`);
	await assert.rejects(
		runFlashDiagnostic(join(root, "drift"), "DO_NOT_EXPORT", requestForRun),
		/wire validation failed/,
	);
	assert.equal(calls.length, 9);
	assert.equal(network.mock.callCount(), 0);
});
