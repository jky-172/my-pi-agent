// Compare C7 and C8 on the former holdout. Reuse sealed model outputs without dispatching any requests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assessImpact } from "../../src/analysis/impact.ts";
import {
	classification,
	type Prediction,
	type Review,
	rawClaim,
	ruleClaim,
	scoreClaims,
} from "../evaluation/claims.ts";
import { extract } from "../evaluation/extraction.ts";
import { digestFile } from "../evaluation/final-freeze.ts";
import { replayHoldout } from "../holdout/dispatch.ts";
import { verifyFreeze } from "../holdout/freeze.ts";
import { replay } from "../holdout/replay.ts";
import { reviews } from "../holdout/reviews.ts";
import { root } from "../holdout/screen.ts";
import { loadInputs } from "../holdout/select.ts";

type Scores = ReturnType<typeof scoreClaims>;
type Row = ReturnType<typeof score>[number];

/** Require identical inputs, candidates and historical scores before evaluating the replacement verifier. */
export function compareRegression() {
	const manifest = digestFile(join(root, "checksums.json"));
	assert.equal(manifest, "4a345f591a056b27f53006f87cbab78f125c6de9cb557d003c460e66aeecb98e");
	const { digest, samples } = verifyFreeze();
	const { records, budget } = replayHoldout(root, samples, digest);
	// Materialize C8 first. Its only inputs are the public release and original candidate.
	const outputs = samples.map((sample, i) => extract(sample, records[i], "clauses-8"));
	const original = replay();
	assert.equal(original.freeze, digest);
	assert.deepEqual(original.budget, budget);
	const proposals = outputs.map((output, i) => {
		const archived = original.rows[i];
		const sample = samples[i];
		assert.equal(sample.id, archived.id);
		assert.equal(records[i].status, archived.status);
		const raw = output.B?.map(rawClaim) ?? [];
		const rule = output.A.map(ruleClaim);
		assert.deepEqual(raw, archived.raw);
		assert.deepEqual(rule, archived.rule);
		const changes = output.C ?? [];
		// A release alone is never a downstream observation, including when an identifier is known.
		const accepted = changes.map(ruleClaim);
		const uncertain = changes.filter(
			(c) => assessImpact([c], { complete: false, imports: [] }).kind === "uncertain",
		).length;
		return { sample, archived, raw, rule, accepted, uncertain, issuesC8: output.upstreamIssues };
	});
	const { first, second, consensus } = reviews(loadInputs().items);
	const rows = score(proposals, consensus);
	const primary = summarize(rows);
	for (const [i, row] of rows.entries()) {
		const old = original.rows[i];
		assert.deepEqual(row.review, old.review);
		assert.deepEqual(row.effectC7, old.effectC7);
		assert.deepEqual(row.c7.marks, old.c7.marks);
	}
	const sensitivity = { first: summarize(score(proposals, first)), second: summarize(score(proposals, second)) };
	const criteria = {
		fullRegression: rows.length === 200 && primary.completed === original.primary.completed,
		fewerFalseRejections: primary.c8.lost < primary.c7.lost,
		noLostTargets: primary.delta.lost === 0,
		noNewFalsePositives: primary.delta.wrongIntroduced === 0,
		noNewNegativeAlarms: primary.newFalseAlarmIds.length === 0,
		noNewReviewerFalsePositives: Object.values(sensitivity).every((s) => s.delta.wrongIntroduced === 0),
		noLostReviewerTargets: Object.values(sensitivity).every((s) => s.delta.lost === 0),
		noNewReviewerNegativeAlarms: Object.values(sensitivity).every((s) => s.newFalseAlarmIds.length === 0),
		allCitationsLocated: primary.evidence.unlocated === 0,
		noPathPromotion: primary.evidence.path_verified === 0,
		weakEvidenceOnly: primary.evidence.uncertain === primary.evidence.accepted,
	};
	return {
		mode: "offline_regression",
		source: { archive: "flash-200", manifest, freeze: digest, labels: original.labels },
		model: original.model,
		downstream: original.downstream,
		newRequests: 0,
		newCostMicroCny: 0,
		expansion: false,
		formalHoldout: "not_run",
		primary,
		sensitivity,
		criteria,
		passed: Object.values(criteria).every(Boolean),
		rows,
	};
}

type Pair = {
	sample: ReturnType<typeof verifyFreeze>["samples"][number];
	archived: ReturnType<typeof replay>["rows"][number];
	raw: Prediction[];
	rule: Prediction[];
	accepted: Prediction[];
	uncertain: number;
	issuesC8: string[] | null;
};

