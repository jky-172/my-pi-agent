// Exercise independent citation, action and evidence checks with synthetic release notes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { type Candidate, verifyCandidate } from "../src/agent/verification.ts";
import { assessImpact } from "../src/analysis/impact.ts";
import { changeSchema } from "../src/extraction.ts";

type Claim = Candidate["changes"][number];
const schema = compile(changeSchema);
const repository = "synthetic/quill";
const packageName = "@quill/codec";
const path = "@quill/codec/io";

function claim(
	evidenceSnippet: string,
	changeType: Claim["changeType"],
	exportName: string | null = null,
	importPath: string | null = null,
): Claim {
	return { evidenceRef: "r1", releaseId: 42, changeType, exportName, importPath, evidenceSnippet };
}

function verify(rawBody: string, changes: Claim[], reviewed = ["r1"], version?: "clauses-8" | "clauses-9") {
	const release = {
		repository,
		rawBody,
		releaseId: 42,
		tagName: "v3.0.0",
		releaseUrl: "https://example.invalid/synthetic/quill/releases/tag/v3.0.0",
		publishedAt: "2026-02-01T00:00:00Z",
		collectedAt: "2026-02-02T00:00:00Z",
	};
	const candidate = { reviewed, changes, locations: [] };
	const context = {
		packageName,
		repository,
		installedVersion: "2.0.0",
		targetVersion: "3.0.0",
		releases: [{ release, ref: "r1", version: "3.0.0", snapshotRef: "a".repeat(64) }],
		queries: [],
	};
	const result = verifyCandidate(candidate, context, version ?? "clauses-8");
	// Cases without a specified revision are shared invariants, including all historical adversarial examples.
	if (!version) assert.deepEqual(verifyCandidate(candidate, context, "clauses-9"), result);
	if (!version) assert.deepEqual(verifyCandidate(candidate, context, "clauses-11"), result);
	if (!version) assert.deepEqual(verifyCandidate(candidate, context, "clauses-12"), result);
	for (const fact of result.changes) assert(schema.check(fact));
	return result;
}

test("explicit validation targets require a complete affirmative statement and never confer a path", () => {
	for (const [line, name] of [
		["- Added input validation to `decode()`.", "decode"],
		["* We added validation to `openStream()`.", "openStream"],
		["1. Adds date format validation to `formatDate()` (#42)", "formatDate"],
		[
			"- [`deadcafe`](https://example.invalid/commit/deadcafe) [#44](https://example.invalid/44) add argument validation to `encode()` (#44) (@author)",
			"encode",
		],
	]) {
		const body = `## Changes\r\n\r\n${line}`;
		const item = claim(line, "behavior", name);
		assert.deepEqual(verify(body, [item], ["r1"], "clauses-8").changes, []);
		const checked = verify(body, [item], ["r1"], "clauses-9");
		assert.equal(checked.changes.length, 1);
		assert.partialDeepStrictEqual(checked.changes[0], {
			exportName: name,
			evidenceLevel: "symbol_only",
			reason: "missing_import_path",
			sourceLocation: { line: 3 },
		});
		assert.deepEqual(checked.issues, ["missing_usage_query"]);
		assert.equal(assessImpact(checked.changes, checked.usage).kind, "uncertain");
		for (const change of [
			{ ...item, importPath: path },
			{ ...item, exportName: "other" },
			{ ...item, exportName: name.toUpperCase() },
			{ ...item, releaseId: 51 },
			{ ...item, evidenceSnippet: line.slice(2) },
		])
			assert.deepEqual(verify(body, [change], ["r1"], "clauses-9").changes, []);
		assert.deepEqual(verify(body, [item], [], "clauses-9").changes, []);
		assert(verify(body, [item, { ...item }], ["r1"], "clauses-9").issues.includes("duplicate_change"));
	}
});

