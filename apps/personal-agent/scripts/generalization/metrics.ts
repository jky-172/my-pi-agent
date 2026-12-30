// Compare two frozen hosts on one public model response per repository, before joining any review.
import assert from "node:assert/strict";
import { assessImpact } from "../../src/analysis/impact.ts";
import type { Change } from "../../src/extraction.ts";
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
import { changes } from "../regression/compare.ts";

type Output = ReturnType<typeof predict>;
type Row = ReturnType<typeof score>;
const arms = ["A", "B", "c7", "c8"] as const;
const fields = ["changeType", "evidenceLevel", "exportName", "importPath"] as const;

/** Retain every planned repository, including failed requests. Score disagreement lines separately. */
export function metrics(
	samples: Sample[],
	records: ResponseRecord[],
	first: Review[],
	second: Review[],
	consensus: Review[],
) {
	const n = samples.length;
	assert(n > 0);
	for (const group of [records, first, second, consensus]) assert.equal(group.length, n);
	assert.equal(new Set(samples.map((s) => s.id)).size, n, "Duplicate sample ID");
	assert.equal(
		new Set(samples.map((s) => s.evidence.repository.toLowerCase())).size,
		n,
		"Multiple samples for one repository",
	);
	const outputs = samples.map((s, i) => predict(s, records[i]));
	assert.equal(new Set(outputs.map((p) => p.releaseId)).size, n, "Duplicate release ID");
	function evaluate(labels: Review[]) {
		return outputs.map((p, i) => score(samples[i], p, labels[i]));
	}
	const rows = evaluate(consensus);
	const primary = summarize(rows);
	return {
		primary,
		bootstrap: bootstrap(rows, primary),
		sensitivity: { first: summarize(evaluate(first)), second: summarize(evaluate(second)) },
		rows,
	};
}

function predict(sample: Sample, record: ResponseRecord) {
	const { id, cohort, evidence } = sample;
	assert.equal(cohort, "public");
	assert.equal(evidence.releases.length, 1);
	assert.equal(evidence.queries.length, 0);
	const c7 = extract(sample, record, "clauses-7");
	const c8 = extract(sample, record, "clauses-8");
	assert.deepEqual(c7.A, c8.A);
	assert.deepEqual(c7.B, c8.B);
	const before = c7.C ?? [],
		after = c8.C ?? [];
	// Without a downstream scan, even a verified upstream path cannot establish an affected project.
	function uncertain(items: Change[]) {
		return items.filter((c) => assessImpact([c], { complete: false, imports: [] }).kind === "uncertain").length;
	}
	return {
		id,
		repository: evidence.repository,
		releaseId: evidence.releases[0].release.releaseId,
		status: record.status,
		reason: record.reason,
		unknownReceipt: record.status !== "not_run" && record.usage === null,
		rule: c7.A.map(ruleClaim),
		raw: c7.B?.map(rawClaim) ?? [],
		baseline: before.map(ruleClaim),
		accepted: after.map(ruleClaim),
		uncertainC7: uncertain(before),
		uncertain: uncertain(after),
		issuesC7: c7.upstreamIssues,
		issuesC8: c8.upstreamIssues,
	};
}

