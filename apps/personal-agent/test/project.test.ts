// Snapshot boundaries exercised on isolated local files, with no access to the evaluation manifest.
import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { save } from "../src/analysis/store.ts";
import { fixtures } from "../src/dataset.ts";
import { captureProject, readProject, safeRead } from "../src/tools/project.ts";

function temporary(t: TestContext) {
	const directory = mkdtempSync(join(tmpdir(), "project-capture-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const root = join(directory, "project");
	mkdirSync(root);
	return { directory, root };
}

test("capture manifests and local TypeScript once, omit dependencies and output trees", (t) => {
	const { directory, root } = temporary(t);
	for (const name of ["node_modules", ".git", "dist", "build", "coverage", ".next", "src"]) {
		mkdirSync(join(root, name));
		writeFileSync(join(root, name, "main.ts"), name);
	}
	for (const name of ["package.json", "package-lock.json"]) writeFileSync(join(root, name), "{}");
	const snapshot = captureProject(root, "demo");
	assert.equal(snapshot.manifest, "{}");
	assert.equal(snapshot.lock, "{}");
	assert.deepEqual(snapshot.files, [{ file: "src/main.ts", source: "src" }]);
	assert.deepEqual(snapshot.gaps, []);
	const projectSnapshotRef = save(directory, JSON.stringify(snapshot));
	writeFileSync(join(root, "src/main.ts"), "changed");
	assert.deepEqual(readProject(directory, { projectId: "demo", projectSnapshotRef }), snapshot);
	assert.throws(() => readProject(directory, { projectId: "other", projectSnapshotRef }), {
		code: "snapshot_invalid",
	});
});

test("a nested npm package is outside the root lock's scope", (t) => {
	const { root } = temporary(t);
	mkdirSync(join(root, "packages", "ui"), { recursive: true });
	writeFileSync(join(root, "packages", "ui", "package.json"), "{}");
	writeFileSync(join(root, "packages", "ui", "index.ts"), 'import {parse} from "example-sdk/legacy";');
	const project = captureProject(root, "nested");
	assert.deepEqual(project.files, []);
	assert.deepEqual(project.gaps, ["nested_package"]);
});

test("a missing manifest stays missing and real excerpts retain the partial scan marker", (t) => {
	const { directory } = temporary(t);
	const root = join(fixtures, "projects/pi");
	const snapshot = captureProject(root, "pi", { metadata: safeRead(root, "snapshot.json") });
	assert.equal(snapshot.manifest, undefined);
	assert(snapshot.lock);
	assert.deepEqual(snapshot.gaps, ["excerpt"]);
	const projectSnapshotRef = save(directory, JSON.stringify({ ...snapshot, gaps: [] }));
	assert.throws(() => readProject(directory, { projectId: "pi", projectSnapshotRef }), { code: "snapshot_invalid" });
	assert.throws(() => captureProject(directory, "pi", { metadata: snapshot.metadata }), { code: "snapshot_missing" });
});

test("file count, per-file bytes, total bytes and unresolved tsconfig paths mark incomplete scans", (t) => {
	const { root } = temporary(t);
	writeFileSync(join(root, "a.tsx"), "abc");
	writeFileSync(join(root, "b.mts"), "abc");
	const partial = captureProject(root, "demo", { maxFiles: 1 });
	assert.equal(partial.files.length, 1);
	assert.equal(partial.filesSkipped, 1);
	assert.deepEqual(partial.gaps, ["file_limit"]);
	assert.deepEqual(captureProject(root, "demo", { maxFileBytes: 2 }).gaps, ["file_size_limit"]);
	assert.deepEqual(captureProject(root, "demo", { maxBytes: 5 }).gaps, ["byte_limit"]);
	writeFileSync(join(root, "tsconfig.json"), '{"extends":"../private", "compilerOptions":{"paths":{}}}');
	assert.deepEqual(captureProject(root, "demo").gaps, ["tsconfig_alias"]);
});

test("reject cancellation and timeout before opening the root, and reject invalid bytes", (t) => {
	const { root } = temporary(t);
	const missing = join(root, "missing");
	assert.throws(() => captureProject(missing, "demo", { signal: AbortSignal.abort() }), { code: "cancelled" });
	assert.throws(() => captureProject(missing, "demo", { timeoutMs: 0 }), { code: "timeout" });
	assert.throws(() => captureProject(missing, "demo"), { code: "snapshot_missing" });
	writeFileSync(join(root, "a.ts"), Buffer.from([0xff]));
	assert.throws(() => captureProject(root, "demo"), { code: "snapshot_invalid" });
});

test("reject traversal, absolute paths, alternate streams and hardlinks before reading", (t) => {
	const { root, directory } = temporary(t);
	const outside = join(directory, "secret.ts");
	writeFileSync(outside, Buffer.from([0xff]));
	for (const path of ["../secret.ts", "..\\secret.ts", "/secret.ts", "C:/secret.ts", "a.ts:ads", "nul.ts", outside]) {
		assert.throws(() => safeRead(root, path), { code: "scope_denied" });
	}
	linkSync(outside, join(root, "a.ts"));
	assert.throws(() => captureProject(root, "demo"), { code: "scope_denied" });
});

test("do not follow a linked project, nested directory or parent of the authorized root", (t) => {
	const { root, directory } = temporary(t);
	const outside = join(directory, "other");
	mkdirSync(join(outside, "inner"), { recursive: true });
	writeFileSync(join(outside, "inner", "secret.ts"), Buffer.from([0xff]));
	const link = join(root, "src");
	symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
	for (const path of [root, link, join(link, "inner")]) {
		assert.throws(() => captureProject(path, "demo"), { code: "scope_denied" });
	}
	assert.throws(() => safeRead(root, "src/inner/secret.ts"), { code: "scope_denied" });
});
