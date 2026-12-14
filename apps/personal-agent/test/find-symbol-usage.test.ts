// Validate import facts, coverage and host access against an isolated project snapshot.
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { compile } from "@earendil-works/pi-schema";
import { createUsageSearch, usageOutput } from "../src/tools/find-symbol-usage.ts";
import { toolContext } from "./tool-context.ts";

const byPackage = { packageName: "example-sdk", exportName: "parse" };
const byPath = { ...byPackage, importPath: "example-sdk/legacy" };
const output = compile(usageOutput);

function fromSource(t: TestContext, source: string, packageName = byPackage.packageName) {
	const files = [{ file: "src/main.ts", source }];
	return createUsageSearch(toolContext(t, { files }, packageName));
}

for (const [projectId, importPath, localName] of [
	["project-a", "example-sdk", "parse"],
	["project-b", "example-sdk/legacy", "parseLegacy"],
]) {
	test(`${projectId} shares one index and preserves the location of the upstream name`, async (t) => {
		const search = createUsageSearch(toolContext(t, {}, byPackage.packageName, projectId));
		const broad = await search.findSymbolUsage(byPackage);
		assert(output.check(broad));
		assert.equal(broad.kind, "ok");
		assert.partialDeepStrictEqual(broad.coverage, { status: "complete", filesScanned: 1, filesSkipped: 0, gaps: [] });
		assert.equal(broad.matches.length, 1);
		assert.partialDeepStrictEqual(broad.matches[0], {
			...byPackage,
			kind: "named",
			file: "src/index.ts",
			line: 1,
			column: 10,
			importPath,
			localName,
		});
		assert(broad.matches[0].evidenceRef);
		const narrow = await search.findSymbolUsage(byPath);
		assert.equal(narrow.kind, "ok");
		assert.equal(narrow.coverage.status, "complete");
		assert.deepEqual(narrow.matches, importPath === byPath.importPath ? broad.matches : []);
		assert.equal(search.stats.parses, 1);
		assert.equal(search.stats.reads, 1);
	});
}

test("multiple exports on separate lines use 1-based UTF-16 positions and ignore leading trivia", async (t) => {
	const source = ["import {", "  parse,", "  /*注释*/ stringify as encode", '} from "example-sdk";'].join("\r\n");
	const search = fromSource(t, source);
	const parse = await search.findSymbolUsage(byPackage);
	assert.equal(parse.kind, "ok");
	assert.partialDeepStrictEqual(parse.matches[0], { line: 2, column: 3, localName: "parse" });
	const stringify = await search.findSymbolUsage({ ...byPackage, exportName: "stringify" });
	assert.equal(stringify.kind, "ok");
	assert.partialDeepStrictEqual(stringify.matches[0], {
		file: "src/main.ts",
		line: 3,
		column: 10,
		exportName: "stringify",
		localName: "encode",
	});
	assert.notEqual(parse.matches[0].evidenceRef, stringify.matches[0].evidenceRef);
	const alias = await search.findSymbolUsage({ ...byPackage, exportName: "encode" });
	assert.equal(alias.kind, "ok");
	assert.deepEqual(alias.matches, []);
	assert.equal(search.stats.parses, 1);
});

test("scoped roots, subpaths and similarly named packages remain distinct", async (t) => {
	const packageName = "@scope/sdk";
	const search = fromSource(
		t,
		[
			'import { parse } from "@scope/sdk";',
			'import { parse as legacy } from "@scope/sdk/parser/json";',
			'import { parse as other } from "@another/sdk";',
			'import { parse as extra } from "@scope/sdk-extra";',
		].join("\n"),
		packageName,
	);
	const params = { packageName, exportName: "parse" };
	const broad = await search.findSymbolUsage(params);
	assert.equal(broad.kind, "ok");
	assert.deepEqual(
		broad.matches.map((m) => m.importPath),
		["@scope/sdk", "@scope/sdk/parser/json"],
	);
	const exact = await search.findSymbolUsage({ ...params, importPath: "@scope/sdk/parser/json" });
	assert.equal(exact.kind, "ok");
	assert.deepEqual(exact.matches, [broad.matches[1]]);
	assert.equal(exact.matches[0].localName, "legacy");
	assert.equal(exact.matches[0].packageName, packageName);
});

