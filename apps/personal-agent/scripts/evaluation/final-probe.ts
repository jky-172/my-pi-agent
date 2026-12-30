// Post-hoc, offline only. Isolate upstream verification with label-derived proposals, never a model score.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Candidate, type VerificationContext, verifyCandidate } from "../../src/agent/verification.ts";
import { type Review, ruleClaim } from "./claims.ts";
import { loadStudy, sha } from "./inputs.ts";

type Release = VerificationContext["releases"][number]["release"];
type Upstream = { id: string; packageName: string; targetVersion: string; release: Release };
type Proposal = Candidate["changes"][number];

function probe(id: string, ctx: VerificationContext, change: Proposal) {
	const result = verifyCandidate({ reviewed: ["r1"], changes: [change], locations: [] }, ctx, "clauses-3");
	const output = result.changes.map(ruleClaim);
	const retained = output.some(
		(c) =>
			c.releaseId === change.releaseId &&
			c.changeType === change.changeType &&
			c.exportName === change.exportName &&
			c.importPath === change.importPath &&
			c.quote === change.evidenceSnippet,
	);
	return {
		id,
		evidenceSnippet: change.evidenceSnippet,
		retained,
		issues: result.issues.filter((issue) => issue !== "missing_usage_query"),
	};
}

function context(item: Upstream, installedVersion: string): VerificationContext {
	const { packageName, targetVersion, release } = item;
	return {
		packageName,
		installedVersion,
		targetVersion,
		repository: release.repository,
		queries: [],
		releases: [{ ref: "r1", version: targetVersion, release, snapshotRef: sha(JSON.stringify(release)) }],
	};
}

/** Use one known working control, four new removals and only uncontested public targets. */
export async function probeHost(root: string) {
	const study = await loadStudy();
	const fixture = study.samples.find((s) => s.id === "200");
	assert(fixture);
	const reference = fixture.evidence.releases[0].release;
	assert(reference.rawBody);
	const control = probe("development-200", fixture.evidence, {
		releaseId: reference.releaseId,
		evidenceRef: "r1",
		changeType: "removal",
		exportName: "parse",
		importPath: "example-sdk/legacy",
		evidenceSnippet: reference.rawBody,
	});
	assert(control.retained);
	const read = (dir: string, file: string) => JSON.parse(readFileSync(join(root, dir, file), "utf8"));
	const fixtures: (Upstream & { lock: { packages: Record<string, { version: string }> } })[] = read(
		"synthetic-input",
		"inputs.json",
	);
	const labels: { id: string; exportName: string; importPath: string | null }[] = read(
		"synthetic-input",
		"labels.json",
	);
	const synthetic = fixtures.map((item, i) => {
		const { id, release, packageName } = item;
		assert.equal(labels[i].id, id);
		const { exportName, importPath } = labels[i];
		const ctx = context(item, item.lock.packages[`node_modules/${packageName}`].version);
		const line = release.rawBody?.split("\n")[2].replace(/^- /, "");
		assert(line);
		assert(line.includes(exportName) && (!importPath || line.includes(importPath)));
		const change: Proposal = {
			releaseId: release.releaseId,
			evidenceRef: "r1",
			changeType: "removal",
			exportName,
			importPath,
			evidenceSnippet: line,
		};
		const first = line.indexOf(". ");
		return {
			line: probe(id, ctx, change),
			sentence: first < 0 ? null : probe(id, ctx, { ...change, evidenceSnippet: line.slice(0, first + 1) }),
		};
	});
	const items: (Upstream & { installedVersion: string })[] = read("public", "inputs.json");
	const primary: (Review & { id: string })[] = read("public", "labels.json");
	const secondary: (Review & { id: string })[] = read("public", "review-scoped.json");
	const releases = items.flatMap((item, i) => {
		if (item.id === "P03") return [];
		assert.deepEqual(primary[i], secondary[i]);
		assert.equal(item.id, primary[i].id);
		return primary[i].targets.map((t) => {
			const { releaseId, changeType, exportName, importPath } = t;
			const evidenceSnippet = item.release.rawBody?.split(/\r?\n/)[t.line - 1].slice(t.column - 1);
			assert(evidenceSnippet && releaseId === item.release.releaseId);
			return probe(item.id, context(item, item.installedVersion), {
				releaseId,
				evidenceRef: "r1",
				changeType,
				exportName,
				importPath,
				evidenceSnippet,
			});
		});
	});
	return { control, synthetic, releases };
}
