// Exercise upstream-only claims independently of benchmark samples and downstream lookups.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { type Candidate, type VerificationContext, verifyCandidate } from "../src/agent/verification.ts";
import { assessImpact } from "../src/analysis/impact.ts";
import { changeSchema } from "../src/extraction.ts";

type Claim = Candidate["changes"][number];
const schema = compile(changeSchema);
const packageName = "chromakit";
const repository = "synthetic/chromakit";
const collectedAt = "2026-02-02T00:00:00Z";
const path = "chromakit/ui";

function claim<T extends string | null>(
	changeType: Claim["changeType"],
	exportName: T,
	evidenceSnippet: string,
): Claim & { exportName: T } {
	return { evidenceRef: "r1", releaseId: 42, changeType, exportName, importPath: null, evidenceSnippet };
}

const engine = claim("breaking", null, "- Declared Node >= 18 in package.json");
const api = claim(
	"deprecation",
	"LegacyTone",
	"* [change](https://example.invalid/42) Deprecate 'LegacyTone' and backport 'Tone' type",
);
const hook = claim("behavior", "usePalette", "- **usePalette:** refresh the cached value when inputs change");

function verify(
	rawBody: string,
	changes: Claim[],
	options: {
		queries?: VerificationContext["queries"];
		version?: "clauses-6" | "clauses-7";
		reviewed?: string[];
	} = {},
) {
	const release = {
		repository,
		rawBody,
		releaseId: 42,
		tagName: "v3.0.0",
		releaseUrl: "https://example.invalid/synthetic/chromakit/releases/tag/v3.0.0",
		publishedAt: "2026-02-01T00:00:00Z",
		collectedAt,
	};
	const result = verifyCandidate(
		{ reviewed: options.reviewed ?? ["r1"], changes, locations: [] },
		{
			repository,
			packageName,
			installedVersion: "2.0.0",
			targetVersion: "3.0.0",
			releases: [{ release, ref: "r1", version: "3.0.0", snapshotRef: "a".repeat(64) }],
			queries: options.queries ?? [],
		},
		options.version ?? "clauses-7",
	);
	for (const fact of result.changes) assert(schema.check(fact));
	return result;
}

function usage(exportName: string): VerificationContext["queries"][number] {
	return {
		kind: "ok",
		query: { packageName, exportName },
		projectSnapshotRef: "b".repeat(64),
		collectedAt,
		matches: [
			{
				kind: "named",
				file: "src/color.ts",
				line: 1,
				column: 10,
				packageName,
				importPath: path,
				exportName,
				localName: exportName,
				evidenceRef: "src/color.ts#L1C10",
			},
		],
		coverage: { status: "complete", filesScanned: 1, filesSkipped: 0, gaps: [] },
	};
}

test("new evidence survives without a project lookup and preserves the physical source line", () => {
	for (const item of [
		engine,
		api,
		claim("deprecation", "OldToken", "+ Deprecate 'OldToken'"),
		...["Deprcate", "Deprecatee"].map((verb) => ({
			...api,
			evidenceSnippet: api.evidenceSnippet.replace("Deprecate", verb),
		})),
		hook,
		claim("behavior", "useGrid", "- **useGrid**: recompute the result when dependencies change"),
	]) {
		const body = `### ${item.changeType === "behavior" ? "Bug Fixes" : "Changes"}\r\n\r\n${item.evidenceSnippet}`;
		assert.deepEqual(verify(body, [item], { version: "clauses-6" }).changes, [], body);
		const result = verify(body, [item]);
		assert.equal(result.changes.length, 1, body);
		assert.deepEqual(result.coverage.omitted, []);
		assert.equal(result.coverage.outcome, "candidates");
		assert.partialDeepStrictEqual(result.changes[0], {
			releaseId: 42,
			changeType: item.changeType,
			evidenceSnippet: item.evidenceSnippet.slice(2),
			sourceLocation: { line: 3, column: 3 },
			...(item.exportName
				? { evidenceLevel: "symbol_only", exportName: item.exportName, reason: "missing_import_path" }
				: { evidenceLevel: "insufficient", reason: "missing_export_name" }),
		});
		assert.equal(assessImpact(result.changes, result.usage).kind, "uncertain");
	}
});

