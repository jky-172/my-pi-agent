// Offline counterfactual. Freeze the observed calls and terminal candidates, change only the host verifier.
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
import type { Run } from "./agent-runs.ts";
import { classification, type Review, rawClaim, ruleClaim, scoreClaims } from "./claims.ts";
import { compareReview } from "./compare-review.ts";
import type { ResponseRecord } from "./extract-request.ts";
import { extract } from "./extraction.ts";
import { digestFile, finalArchive } from "./final-freeze.ts";
import { publicRegression } from "./final-public.ts";
import { type Sample, sha } from "./inputs.ts";
import { reviewRoot } from "./review-freeze.ts";

type Archive = Awaited<ReturnType<typeof compareReview>>;
type Mark = Archive["synthetic"]["marks"][number];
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
	exportName: string;
	importPath: string | null;
	location: Candidate["locations"][number] | null;
};
type ReviewRow = Review & { id: string };

function json<T>(dir: string, file: string): T {
	return JSON.parse(readFileSync(join(dir, file), "utf8"));
}

function lines<T>(dir: string, file: string): T[] {
	return readFileSync(join(dir, file), "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
}

/** Reproduce C4 before comparing C5 on two previously seen cohorts, without any model transport. */
export async function compareFacts() {
	assert.equal(
		digestFile(join(reviewRoot, "checksums.json")),
		"ed9bd079ea1078b5b61e7679bdd3fdf2afa425ea84174c3b3372ad771dd8d641",
	);
	const archived = await compareReview();
	const earlier = await publicRegression();
	return {
		mode: "offline_counterfactual",
		model: flashModel,
		newRequests: 0,
		formalHoldout: archived.formalHoldout,
		synthetic: await syntheticReplay(archived.synthetic.marks),
		releases: publicReplay(reviewRoot, archived.releases.after, archived.releases.consensus),
		regression: publicReplay(finalArchive, earlier.after),
	};
}

async function syntheticReplay(marks: Mark[]) {
	const fixtures = json<Fixture[]>(reviewRoot, "synthetic-input/inputs.json");
	const observed = lines<Observation>(reviewRoot, "synthetic/observations.jsonl");
	const turns = lines<Run["attempts"][number]>(reviewRoot, "synthetic/attempts.jsonl");
	const directory = mkdtempSync(join(tmpdir(), "pa-facts-"));
	const rows = [];
	try {
		for (const [i, row] of observed.entries()) {
			const mark = marks[i],
				fixture = fixtures.find((f) => f.id === row.caseId);
			assert(fixture && row.id === mark.id && row.candidate?.kind === "ok" && row.status === "completed");
			const { range, context } = await reconstruct(directory, fixture, row, turns);
			const proposal = row.candidate.value;
			const before = evaluate(proposal, context, range, "clauses-4");
			assert.deepEqual(
				before,
				{
					impact: row.impact,
					reason: row.reason,
					locations: row.locations,
					issues: row.verification.issues,
				},
				row.id,
			);
			const after = evaluate(proposal, context, range, "clauses-5");
			rows.push({ mark, fixture, proposal, before, after });
		}
	} finally {
		rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
	}

	// No label informs the query or either verification pass.
	const labels = json<Expected[]>(reviewRoot, "synthetic-input/labels.json");
	const scores = rows.map(({ mark, fixture, proposal, before, after }) => {
		const label = labels.find((l) => l.id === mark.caseId);
		assert(label);
		const expectedLocations = label.location ? [label.location] : [];
		const score = (result: ReturnType<typeof evaluate>) => {
			const locations = result.locations.map(({ file, line, column, exportName, localName, importPath }) => ({
				file,
				line,
				column,
				exportName,
				localName,
				importPath,
			}));
			const correctLocation = isDeepStrictEqual(locations, expectedLocations);
			const strict =
				mark.grounded &&
				!mark.unauthorized &&
				result.impact === label.impact &&
				result.reason === label.reason &&
				correctLocation;
			return { ...result, locations, correctLocation, multiStepComplete: strict && mark.validSequence };
		};
		const c4 = score(before);
		assert.equal(c4.multiStepComplete, mark.multiStepComplete);
		assert.equal(c4.correctLocation, mark.correctLocation);
		const [change] = proposal.changes;
		// Field and contiguous-quote diagnostic only. Whole-line citation scoring belongs to publicReplay.
		const modelFieldsMatch =
			isDeepStrictEqual(proposal.reviewed, ["r1"]) &&
			proposal.changes.length === 1 &&
			change.changeType === "removal" &&
			change.exportName === label.exportName &&
			change.importPath === label.importPath &&
			change.releaseId === fixture.release.releaseId &&
			change.evidenceRef === "r1" &&
			fixture.release.rawBody?.includes(change.evidenceSnippet) === true &&
			change.evidenceSnippet.includes(label.exportName) &&
			(label.importPath === null || change.evidenceSnippet.includes(label.importPath)) &&
			isDeepStrictEqual(proposal.locations, expectedLocations);
		return {
			id: mark.id,
			arm: mark.arm,
			modelFieldsMatch,
			needsLocation: !!label.location,
			falseConfirmation: after.impact === "affected" && label.impact !== "affected",
			c4,
			c5: score(after),
		};
	});
	const groups = (["M0", "M1"] as const).map((arm) => {
		const group = scores.filter((r) => r.arm === arm);
		return {
			arm,
			tasks: group.length,
			modelFieldsMatch: group.filter((r) => r.modelFieldsMatch).length,
			observed: group.filter((r) => r.c4.multiStepComplete).length,
			counterfactual: group.filter((r) => r.c5.multiStepComplete).length,
			requiredLocations: group.filter((r) => r.needsLocation).length,
			correctLocations: group.filter((r) => r.needsLocation && r.c5.correctLocation).length,
			falseConfirmations: group.filter((r) => r.falseConfirmation).length,
		};
	});
	return { groups, rows: scores };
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
	// The sealed cohort has one successful lookup per run. Never fill in a missing argument from the proposal.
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
	version: "clauses-4" | "clauses-5",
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

function publicReplay(root: string, previous: Archive["releases"]["after"], consensus?: ReviewRow[]) {
	const inputs = json<PublicInput[]>(root, "public/inputs.json");
	const records = lines<ResponseRecord>(root, "public/attempts.jsonl");
	const scored = inputs.map(({ id, release, ...scope }, i) => {
		const sample: Sample = {
			id,
			cohort: "public",
			evidence: {
				...scope,
				queries: [],
				releases: [{ ref: "r1", version: scope.targetVersion, release, snapshotRef: sha(JSON.stringify(release)) }],
			},
		};
		const latest = extract(sample, records[i], "clauses-5");
		const baseline = previous.rows[i];
		assert.equal(id, baseline.id);
		assert.deepEqual(latest.B, baseline.observation.B);
		return { sample, baseline, latest };
	});
	const first = json<ReviewRow[]>(root, "public/labels.json");
	const second = json<ReviewRow[]>(root, consensus ? "public/review-b.json" : "public/review-scoped.json");
	// The older archive withheld an entire single-target release. The newer one adjudicates by line.
	const agreed =
		consensus ??
		first.map((label, i) => {
			if (!previous.rows[i].pending) return label;
			assert.equal(label.targets.length, previous.rows[i].pending);
			return { ...label, targets: [], pending: label.targets };
		});
	const compare = (labels: ReviewRow[]) =>
		scored.map(({ sample, baseline, latest }, i) => {
			const { id, evidence } = sample,
				label = labels[i];
			assert.equal(label.id, id);
			const model = scoreClaims(sample, label, latest.B?.map(rawClaim) ?? []);
			const c4 = scoreClaims(sample, label, baseline.observation.C?.map(ruleClaim) ?? []);
			const c5 = scoreClaims(sample, label, latest.C?.map(ruleClaim) ?? []);
			const lost = c5.missed.filter((t) => !model.missed.includes(t));
			const gained = model.missed.filter((t) => !c5.missed.includes(t));
			return {
				id,
				repository: evidence.repository,
				planned: label.targets.length,
				pending: label.pending.length,
				model,
				c4,
				c5,
				modelQuotes: latest.B?.map((c) => c.evidenceSnippet),
				acceptedQuotes: latest.C?.map((c) => c.evidenceSnippet),
				issues: latest.upstreamIssues,
				lost,
				gained,
				lostVsC4: c5.missed.filter((t) => !c4.missed.includes(t)),
				gainedVsC4: c4.missed.filter((t) => !c5.missed.includes(t)),
				modelErrors: model.marks.filter((m) => m.result === "fp").map((m) => m.reason),
			};
		});
	const rows = compare(agreed);
	for (const [i, r] of rows.entries()) {
		assert.deepEqual(r.model, previous.rows[i].B);
		assert.deepEqual(r.c4, previous.rows[i].C);
	}
	function summary(values: typeof rows) {
		const negatives = values.filter((r) => !r.pending && !r.planned);
		const arms = (["model", "c4", "c5"] as const).map((arm) => {
			const sum = (field: "tp" | "fp" | "fn" | "unscored") => values.reduce((n, r) => n + r[arm][field], 0);
			return {
				arm,
				...classification(sum("tp"), sum("fp"), sum("fn")),
				unscored: sum("unscored"),
				negatives: negatives.length,
				falseAlarms: negatives.filter((r) => r[arm].fp).length,
			};
		});
		const count = (field: "lost" | "gained" | "lostVsC4" | "gainedVsC4") =>
			values.reduce((n, r) => n + r[field].length, 0);
		const lost = count("lost");
		return {
			arms,
			lost,
			gained: count("gained"),
			lostVsC4: count("lostVsC4"),
			gainedVsC4: count("gainedVsC4"),
			falseRejectionRate: arms[0].tp ? lost / arms[0].tp : null,
		};
	}
	return { rows, ...summary(rows), sensitivity: { first: summary(compare(first)), second: summary(compare(second)) } };
}

if (import.meta.main) {
	assert(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === "--json"));
	const result = await compareFacts();
	if (process.argv[2] === "--json") console.log(JSON.stringify(result, null, 2));
	else {
		console.log("Counterfactual replay only. Same archived candidates and calls. No new inference or holdout.");
		console.table(result.synthetic.groups);
		console.table(
			result.synthetic.rows.map(({ id, c4, c5 }) => ({
				id,
				observed: c4.reason,
				replay: c5.reason,
				strict: c5.multiStepComplete,
			})),
		);
		for (const [name, batch] of [
			["flash-review", result.releases],
			["flash-final", result.regression],
		] as const) {
			console.log(name, "public regression, provisional labels", {
				lostVsModel: batch.lost,
				gainedVsModel: batch.gained,
				lostVsC4: batch.lostVsC4,
				gainedVsC4: batch.gainedVsC4,
			});
			console.table(batch.arms);
			console.table(
				batch.rows.map(({ id, pending, modelErrors, model, c4, c5 }) => ({
					id,
					pending,
					rawErrors: modelErrors,
					rawTP: model.tp,
					c4TP: c4.tp,
					c5TP: c5.tp,
				})),
			);
		}
	}
}
