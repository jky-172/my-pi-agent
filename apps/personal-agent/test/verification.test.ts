// A valid JSON proposal is still untrusted until checked against the scoped tool facts and upstream text.
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import {
	type Candidate,
	parseCandidate,
	type VerificationContext,
	verifyCandidate,
} from "../src/agent/verification.ts";
import { assessImpact } from "../src/analysis/impact.ts";
import { save } from "../src/analysis/store.ts";
import { fixtures } from "../src/dataset.ts";
import { changeSchema } from "../src/extraction.ts";
import { fetchReleaseRange, readRelease } from "../src/tools/fetch-release-range.ts";
import { createUsageSearch } from "../src/tools/find-symbol-usage.ts";
import { safeRead } from "../src/tools/project.ts";
import { readDependency } from "../src/tools/read-dependency.ts";
import { toolContext } from "./tool-context.ts";

const removal: Candidate["changes"][number] = {
	releaseId: 200,
	evidenceRef: "r1",
	changeType: "removal",
	exportName: "parse",
	importPath: "example-sdk/legacy",
	evidenceSnippet: "Removed `parse` from `example-sdk/legacy`.",
};
const location = {
	file: "src/index.ts",
	line: 1,
	column: 10,
	exportName: "parse",
	importPath: "example-sdk/legacy",
	localName: "parseLegacy",
};
const proposal: Candidate = { reviewed: ["r1"], changes: [removal], locations: [] };
const validator = compile(changeSchema);

function notes(rawBody: string): VerificationContext {
	const repository = "synthetic/example-sdk";
	return {
		packageName: "example-sdk",
		installedVersion: "1.0.0",
		targetVersion: "2.0.0",
		repository,
		releases: [
			{
				ref: "r1",
				version: "2.0.0",
				snapshotRef: "a".repeat(64),
				release: {
					repository,
					releaseId: 200,
					tagName: "v2.0.0",
					releaseUrl: "https://example.invalid/synthetic/example-sdk/releases/tag/v2.0.0",
					rawBody,
					collectedAt: "2026-02-01T00:00:00Z",
					publishedAt: "2026-01-01T00:00:00Z",
				},
			},
		],
		queries: [],
	};
}

async function evidence(t: TestContext, project: string, query: { exportName: string; importPath?: string }) {
	const ctx = toolContext(t, {}, "example-sdk", project);
	const { packageName, targetVersion } = ctx.input;
	const lock = readDependency({ packageName }, ctx);
	assert.equal(lock.kind, "ok");
	const ref = save(ctx.directory, safeRead(fixtures, "releases/legacy-2.json"));
	const range = await fetchReleaseRange({ packageName, targetVersion }, ctx, lock, { kind: "offline", refs: [ref] });
	assert.equal(range.kind, "ok");
	const result = await createUsageSearch(ctx).findSymbolUsage({ packageName, ...query });
	assert.equal(result.kind, "ok");
	const releases = range.releases.map(({ version, snapshotRef }, i) => ({
		ref: `r${i + 1}`,
		version,
		snapshotRef,
		release: readRelease(ctx.directory, snapshotRef).release,
	}));
	return {
		range,
		context: {
			packageName,
			targetVersion,
			installedVersion: lock.installedVersion,
			repository: range.repository,
			releases,
			queries: [result],
		},
	};
}

function check(candidate: Candidate, context: VerificationContext) {
	const parsed = parseCandidate(JSON.stringify(candidate));
	assert.equal(parsed.kind, "ok");
	const result = verifyCandidate(parsed.value, context);
	for (const item of result.changes) assert(validator.check(item));
	return result;
}

test("one strict JSON object is required, with a byte limit and no extraction from surrounding prose", () => {
	for (const text of ["", "answer", "{", '{"reviewed":[]', `\`\`\`json\n${JSON.stringify(proposal)}\n\`\`\``])
		assert.deepEqual(parseCandidate(text), { kind: "invalid", reason: "invalid_json" });
	assert.deepEqual(parseCandidate("文".repeat(12000)), { kind: "invalid", reason: "output_too_long" });
});