test("two files with the same symbol preserve distinct source paths and stable citations", async (t) => {
	const files = [
		{ file: "src/a.tsx", source: 'import { parse, format } from "example-sdk"; const view = <div />;' },
		{ file: "src/b.mts", source: 'import { parse as old } from "example-sdk/legacy";' },
	];
	const search = createUsageSearch(toolContext(t, { files }));
	const broad = await search.findSymbolUsage(byPackage);
	assert.equal(broad.kind, "ok");
	assert.equal(broad.coverage.filesScanned, 2);
	assert.deepEqual(
		broad.matches.map((m) => m.file),
		["src/a.tsx", "src/b.mts"],
	);
	assert.notEqual(broad.matches[0].evidenceRef, broad.matches[1].evidenceRef);
	const narrow = await search.findSymbolUsage(byPath);
	assert.equal(narrow.kind, "ok");
	assert.deepEqual(narrow.matches, [broad.matches[1]]);
	assert.equal(search.stats.parses, 2);
});

for (const [title, source] of [
	["comments", '/*\nimport { parse } from "example-sdk";\n*/'],
	["string literals", "const text = 'import { parse } from \"example-sdk\";';"],
	["local variables", "const parse = () => 1;"],
	["same symbol in another package", 'import { parse } from "other";'],
	["similar package names", 'import { parse } from "example-sdk-extra/legacy";'],
	["relative imports", 'import { parse } from "../example-sdk";'],
	["unrelated dynamic imports", 'if (condition) await import("other");'],
	["unrelated re-exports", 'export * from "other/legacy";'],
]) {
	test(`${title} yield a complete empty result`, async (t) => {
		const result = await fromSource(t, source).findSymbolUsage(byPackage);
		assert.equal(result.kind, "ok");
		assert.equal(result.coverage.status, "complete");
		assert.deepEqual(result.matches, []);
	});
}

for (const [title, source, reason] of [
	["default import", 'import parse from "example-sdk";', "default_import"],
	["namespace import", 'import * as sdk from "example-sdk";', "namespace_import"],
	["conditional dynamic import", 'if (condition) await import("example-sdk/legacy");', "dynamic_import"],
	["unknown dynamic target", "const sdk = await import(name);", "dynamic_import"],
	["re-export", 'export { parse } from "example-sdk";', "reexport"],
	["barrel", 'export * from "example-sdk/legacy";', "reexport"],
	["require", 'const { parse } = require("example-sdk");', "require"],
	["import assignment", 'import sdk = require("example-sdk");', "require"],
	["type clause", 'import type { parse } from "example-sdk";', "type_import"],
	["type specifier", 'import { type parse } from "example-sdk";', "type_import"],
	["syntax error", 'import { parse as } from "example-sdk";', "syntax_error"],
]) {
	test(`${title} leaves an explicit coverage gap without creating a false match`, async (t) => {
		const result = await fromSource(t, source).findSymbolUsage(byPackage);
		assert(output.check(result));
		assert.equal(result.kind, "ok");
		assert.equal(result.coverage.status, "incomplete");
		assert(result.coverage.gaps.includes(reason));
		assert.deepEqual(result.matches, []);
	});
}

test("gaps for a different export or entry point do not obscure exact matches", async (t) => {
	const search = fromSource(
		t,
		[
			'import { type Options, parse as legacy } from "example-sdk/legacy";',
			'const sdk = await import("example-sdk");',
		].join("\n"),
	);
	const exact = await search.findSymbolUsage(byPath);
	assert.equal(exact.kind, "ok");
	assert.equal(exact.matches.length, 1);
	assert.equal(exact.coverage.status, "complete");
	const broad = await search.findSymbolUsage(byPackage);
	assert.equal(broad.kind, "ok");
	assert.deepEqual(broad.matches, exact.matches);
	assert.equal(broad.coverage.status, "incomplete");
	assert.deepEqual(broad.coverage.gaps, ["dynamic_import"]);
	assert.equal(search.stats.parses, 1);
});