function score(sample: Sample, p: Output, review: Review) {
	const { release } = sample.evidence.releases[0];
	assert(review.complete, "Partial review");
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
		c7 = arm(p.baseline),
		c8 = arm(p.accepted);
	const pureNegative = review.complete && !review.targets.length && !review.pending.length;
	return {
		...p,
		review,
		pureNegative,
		A,
		B,
		c7,
		c8,
		effectC7: changes(B, c7, p.raw, p.baseline),
		effectC8: changes(B, c8, p.raw, p.accepted),
		delta: changes(c7, c8, p.baseline, p.accepted),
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
	const [, B, c7, c8] = scores;
	function change(key: "effectC7" | "effectC8" | "delta", base: typeof B) {
		const count = (k: keyof Row["delta"]) => rows.reduce((n, r) => n + r[key][k].length, 0);
		const lost = count("lost"),
			wrongRemoved = count("removed");
		return {
			retained: base.tp - lost,
			lost,
			gained: count("gained"),
			wrongRemoved,
			wrongIntroduced: count("introduced"),
			falseRejectionRate: base.tp ? lost / base.tp : null,
			eliminationRate: base.fp ? wrongRemoved / base.fp : null,
		};
	}
	const deltaF1 = c8.f1 === null || c7.f1 === null ? null : c8.f1 - c7.f1;
	const targets = rows.flatMap((row) => row.review.targets.map((target, index) => ({ row, target, index })));
	const byType = [...new Set(targets.map(({ target }) => target.changeType))].sort().map((changeType) => {
		const group = targets.filter(({ target }) => target.changeType === changeType);
		const hits = (key: (typeof arms)[number]) =>
			group.filter(({ row, index }) => !row[key].missed.includes(index)).length;
		return { changeType, targets: group.length, A: hits("A"), B: hits("B"), c7: hits("c7"), c8: hits("c8") };
	});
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
		targets: targets.length,
		pendingReleases: rows.filter((r) => r.review.pending.length).length,
		pendingLines: rows.reduce((n, r) => n + r.review.pending.length, 0),
		arms: scores,
		c7: change("effectC7", B),
		c8: change("effectC8", B),
		delta: { ...change("delta", c7), deltaF1 },
		deltaF1,
		recoveredRejections: rows.reduce((n, r) => n + r.effectC7.lost.filter((i) => !r.c8.missed.includes(i)).length, 0),
		missingC7: missing(rows, "c7"),
		missing: missing(rows, "c8"),
		gainedTargets: rows.flatMap((r) =>
			r.delta.gained.map((index) => ({ id: r.id, index, target: r.review.targets[index] })),
		),
		lostTargets: rows.flatMap((r) =>
			r.delta.lost.map((index) => ({ id: r.id, index, target: r.review.targets[index] })),
		),
		introducedErrors: rows.flatMap((r) =>
			r.delta.introduced.map((index) => ({ id: r.id, claim: r.accepted[index] })),
		),
		removedErrors: rows.flatMap((r) => r.delta.removed.map((index) => ({ id: r.id, claim: r.baseline[index] }))),
		newFalseAlarmIds: negatives.filter((r) => !r.c7.fp && r.c8.fp).map((r) => r.id),
		clearedFalseAlarmIds: negatives.filter((r) => r.c7.fp && !r.c8.fp).map((r) => r.id),
		byType,
		evidenceC7: evidence(rows, "c7"),
		evidence: evidence(rows, "c8"),
	};
}

// A field error is attributed only to the cited line. Multiple targets can share that line.
function missing(rows: Row[], arm: "c7" | "c8") {
	return rows.flatMap((r) =>
		r[arm].missed.map((index) => {
			const target = r.review.targets[index];
			const reason =
				r.status !== "completed"
					? "no_output"
					: !r.B.missed.includes(index)
						? "rejected"
						: r.B.mismatches.some((m) => m.line === target.line)
							? "wrong_fields"
							: "missed";
			return { id: r.id, index, target, reason };
		}),
	);
}

function evidence(rows: Row[], arm: "c7" | "c8") {
	const accepted = rows.flatMap((r) => (arm === "c7" ? r.baseline : r.accepted));
	return {
		accepted: accepted.length,
		unlocated: rows.reduce(
			(n, r) => n + r[arm].marks.filter((m) => m.reason === "unlocated" || m.reason === "ambiguous").length,
			0,
		),
		uncertain: rows.reduce((n, r) => n + (arm === "c7" ? r.uncertainC7 : r.uncertain), 0),
		insufficient: accepted.filter((p) => p.evidenceLevel === "insufficient").length,
		symbol_only: accepted.filter((p) => p.evidenceLevel === "symbol_only").length,
		path_verified: accepted.filter((p) => p.evidenceLevel === "path_verified").length,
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
		let hit7 = 0,
			hit8 = 0,
			err7 = 0,
			err8 = 0;
		for (let i = 0; i < rows.length; i++) {
			state ^= state << 13;
			state ^= state >>> 17;
			state ^= state << 5;
			const { c7, c8 } = rows[Math.floor(((state >>> 0) / 4294967296) * rows.length)];
			hit7 += 2 * c7.tp;
			err7 += c7.fp + c7.fn;
			hit8 += 2 * c8.tp;
			err8 += c8.fp + c8.fn;
		}
		// A set of clean negatives has no measurable F1. It is neither a perfect score nor zero.
		const a = hit7 / (hit7 + err7),
			b = hit8 / (hit8 + err8);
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
		c7: interval(before, primary.arms[2].f1),
		c8: interval(after, primary.arms[3].f1),
		deltaF1: interval(changes, primary.deltaF1),
	};
}