test("reject missing and extra fields, coercion, invalid types and claims about final impact", () => {
	for (const value of [
		null,
		{},
		{ ...proposal, reviewed: undefined },
		{ ...proposal, impact: "not_found" },
		{ ...proposal, changes: Array(65).fill(removal) },
		{ ...proposal, locations: [{ ...location, line: "1" }] },
		...[
			{ releaseId: "200" },
			{ changeType: "upgraded" },
			{ importPath: undefined },
			{ evidenceSnippet: "  " },
			{ evidenceLevel: "path_verified" },
		].map((fields) => ({ ...proposal, changes: [{ ...removal, ...fields }] })),
	])
		assert.deepEqual(parseCandidate(JSON.stringify(value)), { kind: "invalid", reason: "invalid_schema" });
});

test("a reviewed release without a change is legal but cannot prove safety", () => {
	const result = check({ ...proposal, changes: [] }, notes("Documentation only."));
	assert.deepEqual(result.issues, []);
	assert.equal(assessImpact(result.changes, result.usage).kind, "uncertain");
});

for (const [project, outcome] of [
	["project-b", "affected"],
	["project-a", "not_found"],
	["barrel", "uncertain"],
]) {
	test(`a package-wide query is filtered by the verified path for ${project}`, async (t) => {
		const { range, context } = await evidence(t, project, { exportName: "parse" });
		const result = check({ ...proposal, locations: project === "project-b" ? [location] : [] }, context);
		assert.deepEqual(result.issues, []);
		assert.equal(result.changes[0].evidenceLevel, "path_verified");
		assert.equal(result.usage.imports.length, project === "project-b" ? 1 : 0);
		assert.equal(result.usage.complete, project !== "barrel");
		assert.equal(assessImpact(result.changes, result.usage, range).kind, outcome);
	});
}

test("a guessed import is not a substitute for an executed query", async (t) => {
	for (const query of [{ exportName: "stringify" }, { exportName: "parse", importPath: "example-sdk" }]) {
		const { context } = await evidence(t, "project-b", query);
		const result = check(proposal, context);
		assert(result.issues.includes("missing_usage_query"));
		assert.equal(result.usage.complete, false);
		assert.equal(assessImpact(result.changes, result.usage).kind, "uncertain");
	}
});

test("a claimed location must agree with every field of a related static import", async (t) => {
	const { context } = await evidence(t, "project-b", { exportName: "parse", importPath: "example-sdk/legacy" });
	for (const fields of [
		{ file: "src/other.ts" },
		{ line: 2 },
		{ column: 2 },
		{ localName: "parse" },
		{ exportName: "parseLegacy" },
		{ importPath: "example-sdk" },
	]) {
		const result = check({ ...proposal, locations: [{ ...location, ...fields }] }, context);
		assert.deepEqual(result.issues, ["unverified_location"]);
		assert.deepEqual(result.usage.imports, context.queries[0].matches);
	}
});

test("the source, tag, version and registered link must agree", () => {
	for (const fields of [
		{ repository: "synthetic/other" },
		{ tagName: "v1.0.1" },
		{ releaseUrl: "https://example.invalid/other" },
	]) {
		const context = notes(removal.evidenceSnippet);
		Object.assign(context.releases[0].release, fields);
		const result = check(proposal, context);
		assert(result.issues.includes("release_source_mismatch"));
		assert.deepEqual(result.changes, []);
	}
	for (const version of ["1.0.0", "0.9.9", "2.0.1", "2.0.0-beta.1", "bad"]) {
		const context = notes(removal.evidenceSnippet);
		context.releases[0].version = version;
		const result = check(proposal, context);
		assert(result.issues.includes("release_out_of_range"));
		assert.deepEqual(result.changes, []);
	}
});

test("release ID and reference form one scoped citation", () => {
	const context = notes(removal.evidenceSnippet);
	for (const fields of [{ evidenceRef: "r2" }, { releaseId: 300 }]) {
		const result = check({ ...proposal, changes: [{ ...removal, ...fields }] }, context);
		assert(result.issues.includes("release_mismatch"));
		assert.deepEqual(result.changes, []);
	}
});

