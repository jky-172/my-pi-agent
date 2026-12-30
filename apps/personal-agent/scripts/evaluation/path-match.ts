// Isolate the package-vs-entry-point change on the same unfiltered TypeScript index.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import semver from "semver";
import { assessImpact } from "../../src/analysis/impact.ts";
import { type ImportIndex, indexFile, type NamedImport, packageOf } from "../../src/analysis/import-index.ts";
import { type EvalCase, fixtures, loadInput, manifestPath, manifestValidator } from "../../src/dataset.ts";
import type { Change } from "../../src/extraction.ts";
import type { ReleaseRange } from "../../src/tools/fetch-release-range.ts";
import { captureProject, safeRead } from "../../src/tools/project.ts";
import { checkDataset } from "../check-dataset.ts";

export type PathStrategy = "V1" | "V2";
export type PathInput = ReturnType<typeof preparePathInput>;
export type PathPrediction = {
	projectSnapshotRef: string;
	impact: "affected" | "not_found" | "uncertain";
	reason: string;
	locations: NamedImport[];
	candidates: NamedImport[];
	notification: "send" | "skip" | "review";
};

export function loadPathCases() {
	const raw: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
	assert(manifestValidator.check(raw), "Invalid development manifest");
	const { problems } = checkDataset(raw);
	assert.deepEqual(
		problems.filter((p) => p.kind !== "missing"),
		[],
	);
	assert.deepEqual(
		raw.cases.map((row) => row.caseId),
		Array.from({ length: 10 }, (_, i) => `D${String(i + 1).padStart(2, "0")}`),
	);
	return raw.cases;
}

// This projection is specific to the v0.2 development fixtures, not a loader for sealed answers.
export function preparePathInput(row: EvalCase) {
	const { packageName, installedVersion, targetVersion, rule, releases: all } = loadInput(row);
	const projectSnapshotRef = row.projectSnapshotRef;
	const root = join(fixtures, "projects", projectSnapshotRef);
	const project = captureProject(root, projectSnapshotRef, { metadata: safeRead(root, "snapshot.json") });
	const projectHash = createHash("sha256").update(JSON.stringify(project)).digest("hex");
	const index: ImportIndex = {
		imports: [],
		gaps: project.gaps.map((reason) => ({ reason })),
		filesScanned: 0,
		filesSkipped: project.filesSkipped,
		collectedAt: all[0].collectedAt,
	};
	for (const { file, source } of project.files) indexFile(file, source, projectHash, index);
	const releases = all
		.filter((r) => semver.gt(r.tagName, installedVersion) && semver.lte(r.tagName, targetVersion))
		.sort((a, b) => semver.compare(a.tagName, b.tagName) || a.releaseId - b.releaseId);
	const outside = all.filter((r) => !releases.includes(r)).map((r) => r.releaseId);
	const trigger = releases.find((r) => semver.eq(r.tagName, targetVersion));
	assert(trigger, "Missing target release");
	const real = project.sourceType === "real";
	const gaps = real ? ["unverified_collection"] : [];
	if (releases.some((r) => !r.rawBody?.trim())) gaps.push("empty_release_body");
	const range: ReleaseRange = {
		kind: "ok",
		packageName,
		installedVersion,
		targetVersion,
		repository: trigger.repository,
		releases: releases.map(({ releaseId, tagName, releaseUrl, repository, collectedAt }) => {
			const i = all.findIndex((r) => r.releaseId === releaseId);
			const snapshotRef = createHash("sha256")
				.update(safeRead(fixtures, `releases/${row.releaseSnapshotRefs[i]}.json`))
				.digest("hex");
			return {
				releaseId,
				tagName,
				releaseUrl,
				repository,
				collectedAt,
				version: semver.valid(tagName) ?? "",
				snapshotRef,
			};
		}),
		coverage: {
			source: "offline",
			versionHistory: real ? "unverified" : "fixture",
			gaps,
			status: gaps.length ? "incomplete" : "complete",
			requests: 0,
			pagesFetched: 0,
			records: all.length,
			skipped: { draft: 0, prerelease: 0, invalidTag: 0, otherPackage: 0, outside: outside.length },
		},
	};
	const { imports, gaps: scanGaps, filesScanned, filesSkipped } = index;
	return {
		packageName,
		installedVersion,
		targetVersion,
		rule,
		projectSnapshotRef,
		projectHash,
		releases,
		range,
		outside,
		triggerId: trigger.releaseId,
		imports,
		scanGaps,
		filesScanned,
		filesSkipped,
	};
}

// Only offline suggestions leave this function. The original paths and aliases stay in all location evidence.
export function predictPath(input: PathInput, proposed: Change[], strategy: PathStrategy = "V2"): PathPrediction {
	const { packageName, projectSnapshotRef, range } = input;
	const changes = proposed.filter((c) => range.releases.some((r) => c.releaseId === r.releaseId));
	const matches = (change: Change, item: NamedImport) =>
		change.evidenceLevel !== "insufficient" &&
		item.packageName === packageName &&
		item.exportName === change.exportName &&
		(change.evidenceLevel === "symbol_only" ||
			(strategy === "V1" ? packageOf(change.importPath) === packageName : item.importPath === change.importPath));
	const hits = changes.map((change) => ({ change, items: input.imports.filter((item) => matches(change, item)) }));
	const imports = [...new Set(hits.flatMap((hit) => hit.items))];
	// Hold coverage fixed at the scoped query used by V2, even when V1 sees a sibling path.
	const queries = changes.filter((c) => c.evidenceLevel !== "insufficient");
	const complete =
		queries.length > 0 &&
		queries.every(
			(c) =>
				!input.scanGaps.some(
					(gap) =>
						(!gap.exportName || gap.exportName === c.exportName) &&
						(!gap.importPath ||
							(c.evidenceLevel === "path_verified"
								? gap.importPath === c.importPath
								: packageOf(gap.importPath) === packageName)),
				),
		);
	// assessImpact checks path equality again. Project both sides to the same identity for V1 only.
	const projected =
		strategy === "V2"
			? changes
			: changes.map((c) =>
					c.evidenceLevel === "path_verified" ? { ...c, importPath: packageOf(c.importPath) ?? "" } : c,
				);
	const usage = strategy === "V2" ? imports : imports.map((item) => ({ ...item, importPath: item.packageName }));
	const impact = assessImpact(projected, { complete, imports: usage }, range);
	const actionable = hits.filter(
		({ change }) =>
			change.evidenceLevel === "path_verified" &&
			(change.changeType === "breaking" || change.changeType === "removal"),
	);
	const locations = impact.kind === "affected" ? [...new Set(actionable.flatMap((hit) => hit.items))] : [];
	const subscribed = actionable.some(
		({ change, items }) =>
			items.length > 0 &&
			change.releaseId === input.triggerId &&
			(change.changeType === "breaking" || input.rule === "high-breaking-removal-v1"),
	);
	return {
		projectSnapshotRef,
		impact: impact.kind,
		reason: impact.reason,
		locations,
		candidates: impact.kind === "uncertain" ? imports : [],
		notification: impact.kind === "uncertain" ? "review" : locations.length && subscribed ? "send" : "skip",
	};
}
