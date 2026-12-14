// Test parser positions and module identity independently of the query layer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type ImportIndex, indexFile, packageOf } from "../src/analysis/import-index.ts";
import { createUsageSearch } from "../src/tools/find-symbol-usage.ts";
import { toolContext } from "./tool-context.ts";

test("the two queries share one parse of each frozen fixture", async (t) => {
	for (const projectId of ["project-a", "project-b"]) {
		const search = createUsageSearch(toolContext(t, {}, "example-sdk", projectId));
		const query = { packageName: "example-sdk", exportName: "parse" };
		const broad = await search.findSymbolUsage(query);
		const exact = await search.findSymbolUsage({ ...query, importPath: "example-sdk/legacy" });
		assert.equal(broad.kind, "ok");
		assert.equal(exact.kind, "ok");
		assert.equal(broad.matches.length, 1);
		assert.equal(exact.matches.length, projectId === "project-a" ? 0 : 1);
		assert.equal(broad.matches[0].column, 10);
		assert.equal(search.stats.parses, 1);
		assert.equal(search.stats.reads, 1);
	}
});

test("npm subpaths are segmented while built-ins and local paths are excluded", () => {
	for (const path of [
		"./sdk",
		"../relative",
		"/absolute",
		"fs",
		"fs/promises",
		"node:util",
		"D:/other",
		"https://example.invalid",
		"#imports",
		"@alias",
	])
		assert.equal(packageOf(path), undefined);
	assert.equal(packageOf("@scope/sdk/parser/json"), "@scope/sdk");
	assert.equal(packageOf("example-sdk-extra"), "example-sdk-extra");
});

test("a single AST distinguishes aliases, quoted text and unsupported import mechanisms", () => {
	const index: ImportIndex = { imports: [], gaps: [], filesScanned: 0, filesSkipped: 0, collectedAt: "now" };
	indexFile(
		"src/view.tsx",
		[
			"// import {parse} from 'other'",
			"import {",
			"  parse as parseLegacy, type X",
			"} from 'example-sdk/legacy'",
			"const ui = <div>import text</div>",
			"import x = require('other')",
		].join("\r\n"),
		"ref",
		index,
	);
	assert.deepEqual(index.imports, [
		{
			kind: "named",
			file: "src/view.tsx",
			line: 3,
			column: 3,
			exportName: "parse",
			localName: "parseLegacy",
			packageName: "example-sdk",
			importPath: "example-sdk/legacy",
			evidenceRef: "ref/src/view.tsx#L3C3",
		},
	]);
	assert.deepEqual(index.gaps, [
		{ reason: "type_import", importPath: "example-sdk/legacy", exportName: "X" },
		{ reason: "require", importPath: "other" },
	]);
	assert.equal(index.filesScanned, 1);
});
