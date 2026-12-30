// Independent facts, proposal matching, version isolation and offline cross-replay.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { compareSemantics } from "../scripts/npm-p0/semantic-recheck.ts";
import { candidatePayload, verifierFor } from "../src/agent/candidate-payload.ts";
import { analysisPrompt } from "../src/agent/context.ts";
import { flashModel, settings } from "../src/agent/model.ts";
import { type Candidate, type ClaimDecision, verifyCandidate, verifyUsage } from "../src/agent/verification.ts";
import { assessImpact } from "../src/analysis/impact.ts";
import { changeSchema } from "../src/extraction.ts";

type Claim = Candidate["changes"][number];
const repository = "synthetic/reader";
const original = "- Added header validation to `parseFrame()`.";
const claim: Claim = {
	evidenceRef: "r1",
	releaseId: 130,
	changeType: "behavior",
	exportName: "parseFrame",
	importPath: null,
	evidenceSnippet: original,
};
const wrong = { ...claim, changeType: "breaking" as const };

function check(rawBody: string, changes: Claim[], reviewed = ["r1"], tagName = "v4.0.0") {
	const release = {
		repository,
		rawBody,
		releaseId: 130,
		tagName,
		releaseUrl: `https://example.invalid/${repository}/releases/tag/${tagName}`,
		publishedAt: "2026-02-01T00:00:00Z",
		collectedAt: "2026-02-02T00:00:00Z",
	};
	const context = {
		packageName: "reader",
		repository,
		installedVersion: "3.1.0",
		targetVersion: "4.0.0",
		releases: [{ release, ref: "r1", version: "4.0.0", snapshotRef: "b".repeat(64) }],
		queries: [],
	};
	const decisions: ClaimDecision[] = [];
	const candidate = { reviewed, changes, locations: [] };
	const result = verifyCandidate(candidate, context, "clauses-10", decisions);
	for (const fact of [...result.changes, ...result.independentSymbols]) assert(compile(changeSchema).check(fact));
	return { ...result, decisions, candidate, context };
}

test("empty, mistyped and mismatched proposals produce the same independent fact but no accepted claim", () => {
	const empty = check(original, []);
	assert.deepEqual(empty.independentSymbols, [
		{
			releaseId: 130,
			changeType: "behavior",
			exportName: "parseFrame",
			evidenceLevel: "symbol_only",
			reason: "missing_import_path",
			sourceLocation: { line: 1, column: 3 },
			evidenceSnippet: original.slice(2),
		},
	]);
	for (const proposal of [
		wrong,
		{ ...claim, exportName: "decode" },
		{ ...claim, importPath: "reader" },
		{ ...claim, releaseId: 2 },
		{ ...claim, evidenceRef: "r2" },
		{ ...claim, evidenceSnippet: original.slice(2) },
		{ ...claim, evidenceSnippet: "not in the document" },
	]) {
		const result = check(original, [proposal]);
		assert.deepEqual(result.independentSymbols, empty.independentSymbols);
		assert.equal(result.decisions[0].kind, "rejected");
		assert.deepEqual(result.changes, []);
		assert.deepEqual(result.coverage.omitted, ["r1"]);
		assert(result.issues.includes("omitted_change"));
	}
	const rejected = check(original, [wrong]);
	assert.deepEqual(rejected.decisions, [{ kind: "rejected", reason: "behavior_not_breaking" }]);
	assert.deepEqual(verifyCandidate(rejected.candidate, rejected.context, "clauses-9").independentSymbols, []);
	const issues: string[] = [];
	const usage = verifyUsage(rejected.candidate, rejected.independentSymbols, rejected.context, issues);
	assert.deepEqual(issues, ["missing_usage_query"]);
	assert.equal(assessImpact(rejected.independentSymbols, usage).kind, "uncertain");
});

test("only the correct type and name count, regardless of order, repetition or attribution", () => {
	for (const changes of [
		[wrong, claim],
		[claim, wrong],
		[claim, { ...claim }],
	]) {
		const result = check(original, changes);
		assert.equal(result.changes.length, 1);
		assert.equal(result.decisions.filter((d) => d.kind === "accepted").length, 1);
		assert.deepEqual(result.independentSymbols, []);
		assert.deepEqual(result.coverage.omitted, []);
		assert.equal(result.changes[0].evidenceLevel, "symbol_only");
	}
	const line = "* [#501](https://example.invalid/pull/501) add token validation to `readInt()` (@author)";
	const result = check(`## Fixes\r\n\r\n${line}`, []);
	assert.partialDeepStrictEqual(result.independentSymbols, [
		{ exportName: "readInt", sourceLocation: { line: 3, column: 3 } },
	]);
	assert.equal(check(`${original}\n${line}`, []).independentSymbols.length, 2);
});

