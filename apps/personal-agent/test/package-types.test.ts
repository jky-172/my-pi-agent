// Paired, offline compiler checks use only the supplied package and project, never a local installation.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { prepareTask } from "../scripts/npm-p0/close-paired.ts";
import { readDeclarations } from "../scripts/npm-p0/declaration-cache.ts";
import { type Frozen, prior, thaw } from "../scripts/npm-p0/inputs.ts";
import { grants } from "../scripts/npm-p0/projects.ts";
import { verifiedPackages } from "../scripts/npm-p0/supplements.ts";
import { type Client, scanClient } from "../src/analysis/call-index.ts";
import { compareApi } from "../src/analysis/package-api.ts";
import { comparePackageTypes } from "../src/analysis/package-types.ts";
import { safeRead } from "../src/tools/project.ts";

function consumer(source: string): Client {
	return {
		snapshot: "a".repeat(64),
		manifest: '{"type":"module"}',
		gaps: [],
		files: [
			{
				file: "tsconfig.json",
				source: `{
				// Configuration is JSONC, not an executable project.
				"compilerOptions": {
					"strict": true, "module": "NodeNext", "target": "ES2022", "lib": ["ES2022"],
					"skipLibCheck": true, "plugins": [{"name":"do-not-load"}]
				},
				"include": ["src"], "exclude": ["**/*.test.ts"]
			}`,
			},
			{ file: "src/app.ts", source },
			{ file: "src/app.test.ts", source: "const broken =" },
			{ file: "other.ts", source: "const ignored =" },
		],
	};
}

function pkg(source: string) {
	return new Map([
		["package.json", '{"type":"module","main":"index.js","types":"index.d.ts"}'],
		["index.js", "export function paint(){}; throw Error('must not execute')"],
		["index.d.ts", source],
	]);
}

test("an alias's signature changes without a runtime removal, only new consumer errors count", (t) => {
	t.mock.method(ts.sys, "fileExists", () => assert.fail("host stat"));
	t.mock.method(ts.sys, "readFile", () => assert.fail("host read"));
	t.mock.method(ts.sys, "readDirectory", () => assert.fail("host directory"));
	const client = consumer(`import {paint as draw} from 'widget';
const baseline: number = false;
draw(1);
function f(draw: (x: number) => void) { draw(2) }`);
	const a = pkg("export function paint(v: number): void;");
	const b = pkg("export function paint(v: string): void;");
	assert.deepEqual(compareApi("widget", "widget", "import", a, b).changes, []);
	const result = comparePackageTypes("widget", client, a, b);
	assert.deepEqual(result.gaps, []);
	assert.equal(result.status, "compared");
	assert.deepEqual(result.roots, ["src/app.ts"]);
	assert.match(result.standardLibrarySha256 ?? "", /^[0-9a-f]{64}$/);
	assert.equal(result.candidates.length, 1);
	const [change] = result.candidates;
	assert.equal(change.id, scanClient("widget", client).locations.find((l) => l.kind === "call")?.id);
	assert.equal(change.exportName, "paint");
	assert.equal(change.before[0].file, "index.d.ts");
	assert.equal(change.after[0].signature, "(v: string): void");
	assert.deepEqual(
		result.addedDiagnostics.map((d) => [d.file, d.line, d.column, d.code]),
		[["src/app.ts", 3, 6, 2345]],
	);
	assert.deepEqual(change.diagnostics, result.addedDiagnostics);
});

test("conditional subpaths, namespace and default object calls preserve declaration sites and all overloads", () => {
	const client = consumer(`import * as tools from 'widget/sub';
import api from 'widget/sub';
tools.draw(1);
api.draw("a");`);
	function make(type: string) {
		const files = pkg("");
		files.set(
			"package.json",
			JSON.stringify({ exports: { "./sub": { import: { types: "./import.d.mts" }, require: "./require.d.cts" } } }),
		);
		files.set("require.d.cts", "export const unrelated: never;");
		files.set(
			"import.d.mts",
			`export function draw(x: string): number;
export function draw(x: ${type}): number;
declare const api: { draw(value: ${type} | string): number };
export default api;`,
		);
		return files;
	}
	const result = comparePackageTypes("widget", client, make("number"), make("boolean"));
	assert.deepEqual(result.gaps, []);
	assert.deepEqual(
		result.candidates.map((c) => [c.entry, c.exportName, c.members, c.after.length, c.diagnostics.length]),
		[
			["widget/sub", "*", ["draw"], 2, 1],
			["widget/sub", "default", ["draw"], 1, 0],
		],
	);
	assert.equal(result.candidates[0].after[1].file, "import.d.mts");
	assert.equal(result.candidates[0].after[1].line, 2);
	assert.equal(result.addedDiagnostics[0].code, 2769);
});

