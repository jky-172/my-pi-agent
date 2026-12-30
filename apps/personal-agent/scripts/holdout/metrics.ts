// Score the frozen public release cohort. Only the scorer sees reviews, after all four predictions are fixed.
import assert from "node:assert/strict";
import {
	classification,
	type Prediction,
	type Review,
	rawClaim,
	ruleClaim,
	scoreClaims,
} from "../evaluation/claims.ts";
import type { ResponseRecord } from "../evaluation/extract-request.ts";
import { extract } from "../evaluation/extraction.ts";
import type { Sample } from "../evaluation/inputs.ts";

type Output = ReturnType<typeof predict>;
type Row = ReturnType<typeof score>;
type Scores = ReturnType<typeof scoreClaims>;
const arms = ["A", "B", "c6", "c7"] as const;
const fields = ["changeType", "evidenceLevel", "exportName", "importPath"] as const;

/** Pair both verifiers on the original requests and include every planned repository in the denominator. */
export function metrics(
	samples: Sample[],
	records: ResponseRecord[],
	first: Review[],
	second: Review[],
	consensus: Review[],
) {
	const n = samples.length;
	assert(n > 0);
	assert.equal(new Set(samples.map((s) => s.id)).size, n, "Duplicate release ID");
	assert.equal(
		new Set(samples.map((s) => s.evidence.repository.toLowerCase())).size,
		n,
		"Multiple samples for one repository",
	);
	for (const group of [records, first, second, consensus]) assert.equal(group.length, n);
	const outputs = samples.map((s, i) => predict(s, records[i]));
	function evaluate(labels: Review[]) {
		return outputs.map((p, i) => score(samples[i], p, labels[i]));
	}
	const rows = evaluate(consensus);
	const primary = summarize(rows);
	const criteria = {
		fullCohort: n === 200,
		allCompleted: primary.completed === n,
		positiveAndNegative: primary.positives > 0 && primary.negatives > 0,
		rawTarget: primary.arms[1].tp > 0,
		noCorrectProposalsLost: primary.c7.lost === 0,
		noIntroducedErrors: primary.c7.wrongIntroduced === 0,
		noNegativeFalseAlarms: primary.arms[3].falseAlarms === 0,
	};
	return {
		primary,
		bootstrap: bootstrap(rows, primary),
		sensitivity: { first: summarize(evaluate(first)), second: summarize(evaluate(second)) },
		criteria,
		passed: Object.values(criteria).every(Boolean),
		rows,
	};
}

function predict(sample: Sample, record: ResponseRecord) {
	const { id, cohort, evidence } = sample;
	assert.equal(cohort, "public");
	assert.equal(evidence.releases.length, 1);
	assert.equal(evidence.queries.length, 0);
	const c6 = extract(sample, record, "clauses-6");
	const c7 = extract(sample, record, "clauses-7");
	assert.deepEqual(c6.A, c7.A);
	assert.deepEqual(c6.B, c7.B);
	return {
		id,
		repository: evidence.repository,
		status: record.status,
		reason: record.reason,
		unknownReceipt: record.status !== "not_run" && record.usage === null,
		rule: c6.A.map(ruleClaim),
		raw: c6.B?.map(rawClaim) ?? [],
		baseline: c6.C?.map(ruleClaim) ?? [],
		accepted: c7.C?.map(ruleClaim) ?? [],
		issuesC6: c6.upstreamIssues,
		issuesC7: c7.upstreamIssues,
	};
}

function score(sample: Sample, p: Output, review: Review) {
	const { release } = sample.evidence.releases[0];
	for (const t of [...review.targets, ...review.pending, ...review.excluded])
		assert.equal(t.releaseId, release.releaseId, "Review does not match this release");
	const lines = (release.rawBody ?? "").split(/\r\n?|\n/);
	function arm(predictions: Prediction[]) {
		const result = scoreClaims(sample, review, predictions);
		// One incorrect proposal can differ on several fields. Avoid guessing a target when the line lists several exports.
		const mismatches = result.marks
			.filter((m) => m.reason === "wrong_fields")
			.map(({ index }) => {
				const claim = predictions[index];
				const line = claim.source?.line ?? lines.indexOf(claim.quote) + 1;
				const targets = review.targets.filter((t) => t.line === line);
				return {
					index,
					line,
					differences: targets.length === 1 ? fields.filter((k) => targets[0][k] !== claim[k]) : null,
				};
			});
		return { ...result, mismatches };
	}
	const A = arm(p.rule),
		B = arm(p.raw),
		c6 = arm(p.baseline),
		c7 = arm(p.accepted);
	const pureNegative = review.complete && !review.targets.length && !review.pending.length;
	return {
		...p,
		review,
		pureNegative,
		A,
		B,
		c6,
		c7,
		effectC6: changes(B, c6, p.raw, p.baseline),
		effectC7: changes(B, c7, p.raw, p.accepted),
		delta: changes(c6, c7, p.baseline, p.accepted),
	};
}

// Track errors by the same whole-line identity as scoreClaims. Line submissions cannot cite repeated text.
// Compare only FP to FP, so an accepted duplicate or field correction cannot consume a true positive.
function changes(before: Scores, after: Scores, old: Prediction[], current: Prediction[]) {
	const remaining = after.marks.filter((m) => m.result === "fp");
	const removed: number[] = [];
	const quote = (claim: Prediction) => claim.quote.trim().replace(/^(?:[-+*]|\d+\.)\s+/, "");
	for (const mark of before.marks) {
		if (mark.result !== "fp") continue;
		const x = old[mark.index];
		const at = remaining.findIndex(({ index }) => {
			const y = current[index];
			return x.releaseId === y.releaseId && fields.every((k) => x[k] === y[k]) && quote(x) === quote(y);
		});
		if (at === -1) removed.push(mark.index);
		else remaining.splice(at, 1);
	}
	return {
		lost: after.missed.filter((i) => !before.missed.includes(i)),
		gained: before.missed.filter((i) => !after.missed.includes(i)),
		removed,
		introduced: remaining.map((m) => m.index),
	};
}

