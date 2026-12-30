// Replay the two archived public upstream cohorts. No selection, model dispatch or downstream data.
import assert from "node:assert/strict";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type ClaimDecision, type VerificationVersion, verifyCandidate } from "../../src/agent/verification.ts";
import { safeRead } from "../../src/tools/project.ts";
import {
	classification,
	type Prediction,
	type Review,
	rawClaim,
	ruleClaim,
	scoreClaims,
} from "../evaluation/claims.ts";
import type { ResponseRecord } from "../evaluation/extract-request.ts";
import type { Sample } from "../evaluation/inputs.ts";
import { reviews as secondReviews } from "../generalization/blind.ts";
import { replayHoldout as secondLedger } from "../generalization/dispatch.ts";
import { parent, root } from "../generalization/host-lock.ts";
import { replayHoldout as firstLedger } from "../holdout/dispatch.ts";
import { reviews as firstReviews } from "../holdout/reviews.ts";
import { hash } from "../holdout/screen.ts";
import type { Item } from "../holdout/select.ts";
import { changes } from "../regression/compare.ts";

type Digests = Record<string, string>;
type Archived = {
	id: string;
	status: ResponseRecord["status"];
	review: Review;
	raw: Prediction[];
	accepted: Prediction[];
	c8: ReturnType<typeof scoreClaims>;
};
type Output = ReturnType<typeof predict>;
type Row = ReturnType<typeof score>;

const manifests = {
	"flash-200": "4a345f591a056b27f53006f87cbab78f125c6de9cb557d003c460e66aeecb98e",
	"flash-regression": "164ef92c4eabe8c7f74575e916953fa07fc5ed4962424ac49389ec36210f32ce",
	"flash-c8-200": "fe10ec9f2e86de2f585665cc6f7caa7067947e53f707e331cd8efca03171ed83",
};

/** Compare fixed GLM proposals against the original upstream AI consensus, never counting fallback as a model hit. */
export function semanticHistory() {
	return frozenHistory().history;
}

/** Expose the exact authenticated inputs used to reproduce the old C8–C10 report. */
export function frozenHistory() {
	const cohorts = [replay("flash-200"), replay("flash-c8-200")];
	const pooled = cohorts.flatMap((c) => c.rows);
	assert.equal(new Set(pooled.map((r) => r.repository.toLowerCase())).size, pooled.length);
	assert.equal(new Set(pooled.map((r) => r.releaseId)).size, pooled.length);
	const history = {
		mode: "offline_fixed_upstream_proposals",
		labels: "original_two_AI_reviews_consensus_not_human_gold",
		manifests,
		newRequests: 0,
		newCostMicroCny: 0,
		batches: cohorts.map(({ archive, model, promptVersion, rows }) => ({
			archive,
			model,
			promptVersion,
			...summarize(rows),
		})),
		overall: summarize(pooled),
		sensitivity: {
			first: summarize(cohorts.flatMap((c) => c.first)),
			second: summarize(cohorts.flatMap((c) => c.second)),
		},
		differences: pooled.filter(
			(r) =>
				r.c8To9.acceptedChanged ||
				r.c8To9.independentChanged ||
				r.c9To10.acceptedChanged ||
				r.c9To10.independentChanged,
		),
	};
	return { history, cohorts };
}

function checked(dir: string, name: string, digest: string) {
	const text = safeRead(dir, name);
	assert.equal(hash(text), digest, join(dir, name));
	return text;
}

