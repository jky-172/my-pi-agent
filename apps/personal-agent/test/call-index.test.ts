// The ranking oracle uses unrelated modules, sites and names.
import assert from "node:assert/strict";
import { test } from "node:test";
import ts from "typescript";
import { rank, scanClient } from "../src/analysis/call-index.ts";
import { compareApi } from "../src/analysis/package-api.ts";

const snapshot = "c".repeat(64);
function scan(source: string) {
	return scanClient("@lab/kit", { snapshot, files: [{ file: "main.mts", source }], gaps: [] });
}
test("named alias and namespace bind by symbol; shadowing, member reads, and type-only imports are distinct", () => {
	const r = scan(`import {paint as draw, type Brush} from "@lab/kit";
import * as api from "@lab/kit/sub";
import type Ghost from "@lab/kit";
draw(); function inner(draw: Function){ draw(); }
api.paint; api.open(); type X=typeof draw;`);
	assert.deepEqual(
		r.locations.filter((l) => l.kind === "call").map((l) => [l.line, l.column, l.exportName, l.localName, l.members]),
		[
			[4, 1, "paint", "draw", []],
			[5, 12, "*", "api", ["open"]],
		],
	);
	assert.equal(r.locations.filter((l) => l.kind === "member").length, 2);
	assert.equal(r.locations.filter((l) => l.kind === "import").length, 2);
	assert(r.gaps.includes("type_import"));
});
test("entry, mode, and original export must all match, even for identically spelled members", () => {
	const r = scan(`import {paint as a} from "@lab/kit";
import * as b from "@lab/kit/sub";
import c from "@lab/kit/sub";
a(); b.paint(); c.paint();`);
	const pkg = (source: string) =>
		new Map([
			["package.json", JSON.stringify({ exports: { "./sub": "./file.mjs" } })],
			["file.mjs", source],
		]);
	const d = compareApi("@lab/kit", "@lab/kit/sub", "import", pkg("export const paint=1"), pkg("export {}"));
	const { ranked } = rank(r, [d]);
	assert.deepEqual(
		ranked.filter((l) => l.risk).map((l) => l.localName),
		["b", "b"],
	);
	assert(!rank(r, [{ ...d, mode: "require" }]).ranked.some((l) => l.risk));
});
test("computed and dynamic accesses and forwarding stay unresolved; syntax failures retain other hits", () => {
	const r = scan(`import d from "@lab/kit"; d[key](); import("@lab/kit");
const proxy=d; proxy(); d.io.deep(); export * from "@lab/kit"; d();`);
	assert.deepEqual(
		r.locations.filter((l) => l.kind === "call").map((l) => l.exportName),
		["default"],
	);
	for (const gap of ["computed_member", "dynamic_import", "deep_member", "reexport", "possible_forwarding"])
		assert(r.gaps.includes(gap));
	const bad = scanClient("widget", {
		snapshot,
		gaps: ["tsconfig_alias"],
		files: [
			{ file: "a.ts", source: "const =" },
			{ file: "widget.test.jsx", source: 'import w from "widget"; w();' },
		],
	});
	assert(bad.gaps.includes("tsconfig_alias") && bad.gaps.includes("syntax:a.ts"));
	assert.equal(bad.scanned, 1);
	assert.equal(bad.locations[1].group, "test");
});
test("Program never falls back to host resolution or evaluates plugins; top three stable across file orders", (t) => {
	t.mock.method(ts.sys, "readFile", () => assert.fail("host read"));
	t.mock.method(ts.sys, "fileExists", () => assert.fail("host stat"));
	const files = ["a.test.js", "b.jsx", "x.config.js", "z.mjs"].map((file) => ({
		file,
		source: 'import f from "widget"; f()',
	}));
	files.push({ file: "tsconfig.json", source: '{"compilerOptions":{"plugins":[{"name":"bad"}]}}' });
	const r = () => rank(scanClient("widget", { snapshot, files, gaps: [], manifest: '{"type":"module"}' }), []);
	const a = r();
	files.reverse();
	assert.deepEqual(a.top, r().top);
	assert.deepEqual(
		a.ranked.slice(0, 3).map((l) => l.file),
		["b.jsx", "b.jsx", "z.mjs"],
	);
});