test("missing, invented and duplicate release reviews are visible", () => {
	const context = notes(removal.evidenceSnippet);
	for (const [reviewed, issue] of [
		[[], "missing_release_review"],
		[["r2", "r1"], "unknown_release_ref"],
		[["r1", "r1"], "duplicate_review"],
	] as const)
		assert(check({ ...proposal, reviewed: [...reviewed] }, context).issues.includes(issue));
	context.releases.push({ ...context.releases[0], ref: "r2" });
	assert(check({ ...proposal, reviewed: ["r1", "r2"] }, context).issues.includes("duplicate_release"));
});

test("check every recognized clause in a release even when the model reviewed its ID", () => {
	const context = notes(`${removal.evidenceSnippet}\nRemoved \`stringify\` from \`example-sdk\`.`);
	const result = check({ ...proposal, changes: [removal, removal] }, context);
	assert(result.issues.includes("omitted_change"));
	assert(result.issues.includes("duplicate_change"));
	assert.equal(result.changes.length, 1);
});

test("reject unsupported source text, action, symbol, alias or path even when schema-valid", () => {
	const context = notes(removal.evidenceSnippet);
	for (const fields of [
		{ evidenceSnippet: "Removed another function." },
		{ changeType: "deprecation" as const },
		{ exportName: "parseLegacy" },
		{ importPath: "example-sdk" },
		{ importPath: "example-sdk-extra/legacy" },
		{ importPath: null },
	]) {
		const result = check({ ...proposal, changes: [{ ...removal, ...fields }] }, context);
		assert(result.issues.length > 0);
		assert.deepEqual(result.changes, []);
	}
});

for (const text of [
	"Removed `parse`.",
	"The `parse` function has been removed.",
	"The legacy parser entry point no longer exposes the `parse` function.",
	"The legacy parser entry point no longer exposes\r\nthe `parse` function.",
]) {
	test(`a downstream import cannot invent a path for “${text}”`, async (t) => {
		const { context } = await evidence(t, "project-b", { exportName: "parse" });
		const result = check(
			{ ...proposal, changes: [{ ...removal, evidenceSnippet: text }] },
			{ ...notes(`${text}\nUse \`example-sdk/legacy\` instead.`), queries: context.queries },
		);
		assert.deepEqual(result.issues, ["unsupported_import_path"]);
		assert.equal(result.changes[0].evidenceLevel, "symbol_only");
		assert.equal(Object.hasOwn(result.changes[0], "importPath"), false);
		const impact = assessImpact(result.changes, result.usage);
		assert.equal(impact.kind, "uncertain");
		assert.equal(impact.reason, "missing_import_path");
		assert.equal(impact.candidates?.[0].localName, "parseLegacy");
	});
}

test("a narrow symbol-only lookup cannot exclude other candidates", async (t) => {
	const { context } = await evidence(t, "project-b", { exportName: "parse", importPath: "example-sdk/legacy" });
	const evidenceSnippet = "Removed `parse`.";
	const result = check(
		{ ...proposal, changes: [{ ...removal, evidenceSnippet, importPath: null }] },
		{ ...notes(evidenceSnippet), queries: context.queries },
	);
	assert.deepEqual(result.issues, ["missing_usage_query"]);
	assert.equal(result.usage.complete, false);
});

test("a faithful substring inside code, a hypothetical or a disputed claim cannot establish a removal", () => {
	for (const body of [
		`\`\`\`md\n${removal.evidenceSnippet}\n\`\`\``,
		`In a future release: ${removal.evidenceSnippet}`,
		`## Planned changes\n- ${removal.evidenceSnippet}`,
		`${removal.evidenceSnippet}\n\nThe \`parse\` function was not removed.`,
		`${removal.evidenceSnippet}\nWe did not remove \`parse\`.`,
	]) {
		const result = check(proposal, notes(body));
		assert(result.issues.length > 0);
		assert.deepEqual(result.changes, []);
	}
});

