// Matched counterexamples for disputed release facts, independent of the frozen data or labels.
import assert from "node:assert/strict";
import { test } from "node:test";
import { candidatePayload, verifierFor } from "../src/agent/candidate-payload.ts";
import { analysisPrompt } from "../src/agent/context.ts";
import { flashModel, settings } from "../src/agent/model.ts";
import {
	type Candidate,
	type ClaimDecision,
	type VerificationVersion,
	verifyCandidate,
} from "../src/agent/verification.ts";

type Proposal = Candidate["changes"][number];
const revision: VerificationVersion = "clauses-13";

function inspect(
	rawBody: string,
	changeType: Proposal["changeType"] = "breaking",
	exportName: string | null = null,
	version: VerificationVersion = revision,
) {
	const repository = "synthetic/adapter";
	const release = {
		repository,
		releaseId: 705,
		rawBody,
		tagName: "v3.0.0",
		releaseUrl: "https://example.invalid/synthetic/adapter/releases/tag/v3.0.0",
		publishedAt: "2026-01-01T00:00:00Z",
		collectedAt: "2026-01-02T00:00:00Z",
	};
	const evidenceSnippet = rawBody.split("\n").find((l) => l.startsWith("- "));
	assert(evidenceSnippet);
	const context = {
		repository,
		packageName: "adapter",
		installedVersion: "2.9.9",
		targetVersion: "3.0.0",
		releases: [{ ref: "r1", release, version: "3.0.0", snapshotRef: "d".repeat(64) }],
		queries: [],
	};
	const proposal = { changeType, releaseId: 705, evidenceSnippet, exportName, importPath: null, evidenceRef: "r1" };
	const candidate = { reviewed: ["r1"], changes: [proposal], locations: [] };
	const original = structuredClone(candidate);
	const decisions: ClaimDecision[] = [];
	const result = verifyCandidate(candidate, context, version, decisions);
	assert.deepEqual(result, verifyCandidate(candidate, context, version));
	assert.deepEqual(original, candidate);
	assert.equal(decisions.length, 1);
	assert.equal(result.changes.length, decisions[0].kind === "accepted" ? 1 : 0);
	return decisions[0];
}

test("listing a peer alone never proves a mandatory compatibility change", () => {
	const addition = "- Adds bridge to the peer dependencies";
	assert.equal(inspect(addition, "breaking", null, "clauses-12").kind, "accepted");
	for (const text of [
		addition,
		"- Add cache-core as peer dependency",
		"- Added stream to peerDependencies",
		"- Add cache-core as peer dep",
		"- Add cache-core in peerDependncy",
		"- Add cache-core as peer dependency and require release notes",
		"- Add cache-core as peer dependency. Users must update the docs.",
		"- Add the `required` peer dependency field",
		"- Add support for `peerDependencies`",
		"- Adds optional peer dependencies",
		"- Add a peer dependency which is still optional",
		"- This does not require a peer dependency",
		"- Examples require bridge as a peer dependency",
		"### Documentation\n- Bridge is now required as a peer dependency",
		"### Proposed changes\n- Bridge is now required as a peer dependency",
		"- Bridge is now required as a peer dependency\n  only in tests",
		"- Bridge is now required as a peer dependency\n- This change was withdrawn.",
		"- Bridge is now required as a peer dependency\n- The peer is optional.",
		"- Bridge is now required as a peer dependency\n- It remains optional.",
	])
		assert.equal(inspect(text).kind, "rejected", text);
});

test("explicit mandatory peer requirements remain weak and cannot bind an export", () => {
	for (const text of [
		"- Renderer v8 is now required as peer dependency.",
		"- Requires cache-core as a peer dependency",
		"- Consumers must install `@scope/bridge` as a peer dependency",
		"- Added `lib` as a required peer dependency",
	]) {
		assert.partialDeepStrictEqual(inspect(text), { kind: "accepted", evidenceLevel: "insufficient" }, text);
		assert.equal(inspect(text, "breaking", "Renderer").kind, "rejected");
	}
});

