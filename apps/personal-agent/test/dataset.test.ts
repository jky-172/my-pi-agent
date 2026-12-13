// Exercise only the offline evidence and labels. These tests do not run either matching strategy.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkDataset } from "../scripts/check-dataset.ts";
import { type DatasetManifest, fixtures, loadInput, manifestPath, manifestValidator } from "../src/dataset.ts";

function dataset(): DatasetManifest {
	const parsed = manifestValidator.validate(JSON.parse(readFileSync(manifestPath, "utf8")));
	assert(parsed.ok);
	return parsed.value;
}

test("A and B share one release, interval and subscription, with separate business labels", () => {
	const [a, b] = dataset().cases;
	const left = loadInput(a);
	const right = loadInput(b);
	assert.deepEqual(left.releases, right.releases);
	assert.equal(left.installedVersion, right.installedVersion);
	assert.equal(left.targetVersion, right.targetVersion);
	assert.equal(left.rule, right.rule);
	assert.match(left.source, /parse\("demo"\)/);
	assert.match(right.source, /parseLegacy\("demo"\)/);
	assert.equal(a.expectedOutcome.kind, "not_found");
	assert.equal(a.expectedOutcome.notification, "skip");
	assert.equal(b.expectedOutcome.kind, "affected");
	assert.equal(b.expectedOutcome.impactLevel, "high");
	assert.equal(b.expectedOutcome.notification, "send");
	assert.deepEqual(Object.keys(right).sort(), [
		"installedVersion",
		"lock",
		"packageName",
		"project",
		"releases",
		"rule",
		"source",
		"targetVersion",
	]);
});

test("sample and change counts preserve the reviewed cohort and excluded witness", () => {
	const raw = dataset();
	const result = checkDataset(raw);
	assert.deepEqual(result.problems, []);
	assert.deepEqual(result.stats, {
		planned: 10,
		prepared: 10,
		missing: 0,
		real: 1,
		synthetic: 9,
		holdoutPlan: 4,
		cases: { path_verified: 7, symbol_only: 1, insufficient: 2 },
		changes: { path_verified: 7, symbol_only: 1, insufficient: 3 },
		excluded: 1,
	});
	assert.deepEqual(
		raw.cases.filter((row) => row.annotationStatus === "specified").map((row) => row.caseId),
		["D01", "D02"],
	);
	assert.deepEqual(result.ready, ["D01", "D02", "D03", "D04", "D05", "D06", "D07", "D08", "D09", "D10"]);
	assert.deepEqual(result.pending, []);
});

test("a pending annotation remains in the cohort but is not ready", () => {
	const raw = dataset();
	raw.cases[2].annotationStatus = "pending";
	const result = checkDataset(raw);
	assert.deepEqual(result.pending, ["D03"]);
	assert(!result.ready.includes("D03"));
	assert.equal(result.stats.prepared, 10);
});

test("duplicate identities stop validation", () => {
	const raw = dataset();
	raw.cases[1].caseId = raw.cases[0].caseId;
	assert.match(checkDataset(raw).problems[0].message, /Duplicate caseId/);
});

test("missing release keeps the planned denominator and never counts as ready", () => {
	const raw = dataset();
	raw.cases[0].releaseSnapshotRefs = ["absent"];
	const { stats, problems, ready } = checkDataset(raw);
	assert.equal(problems[0].kind, "missing");
	assert.equal(stats.planned, 10);
	assert.equal(stats.prepared, 9);
	assert.equal(stats.missing, 1);
	assert(!ready.includes("D01"));
});

test("missing project source and tampered lockfile are caught on disk", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-dataset-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	cpSync(fixtures, dir, { recursive: true });
	unlinkSync(join(dir, "projects/project-a/src/index.ts"));
	const lock = join(dir, "projects/project-b/package-lock.json");
	writeFileSync(lock, readFileSync(lock, "utf8").replace(/1\.0\.0/g, "1.0.1"));
	const report = checkDataset(dataset(), dir);
	assert(report.problems.some((p) => p.id === "D01" && p.kind === "missing"));
	assert(report.problems.some((p) => p.id === "D02" && p.message.includes("locked version")));
	assert.deepEqual(report.ready, ["D03", "D04", "D06", "D07", "D08", "D09", "D10"]);
});