test("an explicit deprecation and planned future removal do not establish a current removal", () => {
	const deprecation = "This release deprecates the old parse API.";
	const planned = "Removal is planned for the next major release.";
	const context = notes(`${deprecation}\n${planned}`);
	const first = { ...removal, changeType: "deprecation" as const, importPath: null, evidenceSnippet: deprecation };
	const second = {
		...removal,
		changeType: "planned_removal" as const,
		exportName: null,
		importPath: null,
		evidenceSnippet: planned,
	};
	const result = check({ ...proposal, changes: [first, second] }, context);
	assert.deepEqual(
		result.changes.map((c) => c.changeType),
		["deprecation", "other"],
	);
	assert.equal(result.changes[1].evidenceLevel, "insufficient");
	for (const item of [first, second]) {
		const invalid = check({ ...proposal, changes: [{ ...item, changeType: "removal" }] }, context);
		assert(invalid.issues.includes("change_type_mismatch"));
		assert.deepEqual(invalid.changes, []);
	}
});

test("a behavior change without a named export retains section and original line", () => {
	const quote = "`option` now throws";
	const result = check(
		{
			...proposal,
			changes: [{ ...removal, changeType: "behavior", exportName: null, importPath: null, evidenceSnippet: quote }],
		},
		notes(`### Behavior changes\r\n- ${quote}`),
	);
	assert.deepEqual(result.issues, []);
	assert.equal(result.changes[0].evidenceLevel, "insufficient");
	assert.deepEqual(result.changes[0].sourceLocation, { sectionLine: 1, line: 2, column: 3 });
});

test("a rename identifies its original export, not the replacement", () => {
	const quote = "Renamed `parse` to `decode` in `example-sdk/legacy`.";
	const item = { ...removal, changeType: "rename" as const, evidenceSnippet: quote };
	assert.equal(check({ ...proposal, changes: [item] }, notes(quote)).changes[0].evidenceLevel, "path_verified");
	assert.deepEqual(check({ ...proposal, changes: [{ ...item, exportName: "decode" }] }, notes(quote)).changes, []);
});

test("a generic breaking heading identifies neither the affected export nor its path", () => {
	const heading = "Breaking changes:";
	const context = notes(
		`${heading}\n- The previous parsing API is no longer available.\n- Please migrate to the new parser.`,
	);
	const change = { ...removal, evidenceSnippet: heading, changeType: "breaking" as const };
	assert(check({ ...proposal, changes: [change] }, context).issues.includes("unverified_symbol"));
	const result = check({ ...proposal, changes: [{ ...change, exportName: null, importPath: null }] }, context);
	assert.deepEqual(result.issues, []);
	assert.equal(result.changes[0].evidenceLevel, "insufficient");
	assert.equal(assessImpact(result.changes, result.usage).kind, "uncertain");
});

const runtime: Candidate["changes"][number] = {
	...removal,
	changeType: "breaking",
	exportName: null,
	importPath: null,
	evidenceSnippet: "Require Node.js 18  d417dc0",
};

test("a cited Node.js requirement replaces only its Breaking heading and remains insufficient for impact", () => {
	const body = `### Breaking\r\n\r\n- ${runtime.evidenceSnippet}\r\n\r\nhttps://example.invalid/compare/v1...v2`;
	const context = notes(body);
	for (const prefix of ["", "- "]) {
		const change = { ...runtime, evidenceSnippet: prefix + runtime.evidenceSnippet };
		const candidate = { ...proposal, changes: [change] };
		const old = verifyCandidate(candidate, context, "clauses-1");
		assert.deepEqual(old.changes, []);
		assert.deepEqual(old.issues, ["unverified_change", "omitted_change"]);
		const result = check(candidate, context);
		assert.deepEqual(result.issues, []);
		assert.equal(result.coverage.outcome, "candidates");
		assert.deepEqual(result.changes, [
			{
				releaseId: 200,
				changeType: "breaking",
				evidenceLevel: "insufficient",
				reason: "missing_export_name",
				sourceLocation: { sectionLine: 1, line: 3, column: 3 },
				evidenceSnippet: runtime.evidenceSnippet,
			},
		]);
		assert.deepEqual(result.usage, { complete: false, imports: [], queries: [] });
		assert.equal(assessImpact(result.changes, result.usage).kind, "uncertain");
	}
	const heading = check({ ...proposal, changes: [{ ...runtime, evidenceSnippet: "### Breaking" }] }, context);
	assert.deepEqual(heading.changes, []);
	assert.deepEqual(heading.coverage.omitted, ["r1"]);
});

