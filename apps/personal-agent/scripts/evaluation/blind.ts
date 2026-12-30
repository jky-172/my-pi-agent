// Custodian-only, local paired predictions on pre-verified target releases. Never accept downstream labels.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { arr, compile, int, lit, obj, oneOf, type Static, str } from "@earendil-works/pi-schema";
import semver from "semver";
import { type ImportIndex, indexFile, packageOf } from "../../src/analysis/import-index.ts";
import { changeSchema } from "../../src/extraction.ts";
import { releaseFields } from "../../src/releases.ts";
import { verifyReleaseOrigin } from "../../src/tools/fetch-release-range.ts";
import { digest, packageNameSchema, stableVersion } from "../../src/tools/protocol.ts";
import { archive, sha, verifySplit } from "./inputs.ts";
import { type PathInput, predictPath } from "./path-match.ts";

const repo = str({ pattern: "^[a-zA-Z0-9][a-zA-Z0-9-]*/[a-zA-Z0-9_-][a-zA-Z0-9._-]*$" });
const file = obj({
	file: str({ pattern: "^(?:[\\w-]+/)*[\\w-]+[.]ts$" }),
	firstLine: int({ minimum: 1, maximum: 100000 }),
	source: str({ minLength: 1, maxLength: 262144 }),
});
const row = obj({
	id: oneOf(["H01", "H02", "H03", "H04"]),
	sourceType: oneOf(["synthetic", "real"]),
	packageName: packageNameSchema,
	installedVersion: stableVersion,
	targetVersion: stableVersion,
	rule: oneOf(["high-breaking-removal-v1", "high-breaking-v1"]),
	project: obj({
		repository: repo,
		commit: str({ pattern: "^[a-f0-9]{40}$" }),
		lockSha256: digest,
		files: arr(file, { minItems: 1, maxItems: 64 }),
		scanGaps: arr(oneOf(["excerpt", "missing_file", "scan_limit"]), { uniqueItems: true }),
	}),
	release: obj({ ...releaseFields, repository: repo, releaseUrl: str(), rawBody: str({ pattern: "\\S" }) }),
	changes: arr(changeSchema, { minItems: 1, maxItems: 32 }),
});
const batch = compile(obj({ protocol: lit("blind-paths-1"), cases: arr(row, { minItems: 4, maxItems: 4 }) }));

function unique(items: (string | number)[]) {
	assert.equal(new Set(items).size, items.length, "Duplicate blind input");
}

export function blindPaths(text: string) {
	const data: unknown = JSON.parse(text);
	assert(batch.check(data), "Only four label-free blind cases are accepted");
	const { cases } = data;
	assert.equal(cases.filter((c) => c.sourceType === "real").length, 3, "Require three real and one synthetic");
	const sources = readFileSync(new URL("sources.json", archive), "utf8");
	const { holdout, releases, swe } = JSON.parse(sources);
	const repos = cases.flatMap((c) => [c.release.repository, c.project.repository]).map((r) => r.toLowerCase());
	assert(!repos.some((r) => r.endsWith(".git")));
	verifySplit([...holdout.excludedRepositories, "earendil-works/pi", "badlogic/pi-mono"], repos);
	unique(repos);
	unique(cases.map((c) => c.id));
	unique(cases.map((c) => c.release.releaseId));
	unique(cases.map((c) => c.project.commit));
	unique(cases.map((c) => sha(c.release.rawBody)));
	verifySplit(
		releases.map((r: { sha256: string }) => r.sha256),
		cases.map((c) => sha(c.release.rawBody)),
	);
	verifySplit(
		swe.screen.map((r: { commit: string }) => r.commit),
		cases.map((c) => c.project.commit),
	);
	return { protocol: data.protocol, inputSha256: sha(text), catalogSha256: sha(sources), pairs: cases.map(pair) };
}

function pair(entry: Static<typeof row>) {
	const { id, sourceType, packageName, installedVersion, targetVersion, rule, project, release, changes } = entry;
	const { repository, releaseId, tagName, releaseUrl, collectedAt, rawBody } = release;
	for (const name of [repository, project.repository])
		assert.equal(name.toLowerCase().startsWith("synthetic/"), sourceType === "synthetic");
	assert(
		semver.lt(installedVersion, targetVersion) &&
			[targetVersion, `v${targetVersion}`, `${packageName}@${targetVersion}`].includes(tagName),
	);
	verifyReleaseOrigin({ sourceType, packageName, release });
	const lines = rawBody.split(/\r\n?|\n/);
	for (const change of changes) {
		const { line, column } = change.sourceLocation;
		assert(change.releaseId === releaseId && lines[line - 1]?.startsWith(change.evidenceSnippet, column - 1));
		if (change.evidenceLevel === "path_verified") assert(packageOf(change.importPath) === packageName);
	}
	unique(project.files.map((f) => f.file.toLowerCase()));
	const projectHash = sha(JSON.stringify(project));
	const index: ImportIndex = {
		imports: [],
		gaps: project.scanGaps.map((reason) => ({ reason })),
		filesScanned: 0,
		filesSkipped: 0,
		collectedAt,
	};
	for (const { file, source, firstLine } of project.files) {
		assert(firstLine === 1 || project.scanGaps.includes("excerpt"));
		indexFile(file, "\n".repeat(firstLine - 1) + source, projectHash, index);
	}
	// This ablation conditions on the custodian's frozen release, not a claim about production API coverage.
	const snapshotRef = sha(JSON.stringify(release));
	const input: PathInput = {
		packageName,
		installedVersion,
		targetVersion,
		rule,
		projectHash,
		projectSnapshotRef: projectHash,
		imports: index.imports,
		scanGaps: index.gaps,
		filesScanned: index.filesScanned,
		filesSkipped: index.filesSkipped,
		releases: [release],
		triggerId: releaseId,
		outside: [],
		range: {
			kind: "ok",
			packageName,
			installedVersion,
			targetVersion,
			repository,
			releases: [{ version: targetVersion, releaseId, tagName, releaseUrl, snapshotRef, repository, collectedAt }],
			coverage: {
				status: "complete",
				source: "offline",
				versionHistory: "fixture",
				gaps: [],
				requests: 0,
				pagesFetched: 0,
				records: 1,
				skipped: { draft: 0, prerelease: 0, invalidTag: 0, otherPackage: 0, outside: 0 },
			},
		},
	};
	return {
		id,
		sourceType,
		packageName,
		installedVersion,
		targetVersion,
		rule,
		inputSha256: sha(JSON.stringify(entry)),
		upstream: { repository, releaseId, releaseUrl, snapshotRef },
		downstream: {
			repository: project.repository,
			commit: project.commit,
			lockSha256: project.lockSha256,
			projectHash,
		},
		gaps: index.gaps,
		V1: predictPath(input, changes, "V1"),
		V2: predictPath(input, changes, "V2"),
	};
}

if (import.meta.main) {
	const [input, out, ...rest] = process.argv.slice(2);
	assert(input && out && !rest.length, "Usage: blind.ts <input.json> <new-output.json>");
	const result = blindPaths(readFileSync(input, "utf8"));
	writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`, { flag: "wx", mode: 0o600 });
}
