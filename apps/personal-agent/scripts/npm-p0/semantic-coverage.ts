// Compare two semantic policies on authenticated historical proposals. Review notes never enter scoring.
import assert from "node:assert/strict";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { arr, compile, int, obj, oneOf, str } from "@earendil-works/pi-schema";
import { safeRead } from "../../src/tools/project.ts";
import type { Sample } from "../evaluation/inputs.ts";
import { changes } from "../regression/compare.ts";
import { base } from "./inputs.ts";
import { hash } from "./projects.ts";
import { frozenHistory, scoreVerified, verifiedMetrics, verifyRecord } from "./semantic-history.ts";

type Source = ReturnType<typeof frozenHistory>;
type Cohort = Source["cohorts"][number];
type Row = ReturnType<typeof compare>;
type Arm = ReturnType<typeof scoreVerified>;
type Audit = ReturnType<typeof inspect>[number];
const baselineDigest = "e98c9b096b1ed7d61987640245764c89c9a79b47de3547e1c432283736eed971";
const categories = ["verifier", "annotation", "insufficient"] as const;
const opinions = compile(
	arr(
		obj({
			id: str({ minLength: 1 }),
			index: int({ minimum: 0 }),
			line: int({ minimum: 1 }),
			category: oneOf(categories),
			reason: str({ pattern: "\\S" }),
		}),
	),
);

/** Require one traceable reassessment per original loss. No denominator is revised. */
export function coverageHistory(source = frozenHistory()) {
	const result = coverageResults(source);
	const dir = join(base, "semantic-coverage");
	const reviews = ["review-first.json", "review-second.json"].map((file) => safeRead(dir, file));
	const audit = joinReviews(
		result.audit,
		reviews.map((text) => JSON.parse(text)),
	);
	const classification = categories.map((category) => {
		const items = audit.filter((r) => r.category === category);
		const recovered = items.filter((r) => r.recovered).length;
		return { category, total: items.length, recovered, remaining: items.length - recovered };
	});
	return { ...result, audit, classification, reviewDigests: reviews.map((text) => hash(text)) };
}

/** Validate external audit data by target identity, including multiple targets in the same release. */
export function joinReviews(audit: Audit[], sources: unknown[]) {
	const remaining = sources.flatMap((data) => {
		assert(opinions.check(data), "invalid_review_file");
		return data;
	});
	const items = audit.map((row) => {
		const matches = remaining.filter((r) => r.id === row.id && r.index === row.index);
		assert.equal(matches.length, 1, `missing_or_duplicate_review ${row.id} ${row.index}`);
		const [review] = matches;
		assert.equal(review.line, row.line, "review_line_changed");
		remaining.splice(remaining.indexOf(review), 1);
		return { ...row, category: review.category, reason: review.reason };
	});
	assert.equal(remaining.length, 0, "unexpected_review");
	return items;
}

/** Reuse the old report, receipts, failures, and both original AI readers without any live transport. */
export function coverageResults({ cohorts, history } = frozenHistory()) {
	const old = safeRead(join(base, "semantic-recheck"), "history.json");
	assert.equal(hash(old), baselineDigest, "historical_report_changed");
	assert.deepEqual(history, JSON.parse(old), "historical_replay_mismatch");
	const evaluated = cohorts.map(evaluate);
	const rows = evaluated.flatMap((c) => c.rows);
	const audit = evaluated.flatMap((c) => c.audit);
	assert.equal(audit.length, history.overall.c10.rawTargetsLost);
	return {
		mode: "offline_paired_regression",
		labels: history.labels,
		newRequests: 0,
		newCostMicroCny: 0,
		manifests: history.manifests,
		baselineDigest,
		batches: evaluated.map((batch, i) => ({
			archive: cohorts[i].archive,
			model: cohorts[i].model,
			promptVersion: cohorts[i].promptVersion,
			...summarize(batch.rows, history.batches[i]),
		})),
		overall: summarize(rows, history.overall),
		sensitivity: {
			first: summarize(
				evaluated.flatMap((c) => c.first),
				history.sensitivity.first,
			),
			second: summarize(
				evaluated.flatMap((c) => c.second),
				history.sensitivity.second,
			),
		},
		audit,
		rows,
	};
}

function evaluate(c: Cohort) {
	// Only frozen public text and the original proposal are passed to the new verifier.
	const outputs = c.samples.map((sample, i) => verifyRecord(sample, c.records[i], "clauses-11"));
	const score = (rows: Cohort["rows"]) => rows.map((row, i) => compare(c.samples[i], row, outputs[i]));
	const rows = score(c.rows);
	return { rows, first: score(c.first), second: score(c.second), audit: rows.flatMap((row, i) => inspect(c, row, i)) };
}

function compare(sample: Sample, baseline: Cohort["rows"][number], verified: ReturnType<typeof verifyRecord>) {
	const { id, repository, releaseId, status, reason, raw, rawScore, review, negative, c10 } = baseline;
	const c11 = scoreVerified(sample, baseline, verified);
	return {
		id,
		repository,
		releaseId,
		status,
		reason,
		raw,
		rawScore,
		review,
		negative,
		c10,
		c11,
		delta: pairDelta(c10, c11),
	};
}