// The old host locks bind legacy source code. Authenticate the frozen data separately, then reproduce each C8 row.
function replay(archive: "flash-200" | "flash-c8-200") {
	const first = archive === "flash-200";
	const dir = first ? parent : root;
	const sums: Digests = JSON.parse(checked(dir, "checksums.json", manifests[archive]));
	const plan: { model: string; rows: { promptVersion: string }[] } = JSON.parse(
		checked(dir, "plan.json", sums["plan.json"]),
	);
	const promptVersion = plan.rows[0].promptVersion;
	assert(plan.rows.every((r) => r.promptVersion === promptVersion));
	checked(dir, "wire.jsonl", sums["wire.jsonl"]);
	const freeze = checked(dir, "freeze.json", sums["freeze.json"]);
	let input: string, reviewHashes: string[];
	if (first) {
		const lock: { anchors: Digests; hashes: Digests } = JSON.parse(freeze);
		input = lock.anchors["inputs.json"];
		reviewHashes = [lock.hashes["review-a.txt"], lock.hashes["review-b.txt"]];
	} else {
		const lock: { sampleLock: string; reviews: string[] } = JSON.parse(freeze);
		const sampleLock: { hashes: Digests } = JSON.parse(checked(dir, "sample-lock.json", lock.sampleLock));
		input = sampleLock.hashes["inputs.json"];
		reviewHashes = lock.reviews;
	}
	const items: Item[] = JSON.parse(checked(dir, "inputs.json", input));
	const samples = items.map(
		({ id, packageName, repository, installedVersion, targetVersion, release, provenance }): Sample => {
			assert.equal(hash(release.rawBody), provenance.bodyHash);
			return {
				id,
				cohort: "public",
				evidence: {
					packageName,
					repository,
					installedVersion,
					targetVersion,
					queries: [],
					releases: [{ ref: "r1", version: targetVersion, release, snapshotRef: hash(JSON.stringify(release)) }],
				},
			};
		},
	);
	const { records } = (first ? firstLedger : secondLedger)(dir, samples, sums["freeze.json"]);
	assert.equal(records.length, samples.length);
	const scorers = samples.map((s, i) => historyScorer(s, records[i]));
	// The first batch originally ran C7. Only its sealed regression contains the C8 comparison.
	const baseline = first ? join(parent, "../flash-regression") : dir;
	const baselineSums: Digests = first
		? JSON.parse(checked(baseline, "checksums.json", manifests["flash-regression"]))
		: sums;
	const saved: { rows: Archived[] } = JSON.parse(checked(baseline, "results.json", baselineSums["results.json"]));
	assert.equal(saved.rows.length, samples.length);
	const reviewA = checked(dir, "review-a.txt", reviewHashes[0]).trim().split(/\r?\n/);
	const reviewB = checked(dir, "review-b.txt", reviewHashes[1]).trim().split(/\r?\n/);
	const labels = (first ? firstReviews : secondReviews)(items);
	const evaluate = (reviews: Review[]) => scorers.map((evaluate, i) => evaluate(reviews[i]));
	const rows = evaluate(labels.consensus);
	for (const [i, r] of rows.entries()) {
		const old = saved.rows[i];
		assert.equal(r.id, old.id);
		assert.equal(r.status, old.status);
		assert.deepEqual(r.review, old.review);
		assert.deepEqual(r.raw, old.raw);
		assert.deepEqual(r.c8.accepted, old.accepted);
		assert.deepEqual(r.c8.score.marks, old.c8.marks);
		assert.deepEqual(r.c8.score.missed, old.c8.missed);
	}
	return {
		archive,
		samples,
		records,
		reviewA,
		reviewB,
		model: plan.model,
		promptVersion,
		rows,
		first: evaluate(labels.first),
		second: evaluate(labels.second),
	};
}

/** Materialize all three verifier outputs before joining a review, then reuse them across the two readers. */
export function historyScorer(sample: Sample, record: ResponseRecord) {
	const output = predict(sample, record);
	return (review: Review) => score(sample, output, review);
}

/** Recheck frozen proposals without exposing any reviews to the verifier. */
export function verifyRecord(sample: Sample, record: ResponseRecord, version: VerificationVersion) {
	assert.equal(record.id, sample.id);
	const { candidate } = record;
	const decisions: ClaimDecision[] = [];
	const verified = candidate ? verifyCandidate(candidate, sample.evidence, version, decisions) : null;
	const accepted = verified?.changes.map(ruleClaim) ?? [];
	const independentSymbols = verified?.independentSymbols.map(ruleClaim) ?? [];
	assert.equal(decisions.length, candidate?.changes.length ?? 0);
	assert.equal(decisions.filter((d) => d.kind === "accepted").length, accepted.length);
	assert(!accepted.length || !independentSymbols.length);
	assert(independentSymbols.every((p) => p.evidenceLevel === "symbol_only" && p.importPath === null));
	return { decisions, accepted, independentSymbols };
}

function predict(sample: Sample, record: ResponseRecord) {
	const { id, evidence } = sample;
	const { status, reason, candidate } = record;
	assert.equal(status === "completed", candidate !== null);
	const raw = candidate?.changes.map(rawClaim) ?? [];
	return {
		id,
		repository: evidence.repository,
		releaseId: evidence.releases[0].release.releaseId,
		status,
		reason,
		raw,
		c8: verifyRecord(sample, record, "clauses-8"),
		c9: verifyRecord(sample, record, "clauses-9"),
		c10: verifyRecord(sample, record, "clauses-10"),
	};
}