test("validation syntax cannot borrow a name from a caller, scope label, link, member, instruction or qualification", () => {
	for (const line of [
		"- Passed invalid input to `decode()`.",
		"- Added checks to `decode()`.",
		"- Added input validation to decode.",
		"- Added input validation to `decode`.",
		"- Added input validation to `codec.decode()`.",
		"- Added validation to `decode()` option.",
		"- Added validation to `decode()` and `encode()`.",
		"- Added validation to `decode()` only in tests.",
		"- Added validation to [`decode()`](https://example.invalid).",
		"- [Add validation to `decode()`](https://example.invalid).",
		"- Added example validation to `decode()`.",
		"- Do not add validation to `decode()`.",
		"- We will add validation to `decode()`.",
		"- If approved, add validation to `decode()`.",
		"- decode: fix invalid input handling.",
		"- Fixed input passed to `decode()`.",
		"- Added validation to `decode()`. This change was withdrawn.",
	])
		assert.deepEqual(verify(line, [claim(line, "behavior", "decode")], ["r1"], "clauses-9").changes, [], line);
	const line = "- Add timestamp validation to `decode()`.";
	for (const body of [
		`### Examples\n${line}`,
		`## Internal\n### Fixes\n${line}`,
		`### Dependencies\n${line}`,
		`## Future\n${line}`,
		`~~~\n${line}\n~~~`,
		`${line}\n${line}`,
		`${line}\nThis was reverted.`,
		`${line}\n- Reverted the change.`,
		`${line}\n  only in the test harness`,
		`${line}\n- \`decode()\` has not changed.`,
	])
		assert.deepEqual(verify(body, [claim(line, "behavior", "decode")], ["r1"], "clauses-9").changes, [], body);
});

test("version components can be transformed as data while build work and unsupported exports stay excluded", () => {
	for (const line of [
		"- Preserve build metadata in semantic versions.",
		"- Normalize the build component of a version.",
	]) {
		const item = claim(line, "behavior");
		assert.deepEqual(verify(line, [item], ["r1"], "clauses-8").changes, []);
		assert.equal(verify(line, [item], ["r1"], "clauses-9").changes[0]?.evidenceLevel, "insufficient");
		assert.deepEqual(verify(line, [{ ...item, exportName: "normalize" }], ["r1"], "clauses-9").changes, []);
	}
	for (const line of [
		"- Preserve build artifacts on Linux.",
		"- Fix build metadata generation.",
		"- Validate build metadata in versions during CI.",
		"- Preserve build metadata in versions in the build pipeline.",
		"- We will preserve build metadata in versions.",
		"- Do not preserve build metadata in versions.",
	])
		assert.deepEqual(verify(line, [claim(line, "behavior")], ["r1"], "clauses-9").changes, [], line);
});

test("behavior can be grounded in an observable effect without inferring an export", () => {
	for (const line of [
		"- Fixed a crash on empty input.",
		"- Preserve trailing spaces when decoding a quoted value.",
		"- Reject invalid timestamps before parsing the record.",
	]) {
		const item = claim(line, "behavior");
		const body = `### Changes\r\n\r\n${line}`;
		const { changes, coverage } = verify(body, [item]);
		assert.equal(changes.length, 1, line);
		assert.partialDeepStrictEqual(changes[0], {
			changeType: "behavior",
			evidenceLevel: "insufficient",
			reason: "missing_export_name",
			sourceLocation: { line: 3, column: 3 },
			evidenceSnippet: line.slice(2),
		});
		assert.equal(coverage.outcome, "candidates");
		assert.deepEqual(verify(body, [{ ...item, exportName: "decode", importPath: path }]).changes, []);
		assert.equal(assessImpact(changes, { complete: true, imports: [] }).kind, "uncertain");
	}
});

test("a valid behavior still requires a unique, complete, reviewed source line", () => {
	const line = "- Fixed a crash on empty input.";
	const item = claim(line, "behavior");
	assert.equal(verify(line, [item]).changes.length, 1);
	assert.deepEqual(verify(line, [item], []).changes, []);
	for (const override of [
		{ evidenceRef: "r2" },
		{ releaseId: 43 },
		{ evidenceSnippet: "- Fixed a crash on invalid input." },
		{ evidenceSnippet: "- Fixed a crash" },
		{ evidenceSnippet: line.slice(2) },
		{ changeType: "breaking" as const },
	])
		assert.deepEqual(verify(line, [{ ...item, ...override }]).changes, []);
	for (const body of [
		`${line}\n${line}`,
		`${line}\n> ${line.slice(2)}`,
		`~~~md\n${line}\n~~~`,
		`### Planned changes\n${line}`,
		`### Documentation\n${line}`,
		`${line}\nThis change was reverted.`,
		`${line} This is hypothetical.`,
	])
		assert.deepEqual(verify(body, [item]).changes, [], body);
});

