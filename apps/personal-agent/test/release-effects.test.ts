// Retry general grammar on unseen wording, including negative controls differing by only one qualifier.
import assert from "node:assert/strict";
import { test } from "node:test";
import { candidatePayload, verifierFor } from "../src/agent/candidate-payload.ts";
import { analysisPrompt } from "../src/agent/context.ts";
import { flashModel, settings } from "../src/agent/model.ts";
import { type Candidate, type ClaimDecision, verifyCandidate } from "../src/agent/verification.ts";
import { assessImpact } from "../src/analysis/impact.ts";

type Claim = Candidate["changes"][number];
const repository = "synthetic/stream";
function inspect(line: string, body = line, fields: Partial<Claim> = {}, reviewed = ["r1"]) {
	const release = {
		repository,
		rawBody: body,
		releaseId: 77,
		tagName: "v2.0.0",
		releaseUrl: "https://example.invalid/synthetic/stream/releases/tag/v2.0.0",
		publishedAt: "2025-06-03T00:00:00Z",
		collectedAt: "2025-06-05T00:00:00Z",
	};
	const context = {
		packageName: "stream",
		repository,
		installedVersion: "1.0.0",
		targetVersion: "2.0.0",
		queries: [],
		releases: [{ release, ref: "r1", version: "2.0.0", snapshotRef: "b".repeat(64) }],
	};
	const claim: Claim = {
		changeType: "behavior",
		importPath: null,
		exportName: null,
		evidenceRef: "r1",
		releaseId: 77,
		evidenceSnippet: line,
		...fields,
	};
	const decisions: ClaimDecision[] = [];
	const result = verifyCandidate({ reviewed, locations: [], changes: [claim] }, context, "clauses-11", decisions);
	assert.equal(decisions.length, 1);
	return { ...result, decision: decisions[0] };
}

function weak(line: string, body = line, changeType: "breaking" | "behavior" = "behavior") {
	const result = inspect(line, body, { changeType });
	assert.equal(result.changes.length, 1, body);
	assert.equal(result.decision.kind, "accepted");
	assert.deepEqual(result.changes[0], {
		releaseId: 77,
		changeType,
		evidenceLevel: "insufficient",
		reason: "missing_export_name",
		sourceLocation: {
			line: body.split(/\r?\n/).indexOf(line) + 1,
			column: line.indexOf(line.trim().replace(/^[-*+] +/, "")) + 1,
		},
		evidenceSnippet: line.trim().replace(/^[-*+] +/, ""),
	});
	assert.equal(assessImpact(result.changes, { complete: true, imports: [] }).kind, "uncertain");
	return result.decision;
}

test("repair context supplies an action only in combination with a concrete operation, data or symptom", () => {
	for (const line of [
		"- **viewer:** reserve sidebar space on narrow displays",
		"- Include `cursor` in the stream response",
		"- Provide a safe fallback when input is empty",
		"- Repaint might be skipped by a container",
		"- Restore the selection in reconnect()",
		"- Correct the grammar for offsets",
		"- Print a checksum only when processing succeeds; otherwise report a warning",
		"- Accept earlier flags missing from the policy",
		"- Close records where the protocol standard specifies",
		"- Skip adding a field to objects that already have it",
		"- Toolbar height issue",
	]) {
		weak(line, `## Fixes\r\n\r\n${line}`);
	}
	for (const line of [
		"- Toolbar height",
		"- Buffer invocation",
		"- Add a setting to config",
		"- Provide a fallback",
		"- Handle more scenarios",
		"- Update the server",
		"- Use an alternate cache",
		"- Added support for large files",
	]) {
		assert.deepEqual(inspect(line, `### Bug Fixes\n${line}`).changes, [], line);
	}
});