test("unreviewed, foreign, ambiguous and qualified statements cannot populate fallback", () => {
	for (const result of [check(original, [claim], []), check(original, [], ["r1"], "v8.0.0")]) {
		assert.deepEqual(result.changes, []);
		assert.deepEqual(result.independentSymbols, []);
	}
	for (const line of [
		"- Added pending validation to `parseFrame()`.",
		"- Added mock validation to `parseFrame()`.",
		"- Added validation to `parser.parseFrame()`.",
		"- Added validation to `default()`.",
		"- Added validation to [`parseFrame()`](https://example.invalid/).",
		"- We did not add validation to `parseFrame()`.",
		"- We will add validation to `parseFrame()`.",
		"- Added validation to `parseFrame()` only in tests.",
		`> ${original}`,
		`    ${original}`,
		`~~~\n${original}\n~~~`,
		`<!--\n${original}\n-->`,
		`${original}\n${original}`,
		`${original}\n  only in tests.`,
		`${original}\n- This change was reverted.`,
		...[
			"Draft",
			"Internal",
			"CI",
			"Dependencies",
			"Roadmap",
			"Examples",
			"Documentation",
			"Tests",
			"Reverted changes",
		].map((h) => `## ${h}\n### Fixes\n${original}`),
	]) {
		const result = check(line, [{ ...claim, evidenceSnippet: line.includes(original) ? original : line }]);
		assert.deepEqual(result.changes, [], line);
		assert.deepEqual(result.independentSymbols, [], line);
	}
});

test("a capture action needs an explicit function subject, shipped scope and concrete data", () => {
	const scoped = "- tokenizer: fully capture escaped tokens";
	const body = "- `tokenizer()` now correctly captures escaped tokens";
	const proposal = { ...claim, exportName: "tokenizer", evidenceSnippet: body };
	const accepted = check(body, [proposal]);
	assert.equal(accepted.changes[0]?.evidenceLevel, "symbol_only");
	assert.deepEqual(check(scoped, [{ ...proposal, evidenceSnippet: scoped }]).decisions, [
		{ kind: "rejected", reason: "unbound_behavior_subject" },
	]);
	for (const line of [
		scoped,
		"- `tokenizer()` fully captures telemetry fields",
		"- `tokenizer()` fully captures things",
		"- `tokenizer()` never fully captures tokens",
		"- `tokenizer()` never fully captures escaped tokens",
		"- `tokenizer()` fully captures tokens only in fixtures",
	]) {
		const result = check(line, [{ ...proposal, evidenceSnippet: line }]);
		assert.deepEqual([...result.changes, ...result.independentSymbols], [], line);
	}
	for (const section of ["Internal", "Tests", "Dependencies", "Roadmap"]) {
		const result = check(`## ${section}\n${body}`, [proposal]);
		assert.deepEqual([...result.changes, ...result.independentSymbols], []);
	}
	assert.deepEqual(check(body, [{ ...proposal, importPath: "reader" }]).changes, []);
	assert.deepEqual(check(body, [{ ...proposal, exportName: "token" }]).changes, []);
});

test("new guidance is opt-in and keeps the bounded batch response schema", () => {
	const env = { PA_MODEL_ID: flashModel, PA_PROMPT_VERSION: "upgrade-5" };
	const current = settings("siliconflow", "prepared", env);
	const config = settings("siliconflow", "prepared", { ...env, PA_FLASH_SCHEMA: "semantic-10" });
	assert.equal(verifierFor(current), "clauses-9");
	assert.equal(verifierFor(config), "clauses-10");
	assert.deepEqual(candidatePayload(current, ["r1"])({}), candidatePayload(config, ["r1"])({}));
	assert.equal(analysisPrompt("upgrade-5", "lines", verifierFor(current)), analysisPrompt("upgrade-5", "lines"));
	assert.match(analysisPrompt("upgrade-5", "lines", verifierFor(config)), /可观察变化用 behavior/);
	assert.throws(() =>
		settings("siliconflow", "prepared", { ...env, PA_FLASH_SCHEMA: "semantic-10", PA_PROMPT_VERSION: "upgrade-4" }),
	);
});

test("two real frozen runs isolate proposal changes and verifier changes without network access", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("network forbidden"));
	const { prior, current, citations, dropped, corroboration } = await compareSemantics();
	assert.equal(network.mock.callCount(), 0);
	assert.equal(current.notes.length, 7);
	assert.deepEqual(
		prior.counts.map((c) => [c.proposals, c.accepted, c.independent]),
		[
			[6, 0, 0],
			[6, 1, 0],
			[6, 1, 0],
		],
	);
	assert.deepEqual(
		current.counts.map((c) => [c.proposals, c.accepted, c.independent]),
		[
			[9, 0, 0],
			[9, 0, 0],
			[9, 0, 1],
		],
	);
	assert.equal(citations.filter((c) => c.kind === "identical").length, 4);
	assert.equal(citations.filter((c) => c.kind === "changed").length, 2);
	assert.equal(citations.filter((c) => c.kind === "added").length, 3);
	assert.deepEqual(dropped, []);
	assert.equal(current.arms.c10.impact.kind, "uncertain");
	assert.deepEqual(current.arms.c10.changes, prior.arms.c9.changes);
	assert.deepEqual(current.arms.c10.changes, current.empty.changes);
	assert.deepEqual(current.arms.c10.coverage.omitted, ["r5"]);
	assert(current.arms.c10.issues.includes("unverified_change"));
	assert(current.arms.c10.issues.includes("independent_symbol_evidence"));
	assert.equal(current.arms.c10.usage.queries.length, 1);
	assert.deepEqual(current.arms.c10.usage.imports, []);
	assert.equal(corroboration.comparisons.filter((c) => c.bodyChanged).length, 2);
	assert.equal(corroboration.comparisons.length, 4);
});