function score(pairs: Pair[], labels: Review[]) {
	assert.equal(labels.length, pairs.length);
	return pairs.map(({ sample, archived, raw, rule, accepted, uncertain, issuesC8 }, i) => {
		const { id, repository, status, reason, accepted: baseline, issuesC7 } = archived;
		const review = labels[i];
		const A = scoreClaims(sample, review, rule);
		const B = scoreClaims(sample, review, raw);
		const c7 = scoreClaims(sample, review, baseline);
		const c8 = scoreClaims(sample, review, accepted);
		const lines = (sample.evidence.releases[0].release.rawBody ?? "").split(/\r\n?|\n/);
		const pureNegative = review.complete && !review.targets.length && !review.pending.length;
		return {
			id,
			repository,
			status,
			reason,
			review,
			pureNegative,
			wrongLines: B.marks
				.filter((m) => m.reason === "wrong_fields")
				.map((m) => lines.indexOf(raw[m.index].quote) + 1),
			raw,
			baseline,
			accepted,
			uncertain,
			issuesC7,
			issuesC8,
			A,
			B,
			c7,
			c8,
			effectC7: changes(B, c7, raw, baseline),
			effectC8: changes(B, c8, raw, accepted),
			delta: changes(c7, c8, baseline, accepted),
		};
	});
}

// Count false positives as a multiset within each release. A replacement error is new even if the total is flat.
// Raw line references were checked for uniqueness during replay. Both host versions also carry exact positions.
export function changes(before: Scores, after: Scores, old: Prediction[], current: Prediction[]) {
	const remaining = after.marks.filter((m) => m.result === "fp");
	const removed: number[] = [];
	const quote = (p: Prediction) => p.quote.trim().replace(/^(?:[-+*]|\d+\.)\s+/, "");
	for (const mark of before.marks) {
		if (mark.result !== "fp") continue;
		const a = old[mark.index];
		const index = remaining.findIndex((m) => {
			const b = current[m.index];
			return (
				a.releaseId === b.releaseId &&
				a.changeType === b.changeType &&
				a.exportName === b.exportName &&
				a.importPath === b.importPath &&
				a.evidenceLevel === b.evidenceLevel &&
				quote(a) === quote(b) &&
				(!a.source || (a.source.line === b.source?.line && a.source.column === b.source.column))
			);
		});
		if (index < 0) removed.push(mark.index);
		else remaining.splice(index, 1);
	}
	return {
		lost: after.missed.filter((i) => !before.missed.includes(i)),
		gained: before.missed.filter((i) => !after.missed.includes(i)),
		removed,
		introduced: remaining.map((m) => m.index),
	};
}

