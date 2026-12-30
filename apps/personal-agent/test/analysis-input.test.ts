// Exercise the raw project and release adapters without opening the evaluation manifest or a Durable session.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { flashModel, settings } from "../src/agent/model.ts";
import { createExecution } from "../src/analysis/execution.ts";
import { assessImpact, findUsage, toolError } from "../src/analysis/impact.ts";
import {
	type AnalysisInput,
	demoRequest,
	extractChangesFromReleases,
	freezeInput,
	sameInput,
	snapshotPath,
	validateInput,
	verifySnapshots,
} from "../src/analysis/snapshots.ts";
import { fixtures } from "../src/dataset.ts";
import { extractChanges } from "../src/extraction.ts";
import { readSnapshot } from "../src/releases.ts";
import { fetchReleaseRange } from "../src/tools/fetch-release-range.ts";
import { readDependency } from "../src/tools/read-dependency.ts";

function temporary(t: TestContext) {
	const directory = mkdtempSync(join(tmpdir(), "analysis-input-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

async function analyze(directory: string, input: AnalysisInput) {
	const ctx = { directory, input, authorize: () => true };
	const { packageName, targetVersion } = input;
	const dependency = readDependency({ packageName }, ctx);
	if (dependency.kind !== "ok") throw toolError(dependency);
	const range = await fetchReleaseRange({ packageName, targetVersion }, ctx, dependency, {
		kind: "offline",
		refs: input.releaseSnapshotRefs,
	});
	if (range.kind !== "ok") throw toolError(range);
	const changes = extractChangesFromReleases(directory, input, range);
	const usage = await findUsage(ctx, changes);
	return {
		dependency,
		releases: range.releases,
		changes,
		usage,
		impact: assessImpact(changes, usage, range),
		coverage: range.coverage,
	};
}

test("reject invalid request fields, paths, extra answers and unsupported input versions", async (t) => {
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
		{ inputVersion: 1 },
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

test("freeze the GLM verifier and distinguish policies even at the same explicit deadline", (t) => {
	const directory = temporary(t);
	const input = freezeInput(directory, demoRequest("policy"));
	const common = { PA_MODEL_ID: flashModel, PA_TIMEOUT_MS: "60000" };
	const legacy = settings("siliconflow", "prepared", { ...common, PA_GLM_POLICY: "baseline" });
	const optimized = settings("siliconflow", "prepared", common);
	const oldTask = validateInput({ ...input, agent: legacy });
	const task = validateInput({ ...input, agent: optimized });
	assert(!sameInput(oldTask, task));
	assert(sameInput(task, validateInput(structuredClone(task))));
	const ctx = { directory, input, authorize: () => true };
	assert.equal(createExecution(ctx, oldTask.agent).verificationVersion, "clauses-1");
	assert.equal(createExecution(ctx, task.agent).verificationVersion, "clauses-8");
	const semantic = settings("siliconflow", "prepared", { ...common, PA_FLASH_SCHEMA: "semantic" });
	assert(sameInput(task, { ...input, agent: semantic }));
	const upstream = settings("siliconflow", "prepared", { ...common, PA_FLASH_SCHEMA: "upstream" });
	const archivedUpstream = validateInput(structuredClone({ ...input, agent: upstream }));
	assert(!sameInput(task, archivedUpstream));
	assert.equal(createExecution(ctx, archivedUpstream.agent).verificationVersion, "clauses-7");
	const lines = settings("siliconflow", "prepared", { ...common, PA_FLASH_SCHEMA: "lines" });
	const archivedLines = validateInput(structuredClone({ ...input, agent: lines }));
	assert(!sameInput(task, archivedLines));
	assert.equal(createExecution(ctx, archivedLines.agent).verificationVersion, "clauses-6");
	const grounded = settings("siliconflow", "prepared", { ...common, PA_FLASH_SCHEMA: "grounded" });
	assert.equal(createExecution(ctx, grounded).verificationVersion, "clauses-6");
	assert(!sameInput(task, { ...input, agent: grounded }));
	const facts = settings("siliconflow", "prepared", { ...common, PA_FLASH_SCHEMA: "facts" });
	assert.equal(createExecution(ctx, facts).verificationVersion, "clauses-5");
	assert(!sameInput(task, { ...input, agent: facts }));
	const early = settings("siliconflow", "prepared", { ...common, PA_FLASH_SCHEMA: "early" });
	assert.equal(createExecution(ctx, early).verificationVersion, "clauses-4");
	assert(!sameInput(task, { ...input, agent: early }));
	const archived = settings("siliconflow", "prepared", { ...common, PA_FLASH_SCHEMA: "host" });
	assert.equal(createExecution(ctx, archived).verificationVersion, "clauses-3");
	assert(!sameInput(task, { ...input, agent: archived }));
	const primary = settings("siliconflow", "prepared", { ...common, PA_FLASH_SCHEMA: "original" });
	assert.equal(createExecution(ctx, primary).verificationVersion, "clauses-2");
	assert(!sameInput(task, { ...input, agent: primary }));
	const qwen = settings("siliconflow", "prepared", {});
	assert.throws(() => validateInput({ ...input, agent: { ...qwen, glmPolicy: "optimized" } }), {
		code: "invalid_input",
	});
});

test("match full import path and upstream export, preserving the local alias and location", async (t) => {
	const directory = temporary(t);
	const a = freezeInput(directory, demoRequest("left", "project-a"));
	const b = freezeInput(directory, demoRequest("right"));
	assert.deepEqual(a.releaseSnapshotRefs, b.releaseSnapshotRefs);
	assert.notEqual(a.projectSnapshotRef, b.projectSnapshotRef);
	assert.equal((await analyze(directory, a)).impact.kind, "not_found");
	const result = await analyze(directory, b);
	assert.equal(result.dependency.installedVersion, "1.0.0");
	assert.equal(result.changes[0].evidenceLevel, "path_verified");
	assert.equal(result.impact.kind, "affected");
	assert.equal(result.impact.releaseId, result.releases[0].releaseId);
	assert.deepEqual(result.impact.location, {
		packageName: "example-sdk",
		column: 10,
		evidenceRef: `${b.projectSnapshotRef}/src/index.ts#L1C10`,
		kind: "named",
		file: "src/index.ts",
		line: 1,
		exportName: "parse",
		localName: "parseLegacy",
		importPath: "example-sdk/legacy",
	});
	assert.equal(
		(await analyze(directory, freezeInput(directory, demoRequest("other", "other")))).impact.kind,
		"not_found",
	);
	assert.equal(
		(await analyze(directory, freezeInput(directory, demoRequest("direct", "direct")))).impact.kind,
		"affected",
	);
});

test("weak release evidence and incomplete scans remain uncertain", async (t) => {
	const directory = temporary(t);
	for (const [projectId, release, targetVersion, reason] of [
		["barrel", "legacy-2", "2.0.0", "incomplete_scan"],
		["project-b", "symbol", "1.1.0", "missing_import_path"],
		["other", "symbol", "1.1.0", "missing_import_path"],
		["project-b", "pr", "1.2.0", "missing_change"],
		["project-b", "docs", "1.5.0", "missing_change"],
	]) {
		const input = freezeInput(directory, { ...demoRequest("weak", projectId), releaseIds: [release], targetVersion });
		const { usage, impact } = await analyze(directory, input);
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
	const baseline = releases.flatMap((release) => extractChanges(release, "execa", "rules-1"));
	assert.equal(baseline.length, 10);
	assert(baseline.every((change) => change.evidenceLevel === "insufficient"));
	const changes = releases.flatMap((release) => extractChanges(release, "execa"));
	assert.equal(changes.length, 11);
	assert.equal(changes.filter((c) => c.evidenceLevel === "symbol_only").length, 2);
	assert(!changes.some((c) => c.evidenceLevel === "path_verified"));
	// There is no matching downstream project fixture for execa.
	const impact = assessImpact(changes, { complete: false, imports: [] });
	assert.equal(impact.kind, "uncertain");
	assert.equal(impact.reason, "missing_export_name");
});

test("the real yaml excerpt preserves its published source and never proves absence", async (t) => {
	const directory = temporary(t);
	const input = freezeInput(directory, {
		...demoRequest("excerpt", "pi"),
		packageName: "yaml",
		targetVersion: "2.9.1",
		releaseIds: ["yaml-291"],
	});
	const result = await analyze(directory, input);
	assert.equal(result.dependency.installedVersion, "2.9.0");
	assert.equal(result.releases[0].repository, "eemeli/yaml");
	assert.equal(result.impact.kind, "uncertain");
	assert.equal(result.impact.evidenceLevel, "insufficient");
	assert.equal(result.impact.reason, "missing_change");
});

test("a known path does not settle an unclassified intermediate release", async (t) => {
	const directory = temporary(t);
	const input = freezeInput(directory, { ...demoRequest("multiple", "project-a"), releaseIds: ["docs", "legacy-2"] });
	const { impact } = await analyze(directory, input);
	assert.equal(impact.kind, "uncertain");
	assert.equal(impact.reason, "unclassified_release");
});

test("use only release records above installed and up to the target, requiring its evidence", async (t) => {
	const directory = temporary(t);
	const request = { ...demoRequest("range"), targetVersion: "1.1.0", releaseIds: ["symbol", "legacy-2"] };
	const { releases, changes } = await analyze(directory, freezeInput(directory, request));
	assert.deepEqual(
		releases.map((release) => release.tagName),
		["v1.1.0"],
	);
	assert.deepEqual(
		changes.map((change) => change.evidenceLevel),
		["symbol_only"],
	);
	const missing = await analyze(directory, freezeInput(directory, { ...request, releaseIds: ["legacy-2"] }));
	assert.deepEqual(missing.releases, []);
	assert.equal(missing.coverage.status, "incomplete");
	assert(missing.coverage.gaps.includes("missing_target"));
	assert.equal(missing.impact.kind, "uncertain");
	const wrong = freezeInput(directory, { ...request, releaseIds: ["yaml-291"] });
	await assert.rejects(analyze(directory, wrong), { code: "snapshot_invalid" });
});

test("distinguish missing dependency, unsupported direction, mismatched references and missing files", async (t) => {
	const directory = temporary(t);
	const input = freezeInput(directory, demoRequest("invalid"));
	await assert.rejects(analyze(directory, { ...input, packageName: "missing" }), {
		code: "dependency_not_found",
	});
	await assert.rejects(analyze(directory, { ...input, targetVersion: "1.0.0" }), { code: "invalid_input" });
	await assert.rejects(analyze(directory, { ...input, projectId: "project-a" }), { code: "snapshot_invalid" });
	assert.throws(() => freezeInput(directory, demoRequest("missing", "missing")), { code: "snapshot_missing" });
});

test("keep the captured source and releases after edits, reject tampering and never repair on read", async (t) => {
	const directory = temporary(t);
	const source = join(directory, "fixtures");
	cpSync(fixtures, source, { recursive: true });
	const request = demoRequest("pinned");
	const input = freezeInput(directory, request, source);
	const path = join(source, "releases/legacy-2.json");
	writeFileSync(path, readFileSync(path, "utf8").replace("example-sdk/legacy", "example-sdk"));
	const updated = freezeInput(directory, request, source);
	assert(!sameInput(input, updated));
	assert.equal((await analyze(directory, input)).impact.kind, "affected");
	assert.equal((await analyze(directory, updated)).impact.kind, "not_found");
	writeFileSync(snapshotPath(directory, input.releaseSnapshotRefs[0]), "{}");
	await assert.rejects(analyze(directory, input), { code: "snapshot_invalid" });
	assert.throws(() => verifySnapshots(directory, input), { code: "snapshot_invalid" });
	unlinkSync(snapshotPath(directory, input.projectSnapshotRef));
	await assert.rejects(analyze(directory, input), { code: "snapshot_missing" });
});

test("a valid digest does not excuse malformed JSON, invalid lockfile or wrong release provenance", async (t) => {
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
		await assert.rejects(analyze(directory, input), { code: "snapshot_invalid" });
	}
	writeFileSync(join(source, "projects/project-b/package-lock.json"), "{}");
	const input = freezeInput(directory, demoRequest("invalid-lock"), source);
	await assert.rejects(analyze(directory, input), { code: "snapshot_invalid" });
});