test("current conditions, diagnostics, classification and output side effects can prove weak behavior", () => {
	for (const line of [
		"- [#79](https://example.invalid/79) Thanks [@name](https://example.invalid/name)! - Readers will now emit a clearer warning",
		"- Treat empty columns as missing values",
		"- The parser now reads `/etc/input` instead of `/tmp/input` on startup",
		"- Pass metadata to the callback as strings",
		"- Merge duplicate fields",
		"- Clean up buffers in case of a failed handshake",
		"- Release sockets after disconnect",
		"- No longer retry requests >= 500",
		"- 'ready' is fired at most twice, even after an 'abort'",
		"- `busy` and the spinner always reset to `false`",
		"- Downloads finish once within one byte of the limit",
		"- A notice printed to stdout upon startup (disabled in CI)",
		"- A malformed key now warns by default and throws `FormatError` under strict mode",
		"- When set to `short` (the default), files will be in the `bin` format.",
		"- package.json: move from &quot;browser&quot; to &quot;main&quot;",
	])
		weak(line);
});

test("repair predicates distinguish consumer inputs from maintenance vocabulary", () => {
	for (const line of [
		"- Fixed regression in decoding stream frames",
		"- Fix multipart upload support",
		"- fix(graph): traverse dependency edges only within declared modules",
		"- fix: export a summary from a test entry",
		"- fix(filter): count mismatch after using the test option",
		"- fix(dashboard): fix report error when flags are enabled",
		"- Fixed a compilation error in Mobile from an incompatible interface",
	])
		weak(line);
	for (const line of [
		"- Fix: add stream support",
		"- Fix more support",
		"- Fixed parsing more cases",
		"- Fix compiler support",
		"- Fix build on mobile",
		"- Fix test suite failures",
		"- Fixed typings",
		"- Fixed distribution structure",
		"- Replace internal counters with an array",
		"- Use `engineFast` instead of `engineSlow`",
		"- Remove rendering hint when creating a context",
		"- Remove a cache hint when allocating buffers",
		"- Refactor private state",
		"- Add config flags to the schema",
		"- Read arguments as before",
		"- 'log' might be fired at most twice",
	]) {
		assert.deepEqual(inspect(line).changes, [], line);
	}
});

test("compatibility requires a shipped floor, an explicit loss of support, or a marked concrete migration", () => {
	for (const line of [
		"- Dropped support for Firefox",
		"- Exact version requirement for extensions to avoid incompatibility with older servers",
		"- toolkit now needs Node.js >=18. For older versions, please keep using version `3.0.0`",
		"- The package now uses a new protocol, which means clients will only work with bridge v3 or newer.",
		"- **Breaking change:** default token format is now binary instead of text",
	])
		weak(line, line, "breaking");
	for (const line of ["- Migrate to StreamSpec draft-12", "- Node.js >= 20"]) {
		weak(line, `### Breaking Changes\n${line}`, "breaking");
		assert.deepEqual(inspect(line, `### Compatibility\n${line}`, { changeType: "breaking" }).changes, []);
	}
	for (const line of [
		"- Switch browser to ES modules",
		"- Added support for Android",
		"- Dropped support for mock data",
		"- Next release will only work with bridge v3 and above",
		"- Migration guide",
		"- Update library to v5",
		"- Resolve a breaking issue",
		"- Node.js >=18 is recommended",
	]) {
		assert.deepEqual(inspect(line, `## Breaking changes\n${line}`, { changeType: "breaking" }).changes, [], line);
	}
	const nested = "  - **Breaking change:** default token format is now binary instead of text";
	weak(nested, `- Several updates\n${nested}\n  - Other changes`, "breaking");
	assert.deepEqual(inspect(nested, `${nested}\n    - only in tests`, { changeType: "breaking" }).changes, []);
});