test("expected results cannot supply their own completion evidence, even with a change heading", () => {
	assert.equal(inspect("- Output should always return a list", "behavior", null, "clauses-12").kind, "accepted");
	for (const text of [
		"- Output should always return a list",
		"- Decoded headers should not contain whitespace",
		"- The worker shouldn't crash when the platform is missing",
		"- Renderers should reject invalid records",
		"- The parser should return a warning when an input is absent",
		"- A parameter should be optional (incorrect declaration)",
		"- A queue should be reset after a timeout",
		"- Fix: this should fix header parsing",
	]) {
		assert.deepEqual(
			inspect(`## Patch Changes\n${text}`, "behavior"),
			{
				kind: "rejected",
				reason: "unconfirmed_delivery",
			},
			text,
		);
	}
	for (const line of [
		"- The renderer now rejects malformed values",
		"- Fix missing input causing a crash in the worker",
		"- Fixed expect and should checks reporting warnings when strict mode is enabled",
		"- fix(parser): decode should handle lines with empty fields",
		"- The queue is now reset after a timeout",
		"- The parser now rejects the literal `should` instead of `must`",
	])
		assert.equal(inspect(line, "behavior").kind, "accepted", line);
	assert.deepEqual(inspect("## Patch Changes\n- Fixed: headers should contain an id\n  only in tests", "behavior"), {
		kind: "rejected",
		reason: "citation_out_of_scope",
	});
	assert.equal(
		inspect("## Roadmap\n- fix(buffer): drain should return an error when empty", "behavior").kind,
		"rejected",
	);
});

test("a conditional resource cleanup is separate from the identity of a named export", () => {
	const line = "- Cleanup of retryLoop timers when an error occurs during logging";
	assert.deepEqual(inspect(line, "behavior", "retryLoop"), { kind: "rejected", reason: "unbound_behavior_subject" });
	assert.equal(inspect(line, "behavior", "logging").kind, "rejected");
	assert.partialDeepStrictEqual(inspect(line, "behavior"), { kind: "accepted", evidenceLevel: "insufficient" });
	for (const text of [
		"- Cleanup of queue timers",
		"- Cleanup of queue timers when requested",
		"- Cleanup of queue timers when an error occurs in tests",
		"- Cleanup of queue timers when an error occurs if approved",
		"## Internal\n- Cleanup of queue timers on failure",
		"- Cleanup of queue timers on error\n  only in tests",
		"- Cleanup of queue timers on error. Not implemented.",
		"- Cleanup of queue timers on error\n- This was reverted",
		"- Cleanup of mock connections on disconnect",
		"- Cleanup of queue listeners when an error occurs during testing",
	])
		assert.equal(inspect(text, "behavior").kind, "rejected", text);
});

test("a maintenance description or ambiguous subject cannot acquire public scope through a heading", () => {
	for (const text of [
		"- Add a field to the settings schema",
		"- Swapped the background fallback strategy",
		"- Reworked to remove a local cache",
		"- Build declarations against the supported baseline",
		"- Use an alternate module resolution strategy",
		"- Improve accuracy of title calculations",
		"- Custom callback invocation",
	])
		assert.equal(inspect(`## Fixes\n${text}`, "behavior").kind, "rejected", text);
	assert.equal(inspect("- Fix incorrect `ParserEntry` type", "behavior", "ParserEntry").kind, "rejected");
	assert.equal(inspect("- Removed legacy prop types", "removal").kind, "rejected");
	assert.equal(inspect("- Switched to ES modules").kind, "rejected");
	assert.equal(inspect("- The package is now ESM-only").kind, "accepted");
});

test("choosing the stricter verifier leaves the default, budget and numbered response contract in place", () => {
	const config = (schema?: string) =>
		settings("siliconflow", "prepared", {
			PA_MODEL_ID: flashModel,
			PA_PROMPT_VERSION: "upgrade-5",
			PA_FLASH_SCHEMA: schema,
		});
	const old = config("semantic-12");
	const next = config("semantic-13");
	assert.equal(verifierFor(config()), "clauses-9");
	assert.equal(verifierFor(old), "clauses-12");
	assert.equal(verifierFor(next), revision);
	assert.deepEqual({ ...next, flashSchema: "semantic-12" }, old);
	assert.equal(analysisPrompt("upgrade-5", "lines", revision), analysisPrompt("upgrade-5", "lines", "clauses-12"));
	assert.deepEqual(candidatePayload(next, ["r1"])({}), candidatePayload(old, ["r1"])({}));
});