test("a runtime requirement does not erase neighboring changes or justify a model-supplied symbol", () => {
	const change = { ...runtime, evidenceSnippet: "Now requires Node.js v22.4.1 or later." };
	const context = notes(`## Breaking changes:\n1. ${change.evidenceSnippet}\n2. ${removal.evidenceSnippet}`);
	const result = check({ ...proposal, changes: [change] }, context);
	assert.deepEqual(result.issues, ["omitted_change"]);
	assert.deepEqual(result.changes[0].sourceLocation, { sectionLine: 1, line: 2, column: 4 });
	assert.deepEqual(check(proposal, context).coverage.omitted, ["r1"]);
	const all = check({ ...proposal, changes: [change, removal] }, context);
	assert.deepEqual(all.issues, ["missing_usage_query"]);
	assert.equal(all.changes[1].evidenceLevel, "path_verified");
	for (const fields of [
		{ exportName: "parse" },
		{ importPath: "example-sdk" },
		{ changeType: "removal" as const },
		{ evidenceSnippet: "Node.js v22.4.1" },
		{ evidenceSnippet: "Now requires Node.js v22.4.2 or later." },
		{ releaseId: 300 },
	]) {
		const forged = check({ ...proposal, changes: [{ ...change, ...fields }] }, context);
		assert.deepEqual(forged.changes, []);
		assert.deepEqual(forged.coverage.omitted, ["r1"]);
	}
});

test("a runtime substring cannot bypass scope, source integrity, denials or Markdown context", () => {
	const sentence = runtime.evidenceSnippet;
	const candidate = { ...proposal, changes: [runtime] };
	const valid = `### Breaking\n- ${sentence}`;
	for (const body of [
		`- ${sentence}`,
		`## Planned changes\n${valid}`,
		`## Non-breaking\n${valid}`,
		`## Documentation\n${valid}`,
		`### Breaking\n#### Examples\n- ${sentence}`,
		`### Breaking\nFor a future release:\n- ${sentence}`,
		`### Breaking\n- Will not ${sentence}`,
		`### Breaking\n- Do not ${sentence}`,
		`${valid} only for testing`,
		`${valid}\n  in a future release`,
		`${valid}\n\nNode.js 18 is not required.`,
		`${valid}\n- ${sentence}`,
		`${valid}\n- Requires Node.js 20`,
		`### Breaking\n    - ${sentence}`,
		`\`\`\`md\n${valid}\n\`\`\``,
		`<!--\n${valid}\n-->`,
		`<pre>\n${valid}\n\n</pre>`,
	])
		assert.deepEqual(check(candidate, notes(body)).changes, [], body);
	assert.deepEqual(check(candidate, notes(`### Documentation\n\n${valid}`)).issues, []);
	const stale = notes(valid);
	stale.releases[0].version = "1.0.0";
	assert.deepEqual(check(candidate, stale).changes, []);
	const partial = check(
		{ ...proposal, changes: [{ ...runtime, evidenceSnippet: "Require Node.js 18" }] },
		notes(valid),
	);
	assert.deepEqual(partial.changes, []);
	const fabricated = check(
		{ ...proposal, changes: [{ ...runtime, evidenceSnippet: "Require Node.js 19" }] },
		notes(valid),
	);
	assert(fabricated.issues.includes("missing_snippet"));
	assert.deepEqual(fabricated.changes, []);
});