test("a parameter rename is immaterial, a widened signature is a candidate even without errors", () => {
	const client = consumer("import {paint} from 'widget'; paint(1);");
	const a = pkg("export function paint(v: number): void;");
	const b = pkg("// docs\nexport function paint(label: number): void;");
	const c = pkg("export function paint(label?: number): void;");
	const result = comparePackageTypes("widget", client, a, b);
	assert.equal(result.status, "compared");
	assert.deepEqual(result.candidates, []);
	const changed = comparePackageTypes("widget", client, b, c);
	assert.equal(changed.candidates.length, 1);
	assert.deepEqual(changed.addedDiagnostics, []);
});

test("type-only imports can reveal new diagnostics without a runtime call or an inferred signature", () => {
	const client = consumer("import type {Brush} from 'widget'; const brush: Brush = {ink: 1};");
	const before = pkg("export interface Brush { ink: number }");
	const after = pkg("export interface Brush { ink: string }");
	const result = comparePackageTypes("widget", client, before, after);
	assert.equal(result.status, "compared");
	assert.deepEqual(result.candidates, []);
	assert.deepEqual(
		result.addedDiagnostics.map((d) => d.code),
		[2322],
	);
});

test("missing declarations, broken transitive types, invalid config and external type roots remain unknown", () => {
	const client = consumer("import {paint} from 'widget'; paint(1);");
	const a = pkg("export function paint(v: number): void;");
	const missing = pkg("");
	missing.delete("index.d.ts");
	const foreign = pkg("import type {Box} from 'other'; export function paint(v: Box): void;");
	const invalid = pkg("export function paint(:");
	for (const [files, reason] of [
		[missing, "missing_declarations"],
		[foreign, "declaration:TS2307"],
		[invalid, "compiler:TS"],
	] as const) {
		const result = comparePackageTypes("widget", client, a, files);
		assert.equal(result.status, "unknown");
		assert(
			result.gaps.some((g) => g.startsWith(`after:${reason}`)),
			result.gaps.join(", "),
		);
		assert.deepEqual(result.candidates, []);
		assert.deepEqual(result.addedDiagnostics, []);
	}
	for (const source of [
		"{",
		"[]",
		"null",
		'{"extends":"../tsconfig.json"}',
		'{"compilerOptions":{"types":["node"]}}',
		'{"compilerOptions":{"baseUrl":"."}}',
	]) {
		client.files[0].source = source;
		assert.equal(comparePackageTypes("widget", client, a, a).status, "unknown");
	}
});

test("explicitly disabling JS checking cannot be mistaken for a clean comparison", () => {
	const client = consumer("import {paint} from 'widget'; paint(1);");
	client.files[1].file = "src/app.js";
	client.files[0].source =
		'{"compilerOptions":{"allowJs":true,"checkJs":false,"module":"NodeNext","lib":["ES2020"]},"files":["src/app.js"]}';
	const result = comparePackageTypes(
		"widget",
		client,
		pkg("export function paint(x:number):void;"),
		pkg("export function paint(x:string):void;"),
	);
	assert.equal(result.status, "unknown");
	assert(result.gaps.includes("after:unchecked_js:src/app.js"));
});

test("the two original npm pairs have no shared frozen declaration environment", async () => {
	const dir = join(import.meta.dirname, "../experiments/npm-p0/days-6-8");
	const inputs: Frozen[] = JSON.parse(safeRead(dir, "inputs.json"));
	const pairs = inputs.filter((f) => f.locked);
	assert.equal(pairs.length, 2);
	for (const item of pairs) {
		const parent = await prior(item.origin.id, grants);
		const { files, packages, snapshot } = thaw(dir, parent, item);
		assert(packages);
		const { packageName } = item.origin.grant;
		const client = { files, snapshot, manifest: parent.project.manifest, gaps: parent.project.gaps };
		const result = comparePackageTypes(packageName, client, packages.before.files, packages.after.files);
		assert.equal(result.status, "unknown");
		assert(result.gaps.includes("before:missing_declarations"));
		assert(result.gaps.includes(packageName === "glob" ? "missing_tsconfig" : "after:missing_declarations"));
		assert.deepEqual(result.addedDiagnostics, []);
	}
});

test("a shared frozen @types package gives coverage independently of other missing dependency types", () => {
	const client = consumer("import * as lib from 'widget'; lib.paint(42);");
	client.gaps = ["tsconfig_alias"];
	client.files[0].source = `{
		"compilerOptions": {
			// "baseUrl": "./",
			"module": "CommonJS", "strict": true, "lib": ["ES2020"]
		},
		"files": ["src/app.ts"]
	}`;
	const files = new Map([["package.json", '{"name":"widget","main":"index.js"}']]);
	const companion = new Map([
		["package.json", '{"name":"@types/widget","types":"index.d.ts"}'],
		["index.d.ts", "export function paint(v: number): void;"],
	]);
	const result = comparePackageTypes("widget", client, files, files, companion);
	assert.deepEqual(result.gaps, []);
	assert.deepEqual(result.sourceGaps, ["tsconfig_alias"]);
	assert.equal(result.status, "compared");
	assert.deepEqual(result.before, {
		declarations: ["@types/widget/index.d.ts"],
		resolvedCalls: 1,
		diagnosticCount: 0,
	});
	assert.deepEqual(result.after, result.before);
	assert.deepEqual(result.candidates, []);
	client.files[1].source += "import {x} from 'other'; x();";
	const partial = comparePackageTypes("widget", client, files, files, companion);
	assert.equal(partial.status, "unknown");
	assert.equal(partial.after?.resolvedCalls, 1);
	assert(partial.gaps.includes("after:unresolved_dependency:TS2307"));
	assert.deepEqual(partial.addedDiagnostics, []);
	companion.set("package.json", '{"name":"@types/other"}');
	assert.deepEqual(comparePackageTypes("widget", client, files, files, companion).gaps, [
		"invalid_companion_manifest",
	]);
});