function summarize(rows: Row[]) {
	const completed = rows.filter((r) => r.status === "completed").length;
	const failed = rows.filter((r) => r.status === "failed").length;
	const notRun = rows.length - completed - failed;
	const positives = rows.filter((r) => r.review.targets.length).length;
	const negatives = rows.filter((r) => r.pureNegative);
	const scores = arms.map((arm) => {
		const isValid = (r: Row) => arm === "A" || r.status === "completed";
		const sum = (key: "tp" | "fp" | "fn" | "unscored") => rows.reduce((n, r) => n + r[arm][key], 0);
		const reasons: Record<string, number> = {};
		for (const row of rows) for (const { reason } of row[arm].marks) reasons[reason] = (reasons[reason] ?? 0) + 1;
		const mismatches = rows.flatMap((r) => r[arm].mismatches);
		const validNegatives = negatives.filter(isValid).length;
		const falseAlarms = negatives.filter((r) => r[arm].fp > 0).length;
		return {
			arm,
			inputs: rows.length,
			valid: rows.filter(isValid).length,
			failed: arm === "A" ? 0 : failed,
			notRun: arm === "A" ? 0 : notRun,
			...classification(sum("tp"), sum("fp"), sum("fn")),
			unscored: sum("unscored"),
			negatives: negatives.length,
			validNegatives,
			falseAlarms,
			falseAlarmRate: validNegatives ? falseAlarms / validNegatives : null,
			reasons,
			wrongFields: mismatches.length,
			fieldErrors: Object.fromEntries(
				fields.map((k) => [k, mismatches.filter((m) => m.differences?.includes(k)).length]),
			),
			ambiguousFieldErrors: mismatches.filter((m) => m.differences === null).length,
		};
	});
	const [, B, c6, c7] = scores;
	function change(key: "effectC6" | "effectC7" | "delta", base: typeof B) {
		const count = (k: keyof Row["delta"]) => rows.reduce((n, r) => n + r[key][k].length, 0);
		const lost = count("lost"),
			wrongRemoved = count("removed");
		return {
			lost,
			gained: count("gained"),
			wrongRemoved,
			wrongIntroduced: count("introduced"),
			falseRejectionRate: base.tp ? lost / base.tp : null,
			eliminationRate: base.fp ? wrongRemoved / base.fp : null,
		};
	}
	const delta = change("delta", c6);
	return {
		inputs: rows.length,
		dispatched: completed + failed,
		completed,
		failed,
		notRun,
		unknownReceipts: rows.filter((r) => r.unknownReceipt).length,
		positives,
		negatives: negatives.length,
		unknown: rows.length - positives - negatives.length,
		targets: rows.reduce((n, r) => n + r.review.targets.length, 0),
		pendingReleases: rows.filter((r) => r.review.pending.length).length,
		pendingLines: rows.reduce((n, r) => n + r.review.pending.length, 0),
		arms: scores,
		c6: change("effectC6", B),
		c7: change("effectC7", B),
		gainedVsC6: delta.gained,
		lostVsC6: delta.lost,
		wrongRemovedVsC6: delta.wrongRemoved,
		wrongIntroducedVsC6: delta.wrongIntroduced,
		deltaF1: c7.f1 === null || c6.f1 === null ? null : c7.f1 - c6.f1,
	};
}

// One row per repository. Draw the same indices for both arms, then recompute pooled F1 in each draw.
function bootstrap(rows: Row[], primary: ReturnType<typeof summarize>) {
	const seed = 20261216,
		iterations = 5000;
	let state = seed;
	const before: number[] = [],
		after: number[] = [],
		changes: number[] = [];
	for (let draw = 0; draw < iterations; draw++) {
		let hit6 = 0,
			hit7 = 0,
			err6 = 0,
			err7 = 0;
		for (let i = 0; i < rows.length; i++) {
			state ^= state << 13;
			state ^= state >>> 17;
			state ^= state << 5;
			const { c6, c7 } = rows[Math.floor(((state >>> 0) / 4294967296) * rows.length)];
			hit6 += 2 * c6.tp;
			err6 += c6.fp + c6.fn;
			hit7 += 2 * c7.tp;
			err7 += c7.fp + c7.fn;
		}
		// A set of clean negatives has no measurable F1. It is neither a perfect score nor zero.
		const a = hit6 / (hit6 + err6),
			b = hit7 / (hit7 + err7);
		if (Number.isFinite(a)) before.push(a);
		if (Number.isFinite(b)) after.push(b);
		if (Number.isFinite(b - a)) changes.push(b - a);
	}
	function interval(values: number[], estimate: number | null) {
		values.sort((a, b) => a - b);
		function percentile(p: number) {
			if (!values.length) return null;
			const at = (values.length - 1) * p,
				low = Math.floor(at);
			return values[low] + (at - low) * (values[Math.ceil(at)] - values[low]);
		}
		return { estimate, lower: percentile(0.025), upper: percentile(0.975), valid: values.length };
	}
	return {
		seed,
		iterations,
		unit: "repository",
		generator: "xorshift32",
		method: "paired percentile (linear interpolation)",
		level: 0.95,
		c6: interval(before, primary.arms[2].f1),
		c7: interval(after, primary.arms[3].f1),
		deltaF1: interval(changes, primary.deltaF1),
	};
}