test("verbatim text cannot promote speculative, negated, maintenance or additive work into behavior", () => {
	for (const line of [
		"- We will fix the crash on empty input.",
		"- Did not change parsing of empty fields.",
		"- Fix typos in the README.",
		"- Fixes #974",
		"- Fix build on Linux.",
		"- Fixed the CI pipeline on Linux.",
		"- The build now fails when dependencies are missing.",
		"- Fixed the build failing to read files on Windows.",
		"- Fix docs for the return value.",
		"- Added support for compressed input.",
		"- Fix: add support for compressed input.",
		"- Added a formatter that returns XML when requested.",
		"- [#974](https://example.invalid/fix/crash)",
		'- Use "fix crash on empty input" as the title.',
		"- The sample string is `now rejects invalid data`.",
	])
		assert.deepEqual(verify(line, [claim(line, "behavior")]).changes, [], line);
});

test("a version heading scopes the release by its visible text, never its link destination", () => {
	const line = "- Fixed a crash on empty input.";
	const item = claim(line, "behavior");
	const release = verify(`## [3](https://example.invalid/docs)\n${line}`, [item]);
	assert.partialDeepStrictEqual(release.changes[0], {
		changeType: "behavior",
		evidenceLevel: "insufficient",
		sourceLocation: { line: 2, column: 3 },
	});
	for (const heading of ["## [Docs](https://example.invalid/3)", "## [Future releases](https://example.invalid/3)"])
		assert.deepEqual(verify(`${heading}\n${line}`, [item]).changes, [], heading);
	for (const evidenceSnippet of [
		"- In v4.0.0 we fixed a crash on empty input.",
		"- v2.0.0 fixed a crash on empty input.",
	])
		assert.deepEqual(verify(evidenceSnippet, [{ ...item, evidenceSnippet }]).changes, [], evidenceSnippet);
});

test("generic repairs, conditions, denials and withdrawn or speculative fixes do not describe shipped behavior", () => {
	const rejected = [
		"- Fixed some issues.",
		"- Minor bug fixes.",
		"- Fixed when needed.",
		"- No fix for the crash on empty input.",
		"- We never fixed the crash on empty input.",
		"- We could fix the crash on empty input.",
		"- We did not preserve trailing spaces when decoding.",
		"- We have now fixed this issue.",
		"- fix(parser): #823",
		"- Reverted the fix for stale cache entries.",
		"- If approved, this patch fixes a crash on empty input.",
		"- The fix for the crash on empty input was withdrawn.",
	];
	assert.deepEqual(
		rejected.filter((line) => verify(line, [claim(line, "behavior")]).changes.length > 0),
		[],
	);
});

test("a future removal is weak evidence only for its stated target and planned action", () => {
	const line = "- We will remove `fold` in the next major release.";
	const plan = claim(line, "planned_removal", "fold");
	const { changes, coverage } = verify(line, [plan]);
	assert.equal(changes.length, 1);
	assert.partialDeepStrictEqual(changes[0], {
		changeType: "planned_removal",
		evidenceLevel: "symbol_only",
		exportName: "fold",
		reason: "missing_import_path",
	});
	assert.equal(coverage.outcome, "candidates");
	for (const evidenceSnippet of [
		"- `fold` will be removed in the next major release.",
		"- `fold(payload)` is scheduled for removal in the next release.",
	]) {
		const proposed = { ...plan, evidenceSnippet };
		assert.equal(verify(evidenceSnippet, [proposed]).changes[0]?.changeType, "planned_removal");
		assert.deepEqual(verify(evidenceSnippet, [{ ...proposed, changeType: "removal" }]).changes, []);
	}
	for (const override of [
		{ exportName: "unwrap" },
		{ importPath: path },
		{ changeType: "removal" as const },
		{ changeType: "deprecation" as const },
	])
		assert.deepEqual(verify(line, [{ ...plan, ...override }]).changes, []);
	for (const evidenceSnippet of [
		"- We will not remove `fold` in the next major release.",
		"- We could remove `fold` in the next major release.",
		"- `fold` will not be removed.",
		"- We will remove the `fold` option in the next major release.",
		"- We will remove `unwrap` in the next major release. See `fold`.",
	])
		assert.deepEqual(verify(evidenceSnippet, [{ ...plan, evidenceSnippet }]).changes, [], evidenceSnippet);
});