test("a file budget gap remains visible even with an exact match", async (t) => {
	const search = createUsageSearch(toolContext(t, { gaps: ["file_limit"], filesSkipped: 2 }));
	const result = await search.findSymbolUsage(byPath);
	assert.equal(result.kind, "ok");
	assert.equal(result.matches.length, 1);
	assert.partialDeepStrictEqual(result.coverage, { status: "incomplete", filesScanned: 1, filesSkipped: 2 });
	assert(result.coverage.gaps.includes("file_limit"));
});

test("a real excerpt yields a candidate without certifying the rest of the project", async (t) => {
	const search = createUsageSearch(toolContext(t, {}, "yaml", "pi"));
	const result = await search.findSymbolUsage({ packageName: "yaml", exportName: "parse" });
	assert.equal(result.kind, "ok");
	assert.equal(result.coverage.status, "incomplete");
	assert(result.coverage.gaps.includes("excerpt"));
	assert.equal(result.matches.length, 1);
	assert.equal(result.matches[0].file, "packages/coding-agent/src/utils/frontmatter.ts");
});

test("unauthorized calls never read files and revoked access cannot reuse a cached index", async (t) => {
	const ctx = toolContext(t);
	let allowed = false;
	const search = createUsageSearch({ ...ctx, authorize: (scope) => allowed && ctx.authorize(scope) });
	assert.equal((await search.findSymbolUsage(byPackage)).kind, "scope_denied");
	allowed = true;
	assert.equal((await search.findSymbolUsage({ ...byPackage, packageName: "other" })).kind, "scope_denied");
	assert.equal((await search.findSymbolUsage({ ...byPackage, path: "../private.ts" })).kind, "invalid_input");
	assert.equal((await search.findSymbolUsage(byPackage, AbortSignal.abort())).kind, "cancelled");
	assert.equal(search.stats.reads, 0);
	assert.equal(search.stats.parses, 0);
	assert.equal((await search.findSymbolUsage(byPath)).kind, "ok");
	allowed = false;
	assert.equal((await search.findSymbolUsage(byPath)).kind, "scope_denied");
	assert.equal(search.stats.reads, 1);
	assert.equal(search.stats.parses, 1);
});

test("foreign and escaping import paths are rejected before opening the snapshot", async (t) => {
	const search = createUsageSearch(toolContext(t));
	for (const importPath of [
		"other/legacy",
		"example-sdk/../private",
		"C:/private",
		"../private",
		"example-sdk-extra",
	]) {
		assert.equal((await search.findSymbolUsage({ ...byPackage, importPath })).kind, "invalid_input");
	}
	assert.equal(search.stats.reads, 0);
	assert.equal(search.stats.parses, 0);
});

test("cancelling a started scan does not poison a later query", async (t) => {
	const files = [
		{ file: "src/a.ts", source: 'import { parse } from "example-sdk";' },
		{ file: "src/b.ts", source: 'import { parse } from "example-sdk/legacy";' },
	];
	const search = createUsageSearch(toolContext(t, { files }));
	const controller = new AbortController();
	const pending = search.findSymbolUsage(byPath, controller.signal);
	// The scanner yields before each file. The first parse should have finished when our turn arrives.
	await setImmediate();
	controller.abort();
	assert.equal((await pending).kind, "cancelled");
	assert.equal(search.stats.parses, 1);
	const result = await search.findSymbolUsage(byPath);
	assert.equal(result.kind, "ok");
	assert.equal(result.matches.length, 1);
	assert.equal(result.matches[0].file, "src/b.ts");
	assert.equal(result.coverage.filesScanned, 2);
});

test("an expired timeout cannot start parsing", async (t) => {
	const search = createUsageSearch({ ...toolContext(t), timeoutMs: 0 });
	const result = await search.findSymbolUsage(byPath);
	assert.deepEqual(result, { kind: "unavailable", reason: "timeout" });
	assert.equal(search.stats.reads, 0);
	assert.equal(search.stats.parses, 0);
});
