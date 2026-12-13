// Exercise the raw project and release adapters without opening the evaluation manifest or a Durable session.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { assessImpact, findUsage } from "../src/analysis/impact.ts";
import {
	type AnalysisInput,
	demoRequest,
	extractChangesFromReleases,
	freezeInput,
	loadReleases,
	readDependency,
	sameInput,
	snapshotPath,
	validateInput,
	verifySnapshots,
} from "../src/analysis/snapshots.ts";
import { fixtures } from "../src/dataset.ts";
import { extractChanges } from "../src/extraction.ts";
import { readSnapshot } from "../src/releases.ts";

function temporary(t: TestContext) {
	const directory = mkdtempSync(join(tmpdir(), "analysis-input-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

function analyze(directory: string, input: AnalysisInput) {
	const dependency = readDependency(directory, input);
	const releases = loadReleases(directory, input, dependency);
	const changes = extractChangesFromReleases(directory, input, releases);
	const usage = findUsage(directory, input, changes);
	return { dependency, releases, changes, usage, impact: assessImpact(changes, usage) };
}

test("reject invalid request fields, paths, extra answers and unsupported input versions", (t) => {
	const directory = temporary(t);
	const request = demoRequest("example");
	for (const change of [
		{ ownerId: "a:b" },
		{ analysisId: "" },
		{ projectId: "../dataset" },
		{ releaseIds: ["../answer"] },
		{ releaseIds: [] },
		{ releaseIds: ["legacy-2", "legacy-2"] },
		{ targetVersion: "v2.0.0" },
		{ targetVersion: "2.0.0-rc.1" },
		{ expectedOutcome: "affected" },
		{ apiKey: "unwanted" },
	])
		assert.throws(() => freezeInput(directory, { ...request, ...change }), { code: "invalid_input" });
	const input = freezeInput(directory, request);
	for (const change of [
		{ inputVersion: 2 },
		{ skillVersion: "later" },
		{ extractorVersion: "later" },
		{ releaseSnapshotRefs: [] },
		{ projectSnapshotRef: "../secret" },
		{ caseId: "D01" },
	])
		assert.throws(() => validateInput({ ...input, ...change }), { code: "invalid_input" });
	assert.throws(() => snapshotPath(directory, "../secret"), { code: "invalid_input" });
	assert(sameInput(input, validateInput(JSON.parse(JSON.stringify(input)))));
	assert(!sameInput(input, { ...input, releaseSnapshotRefs: [input.projectSnapshotRef] }));
});

test("match full import path and upstream export, preserving the local alias and location", (t) => {
	const directory = temporary(t);
	const a = freezeInput(directory, demoRequest("left", "project-a"));
	const b = freezeInput(directory, demoRequest("right"));
	assert.deepEqual(a.releaseSnapshotRefs, b.releaseSnapshotRefs);
	assert.notEqual(a.projectSnapshotRef, b.projectSnapshotRef);
	assert.equal(analyze(directory, a).impact.kind, "not_found");
	const result = analyze(directory, b);
	assert.equal(result.dependency.installedVersion, "1.0.0");
	assert.equal(result.changes[0].evidenceLevel, "path_verified");
	assert.equal(result.impact.kind, "affected");
	assert.equal(result.impact.releaseId, result.releases[0].releaseId);
	assert.deepEqual(result.impact.location, {
		kind: "named",
		file: "src/index.ts",
		line: 1,
		exportName: "parse",
		localName: "parseLegacy",
		importPath: "example-sdk/legacy",
	});
	assert.equal(analyze(directory, freezeInput(directory, demoRequest("other", "other"))).impact.kind, "not_found");
	assert.equal(analyze(directory, freezeInput(directory, demoRequest("direct", "direct"))).impact.kind, "affected");
});

test("weak release evidence and incomplete scans remain uncertain", (t) => {
	const directory = temporary(t);
	for (const [projectId, release, targetVersion, reason] of [
		["barrel", "legacy-2", "2.0.0", "incomplete_scan"],
		["project-b", "symbol", "1.1.0", "missing_import_path"],
		["other", "symbol", "1.1.0", "missing_import_path"],
		["project-b", "pr", "1.2.0", "missing_change"],
		["project-b", "docs", "1.5.0", "missing_change"],
	]) {
		const input = freezeInput(directory, { ...demoRequest("weak", projectId), releaseIds: [release], targetVersion });
		const { usage, impact } = analyze(directory, input);
		assert.equal(impact.kind, "uncertain");
		assert.equal(impact.impactLevel, "unknown");
		assert.equal(impact.reason, reason);
		if (reason === "missing_import_path")
			assert.deepEqual(
				impact.candidates?.map((item) => item.localName),
				projectId === "other" ? [] : ["parseLegacy"],
			);
		if (reason === "missing_change") assert.deepEqual(usage.imports, []);
	}
});

test("the original five execa releases lack verified import paths and cannot establish project impact", async () => {
	const { releases } = await readSnapshot();
	const changes = releases.flatMap((release) => extractChanges(release, "execa"));
	assert.equal(changes.length, 10);
	assert(changes.every((change) => change.evidenceLevel === "insufficient"));
	// There is no matching downstream project fixture for execa.
	const impact = assessImpact(changes, { complete: false, imports: [] });
	assert.equal(impact.kind, "uncertain");
	assert.equal(impact.reason, "missing_export_name");
});

test("the real yaml excerpt preserves its published source and never proves absence", (t) => {
	const directory = temporary(t);
	const input = freezeInput(directory, {
		...demoRequest("excerpt", "pi"),
		packageName: "yaml",
		targetVersion: "2.9.1",
		releaseIds: ["yaml-291"],
	});
	const result = analyze(directory, input);
	assert.equal(result.dependency.installedVersion, "2.9.0");
	assert.equal(result.releases[0].repository, "eemeli/yaml");
	assert.equal(result.impact.kind, "uncertain");
});

test("use only release records above installed and up to the target, requiring its evidence", (t) => {
	const directory = temporary(t);
	const request = { ...demoRequest("range"), targetVersion: "1.1.0", releaseIds: ["symbol", "legacy-2"] };
	const { releases, changes } = analyze(directory, freezeInput(directory, request));
	assert.deepEqual(
		releases.map((release) => release.tagName),
		["v1.1.0"],
	);
	assert.deepEqual(
		changes.map((change) => change.evidenceLevel),
		["symbol_only"],
	);
	for (const releaseIds of [["legacy-2"], ["yaml-291"]]) {
		const input = freezeInput(directory, { ...request, releaseIds });
		assert.throws(() => analyze(directory, input), { code: "snapshot_invalid" });
	}
});

test("distinguish missing dependency, unsupported direction, mismatched references and missing files", (t) => {
	const directory = temporary(t);
	const input = freezeInput(directory, demoRequest("invalid"));
	assert.throws(() => readDependency(directory, { ...input, packageName: "missing" }), {
		code: "dependency_not_found",
	});
	assert.throws(() => readDependency(directory, { ...input, targetVersion: "1.0.0" }), { code: "invalid_input" });
	assert.throws(() => readDependency(directory, { ...input, projectId: "project-a" }), { code: "snapshot_invalid" });
	assert.throws(() => freezeInput(directory, demoRequest("missing", "missing")), { code: "snapshot_missing" });
});

test("keep the captured source and releases after edits, reject tampering and never repair on read", (t) => {
	const directory = temporary(t);
	const source = join(directory, "fixtures");
	cpSync(fixtures, source, { recursive: true });
	const request = demoRequest("pinned");
	const input = freezeInput(directory, request, source);
	const path = join(source, "releases/legacy-2.json");
	writeFileSync(path, readFileSync(path, "utf8").replace("example-sdk/legacy", "example-sdk"));
	const updated = freezeInput(directory, request, source);
	assert(!sameInput(input, updated));
	assert.equal(analyze(directory, input).impact.kind, "affected");
	assert.equal(analyze(directory, updated).impact.kind, "not_found");
	writeFileSync(snapshotPath(directory, input.releaseSnapshotRefs[0]), "{}");
	assert.throws(() => analyze(directory, input), { code: "snapshot_invalid" });
	assert.throws(() => verifySnapshots(directory, input), { code: "snapshot_invalid" });
	unlinkSync(snapshotPath(directory, input.projectSnapshotRef));
	assert.throws(() => readDependency(directory, input), { code: "snapshot_missing" });
});

test("a valid digest does not excuse malformed JSON, invalid lockfile or wrong release provenance", (t) => {
	const directory = temporary(t);
	const source = join(directory, "fixtures");
	cpSync(fixtures, source, { recursive: true });
	const path = join(source, "releases/legacy-2.json");
	const raw = readFileSync(path, "utf8");
	for (const content of [
		"{",
		"{}",
		raw.replace("example.invalid", "wrong.invalid"),
		raw.replaceAll("synthetic/example-sdk", "synthetic/other"),
	]) {
		writeFileSync(path, content);
		const input = freezeInput(directory, demoRequest("broken"), source);
		assert.throws(() => analyze(directory, input), { code: "snapshot_invalid" });
	}
	writeFileSync(join(source, "projects/project-b/package-lock.json"), "{}");
	const input = freezeInput(directory, demoRequest("invalid-lock"), source);
	assert.throws(() => readDependency(directory, input), { code: "snapshot_invalid" });
});
