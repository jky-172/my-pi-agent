// Generic package surfaces, including unsupported evidence and hostile tar entries.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { collectArtifact, openArtifact, unpack } from "../scripts/npm-p0/registry.ts";
import { compareApi } from "../src/analysis/package-api.ts";
import { load } from "../src/analysis/store.ts";
import { safeRead } from "../src/tools/project.ts";

function pkg(source: string, fields: object = {}, extra: Record<string, string> = {}) {
	return new Map(
		Object.entries({
			"package.json": JSON.stringify({ type: "module", main: "a.js", ...fields }),
			"a.js": source,
			...extra,
		}),
	);
}
const old = pkg("export default 1;export function run(){}");
test("same Node import branch, nested types, renamed relative reexport and removed export", () => {
	const next = pkg(
		"export {open as other} from './b.js';",
		{ exports: { ".": { import: { types: "./types.d.ts", default: "./a.js" }, require: "./c.cjs" } } },
		{ "b.js": "export const open=true", "c.cjs": "module.exports={}", "types.d.ts": "export function run():void;" },
	);
	const d = compareApi("widget", "widget", "import", old, next);
	assert.deepEqual(
		d.changes.map((c) => c.kind),
		["default_unavailable", "named_removed"],
	);
	assert.equal(d.after.exports[0].sites.length, 2);
	assert.equal(d.after.declarations[0].present, true);
	assert.deepEqual(compareApi("widget", "widget", "require", old, next).changes, []);
});
test("explicitly blocked public subpath differs from a missing file or unsupported mapping", () => {
	const previous = pkg("", { exports: { "./old": "./a.js" } });
	for (const [map, count] of [
		[{ ".": "./a.js" }, 1],
		[{ "./old": null }, 1],
		[{ "./*": "./*.js" }, 0],
		[{ "./old": "./missing.js" }, 0],
	] as const) {
		const d = compareApi("widget", "widget/old", "import", previous, pkg("", { exports: map }));
		assert.equal(d.changes.length, count);
		if (count) assert.equal(d.changes[0].kind, "subpath_unavailable");
	}
	assert.throws(() => compareApi("widget", "widget/../foreign", "import", old, old));
});
test("Node default interop does not prove a CommonJS member removal", () => {
	const cjs = pkg("module.exports=dynamic();", { type: "commonjs" });
	assert.deepEqual(compareApi("widget", "widget", "import", cjs, pkg("export const method=2")).changes, [
		{ kind: "default_unavailable", exportName: "default" },
	]);
	assert.deepEqual(compareApi("widget", "widget", "import", old, cjs).changes, []);
});
test("cycles, open stars, broken syntax and types alone do not prove runtime removals", () => {
	for (const after of [
		pkg("export * from './a.js'"),
		pkg("export * from 'unknown'"),
		pkg("export const ="),
		pkg("export * from './missing.js'"),
	]) {
		const d = compareApi("widget", "widget", "import", old, after);
		assert(d.after.gaps.length);
		assert.deepEqual(d.changes, []);
	}
	const typed = pkg("export default 1;export function run(){}", { types: "other.d.ts" });
	assert.deepEqual(compareApi("widget", "widget", "import", old, typed).changes, []);
});
test("metadata cannot redirect the tarball or request ranges", async () => {
	let count = 0;
	const request: typeof fetch = async () => {
		count++;
		return Response.json({
			name: "widget",
			version: "1.0.0",
			dist: { tarball: "https://other.invalid/a", integrity: "bad" },
		});
	};
	await assert.rejects(collectArtifact("widget", "^1.0.0", request));
	await assert.rejects(collectArtifact("widget", "1.0.0", request), /origin/);
	assert.equal(count, 1);
});
test("archive and SRI validation precede static analysis; reject links, traversal and oversized tar", () => {
	const dir = join(import.meta.dirname, "../experiments/npm-p0/days-6-8");
	const [{ locked, origin }] = JSON.parse(safeRead(dir, "inputs.json"));
	const a = JSON.parse(load(dir, locked));
	const { name, version, dist } = JSON.parse(a.metadata);
	assert.equal(origin.locked, version);
	assert.throws(() => openArtifact({ ...a, body: "YQ==" }, name, version), /digest/);
	assert.throws(
		() => openArtifact(a, name, version, { integrity: "wrong", resolved: dist.tarball }),
		/lock_integrity/,
	);
	const tar = gunzipSync(Buffer.from(a.body, "base64"));
	for (const [path, type, error] of [
		["package/../bad", 48, /tar_path/],
		["package/symlink", 50, /tar_type/],
		["package/hard", 49, /tar_type/],
		["package/C:\\x", 48, /tar_path/],
	] as const) {
		const data = Buffer.from(tar);
		data.fill(0, 0, 100);
		data.write(path);
		data[156] = type;
		data.fill(32, 148, 156);
		const sum = data.subarray(0, 512).reduce((v, b) => v + b, 0);
		data.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
		assert.throws(() => unpack(gzipSync(data)), error);
	}
	assert.throws(() => unpack(Buffer.alloc(4 * 1024 * 1024 + 1)), /archive_limit/);
	assert.throws(() => unpack(gzipSync(Buffer.alloc(24 * 1024 * 1024 + 1))));
});

test("locked DefinitelyTyped tar accepts a single package root, never links or a second root", () => {
	const dir = join(import.meta.dirname, "../experiments/npm-p0/acceptance/packages");
	const bytes = Buffer.from(JSON.parse(safeRead(dir, "types-semver.json")).body, "base64");
	assert(unpack(bytes, "semver").has("index.d.ts"));
	assert.throws(() => unpack(bytes), /tar_type/);
	assert.throws(() => unpack(bytes, "other"), /tar_path/);
	for (const [path, type, reason] of [
		["package/fake", 48, /tar_path/],
		["semver/../fake", 48, /tar_path/],
		["semver/link", 50, /tar_type/],
		["semver/fake/", 53, /tar_directory_size/],
	] as const) {
		const data = gunzipSync(bytes);
		const header = data.subarray(512, 1024);
		header.fill(0, 0, 100);
		header.write(path);
		header[156] = type;
		header.fill(32, 148, 156);
		const sum = header.reduce((v, b) => v + b, 0);
		header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
		assert.throws(() => unpack(gzipSync(data), "semver"), reason);
	}
});