/** Pair errors and unscored claims by identity, independent of the policy names. */
export function pairDelta(before: Arm, after: Arm) {
	const delta = changes(before.score, after.score, before.accepted, after.accepted);
	const wrongRetained = after.score.marks
		.filter((m) => m.result === "fp" && !delta.introduced.includes(m.index))
		.map((m) => m.index);
	// A replacement error or unscored claim must remain visible even when the total is unchanged.
	const unmatched = before.score.marks.filter((m) => m.result === "unscored");
	const newUnscored: number[] = [];
	for (const m of after.score.marks) {
		if (m.result !== "unscored") continue;
		const index = unmatched.findIndex((old) =>
			isDeepStrictEqual(before.accepted[old.index], after.accepted[m.index]),
		);
		if (index < 0) newUnscored.push(m.index);
		else unmatched.splice(index, 1);
	}
	return { ...delta, wrongRetained, newUnscored, removedUnscored: unmatched.map((m) => m.index) };
}

function inspect(cohort: Cohort, row: Row, i: number) {
	const { id, c10, c11, review, rawScore } = row;
	const { packageName, installedVersion, targetVersion, releases } = cohort.samples[i].evidence;
	const { release } = releases[0];
	// Archived C8 and C10 must agree on the exact set, not just the total loss.
	assert.deepEqual(c10.vsRaw.lost, cohort.rows[i].c8.vsRaw.lost);
	return c10.vsRaw.lost.map((index) => {
		const target = review.targets[index];
		const { line } = target;
		const mark = rawScore.marks.find((m) => m.target === index && m.result === "tp");
		assert(mark);
		const proposal = cohort.records[i].candidate?.changes[mark.index];
		assert(proposal && release.rawBody);
		assert.equal(release.rawBody.split(/\r\n?|\n/)[line - 1], proposal.evidenceSnippet);
		assert(cohort.first[i].review.targets.some((t) => isDeepStrictEqual(t, target)));
		assert(cohort.second[i].review.targets.some((t) => isDeepStrictEqual(t, target)));
		const before = c10.decisions[mark.index],
			after = c11.decisions[mark.index];
		assert.equal(before.kind, "rejected");
		return {
			id,
			index,
			line,
			packageName,
			installedVersion,
			targetVersion,
			release,
			proposalIndex: mark.index,
			proposal,
			first: cohort.reviewA[i],
			second: cohort.reviewB[i],
			target,
			before,
			after,
			recovered: row.delta.gained.includes(index),
		};
	});
}

function summarize(rows: Row[], baseline: Source["history"]["overall"]) {
	const { before, after, delta, ...stats } = summarizePair(
		rows,
		baseline,
		(r) => r.c10,
		(r) => r.c11,
	);
	return { ...stats, c10: before, c11: after, delta };
}

type Denominator = Pick<
	Source["history"]["overall"],
	"inputs" | "completed" | "failures" | "targets" | "negatives" | "pendingLines" | "raw"
>;

/** Keep the original scoring denominators and verify every aggregate against the paired rows. */
export function summarizePair<R extends Pick<Row, "id" | "negative" | "delta">>(
	rows: R[],
	baseline: Denominator,
	prior: (row: R) => Arm,
	revised: (row: R) => Arm,
) {
	const { inputs, completed, failures, targets, negatives, pendingLines, raw } = baseline;
	assert.equal(rows.length, inputs);
	function metrics(arms: Arm[]) {
		const result = verifiedMetrics(rows, arms);
		assert.equal(result.tp + result.fn, targets);
		assert.equal(result.tp, raw.tp - result.rawTargetsLost + result.rawTargetsGained);
		assert.equal(result.accepted, result.tp + result.fp + result.unscored);
		return { ...result, falseRejectionRate: raw.tp ? result.rawTargetsLost / raw.tp : null };
	}
	const before = metrics(rows.map(prior));
	const after = metrics(rows.map(revised));
	const count = (k: keyof Row["delta"]) => rows.reduce((n, r) => n + r.delta[k].length, 0);
	const delta = {
		lost: count("lost"),
		gained: count("gained"),
		wrongRetained: count("wrongRetained"),
		wrongRemoved: count("removed"),
		wrongIntroduced: count("introduced"),
		newUnscored: count("newUnscored"),
		removedUnscored: count("removedUnscored"),
		newFalseAlarmIds: rows.filter((r) => r.negative && !prior(r).score.fp && revised(r).score.fp).map((r) => r.id),
		clearedFalseAlarmIds: rows
			.filter((r) => r.negative && prior(r).score.fp && !revised(r).score.fp)
			.map((r) => r.id),
	};
	assert.equal(after.tp, before.tp + delta.gained - delta.lost);
	assert.equal(before.fp, delta.wrongRetained + delta.wrongRemoved);
	assert.equal(after.fp, delta.wrongRetained + delta.wrongIntroduced);
	assert.equal(after.unscored, before.unscored + delta.newUnscored - delta.removedUnscored);
	return { inputs, completed, failures, targets, negatives, pendingLines, raw, before, after, delta };
}

if (import.meta.main) {
	const { overall, audit, rows, sensitivity } = coverageResults();
	console.log(
		JSON.stringify(
			{
				overall,
				readers: [sensitivity.first.delta, sensitivity.second.delta],
				remaining: audit.filter((r) => !r.recovered).map((r) => [r.id, r.line, r.after.reason]),
				newErrors: rows.flatMap((r) =>
					r.delta.introduced.map((index) => ({ id: r.id, proposal: r.c11.accepted[index] })),
				),
				newUnscored: rows.flatMap((r) =>
					r.delta.newUnscored.map((index) => ({ id: r.id, proposal: r.c11.accepted[index] })),
				),
			},
			null,
			2,
		),
	);
}