test("a quoted entry point binds only the removed export, even beside a separate property requirement and fenced migration", () => {
	const importPath = "@scope/client/old.v2";
	const first = {
		...removal,
		importPath,
		evidenceSnippet: "Remove `parse` from `@scope/client/old.v2` and make `timeout` a required option for `Client`.",
	};
	const second = {
		...first,
		exportName: "serialize",
		evidenceSnippet: "Remove `serialize` export from `@scope/client/old.v2`",
	};
	const example = {
		...first,
		exportName: "fake",
		evidenceSnippet: "Remove `fake` export from `@scope/client/old.v2`",
	};
	const body = [
		"### Major changes",
		"",
		`-   ${first.evidenceSnippet}`,
		"    The upgrade guide contains this example.",
		"    ````ts",
		`- ${example.evidenceSnippet}`,
		"    ````",
		`-   ${second.evidenceSnippet}`,
		"    Contributed by @author",
	].join("\r\n");
	const context = { ...notes(body), packageName: "@scope/client" };
	const candidate = { ...proposal, changes: [first, second] };
	for (const version of ["clauses-1", "clauses-2"] as const)
		assert.deepEqual(verifyCandidate(candidate, context, version).changes, []);
	const result = check(candidate, context);
	assert.deepEqual(result.coverage.omitted, []);
	assert.deepEqual(result.issues, ["missing_usage_query", "missing_usage_query"]);
	assert.deepEqual(
		result.changes,
		[first, second].map((change, i) => ({
			releaseId: 200,
			importPath,
			exportName: change.exportName,
			changeType: "removal",
			evidenceSnippet: change.evidenceSnippet,
			evidenceLevel: "path_verified",
			reason: "explicit_import_path",
			sourceLocation: { line: i === 0 ? 3 : 8, column: 5 },
		})),
	);
	assert.equal(assessImpact(result.changes, result.usage).kind, "uncertain");
	for (const forged of [
		example,
		{ ...first, exportName: "timeout" },
		{ ...first, exportName: "Client" },
		{ ...first, exportName: "serialize" },
		{ ...first, evidenceSnippet: first.evidenceSnippet.split(" and ")[0] },
		{ ...second, evidenceSnippet: "`serialize` export from `@scope/client/old.v2`" },
		{ ...second, importPath: "@scope/client" },
		{ ...second, importPath: null },
	])
		assert.deepEqual(check({ ...proposal, changes: [forged] }, context).changes, []);
});

const exportList = "Removed exports from 'example-sdk/legacy': Print, `parse`, $read";
const listed = ["Print", "parse", "$read"].map((exportName) => ({
	...removal,
	exportName,
	evidenceSnippet: exportList,
}));

test("one removal list is matched by original name, regardless of order or repeated citation", () => {
	const context = notes(`## Breaking changes\r\n\r\n* ${exportList} \r\n  * Use another entry point instead.`);
	const candidate = { ...proposal, changes: [listed[2], listed[0], listed[1]] };
	assert.deepEqual(verifyCandidate(candidate, context, "clauses-2").changes, []);
	const full = check(candidate, context);
	assert.deepEqual(full.coverage.omitted, []);
	assert.equal(full.changes.length, 3);
	for (const [i, item] of full.changes.entries()) {
		assert.equal(item.evidenceLevel, "path_verified");
		assert.equal(item.importPath, "example-sdk/legacy");
		assert.equal(item.exportName, candidate.changes[i].exportName);
		assert.equal(item.evidenceSnippet, exportList);
		assert.deepEqual(item.sourceLocation, { line: 3, column: 3 });
	}
	const partial = check({ ...proposal, changes: [listed[1], listed[1], listed[0]] }, context);
	assert.equal(partial.changes.length, 2);
	assert.deepEqual(partial.coverage.omitted, ["r1"]);
	assert(partial.issues.includes("duplicate_change"));
	assert(partial.issues.includes("omitted_change"));
	for (const fields of [
		{ exportName: "parseLegacy" },
		{ exportName: "print" },
		{ exportName: "read" },
		{ importPath: "example-sdk" },
		{ importPath: null },
		{ releaseId: 201 },
		{ evidenceRef: "r2" },
		{ changeType: "breaking" as const },
		{ evidenceSnippet: exportList.split(",")[0] },
		{ evidenceSnippet: "Print, `parse`, $read" },
	]) {
		const invalid = check({ ...proposal, changes: [{ ...listed[0], ...fields }] }, context);
		assert.deepEqual(invalid.changes, []);
		assert.deepEqual(invalid.coverage.omitted, ["r1"]);
	}
});

test("an export list can establish the original entry point but needs an independent alias lookup", async (t) => {
	const { context, range } = await evidence(t, "project-b", { exportName: "parse" });
	const evidenceSnippet = 'Removed exports from "example-sdk/legacy": parse';
	const source = { ...notes(evidenceSnippet), queries: context.queries };
	const item = { ...removal, evidenceSnippet };
	const result = check({ ...proposal, changes: [item], locations: [location] }, source);
	assert.deepEqual(result.issues, []);
	assert.equal(assessImpact(result.changes, result.usage, range).kind, "affected");
	const alias = check(
		{ ...proposal, changes: [{ ...item, exportName: location.localName }], locations: [location] },
		source,
	);
	assert(alias.issues.includes("export_mismatch"));
	assert(alias.issues.includes("unverified_location"));
	assert.deepEqual(alias.changes, []);
	assert.deepEqual(alias.usage.imports, []);
});