test("a complete scan with or without a matching name cannot supply the missing path", () => {
	for (const item of [api, hook]) {
		const match = usage(item.exportName);
		const withoutLookup = verify(item.evidenceSnippet, [item]);
		for (const query of [match, { ...match, matches: [] }]) {
			const result = verify(item.evidenceSnippet, [item], { queries: [query] });
			assert.equal(result.changes[0]?.evidenceLevel, "symbol_only");
			assert.deepEqual(result.changes, withoutLookup.changes);
			assert.deepEqual(result.coverage, withoutLookup.coverage);
			assert.equal(result.usage.complete, true);
			assert.deepEqual(assessImpact(result.changes, result.usage), {
				kind: "uncertain",
				impactLevel: "unknown",
				evidenceLevel: "symbol_only",
				reason: "missing_import_path",
				candidates: query.matches,
			});
		}
		const narrow = { ...match, query: { ...match.query, importPath: path } };
		const scoped = verify(item.evidenceSnippet, [item], { queries: [narrow] });
		assert.deepEqual(scoped.changes, withoutLookup.changes);
		assert.equal(scoped.usage.complete, false);
		assert.equal(assessImpact(scoped.changes, scoped.usage).kind, "uncertain");
	}
});

test("proposals cannot replace the reviewed release, exact subject, action or source path", () => {
	for (const item of [engine, api, hook]) {
		const body = item.evidenceSnippet;
		assert.deepEqual(verify(body, [item], { reviewed: [] }).changes, []);
		for (const override of [
			{ evidenceRef: "r2" },
			{ releaseId: 43 },
			{ exportName: "Tone" },
			{ changeType: "removal" as const },
			{ importPath: path },
			{ evidenceSnippet: body.slice(2) },
			{ evidenceSnippet: body.slice(0, -2) },
		])
			assert.deepEqual(verify(body, [{ ...item, ...override }]).changes, [], body);
	}
});

test("a verbatim line cannot escape a future, example, duplicate, withdrawal or surrounding denial", () => {
	for (const [item, denial] of [
		[engine, "Node >= 18 is not required."],
		[api, "'LegacyTone' is not deprecated."],
		[hook, "'usePalette' has not changed."],
	] as const) {
		const line = item.evidenceSnippet;
		for (const body of [
			`### Future releases\n${line}`,
			`### Examples\n${line}`,
			`~~~md\n${line}\n~~~`,
			`${line}\n${line}`,
			`${line}\nThis change was reverted.`,
			`${line}\nThe above change was canceled.`,
			`${line}\n- This change was canceled.`,
			`${line}\n\n  only in tests`,
			`${line}\nCorrection: ${denial}`,
			`${line}. This is hypothetical.`,
		])
			assert.deepEqual(verify(body, [item]).changes, [], body);
	}
});

test("maintenance, unrelated targets and speculative or negated updates do not qualify", () => {
	for (const [item, lines] of [
		[engine, ["Sync Node to 20.1.0", "Declared Node >= 18 in CI", "Did not declare Node >= 18 in package.json"]],
		[
			api,
			[
				"Deprcate 'LegacyTone'",
				"Depcate 'LegacyTone' and backport 'Tone' type",
				"Depreciate 'LegacyTone' and backport 'Tone' type",
				"Deprecate 'LegacyTone' option",
				"Deprecate 'LegacyTone' and backport 'LegacyTone' type",
				"Do not deprecate 'LegacyTone' and backport 'Tone' type",
				"Deprecate 'Tone' and backport 'LegacyTone' type",
			],
		],
		[
			hook,
			[
				"**usePalette:** update dependencies",
				"**usePalette:** refresh docs when inputs change",
				"**usePalette:** explain how to refresh the cached value when inputs change",
				"**usePalette:** add a new option",
				"**usePalette:** do not refresh the cached value when inputs change",
				"**usePalette:** will refresh the cached value when inputs change",
			],
		],
	] as const) {
		for (const evidenceSnippet of lines)
			assert.deepEqual(verify(evidenceSnippet, [{ ...item, evidenceSnippet }]).changes, [], evidenceSnippet);
	}
});

test("a weak fact preserves independent strong evidence and its coverage obligation", () => {
	const strong = { ...claim("removal", "adjust", "- Removed `adjust` from `chromakit/ui`."), importPath: path };
	const options = { queries: [usage("adjust")] };
	const single = verify(strong.evidenceSnippet, [strong], options);
	assert.equal(assessImpact(single.changes, single.usage).kind, "affected");
	const body = `${strong.evidenceSnippet}\n${engine.evidenceSnippet}`;
	assert.deepEqual(verify(body, [engine]).coverage.omitted, ["r1"]);
	const mixed = verify(body, [strong, engine], options);
	assert.deepEqual(
		mixed.changes.map((change) => change.evidenceLevel),
		["path_verified", "insufficient"],
	);
	assert.deepEqual(mixed.usage.imports, single.usage.imports);
	assert.equal(assessImpact(mixed.changes, mixed.usage).kind, "uncertain");
});