test("both file coordinates and verbatim Release snippets are checked", () => {
	const raw = dataset();
	raw.cases[0].expectedOutcome.location.line = 30;
	raw.cases[1].expectedOutcome.changes[0].sourceLocation.line = 30;
	raw.cases[2].expectedOutcome.changes[0].evidenceSnippet = "not present";
	assert.deepEqual(
		checkDataset(raw).problems.map((p) => p.id),
		["D01", "D02", "D03"],
	);
});

test("missing label and missing uncertainty reason fail schema validation", () => {
	const raw = dataset();
	const [a, , , d] = raw.cases;
	for (const invalid of [
		{ ...a, expectedOutcome: undefined },
		{ ...d, expectedOutcome: { ...d.expectedOutcome, reason: undefined } },
	]) {
		assert.equal(checkDataset({ ...raw, cases: [invalid] }).problems[0].kind, "structure");
	}
});

test("a symbol alone cannot assert impact even with an exact downstream name", () => {
	const raw = dataset();
	raw.cases[3].expectedOutcome = { ...raw.cases[2].expectedOutcome, changes: raw.cases[3].expectedOutcome.changes };
	assert.match(checkDataset(raw).problems[0].message, /Weak evidence/);
});

test("a path label cannot borrow the import path or invent a different action", () => {
	const raw = dataset();
	const cited = raw.cases[0].expectedOutcome.changes[0];
	assert.equal(cited.evidenceLevel, "path_verified");
	cited.importPath = "example-sdk";
	raw.cases[1].expectedOutcome.changes[0].changeType = "breaking";
	assert.deepEqual(
		checkDataset(raw).problems.map((p) => p.id),
		["D01", "D02"],
	);
});

test("development loader rejects sealed labels and overlapping groups or release references", () => {
	const raw = dataset();
	const b = raw.cases[1];
	b.split = "holdout";
	assert.throws(() => loadInput(b), /Sealed/);
	const result = checkDataset(raw);
	assert(result.problems.some((p) => p.kind === "leakage" && p.message.includes("synthetic/example-sdk")));
	assert(result.problems.some((p) => p.kind === "leakage" && p.message.includes("legacy-2")));
	assert.equal(result.stats.prepared, 0);
});

test("synthetic evidence cannot be relabeled as real or moved to an unrelated repository", () => {
	const raw = dataset();
	raw.cases[0].sourceType = "real";
	raw.cases[1].groupId = "different/repository";
	assert.deepEqual(
		checkDataset(raw).problems.map((p) => p.id),
		["D01", "D02"],
	);
});

test("parseLegacy is only the local binding", () => {
	const raw = dataset();
	const { location } = raw.cases[1].expectedOutcome;
	assert.equal(location.kind, "named");
	assert.equal(location.localName, "parseLegacy");
	assert.equal(location.exportName, "parse");
	location.exportName = "parseLegacy";
	assert.match(checkDataset(raw).problems[0].message, /alias/);
});

test("interval, exclusion, coverage and rule contradictions are rejected", () => {
	const raw = dataset();
	raw.cases[0].targetVersion = "1.0.0";
	raw.cases[5].targetVersion = "2.0.0";
	const gap = raw.cases[7].expectedOutcome;
	assert.equal(gap.kind, "uncertain");
	gap.reason = "missing_import_path";
	raw.cases[9].rule = "high-breaking-removal-v1";
	assert.deepEqual(
		checkDataset(raw).problems.map((p) => p.id),
		["D01", "D06", "D08", "D10"],
	);
});

test("real lock excerpt is bound to a public commit and two raw YAML release lines", () => {
	const row = dataset().cases[8];
	const raw = loadInput(row);
	assert.equal(raw.project.sourceType, "real");
	assert.equal(raw.project.commit, "867444aa64f64a5dd69efe74a620530fa5fd37ea");
	assert.equal(raw.lock.packages["node_modules/yaml"].version, "2.9.0");
	assert.equal(raw.releases[0].releaseId, 387316667);
	assert.equal(raw.releases[0].tagName, "v2.9.1");
	assert.equal(row.expectedOutcome.kind, "uncertain");
	assert.equal(row.expectedOutcome.changes.length, 2);
});

test("path traversal and unrecognized answer fields fail before loading files", () => {
	const raw = dataset();
	raw.cases[0].projectSnapshotRef = "../dataset";
	assert(!manifestValidator.check(raw));
	assert(!manifestValidator.check({ ...dataset(), actualResult: "send" }));
});
