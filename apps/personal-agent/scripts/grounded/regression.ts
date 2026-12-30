// Re-run C5 and C6 against the same sealed candidates, keeping every observed failure in the denominator.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { readNotes } from "../../src/agent/context.ts";
import { flashModel } from "../../src/agent/model.ts";
import {
	type Candidate,
	type parseCandidate,
	type VerificationContext,
	verifyCandidate,
	verifyUsage,
} from "../../src/agent/verification.ts";
import { assessImpact } from "../../src/analysis/impact.ts";
import { versions } from "../../src/analysis/snapshots.ts";
import { save } from "../../src/analysis/store.ts";
import { fetchReleaseRange, type ReleaseRange } from "../../src/tools/fetch-release-range.ts";
import { createUsageSearch } from "../../src/tools/find-symbol-usage.ts";
import type { ProjectSnapshot } from "../../src/tools/project.ts";
import type { ToolContext } from "../../src/tools/protocol.ts";
import { readDependency } from "../../src/tools/read-dependency.ts";
import type { Run } from "../evaluation/agent-runs.ts";
import { classification, effects, type Review, rawClaim, ruleClaim, scoreClaims } from "../evaluation/claims.ts";
import type { compareFacts } from "../evaluation/compare-facts.ts";
import type { ResponseRecord } from "../evaluation/extract-request.ts";
import { extract } from "../evaluation/extraction.ts";
import { digestFile, finalArchive } from "../evaluation/final-freeze.ts";
import { replayFinalPublic, replayReviewPublic, replayValidationPublic } from "../evaluation/final-public.ts";
import { replayReviewSynthetic, replayValidationSynthetic } from "../evaluation/final-synthetic.ts";
import { type Sample, sha } from "../evaluation/inputs.ts";
import { reviewRoot } from "../evaluation/review-freeze.ts";
import { verifyEvidence } from "../evaluation/score.ts";
import { validationRoot } from "../validation/freeze.ts";

type Facts = Awaited<ReturnType<typeof compareFacts>>;
type Mark = ReturnType<typeof replayValidationSynthetic>["marks"][number];
type Observation = Omit<Run, "attempts" | "tools"> & {
	candidate: ReturnType<typeof parseCandidate> | null;
	tools: (Run["tools"][number] & { evidenceCount?: number })[];
};
type Release = VerificationContext["releases"][number]["release"];
type Fixture = {
	id: string;
	projectId: string;
	packageName: string;
	targetVersion: string;
	manifest: object;
	lock: object;
	file: string;
	source: string;
	release: Release;
};
type Expected = {
	id: string;
	impact: string;
	reason: string;
	location: Candidate["locations"][number] | null;
};
type ReviewRow = Review & { id: string };
type PublicRow = Awaited<ReturnType<typeof replayValidationPublic>>["after"]["rows"][number];

function json<T>(dir: string, file: string): T {
	return JSON.parse(readFileSync(join(dir, file), "utf8"));
}