/** Count each raw target lost by the verifier even when a different change is accepted. */
export function scoreVerified(
	sample: Sample,
	baseline: { review: Review; rawScore: ReturnType<typeof scoreClaims>; raw: Prediction[] },
	result: ReturnType<typeof verifyRecord>,
) {
	const score = scoreClaims(sample, baseline.review, result.accepted);
	return { ...result, score, vsRaw: changes(baseline.rawScore, score, baseline.raw, result.accepted) };
}

function score(sample: Sample, output: Output, review: Review) {
	const rawScore = scoreClaims(sample, review, output.raw);
	const baseline = { rawScore, raw: output.raw, review };
	const c8 = scoreVerified(sample, baseline, output.c8),
		c9 = scoreVerified(sample, baseline, output.c9),
		c10 = scoreVerified(sample, baseline, output.c10);
	function compare(before: typeof c8, after: typeof c8) {
		return {
			...changes(before.score, after.score, before.accepted, after.accepted),
			acceptedChanged:
				!isDeepStrictEqual(before.accepted, after.accepted) ||
				before.decisions.some((d, i) => d.kind !== after.decisions[i].kind),
			independentChanged: !isDeepStrictEqual(before.independentSymbols, after.independentSymbols),
		};
	}
	const negative = review.complete && !review.targets.length && !review.pending.length;
	return { ...output, review, negative, rawScore, c8, c9, c10, c8To9: compare(c8, c9), c9To10: compare(c9, c10) };
}

function metrics(rows: { negative: boolean }[], scores: ReturnType<typeof scoreClaims>[]) {
	const sum = (k: "tp" | "fp" | "fn" | "unscored") => scores.reduce((n, r) => n + r[k], 0);
	return {
		...classification(sum("tp"), sum("fp"), sum("fn")),
		unscored: sum("unscored"),
		falseAlarms: scores.filter((s, i) => rows[i].negative && s.fp > 0).length,
	};
}

/** Aggregate one fixed verifier arm against a specified set of reviews. */
export function verifiedMetrics(rows: { negative: boolean }[], results: ReturnType<typeof scoreVerified>[]) {
	assert.equal(rows.length, results.length);
	const accepted = results.flatMap((r) => r.accepted);
	return {
		...metrics(
			rows,
			results.map((r) => r.score),
		),
		accepted: accepted.length,
		insufficient: accepted.filter((p) => p.evidenceLevel === "insufficient").length,
		symbol_only: accepted.filter((p) => p.evidenceLevel === "symbol_only").length,
		path_verified: accepted.filter((p) => p.evidenceLevel === "path_verified").length,
		independentSymbols: results.reduce((n, r) => n + r.independentSymbols.length, 0),
		rawTargetsLost: results.reduce((n, r) => n + r.vsRaw.lost.length, 0),
		rawTargetsGained: results.reduce((n, r) => n + r.vsRaw.gained.length, 0),
	};
}

function summarize(rows: Row[]) {
	function comparison(key: "c8To9" | "c9To10") {
		const count = (field: keyof ReturnType<typeof changes>) => rows.reduce((n, r) => n + r[key][field].length, 0);
		return {
			lost: count("lost"),
			gained: count("gained"),
			wrongRemoved: count("removed"),
			wrongIntroduced: count("introduced"),
			acceptedChanged: rows.filter((r) => r[key].acceptedChanged).map((r) => r.id),
			independentChanged: rows.filter((r) => r[key].independentChanged).map((r) => r.id),
		};
	}
	return {
		inputs: rows.length,
		completed: rows.filter((r) => r.status === "completed").length,
		failures: rows.filter((r) => r.status !== "completed").map(({ id, status, reason }) => ({ id, status, reason })),
		targets: rows.reduce((n, r) => n + r.review.targets.length, 0),
		negatives: rows.filter((r) => r.negative).length,
		pendingLines: rows.reduce((n, r) => n + r.review.pending.length, 0),
		raw: {
			proposals: rows.reduce((n, r) => n + r.raw.length, 0),
			...metrics(
				rows,
				rows.map((r) => r.rawScore),
			),
		},
		c8: verifiedMetrics(
			rows,
			rows.map((r) => r.c8),
		),
		c9: verifiedMetrics(
			rows,
			rows.map((r) => r.c9),
		),
		c10: verifiedMetrics(
			rows,
			rows.map((r) => r.c10),
		),
		c8To9: comparison("c8To9"),
		c9To10: comparison("c9To10"),
	};
}

if (import.meta.main) console.log(JSON.stringify(semanticHistory(), null, 2));