test("a shared baseline permits local comparisons only when the declaration dependencies resolve", () => {
	const client = consumer("import {paint} from 'widget'; import {x} from 'other'; paint(x);");
	const a = pkg("export function paint(v: number): void;");
	const b = pkg("export function paint(v: string): void;");
	const shared = pkg(
		"interface Base { x: number } interface Broken extends Base { x: string } export const x: number;",
	);
	const cache = { packages: new Map([["other", shared]]), sha256: "d".repeat(64) };
	const partial = comparePackageTypes("widget", client, a, b, undefined, cache);
	assert.equal(partial.status, "unknown");
	assert.equal(partial.comparison?.signatureChanges, 1);
	assert.equal(partial.comparison?.addedDiagnostics[0].code, 2345);
	assert.deepEqual(partial.candidates, []);
	assert.deepEqual(partial.addedDiagnostics, []);
	shared.set("index.d.ts", "import type { Missing } from 'third'; export const x: number;");
	const unresolved = comparePackageTypes("widget", client, a, b, undefined, cache);
	assert.equal(unresolved.comparison, null);
	assert(unresolved.gaps.includes("before:declaration:TS2307"));
	shared.set("index.d.ts", "export const x: number;");
	const complete = comparePackageTypes("widget", client, a, b, undefined, cache);
	assert.equal(complete.status, "compared");
	assert.equal(complete.comparison?.signatureChanges, 1);
	assert.deepEqual(complete.comparison?.addedDiagnostics, complete.addedDiagnostics);
	assert.deepEqual(complete.comparison?.sharedDeclarationErrors, []);
});

test("setup-go uses lock-matched declarations from the offline archive, without loading its packages", async (t) => {
	t.mock.method(globalThis, "fetch", () => assert.fail("network"));
	const p = await prepareTask("close-setup-go");
	const cache = readDeclarations(p);
	assert.equal(cache.packages.size, 10);
	for (const files of cache.packages.values()) {
		for (const path of files.keys()) assert.match(path, /\.d\.[cm]?ts$|(^|\/)package\.json$/);
	}
	const [semver] = verifiedPackages(p);
	const dir = join(import.meta.dirname, "../experiments/npm-p0/days-6-8");
	const inputs: Frozen[] = JSON.parse(safeRead(dir, "inputs.json"));
	const item = inputs.find((f) => f.origin.grant.projectId === "setup-go");
	assert(item);
	const parent = await prior(item.origin.id, grants);
	const { files, packages, snapshot } = thaw(dir, parent, item);
	assert(packages);
	const client = { files, snapshot, manifest: parent.project.manifest, gaps: parent.project.gaps };
	const result = comparePackageTypes(
		"semver",
		client,
		packages.before.files,
		packages.after.files,
		semver.files,
		cache,
	);
	assert.equal(result.before?.resolvedCalls, 7);
	assert.equal(result.after?.resolvedCalls, 7);
	assert.equal(result.status, "unknown");
	assert.deepEqual(result.gaps, [
		"after:declaration:TS2344",
		"after:declaration:TS2430",
		"before:declaration:TS2344",
		"before:declaration:TS2430",
	]);
	const { comparison } = result;
	assert(comparison);
	assert.equal(comparison.pairedCalls.length, 7);
	assert.equal(comparison.signatureChanges, 0);
	assert.deepEqual(comparison.addedDiagnostics, []);
	for (const { before, after } of comparison.pairedCalls) {
		assert.equal(before[0].packageName, "@types/semver");
		assert.deepEqual(before, after);
	}
	assert.deepEqual(
		comparison.sharedDeclarationErrors.map(({ file, line, code }) => [file, line, code]),
		[
			["node_modules/@types/node/buffer.d.ts", 631, 2430],
			["node_modules/@types/node/fs/promises.d.ts", 56, 2344],
			["node_modules/@types/node/fs/promises.d.ts", 238, 2344],
		],
	);
	assert.deepEqual(result.addedDiagnostics, []);
	assert.deepEqual(result.candidates, []);
	p.right.tree["node_modules/@types/node"].version = "0.0.0";
	assert.throws(() => readDeclarations(p), /declaration_lock_changed/);
});