test("a name in metadata, a parameter or a caller cannot become the changed export", () => {
	for (const line of [
		"- Fixed a crash on empty input [details](https://example.invalid/encode).",
		"- `decode` now ignores the `encode` option.",
		"- `decode` now rejects malformed input. See `encode()`.",
		"- `decode` now rejects malformed input passed by `encode(value)`.",
	])
		assert.deepEqual(verify(line, [claim(line, "behavior", "encode")]).changes, [], line);
});

test("a denial applies to its own subject and a negated repair is never an action", () => {
	const denied = "- We did not fix `decode()` returning invalid data.";
	assert.deepEqual(verify(denied, [claim(denied, "behavior", "decode")]).changes, []);
	const line = "- `encode` has not changed. `decode` now rejects invalid data.";
	const { changes } = verify(line, [claim(line, "behavior", "encode"), claim(line, "behavior", "decode")]);
	assert.equal(changes.length, 1);
	assert.partialDeepStrictEqual(changes[0], {
		changeType: "behavior",
		evidenceLevel: "symbol_only",
		exportName: "decode",
	});
});

test("a downstream match cannot promote a behavior to an explicit path or weaken an explicit removal", () => {
	const usage = {
		complete: true,
		imports: [
			{
				kind: "named" as const,
				file: "src/load.ts",
				line: 1,
				column: 10,
				packageName,
				importPath: path,
				exportName: "decode",
				localName: "decode",
				evidenceRef: "src/load.ts#L1C10",
			},
		],
	};
	const line = "- Fixed `decode()` not returning a value for an empty stream.";
	const behavior = claim(line, "behavior", "decode");
	const weak = verify(line, [behavior]);
	assert.equal(weak.changes[0]?.evidenceLevel, "symbol_only");
	assert.partialDeepStrictEqual(assessImpact(weak.changes, usage), {
		kind: "uncertain",
		reason: "missing_import_path",
		candidates: usage.imports,
	});
	const strong = claim("- Removed `decode` from `@quill/codec/io`.", "removal", "decode", path);
	const result = verify(strong.evidenceSnippet, [strong]);
	assert.equal(result.changes[0]?.evidenceLevel, "path_verified");
	assert.equal(assessImpact(result.changes, usage).kind, "affected");
	assert.deepEqual(verify(strong.evidenceSnippet, [{ ...strong, importPath: packageName }]).changes, []);
});

test("two distinct export actions on one line retain their own subjects, paths and coverage", () => {
	const line = "- Removed `fold` from `@quill/codec/io`. Deprecated `unwrap`.";
	const removed = claim(line, "removal", "fold", path);
	const deprecated = claim(line, "deprecation", "unwrap");
	for (const proposals of [
		[removed, deprecated],
		[deprecated, removed],
	]) {
		const { changes, coverage } = verify(line, proposals);
		assert.equal(changes.length, 2);
		assert.partialDeepStrictEqual(
			changes.find((c) => c.changeType === "removal"),
			{
				evidenceLevel: "path_verified",
				exportName: "fold",
				importPath: path,
				sourceLocation: { line: 1 },
			},
		);
		assert.partialDeepStrictEqual(
			changes.find((c) => c.changeType === "deprecation"),
			{
				evidenceLevel: "symbol_only",
				exportName: "unwrap",
				sourceLocation: { line: 1 },
			},
		);
		assert.equal(coverage.outcome, "candidates");
		assert.deepEqual(verify(line, proposals.slice(0, 1)).coverage.omitted, ["r1"]);
	}
	assert.deepEqual(
		verify(line, [
			{ ...removed, exportName: "unwrap" },
			{ ...deprecated, exportName: "fold" },
		]).changes,
		[],
	);
});

test("a shared removal list retains both named exports even after a duplicate or a wrong path", () => {
	const line = "- Removed exports from `@quill/codec/io`: `fold`, `unwrap`.";
	const fold = claim(line, "removal", "fold", path);
	const unwrap = claim(line, "removal", "unwrap", path);
	const result = verify(line, [{ ...fold, importPath: packageName }, fold, { ...fold }, unwrap]);
	assert.equal(result.changes.length, 2);
	for (const exportName of ["fold", "unwrap"])
		assert(
			result.changes.some(
				(c) => c.evidenceLevel === "path_verified" && c.exportName === exportName && c.importPath === path,
			),
		);
	assert.equal(result.issues.filter((issue) => issue === "duplicate_change").length, 1);
	assert.deepEqual(result.coverage.omitted, []);
	assert.deepEqual(verify(line, [fold, { ...fold }]).coverage.omitted, ["r1"]);
});