test("disputed exports, quoted examples and non-current removals cannot supply a verified path", () => {
	const item = { ...removal, evidenceSnippet: "Removed `parse` export from `example-sdk/legacy`" };
	for (const claim of [listed[1], item, removal]) {
		const quote = claim.evidenceSnippet;
		for (const body of [
			`Did not ${quote}`,
			`If we ${quote}`,
			`Documentation: ${quote}`,
			`\`\`${quote}\`\``,
			`\`\`\n${quote}\n\`\``,
			`    ${quote}`,
			`~~~md\n* ${quote}\n~~~`,
			`\`\`\`\`md\n\`\`\`\n* ${quote}\n\`\`\`\``,
			`<!--\n${quote}\n-->`,
			`<pre>\n${quote}\n</pre>`,
			`## Documentation\n### Major changes\n- ${quote}`,
			`  ### Examples\n- ${quote}`,
			`Examples\n--------\n- ${quote}`,
			`## Unreleased\n${quote}`,
			`Examples:\n\n- ${quote}`,
			`## Planned changes\n- ${quote}`,
			`In a future release:\n- ${quote}`,
			`${quote}\n  only in tests`,
			`${quote}\n  in the next release`,
			`${quote}\n\n* ${quote}`,
			`${quote}\n\n\`parse\` is still exported.`,
			`${quote}\n\nWe did not remove parse.`,
			`parse remains available.\n\n${quote}`,
			`${quote}\n\nNo exports were removed.`,
			`${quote}\n\nCorrection: these removals were reverted.`,
		]) {
			const denied = check({ ...proposal, changes: [claim] }, notes(body));
			assert.deepEqual(denied.changes, [], body);
			assert.deepEqual(denied.independentSymbols, [], body);
		}
	}
});

test("reject malformed export lists and paths outside the usage tool grammar and package scope", () => {
	for (const names of [
		"parse as old",
		"parse, parse",
		"parse, `parse`",
		"parse, alias.name",
		"parse,",
		"parse, ...",
		"parse or print",
		"parse, `bad",
		"parse, default",
	]) {
		const evidenceSnippet = `Removed exports from 'example-sdk/legacy': ${names}`;
		assert.deepEqual(
			check({ ...proposal, changes: [{ ...removal, evidenceSnippet }] }, notes(evidenceSnippet)).changes,
			[],
		);
	}
	for (const importPath of [
		"other",
		"example-sdk-more",
		"example-sdk/../x",
		"example-sdk//x",
		"example-sdk/./x",
		"example-sdk/x?y",
		"example-sdk/%2e",
		"example-sdk\\x",
		"example-sdk/",
	]) {
		for (const evidenceSnippet of [
			`Removed exports from '${importPath}': parse, print`,
			`Remove \`parse\` export from \`${importPath}\``,
		]) {
			const claim = { ...removal, evidenceSnippet, importPath };
			assert.deepEqual(check({ ...proposal, changes: [claim] }, notes(evidenceSnippet)).changes, []);
		}
	}
});

test("a verified removal keeps existing punctuation tolerance, error codes and unclassified headings", () => {
	const heading = "### Breaking";
	const context = notes(`${heading}\n- Some changes.\n### Changes\n- ${removal.evidenceSnippet}`);
	const name = { ...runtime, evidenceSnippet: heading };
	const noDot = { ...removal, evidenceSnippet: removal.evidenceSnippet.slice(0, -1) };
	const result = check({ ...proposal, changes: [name, noDot] }, context);
	assert.deepEqual(result.issues, ["missing_usage_query"]);
	assert.deepEqual(
		result.changes.map((c) => c.evidenceLevel),
		["insufficient", "path_verified"],
	);
	const wrong = check({ ...proposal, changes: [{ ...noDot, exportName: "parseLegacy" }] }, context);
	assert(wrong.issues.includes("export_mismatch"));
});
