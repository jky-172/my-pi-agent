// Verify offline upstream provenance before handing original text to the existing extractor.
import assert from "node:assert/strict";
import { test } from "node:test";
import { save } from "../src/analysis/store.ts";
import { fixtures } from "../src/dataset.ts";
import { extractChanges } from "../src/extraction.ts";
import { fetchReleaseRange, readRelease } from "../src/tools/fetch-release-range.ts";
import { safeRead } from "../src/tools/project.ts";
import { readDependency } from "../src/tools/read-dependency.ts";
import { toolContext } from "./tool-context.ts";

test("the published yaml fixture can be traced to its original text but cannot verify a change", async (t) => {
	const ctx = toolContext(t, {}, "yaml", "pi");
	ctx.input.targetVersion = "2.9.1";
	const params = { packageName: "yaml", targetVersion: "2.9.1" };
	const dep = readDependency({ packageName: "yaml" }, ctx);
	assert.equal(dep.kind, "ok");
	const id = save(ctx.directory, safeRead(fixtures, "releases/yaml-291.json"));
	const result = await fetchReleaseRange(params, ctx, dep, { kind: "offline", refs: [id] });
	assert.equal(result.kind, "ok");
	assert.equal(result.coverage.versionHistory, "unverified");
	assert.equal(result.coverage.requests, 0);
	assert.equal(result.releases[0].snapshotRef, id);
	const { release } = readRelease(ctx.directory, id);
	assert.equal(release.releaseId, 387316667);
	assert.deepEqual(extractChanges(release, "yaml"), []);
});

test("only the registered release source can supply the original evidence", async (t) => {
	const ctx = toolContext(t);
	const dep = readDependency({ packageName: "example-sdk" }, ctx);
	assert.equal(dep.kind, "ok");
	const params = { packageName: "example-sdk", targetVersion: "2.0.0" };
	const original = safeRead(fixtures, "releases/legacy-2.json");
	for (const raw of [
		original.replace("example.invalid", "other.invalid"),
		original.replaceAll("synthetic/example-sdk", "other/example-sdk"),
		"{",
	]) {
		const refs = [save(ctx.directory, raw)];
		const result = await fetchReleaseRange(params, ctx, dep, { kind: "offline", refs });
		assert.deepEqual(result, { kind: "unavailable", reason: "snapshot_invalid" });
	}
	const refs = ["legacy-2", "symbol", "docs", "pr"].map((name) =>
		save(ctx.directory, safeRead(fixtures, `releases/${name}.json`)),
	);
	const result = await fetchReleaseRange(params, ctx, dep, { kind: "offline", refs });
	assert.equal(result.kind, "ok");
	assert.deepEqual(
		result.releases.map((r) => r.version),
		["1.1.0", "1.2.0", "1.5.0", "2.0.0"],
	);
});