test("the same name removed from two entries has two independent path obligations", () => {
	const line = "- Removed `fold` from `@quill/codec/io`. Removed `fold` from `@quill/codec`.";
	const main = claim(line, "removal", "fold", packageName);
	const subpath = claim(line, "removal", "fold", path);
	for (const proposals of [
		[main, subpath],
		[subpath, main],
	]) {
		const { changes, coverage } = verify(line, proposals);
		assert.equal(coverage.outcome, "candidates");
		assert.equal(changes.length, 2);
		for (const importPath of [packageName, path])
			assert(
				changes.some(
					(c) => c.evidenceLevel === "path_verified" && c.exportName === "fold" && c.importPath === importPath,
				),
			);
		const wrong = { ...main, importPath: "@quill/codec/other" };
		const partial = verify(line, [wrong, proposals[0]]);
		assert.equal(partial.changes.length, 1);
		assert.partialDeepStrictEqual(partial.changes[0], { importPath: proposals[0].importPath });
		assert.deepEqual(partial.coverage.omitted, ["r1"]);
	}
});

test("coordinated actions bind each object locally and preserve a shared negation", () => {
	const line = "- Removed `fold` from `@quill/codec/io` and deprecated `unwrap`.";
	const removed = claim(line, "removal", "fold", path);
	const deprecated = claim(line, "deprecation", "unwrap");
	const { changes, coverage } = verify(line, [removed, deprecated]);
	assert.equal(changes.length, 2);
	assert.partialDeepStrictEqual(
		changes.find((c) => c.changeType === "removal"),
		{
			evidenceLevel: "path_verified",
			exportName: "fold",
			importPath: path,
		},
	);
	assert.partialDeepStrictEqual(
		changes.find((c) => c.changeType === "deprecation"),
		{
			evidenceLevel: "symbol_only",
			exportName: "unwrap",
		},
	);
	assert.equal(coverage.outcome, "candidates");
	assert.deepEqual(verify(line, [{ ...deprecated, importPath: path }]).changes, []);
	const denial = "- We did not remove `fold` from `@quill/codec/io` and deprecate `unwrap`.";
	assert.deepEqual(
		verify(
			denial,
			[removed, deprecated].map((p) => ({ ...p, evidenceSnippet: denial })),
		).changes,
		[],
	);
});

test("behavior claims on the same line remain distinct by subject in either order", () => {
	const line = "- `decode()` now rejects malformed input. `encode()` now preserves trailing spaces.";
	const decode = claim(line, "behavior", "decode");
	const encode = claim(line, "behavior", "encode");
	for (const proposals of [
		[decode, encode],
		[encode, decode],
	]) {
		const { changes, coverage } = verify(line, proposals);
		assert.equal(changes.length, 2);
		for (const exportName of ["decode", "encode"])
			assert(
				changes.some(
					(c) => c.evidenceLevel === "symbol_only" && c.changeType === "behavior" && c.exportName === exportName,
				),
			);
		assert.equal(coverage.outcome, "candidates");
	}
});

test("one line can support two unnamed actions but the same action is counted only once", () => {
	const line = "- Fixed parser crashes on empty input. Dropped support for Node.js 14.";
	const behavior = claim(line, "behavior");
	const breaking = claim(line, "breaking");
	for (const proposals of [
		[behavior, breaking],
		[breaking, behavior],
	]) {
		const { changes, issues, coverage } = verify(line, proposals);
		assert.deepEqual(changes.map((c) => c.changeType).sort(), ["behavior", "breaking"]);
		assert.equal(coverage.outcome, "candidates");
		assert.deepEqual(issues, []);
		const repeated = verify(line, [...proposals, { ...behavior }]);
		assert.deepEqual(repeated.changes, changes);
		assert.deepEqual(repeated.issues, ["duplicate_change"]);
	}
});

test("an invalid proposal cannot consume the source of a later supported action", () => {
	const line = "- Added support for JSON. Dropped support for Node.js 14.";
	const invalid = claim(line, "behavior");
	const supported = claim(line, "breaking");
	const baseline = verify(line, [supported]);
	assert.equal(baseline.changes[0]?.changeType, "breaking");
	for (const proposals of [
		[invalid, { ...invalid }, supported],
		[supported, invalid],
	]) {
		const result = verify(line, proposals);
		assert.deepEqual(result.changes, baseline.changes);
		assert.deepEqual(result.coverage.omitted, []);
	}
});
