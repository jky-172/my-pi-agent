// Lock evidence, unsupported declarations and permission failures.
import assert from "node:assert/strict";
import fs, { writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { snapshotPath } from "../src/analysis/store.ts";
import { dependencyOutput, readDependency } from "../src/tools/read-dependency.ts";
import { toolContext } from "./tool-context.ts";

const params = { packageName: "example-sdk" };
for (const project of ["project-a", "project-b"]) {
	test(`read_dependency resolves ${project} from frozen files`, (t) => {
		const ctx = toolContext(t, {}, params.packageName, project);
		const result = readDependency(params, ctx);
		assert(compile(dependencyOutput).check(result));
		assert.partialDeepStrictEqual(result, {
			kind: "ok",
			installedVersion: "1.0.0",
			dependencyType: "dependencies",
			declaredVersion: "1.0.0",
			evidence: { packageEntry: "node_modules/example-sdk", coverage: "direct" },
		});
	});
}
for (const lockfileVersion of [2, 3]) {
	test(`lockfile v${lockfileVersion} resolves scoped devDependency at the root despite nested versions`, (t) => {
		const packageName = "@scope/sdk";
		const ctx = toolContext(
			t,
			{
				manifest: JSON.stringify({ devDependencies: { [packageName]: "^1.0.0" } }),
				lock: JSON.stringify({
					lockfileVersion,
					packages: {
						"node_modules/a/node_modules/@scope/sdk": { version: "1.1.0" },
						"node_modules/@scope/sdk": { version: "1.3.2" },
					},
				}),
			},
			packageName,
		);
		assert.partialDeepStrictEqual(readDependency({ packageName }, ctx), {
			kind: "ok",
			installedVersion: "1.3.2",
			declaredVersion: "^1.0.0",
			dependencyType: "devDependencies",
			evidence: { lockfileVersion },
		});
	});
}
test("only a registered real excerpt can report lock evidence without a declaration", (t) => {
	const ctx = toolContext(t, {}, "yaml", "pi");
	assert.partialDeepStrictEqual(readDependency({ packageName: "yaml" }, ctx), {
		kind: "ok",
		installedVersion: "2.9.0",
		declaredVersion: null,
		dependencyType: null,
		evidence: { coverage: "lock_excerpt" },
	});
});
test("missing files, malformed data, missing entries, ambiguity and invalid versions have distinct reasons", (t) => {
	const locked = (packages: object) => JSON.stringify({ lockfileVersion: 3, packages });
	for (const [reason, changes] of [
		["manifest_missing", { manifest: undefined }],
		["lockfile_missing", { lock: undefined }],
		["invalid_manifest", { manifest: "{" }],
		["invalid_lockfile", { lock: "[" }],
		["invalid_lockfile", { lock: '{"lockfileVersion":1}' }],
		["dependency_not_declared", { manifest: "{}" }],
		["peer_dependency", { manifest: '{"peerDependencies":{"example-sdk":"1"}}' }],
		["lock_entry_missing", { lock: locked({}) }],
		[
			"nested_only",
			{
				lock: locked({
					"node_modules/a/node_modules/example-sdk": { version: "1.0.0" },
					"node_modules/b/node_modules/example-sdk": { version: "2.0.0" },
				}),
			},
		],
		["invalid_locked_version", { lock: locked({ "node_modules/example-sdk": { version: "1.0.0-beta" } }) }],
		["manifest_lock_mismatch", { lock: locked({ "node_modules/example-sdk": { version: "2.0.0" } }) }],
		["unsupported_resolution", { lock: locked({ "node_modules/example-sdk": { link: true } }) }],
	] as const) {
		assert.deepEqual(readDependency(params, toolContext(t, changes)), {
			kind: reason === "dependency_not_declared" ? "not_found" : "unavailable",
			reason,
		});
	}
});
test("aliases, local paths, git and workspace declarations are not direct semver dependencies", (t) => {
	for (const spec of ["workspace:*", "npm:other@1", "file:../pkg", "git+https://invalid/repo", "latest", ""]) {
		const result = readDependency(
			params,
			toolContext(t, { manifest: JSON.stringify({ dependencies: { "example-sdk": spec } }) }),
		);
		assert.deepEqual(result, { kind: "unavailable", reason: "unsupported_declaration" });
	}
});
test("a damaged project digest fails without disclosing file contents", (t) => {
	const ctx = toolContext(t);
	writeFileSync(snapshotPath(ctx.directory, ctx.input.projectSnapshotRef), "secret");
	assert.deepEqual(readDependency(params, ctx), { kind: "unavailable", reason: "snapshot_invalid" });
});
test("denied user, project, snapshot, package, extra parameters, cancellation and timeout perform zero reads", (t) => {
	const ctx = toolContext(t);
	const spy = t.mock.method(fs, "readFileSync");
	syncBuiltinESMExports();
	try {
		for (const change of [{ ownerId: "another" }, { projectId: "other" }, { projectSnapshotRef: "a".repeat(64) }]) {
			assert.equal(readDependency(params, { ...ctx, input: { ...ctx.input, ...change } }).kind, "scope_denied");
		}
		assert.equal(readDependency({ packageName: "other" }, ctx).kind, "scope_denied");
		assert.equal(readDependency({ ...params, path: "../private" }, ctx).kind, "invalid_input");
		assert.equal(readDependency(params, { ...ctx, signal: AbortSignal.abort() }).kind, "cancelled");
		assert.equal(readDependency(params, { ...ctx, timeoutMs: 0 }).kind, "unavailable");
		assert.equal(spy.mock.callCount(), 0);
		assert.equal(readDependency(params, ctx).kind, "ok");
		assert.equal(spy.mock.callCount(), 1);
	} finally {
		spy.mock.restore();
		syncBuiltinESMExports();
	}
});