test("no fallback can borrow a field, skip a release scope, or discard a qualifier", () => {
	const line = "- Treat empty fields as null";
	weak(line);
	for (const fields of [
		{ evidenceSnippet: line.slice(2) },
		{ releaseId: 12 },
		{ evidenceRef: "r4" },
		{ exportName: "Treat" },
		{ importPath: "stream" },
	])
		assert.deepEqual(inspect(line, line, fields).changes, []);
	assert.deepEqual(inspect(line, line, {}, []).changes, []);
	for (const heading of [
		"Draft",
		"Documentation",
		"Internal",
		"Testing",
		"Build",
		"Future",
		"Examples",
		"Private",
		"CI",
		"Maintenance",
	]) {
		assert.deepEqual(inspect(line, `## ${heading}\n### Fixes\n${line}`).changes, [], heading);
	}
	for (const body of [
		`~~~\n${line}\n~~~`,
		`${line}\n${line}`,
		`${line}\n  only in tests`,
		`${line}\n- This was withdrawn.`,
		`${line}\n ([abc1234](https://example.invalid/abc))\n  only when experimental`,
	])
		assert.deepEqual(inspect(line, body).changes, [], body);
	for (const bad of [
		"- Possibly treat empty fields as null",
		"- Do not treat empty fields as null",
		"- Convert fields as strings only in tests",
		"- Treat empty fields as null. This was cancelled.",
		"- Treat empty fields as null by @person in https://example.invalid/9 only in tests",
		"- Treat empty fields as null, if approved",
		"- Inputs will emit a warning",
		"- Next version will now emit a clearer warning",
		"- [Treat empty fields as null](https://example.invalid)",
		"- `Treat empty fields as null`",
		"- Clear resources after shutdown only in benchmarks",
	])
		assert.deepEqual(inspect(bad).changes, [], bad);
});

test("quoted output, negative statements and implicit maintenance do not prove observable changes", () => {
	for (const line of [
		"- Logs contain the words `notice printed to stderr on import`.",
		'- A user asked for "a notice printed to stdout on startup" instead',
		"- No prompt printed to stderr on first import",
		"- Footer reads “message printed to stdout on load” in English",
		"- Roadmap: Treat empty fields as null",
		"- Before: Treat empty fields as null",
		"- Request: Treat empty fields as null",
		"- Suggestion: Treat empty fields as null",
		"- Question: Merge duplicate keys",
		"- Treat empty fields as null. It has been rolled back.",
		"- Fix issue in bundler",
		"- Prevent /*@inline*/ annotation on expressions",
		"- Prevent /*@inline*/ annotation in compiled functions [attribution](https://example.invalid/credits)",
		"- Handle more scenarios in pattern syntax",
		"- Avoid installing 2.0.1 due to an issue with distribution",
	])
		assert.deepEqual(inspect(line).changes, [], line);
	const line = "  - Treat empty fields as null";
	for (const parent of [
		"- Internal maintenance:",
		"- Workarounds:",
		"## Suggestions",
		"## Not shipped",
		"## Rejected changes",
		"### Deferred",
		"- These examples are hypothetical:",
	]) {
		assert.deepEqual(inspect(line, `${parent}\n${line}`).changes, [], parent);
	}
	for (const suffix of [
		". Android remains supported.",
		"\n- Android is still supported",
		"\n- This change has been rolled back.",
	]) {
		const body = `- Dropped support for Android${suffix}`;
		assert.deepEqual(inspect(body.split("\n")[0], body, { changeType: "breaking" }).changes, [], suffix);
	}
});

test("the new policy reuses C10 projection and cannot change an existing task's verifier", () => {
	const config = (schema: string) =>
		settings("siliconflow", "prepared", {
			PA_MODEL_ID: flashModel,
			PA_PROMPT_VERSION: "upgrade-5",
			PA_FLASH_SCHEMA: schema,
		});
	const old = config("semantic-10"),
		next = config("semantic-11");
	assert.equal(verifierFor(old), "clauses-10");
	assert.equal(verifierFor(next), "clauses-11");
	assert.equal(
		analysisPrompt("upgrade-5", "lines", verifierFor(old)),
		analysisPrompt("upgrade-5", "lines", verifierFor(next)),
	);
	assert.deepEqual(candidatePayload(old, ["r1"])({}), candidatePayload(next, ["r1"])({}));
});