function summarize(rows: Row[]) {
	const negatives = rows.filter((r) => r.pureNegative);
	const arms = (["A", "B", "c7", "c8"] as const).map((arm) => {
		const valid = (r: Row) => arm === "A" || r.status === "completed";
		const sum = (key: "tp" | "fp" | "fn" | "unscored") => rows.reduce((n, r) => n + r[arm][key], 0);
		const validNegatives = negatives.filter(valid).length;
		const falseAlarms = negatives.filter((r) => r[arm].fp > 0).length;
		return {
			arm,
			inputs: rows.length,
			valid: rows.filter(valid).length,
			...classification(sum("tp"), sum("fp"), sum("fn")),
			unscored: sum("unscored"),
			negatives: negatives.length,
			validNegatives,
			falseAlarms,
			falseAlarmRate: validNegatives ? falseAlarms / validNegatives : null,
		};
	});
	const [, raw, before, after] = arms;
	function transition(key: "effectC7" | "effectC8" | "delta", base: typeof raw) {
		const count = (field: keyof Row["delta"]) => rows.reduce((n, r) => n + r[key][field].length, 0);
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
	const accepted = rows.flatMap((r) => r.accepted);
	const evidence = {
		accepted: accepted.length,
		unlocated: rows.reduce(
			(n, r) => n + r.c8.marks.filter((m) => m.reason === "unlocated" || m.reason === "ambiguous").length,
			0,
		),
		uncertain: rows.reduce((n, r) => n + r.uncertain, 0),
		insufficient: accepted.filter((p) => p.evidenceLevel === "insufficient").length,
		symbol_only: accepted.filter((p) => p.evidenceLevel === "symbol_only").length,
		path_verified: accepted.filter((p) => p.evidenceLevel === "path_verified").length,
	};
	const targets = rows.flatMap((r) => r.review.targets.map((t, i) => ({ t, i, r })));
	const byType = [...new Set(targets.map(({ t }) => t.changeType))].sort().map((changeType) => {
		const group = targets.filter(({ t }) => t.changeType === changeType);
		const hits = (key: "B" | "c7" | "c8") => group.filter(({ r, i }) => !r[key].missed.includes(i)).length;
		return { changeType, targets: group.length, B: hits("B"), c7: hits("c7"), c8: hits("c8") };
	});
	return {
		inputs: rows.length,
		completed: after.valid,
		failed: rows.filter((r) => r.status === "failed").length,
		targets: targets.length,
		positives: rows.filter((r) => r.review.targets.length).length,
		negatives: negatives.length,
		unknown: rows.filter((r) => !r.pureNegative && !r.review.targets.length).length,
		pendingReleases: rows.filter((r) => r.review.pending.length).length,
		pendingLines: rows.reduce((n, r) => n + r.review.pending.length, 0),
		arms,
		c7: transition("effectC7", raw),
		c8: transition("effectC8", raw),
		delta: transition("delta", before),
		recoveredRejections: rows.reduce((n, r) => n + r.effectC7.lost.filter((i) => !r.c8.missed.includes(i)).length, 0),
		missing: rows.flatMap((r) =>
			r.c8.missed.map((index) => ({
				id: r.id,
				index,
				target: r.review.targets[index],
				reason:
					r.status !== "completed"
						? "no_output"
						: !r.B.missed.includes(index)
							? "rejected"
							: r.wrongLines.includes(r.review.targets[index].line)
								? "wrong_fields"
								: "missed",
			})),
		),
		lostTargets: rows.flatMap((r) => r.delta.lost.map((i) => ({ id: r.id, index: i, target: r.review.targets[i] }))),
		introducedErrors: rows.flatMap((r) => r.delta.introduced.map((i) => ({ id: r.id, claim: r.accepted[i] }))),
		removedErrors: rows.flatMap((r) => r.delta.removed.map((i) => ({ id: r.id, claim: r.baseline[i] }))),
		newFalseAlarmIds: negatives.filter((r) => !r.c7.fp && r.c8.fp).map((r) => r.id),
		clearedFalseAlarmIds: negatives.filter((r) => r.c7.fp && !r.c8.fp).map((r) => r.id),
		evidence,
		byType,
	};
}

if (import.meta.main) {
	assert(process.argv.length === 2 || (process.argv.length === 3 && ["--json", "--verify"].includes(process.argv[2])));
	const report = compareRegression();
	if (process.argv[2] === "--verify") {
		const dir = join(root, "../flash-regression");
		const checks: Record<string, string> = JSON.parse(readFileSync(join(dir, "checksums.json"), "utf8"));
		assert(checks["results.json"] && checks["../../src/agent/semantic.ts"]);
		for (const [name, digest] of Object.entries(checks)) assert.equal(digestFile(join(dir, name)), digest, name);
		assert.deepEqual(
			report,
			JSON.parse(readFileSync(join(dir, "results.json"), "utf8")),
			"regression_replay_mismatch",
		);
		console.log("Reproduced all regression rows and summary metrics.");
	}
	if (process.argv[2] === "--json") console.log(JSON.stringify(report, null, 2));
	else {
		console.log(report.model, "offline regression only, 0 requests. Provisional upstream labels.");
		console.table(report.primary.arms, [
			"arm",
			"inputs",
			"valid",
			"tp",
			"fp",
			"fn",
			"precision",
			"recall",
			"f1",
			"unscored",
			"falseAlarms",
		]);
		console.table({ B_to_C7: report.primary.c7, B_to_C8: report.primary.c8, C7_to_C8: report.primary.delta });
		console.table(report.primary.byType);
		console.log({ evidence: report.primary.evidence, criteria: report.criteria, passed: report.passed });
		for (const [labels, result] of Object.entries({ consensus: report.primary, ...report.sensitivity })) {
			const { tp, fp, fn, falseAlarms } = result.arms[3];
			console.log(labels, {
				tp,
				fp,
				fn,
				falseAlarms,
				lostTargets: result.lostTargets.map(({ id, target }) => [id, target.line, target.changeType]),
				newErrors: result.introducedErrors.map(({ id, claim }) => [id, claim.source?.line, claim.changeType]),
				newFalseAlarmIds: result.newFalseAlarmIds,
			});
		}
	}
	if (!report.passed) process.exitCode = 1;
}
