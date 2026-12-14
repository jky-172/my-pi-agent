// Hold the upstream response fixed so verifier rejection is measurable without model inference.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { simulatedCandidate } from "../scripts/quality-candidate.ts";
import { loadInputs, score } from "../scripts/score-extraction.ts";
import { type Candidate, parseCandidate, verifyCandidate } from "../src/agent/verification.ts";
import { assessImpact } from "../src/analysis/impact.ts";
import { changeSchema, extractChanges } from "../src/extraction.ts";
import { createUsageSearch } from "../src/tools/find-symbol-usage.ts";
import { toolContext } from "./tool-context.ts";

test("ten complete proposals isolate verification from upstream recall", async (t) => {
	const data = await loadInputs();
	const candidate = simulatedCandidate(data.evidence);
	const parsed = parseCandidate(JSON.stringify(candidate));
	assert.equal(parsed.kind, "ok");
	const raw = score(data, { kind: "raw", changes: candidate.changes });
	assert.partialDeepStrictEqual(raw.summary, { hits: 10, missed: 0, extra: 0, wrongLevel: 0 });
	const result = verifyCandidate(parsed.value, data.evidence);
	t.diagnostic(JSON.stringify({ accepted: result.changes.length, issues: result.issues }));
	assert.equal(result.changes.length, 10);
	assert.deepEqual(result.issues, ["omitted_change", "missing_usage_query", "missing_usage_query"]);
	assert.deepEqual(result.independentSymbols, []);
	const schema = compile(changeSchema);
	const checked = score(data, { kind: "classified", changes: result.changes });
	assert(checked.rows.every((x) => x.difference === "match"));
	for (const [i, change] of result.changes.entries()) {
		assert(schema.check(change));
		const claim = candidate.changes[i];
		assert.equal(change.evidenceSnippet, claim.evidenceSnippet);
		assert.equal(change.evidenceLevel, claim.exportName ? "symbol_only" : "insufficient");
		assert.equal(change.reason, claim.exportName ? "missing_import_path" : "missing_export_name");
		assert.equal(assessImpact([change], result.usage).kind, "uncertain");
	}
	assert.equal(assessImpact(result.changes, result.usage).kind, "uncertain");
});

test("the two rules versions isolate behavior evidence and preserve the original positions", async () => {
	const { evidence } = await loadInputs();
	const release = evidence.releases[1].release;
	const old = extractChanges(release, evidence.packageName, "rules-1");
	assert.deepEqual(
		old.map((c) => c.sourceLocation.line),
		[5, 6, 7],
	);
	assert.equal(old[2].reason, "missing_export_name");
	const current = extractChanges(release, evidence.packageName);
	assert.deepEqual(
		current
			.filter((c) => c.evidenceLevel === "symbol_only")
			.map((c) => [c.sourceLocation.line, c.sourceLocation.column, c.exportName]),
		[
			[7, 3, "$"],
			[16, 3, "execaNode"],
		],
	);
});

function verify(body: string, quote = body) {
	const repository = "synthetic/example-sdk";
	const release = {
		releaseId: 999,
		tagName: "v2.0.0",
		rawBody: body,
		repository,
		releaseUrl: "https://example.invalid/synthetic/example-sdk/releases/tag/v2.0.0",
		publishedAt: "",
		collectedAt: "",
	};
	const input: Candidate = {
		reviewed: ["r1"],
		locations: [],
		changes: [
			{
				releaseId: 999,
				evidenceRef: "r1",
				changeType: "behavior",
				exportName: "parse",
				importPath: null,
				evidenceSnippet: quote,
			},
		],
	};
	return {
		input,
		evidence: {
			packageName: "example-sdk",
			installedVersion: "1.0.0",
			targetVersion: "2.0.0",
			repository,
			releases: [{ release, version: "2.0.0", ref: "r1", snapshotRef: "b".repeat(64) }],
			queries: [],
		},
	};
}

test("other names, phrasings and matching imports cannot prove an upstream path", async (t) => {
	const ctx = toolContext(t, {}, "example-sdk", "project-b");
	const query = await createUsageSearch(ctx).findSymbolUsage({ packageName: "example-sdk", exportName: "parse" });
	assert.equal(query.kind, "ok");
	for (const quote of [
		"Options for `parse` set to `undefined` now use `parse`'s defaults.",
		"Options of `parse` now fall back to its defaults.",
		"Fixed `parse()` failing to read the input when the buffer is empty.",
		"Fix `parse()` not returning the result when the stream closes.",
		"`parse()` now returns an empty list for blank input.",
	]) {
		const { input, evidence } = verify(quote);
		const result = verifyCandidate(input, { ...evidence, queries: [query] });
		assert.deepEqual(result.issues, [], quote);
		assert.equal(result.changes[0]?.evidenceLevel, "symbol_only", quote);
		const impact = assessImpact(result.changes, result.usage);
		assert.equal(impact.kind, "uncertain");
		assert.equal(impact.reason, "missing_import_path");
		assert.equal(impact.candidates?.[0].localName, "parseLegacy");
		input.changes[0].importPath = "example-sdk/legacy";
		const forged = verifyCandidate(input, { ...evidence, queries: [query] });
		assert.deepEqual(forged.issues, ["unsupported_import_path"]);
		assert.equal(forged.changes[0].evidenceLevel, "symbol_only");
		assert.equal(assessImpact(forged.changes, forged.usage).kind, "uncertain");
	}
});

test("option, instance, documentation, denial, vague or incomplete text cannot establish behavior", () => {
	const valid = "`parse()` now returns an empty list for blank input.";
	for (const body of [
		"The `parse` option now defaults to true.",
		"Options of `parse` now use `other`'s defaults.",
		"Fix `stream.parse()` not reading the input when empty.",
		"Fix [`parse()`](docs/api.md) not reading the input when empty.",
		"Fix `parse()` edge cases.",
		"Fix `parse()` and `send()` not running when idle.",
		"`parse()` does not now return an empty list.",
		"`parse()` now returns no change in behavior.",
		`Documentation: ${valid}`,
		`### Documentation\n- ${valid}`,
		`Not true: ${valid}`,
		`\`\`\`md\n${valid}\n\`\`\``,
		`### Future changes\n- ${valid}`,
		`${valid}\nThe behavior of \`parse()\` has not changed.`,
	]) {
		const { input, evidence } = verify(body, body.includes(valid) ? valid : body);
		const result = verifyCandidate(input, evidence);
		assert.deepEqual(result.changes, [], body);
		assert.deepEqual(result.independentSymbols, [], body);
	}
	const { input, evidence } = verify(valid, "`parse()` now returns");
	assert.deepEqual(verifyCandidate(input, evidence).changes, []);
});