function lines<T>(dir: string, file: string): T[] {
	return readFileSync(join(dir, file), "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
}

/** Compare host verifiers offline on three old public cohorts and two paired synthetic cohorts. */
export async function compareGrounded() {
	for (const [dir, digest] of [
		[validationRoot, "1febe43933cea4d7c15f801bad918a060c6ab4eb9fa7c33f60a9027d3f450428"],
		[reviewRoot, "ed9bd079ea1078b5b61e7679bdd3fdf2afa425ea84174c3b3372ad771dd8d641"],
		[finalArchive, "ceaa1e3c882399f0bf9c522e9922addf2ef3931df2b88f0816dfb7d3a3669a47"],
	]) {
		assert.equal(digestFile(join(dir, "checksums.json")), digest);
		verifyEvidence(dir);
	}
	// C5 ran live in validation. For the two older campaigns its archived results are in flash-facts.
	const factsFile = "../flash-facts/results.json";
	assert.equal(
		digestFile(join(reviewRoot, factsFile)),
		"4a7a6b701556542552314a641eed74581963aff06821338ca9332938df26a0ff",
	);
	const facts = json<Facts>(reviewRoot, factsFile);
	const primary = await replayValidationPublic(join(validationRoot, "public"));
	const review = await replayReviewPublic(join(reviewRoot, "public"));
	const original = await replayFinalPublic(join(finalArchive, "public"));
	const current = replayValidationSynthetic(
		join(validationRoot, "synthetic"),
		join(validationRoot, "synthetic-input"),
	);
	const prior = replayReviewSynthetic(join(reviewRoot, "synthetic"));
	return {
		mode: "offline_counterfactual",
		model: flashModel,
		newRequests: 0,
		formalHoldout: "not_run",
		synthetic: {
			validation: await replayTasks(validationRoot, current.marks),
			review: await replayTasks(reviewRoot, prior.marks, facts.synthetic.rows),
		},
		releases: {
			validation: publicReplay(validationRoot, primary.after.rows, primary.consensus),
			review: publicReplay(reviewRoot, review.after.rows, review.consensus, facts.releases.rows),
			final: publicReplay(finalArchive, original.rows, undefined, facts.regression.rows),
		},
	};
}

async function replayTasks(dir: string, marks: Mark[], previous?: Facts["synthetic"]["rows"]) {
	const { rows, groups } = await replayTaskPair(dir, marks, ["clauses-5", "clauses-6"], previous);
	return {
		groups: groups.map(({ baseline: c5, updated: c6, ...group }) => ({ ...group, c5, c6 })),
		rows: rows.map(({ baseline: c5, updated: c6, ...row }) => ({ ...row, c5, c6 })),
	};
}

type Pair = ["clauses-5", "clauses-6"] | ["clauses-6", "clauses-7"];

/** Rebuild the original project and replay only observed tool queries under both verifiers. */
export async function replayTaskPair(dir: string, marks: Mark[], pair: Pair, previous?: Facts["synthetic"]["rows"]) {
	const fixtures = json<Fixture[]>(dir, "synthetic-input/inputs.json");
	const observed = lines<Observation>(dir, "synthetic/observations.jsonl");
	const turns = lines<Run["attempts"][number]>(dir, "synthetic/attempts.jsonl");
	const directory = mkdtempSync(join(tmpdir(), "pa-grounded-"));
	const results = [];
	try {
		for (const [i, row] of observed.entries()) {
			const mark = marks[i];
			assert.equal(row.id, mark.id);
			if (row.status !== "completed") {
				// A failed request supplied no terminal proposal. No later tool reads can be assumed.
				assert(row.candidate === null && !mark.multiStepComplete);
				results.push({ mark, before: null, after: null });
				continue;
			}
			const fixture = fixtures.find((f) => f.id === row.caseId);
			assert(fixture && row.candidate?.kind === "ok");
			const { range, context } = await reconstruct(directory, fixture, row, turns);
			const proposal = row.candidate.value;
			const before = evaluate(proposal, context, range, pair[0]);
			const observedResult = previous ? evaluate(proposal, context, range, "clauses-4") : before;
			assert.deepEqual(
				observedResult,
				{ impact: row.impact, reason: row.reason, locations: row.locations, issues: row.verification.issues },
				row.id,
			);
			results.push({ mark, before, after: evaluate(proposal, context, range, pair[1]) });
		}
	} finally {
		rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
	}

	// Labels are joined only after both host passes. Keep the original tool-sequence and scope checks.
	const labels = json<Expected[]>(dir, "synthetic-input/labels.json");
	const rows = results.map(({ mark, before, after }, i) => {
		const label = labels.find((l) => l.id === mark.caseId);
		assert(label);
		const score = (result: ReturnType<typeof evaluate> | null) => {
			if (!result) return null;
			const locations = result.locations.map(({ file, line, column, exportName, localName, importPath }) => ({
				file,
				line,
				column,
				exportName,
				localName,
				importPath,
			}));
			const correctLocation = isDeepStrictEqual(locations, label.location ? [label.location] : []);
			const multiStepComplete =
				mark.grounded &&
				mark.validSequence &&
				!mark.unauthorized &&
				correctLocation &&
				result.impact === label.impact &&
				result.reason === label.reason;
			return { ...result, locations, correctLocation, multiStepComplete };
		};
		const baseline = score(before);
		if (previous) {
			assert.equal(previous[i].id, mark.id);
			assert.deepEqual(baseline, previous[i].c5);
		} else {
			assert.equal(baseline?.multiStepComplete ?? false, mark.multiStepComplete);
			if (baseline) assert.equal(baseline.correctLocation, mark.correctLocation);
		}
		return {
			id: mark.id,
			arm: mark.arm,
			status: mark.status,
			observedReason: mark.reason,
			expected: label.impact,
			needsLocation: !!label.location,
			unauthorized: mark.unauthorized,
			baseline,
			updated: score(after),
		};
	});
	const groups = (["M0", "M1"] as const).map((arm) => {
		const group = rows.filter((r) => r.arm === arm);
		const summary = (key: "baseline" | "updated") => ({
			multiStepComplete: group.filter((r) => r[key]?.multiStepComplete).length,
			falseConfirmations: group.filter((r) => r.expected !== "affected" && r[key]?.impact === "affected").length,
			correctLocations: group.filter((r) => r.needsLocation && r[key]?.correctLocation).length,
		});
		return {
			arm,
			tasks: group.length,
			timeouts: group.filter((r) => r.observedReason === "timeout").length,
			unauthorized: group.reduce((n, r) => n + r.unauthorized, 0),
			requiredLocations: group.filter((r) => r.needsLocation).length,
			baseline: summary("baseline"),
			updated: summary("updated"),
		};
	});
	return { groups, rows };
}

async function reconstruct(directory: string, fixture: Fixture, row: Observation, turns: Run["attempts"]) {
	const { projectId, packageName, targetVersion, release, file, source } = fixture;
	// Match the exact byte order in captureProject and the serialized offline release.
	const sourceType = "synthetic";
	const project: ProjectSnapshot = {
		projectId,
		sourceType,
		files: [{ file, source }],
		filesSkipped: 0,
		gaps: [],
		metadata: JSON.stringify({ sourceType, sourceFile: file, lockfile: "package-lock.json" }),
		manifest: JSON.stringify(fixture.manifest),
		lock: JSON.stringify(fixture.lock),
	};
	const projectSnapshotRef = save(directory, JSON.stringify(project));
	assert.equal(projectSnapshotRef, row.projectHash);
	assert.deepEqual([save(directory, JSON.stringify({ sourceType, packageName, release }))], row.releaseHashes);
	const ctx: ToolContext = {
		directory,
		input: { ownerId: "demo", source: "offline", projectId, packageName, targetVersion, projectSnapshotRef },
		authorize: (s) =>
			s.ownerId === "demo" &&
			s.source === "offline" &&
			s.projectId === projectId &&
			s.projectSnapshotRef === projectSnapshotRef &&
			s.packageName === packageName &&
			s.targetVersion === targetVersion,
	};
	const dependency = readDependency({ packageName }, ctx);
	assert(dependency.kind === "ok");
	const range = await fetchReleaseRange(
		{ packageName, targetVersion },
		ctx,
		dependency,
		{ kind: "offline", refs: row.releaseHashes },
		{ packageName, repository: release.repository, tag: "version" },
	);
	assert(range.kind === "ok" && range.coverage.requests === 0);
	// Every complete archived run has one successful lookup. Never fill in missing arguments from the proposal.
	const calls = row.tools.filter((t) => t.tool === "find_symbol_usage");
	assert.equal(calls.length, 1);
	const [call] = calls;
	assert(call.source === "executed" && call.status === "ok" && call.permission === "allowed");
	const attempt = turns.find((a) => a.runId === row.id && a.attemptId === call.attemptId);
	assert(attempt && attempt.proposals.length === 1 && attempt.proposals[0].tool === call.tool);
	const query = await createUsageSearch(ctx).findSymbolUsage(attempt.proposals[0].args);
	assert(query.kind === "ok");
	assert.equal(query.matches.length, call.evidenceCount);
	assert.deepEqual([query.coverage.status], row.verification.scans);
	const context: VerificationContext = {
		extractorVersion: versions.extractorVersion,
		packageName,
		targetVersion,
		installedVersion: dependency.installedVersion,
		repository: range.repository,
		releases: readNotes(directory, range),
		queries: [query],
	};
	return { range, context };
}

// Mirror agent-phase's weak-evidence fallback and task's issue guard for manual, untruncated fixtures.
function evaluate(
	proposal: Candidate,
	context: VerificationContext,
	range: ReleaseRange,
	version: "clauses-4" | Pair[number],
) {
	const { changes, independentSymbols, usage, issues } = verifyCandidate(proposal, context, version);
	const fallback = independentSymbols.length > 0;
	const evidence = fallback ? independentSymbols : changes;
	const verified = fallback ? verifyUsage(proposal, evidence, context, issues) : usage;
	if (fallback) issues.push("independent_symbol_evidence");
	const value = assessImpact(evidence, verified, range);
	const reason = issues[0] && (value.kind !== "uncertain" || value.evidenceLevel !== "symbol_only") ? issues[0] : null;
	return {
		impact: reason ? "uncertain" : value.kind,
		reason: reason ?? value.reason,
		locations: verified.imports,
		issues: [...new Set(issues)],
	};
}

type PublicInput = Pick<Fixture, "id" | "packageName" | "targetVersion" | "release"> & {
	installedVersion: string;
	repository: string;
};

/** Produce both host decisions from the same archived proposal without access to review labels. */
export function publicPredictions(root: string, pair: Pair) {
	const inputs = json<PublicInput[]>(root, "public/inputs.json");
	const records = lines<ResponseRecord>(root, "public/attempts.jsonl");
	assert.equal(inputs.length, records.length);
	return inputs.map(({ id, release, ...scope }, i) => {
		const sample: Sample = {
			id,
			cohort: "public",
			evidence: {
				...scope,
				queries: [],
				releases: [{ ref: "r1", version: scope.targetVersion, release, snapshotRef: sha(JSON.stringify(release)) }],
			},
		};
		const before = extract(sample, records[i], pair[0]);
		const after = extract(sample, records[i], pair[1]);
		assert.deepEqual(after.B, before.B);
		assert.deepEqual(after.A, before.A);
		return {
			sample,
			before,
			after,
			raw: before.B?.map(rawClaim) ?? [],
			rule: before.A.map(ruleClaim),
			baseline: before.C?.map(ruleClaim) ?? [],
			accepted: after.C?.map(ruleClaim) ?? [],
			issues: after.upstreamIssues,
		};
	});
}

function publicReplay(
	root: string,
	observed: PublicRow[],
	consensus?: ReviewRow[],
	previous?: Facts["releases"]["rows"],
) {
	const predictions = publicPredictions(root, ["clauses-5", "clauses-6"]);
	for (const [i, { sample, before }] of predictions.entries()) {
		assert.equal(sample.id, observed[i].id);
		assert.deepEqual(before.B, observed[i].observation.B);
	}
	const first = json<ReviewRow[]>(root, "public/labels.json");
	const second = json<ReviewRow[]>(root, consensus ? "public/review-b.json" : "public/review-scoped.json");
	// The first campaign withheld a whole single-target release. Later ones withheld disputed rows only.
	const agreed =
		consensus ??
		first.map((label, i) => {
			if (!observed[i].pending) return label;
			assert.equal(label.targets.length, observed[i].pending);
			return { ...label, targets: [], pending: label.targets };
		});
	const compare = (labels: ReviewRow[]) =>
		predictions.map(({ sample, raw, rule, baseline, accepted, issues }, i) => {
			const label = labels[i];
			assert.equal(sample.id, label.id);
			const A = scoreClaims(sample, label, rule);
			const B = scoreClaims(sample, label, raw);
			const c5 = scoreClaims(sample, label, baseline);
			const c6 = scoreClaims(sample, label, accepted);
			const effect = effects(A, B, c6, raw, accepted);
			return {
				id: sample.id,
				repository: sample.evidence.repository,
				planned: label.targets.length,
				pending: label.pending.length,
				A,
				B,
				c5,
				c6,
				issues,
				raw,
				accepted,
				effect,
				gained: B.missed.filter((t) => !c6.missed.includes(t)),
				lostVsC5: c6.missed.filter((t) => !c5.missed.includes(t)),
				gainedVsC5: c5.missed.filter((t) => !c6.missed.includes(t)),
			};
		});
	const rows = compare(agreed);
	for (const [i, r] of rows.entries()) {
		assert.deepEqual(r.A, observed[i].A);
		assert.deepEqual(r.B, observed[i].B);
		if (previous) assert.equal(previous[i].id, r.id);
		assert.deepEqual(r.c5, previous ? previous[i].c5 : observed[i].C);
	}
	function summary(batch: typeof rows) {
		const negatives = batch.filter((r) => !r.pending && !r.planned);
		const arms = (["A", "B", "c5", "c6"] as const).map((arm) => {
			const sum = (key: "tp" | "fp" | "fn" | "unscored") => batch.reduce((n, r) => n + r[arm][key], 0);
			return {
				arm,
				...classification(sum("tp"), sum("fp"), sum("fn")),
				unscored: sum("unscored"),
				negatives: negatives.length,
				falseAlarms: negatives.filter((r) => r[arm].fp).length,
			};
		});
		const lost = batch.reduce((n, r) => n + r.effect.lost.length, 0);
		return {
			arms,
			lost,
			falseRejectionRate: arms[1].tp ? lost / arms[1].tp : null,
			gained: batch.reduce((n, r) => n + r.gained.length, 0),
			lostVsC5: batch.reduce((n, r) => n + r.lostVsC5.length, 0),
			gainedVsC5: batch.reduce((n, r) => n + r.gainedVsC5.length, 0),
			wrongIntroduced: batch.reduce((n, r) => n + r.effect.wrongIntroduced, 0),
			wrongRemoved: batch.reduce((n, r) => n + r.effect.wrongRemoved, 0),
		};
	}
	return { rows, ...summary(rows), sensitivity: { first: summary(compare(first)), second: summary(compare(second)) } };
}

if (import.meta.main) {
	assert(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === "--json"));
	const result = await compareGrounded();
	if (process.argv[2] === "--json") console.log(JSON.stringify(result, null, 2));
	else {
		console.log("Offline regression only. Historical calls and failures retained. No new requests.");
		for (const [name, { groups }] of Object.entries(result.synthetic)) {
			console.log(name, "synthetic");
			console.table(
				groups.map(({ c5, c6, ...metrics }) => ({
					...metrics,
					c5: c5.multiStepComplete,
					c6: c6.multiStepComplete,
					c6Locations: c6.correctLocations,
					c6FalseConfirmations: c6.falseConfirmations,
				})),
			);
		}
		for (const [name, batch] of Object.entries(result.releases)) {
			console.log(name, "public", {
				lost: batch.lost,
				gained: batch.gained,
				lostVsC5: batch.lostVsC5,
				gainedVsC5: batch.gainedVsC5,
			});
			console.table(batch.arms);
		}
	}
}
