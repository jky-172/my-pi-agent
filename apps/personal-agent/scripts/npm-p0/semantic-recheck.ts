// Fixed inputs only. Authenticate both original reports before varying the verifier or removing all proposals.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../src/tools/project.ts";
import { storeOnce } from "./ab-session.ts";
import { bindOnline, packageFiles } from "./close-online.ts";
import { dir, prepareTask } from "./close-paired.ts";
import { base } from "./inputs.ts";
import { closeGrant, grants, hash, retest } from "./projects.ts";
import { replay } from "./recompute.ts";
import { type Artifact, openArtifact } from "./registry.ts";
import { semanticHistory } from "./semantic-history.ts";
import { packageEvidence } from "./semantic-packages.ts";
import { checksums } from "./static.ts";

const manifests = {
	previous: "bbfa855a609790c347f64c431b3bf30d0f0cff61bfe629a7f04372aecd7fa7f8",
	current: "05cdf13604d5baa0b356450915d3dba2f9116f43cbaead9daf81c331f4587942",
};

/** Separate proposal drift from changes on a fixed input. No package or project data enters the semantic verifier. */
export async function compareSemantics() {
	const archive = join(base, retest.archive);
	const retry = join(dir, "retry");
	const prior = await measure(archive, retest.analysisId, manifests.previous);
	const current = await measure(retry, closeGrant.analysisId, manifests.current);
	assert.deepEqual(
		await replay(archive, retest.analysisId, grants, "compare"),
		JSON.parse(safeRead(join(base, "semantic-fix"), "comparison.json")),
		"baseline_changed",
	);
	const p = await prepareTask(closeGrant.analysisId);
	const live = await bindOnline(p);
	assert(live.confirmed && live.review === "matched");
	assert.deepEqual(live.findings, current.findings);
	const { grant, from, to } = p.prediction;
	const shared = (run: typeof prior) => ({
		projectSnapshotRef: run.projectSnapshotRef,
		packageName: run.packageName,
		installedVersion: run.installedVersion,
		targetVersion: run.targetVersion,
		repository: run.repository,
		model: run.model,
		prompt: run.prompt,
		notes: run.notes,
	});
	assert.deepEqual(shared(prior), shared(current), "not_same_source");
	assert.deepEqual(prior.empty.changes, current.empty.changes, "proposal_dependent_fallback");
	for (const run of [prior, current]) {
		const arm = run.arms.c10;
		if (!arm.decisions.some((d) => d.kind === "accepted")) assert.deepEqual(arm.changes, run.empty.changes);
	}
	const remaining = new Set(prior.findings);
	const citations = current.findings.map((row, i) => {
		const matches = Array.from(remaining).filter(
			(f) => f.releaseId === row.releaseId && f.line === row.line && f.evidenceSnippet === row.evidenceSnippet,
		);
		const same = matches.find(
			(f) => f.changeType === row.changeType && f.exportName === row.exportName && f.importPath === row.importPath,
		);
		const previous = same ?? matches[0];
		if (previous) remaining.delete(previous);
		return {
			current: i + 1,
			previous: previous ? prior.findings.indexOf(previous) + 1 : null,
			kind: same ? "identical" : previous ? "changed" : "added",
			before: current.arms.c9.decisions[i],
			after: current.arms.c10.decisions[i],
		};
	});
	// Corroboration is deliberately last and cannot alter the decisions.
	const [a, b] = packageFiles.map((file, i) => {
		const artifact: Artifact = JSON.parse(safeRead(dir, file));
		return openArtifact(artifact, grant.packageName, i ? to : from, i ? p.right.root : p.left.root);
	});
	const names = [...prior.findings, ...current.findings].flatMap((f) => (f.exportName ? [f.exportName] : []));
	for (const { query } of current.queryResults) names.push(query.exportName);
	return {
		mode: "offline_fixed_proposals",
		newRequests: 0,
		newCostMicroCny: 0,
		manifests,
		grant,
		prior,
		current,
		citations,
		dropped: Array.from(remaining, (f) => prior.findings.indexOf(f) + 1),
		corroboration: packageEvidence(a, b, names),
	};
}

async function measure(archive: string, id: string, digest: string) {
	assert.equal(hash(safeRead(join(archive, "live", id), "checksums.json")), digest, "source_manifest_changed");
	const { matrix, findings, status } = await replay(archive, id, grants, "matrix");
	assert(status === "matched" && matrix && findings);
	const counts = Object.values(matrix.arms).map((arm) => {
		const accepted = arm.decisions.filter((d) => d.kind === "accepted").length;
		assert.equal(accepted, arm.independent ? 0 : arm.changes.length);
		return {
			version: arm.version,
			proposals: findings.length,
			accepted,
			independent: arm.independent ? arm.changes.length : 0,
			locations: arm.usage.imports.length,
			impact: arm.impact,
		};
	});
	return { id, originalReplay: status, ...matrix, findings, counts };
}

async function main() {
	const [command, ...rest] = process.argv.slice(2);
	assert(!rest.length && (command === "seal" || command === "replay"), "expected_seal_or_replay");
	const result = await compareSemantics();
	const history = semanticHistory();
	const out = join(base, "semantic-recheck");
	const files = { "comparison.json": result, "history.json": history };
	if (command === "seal") {
		mkdirSync(out, { recursive: true });
		for (const [name, data] of Object.entries(files)) storeOnce(out, name, `${JSON.stringify(data, null, 2)}\n`);
		storeOnce(out, "checksums.json", `${JSON.stringify(checksums(out, Object.keys(files)), null, 2)}\n`);
	}
	assert.deepEqual(checksums(out, Object.keys(files)), JSON.parse(safeRead(out, "checksums.json")), "digest_mismatch");
	for (const [name, data] of Object.entries(files)) assert.deepEqual(JSON.parse(safeRead(out, name)), data, name);
	console.log(
		JSON.stringify(
			{
				status: "matched",
				newRequests: 0,
				prior: result.prior.counts,
				current: result.current.counts,
				history: history.overall,
			},
			null,
			2,
		),
	);
}

if (import.meta.main) await main();
