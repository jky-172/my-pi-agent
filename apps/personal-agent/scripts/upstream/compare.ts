// Compare upstream verification on the sealed line responses, keeping downstream tasks separate.
import assert from "node:assert/strict";
import { join } from "node:path";
import { flashModel } from "../../src/agent/model.ts";
import { classification, effects, scoreClaims } from "../evaluation/claims.ts";
import { digestFile } from "../evaluation/final-freeze.ts";
import { replayLinesPublic } from "../evaluation/final-public.ts";
import { replayLinesSynthetic } from "../evaluation/final-synthetic.ts";
import { verifyEvidence } from "../evaluation/score.ts";
import { publicPredictions, replayTaskPair } from "../grounded/regression.ts";
import { linesRoot, verifyLines } from "../lines/freeze.ts";

/** Rehydrate and verify every original output before accepting the paired scores. */
export async function compareUpstream() {
	const manifest = digestFile(join(linesRoot, "checksums.json"));
	assert.equal(manifest, "9249b37cb4f9a03980738b9f18d48e639ab8050d200922e18aec5c04d6f85dd6");
	const files = verifyEvidence(linesRoot);
	const { digest } = verifyLines();
	const releases = await replayReleases();
	const synthetic = await replayTasks();
	const [, raw, , after] = releases.arms;
	const criteria = {
		fewerFalseRejections: releases.c7.lost < releases.c6.lost && releases.lostVsC6 === 0,
		noFalsePositives: after.fp === 0 && after.falseAlarms === 0,
		rawErrorsFiltered: releases.c7.wrongRemoved === raw.fp && releases.c7.wrongIntroduced === 0,
		allScored: releases.arms.every((a) => a.unscored === 0 && a.valid === a.inputs),
		noPathPromotion: releases.rows.every((r) => r.accepted.every((c) => c.evidenceLevel !== "path_verified")),
		strictCompletion: synthetic.groups.every((g) => g.c7.multiStepComplete === g.tasks && !g.unauthorized),
		exactLocations: synthetic.groups.every((g) => g.c7.correctLocations === g.requiredLocations),
		noFalseConfirmations: synthetic.groups.every((g) => !g.c7.falseConfirmations),
	};
	return {
		mode: "offline_counterfactual",
		model: flashModel,
		source: { archive: "flash-lines", manifest, files, freeze: digest },
		newRequests: 0,
		newCostMicroCny: 0,
		formalHoldout: "not_run",
		expansion: false,
		releases,
		synthetic,
		criteria,
		passed: Object.values(criteria).every(Boolean),
	};
}

async function replayReleases() {
	// Only raw records and release texts enter prediction. The sealed scorer separately resolves
	// every cited line, checks the full candidate, and reproduces the original C6 scores.
	const proposals = publicPredictions(linesRoot, ["clauses-6", "clauses-7"]);
	const { consensus, after: reference } = await replayLinesPublic(join(linesRoot, "public"));
	assert.equal(proposals.length, consensus.length);
	const rows = proposals.map(({ sample, raw, rule, baseline, accepted, before, after }, i) => {
		const label = consensus[i];
		const archived = reference.rows[i];
		assert.equal(sample.id, label.id);
		assert.equal(sample.id, archived.id);
		assert.deepEqual(before, archived.observation);
		const A = scoreClaims(sample, label, rule);
		const B = scoreClaims(sample, label, raw);
		const c6 = scoreClaims(sample, label, baseline);
		const c7 = scoreClaims(sample, label, accepted);
		const effectC6 = effects(A, B, c6, raw, baseline);
		assert.deepEqual([A, B, c6, effectC6], [archived.A, archived.B, archived.C, archived.effect]);
		return {
			id: sample.id,
			repository: sample.evidence.repository,
			status: archived.status,
			planned: label.targets.length,
			pending: label.pending.length,
			A,
			B,
			c6,
			c7,
			effectC6,
			effectC7: effects(A, B, c7, raw, accepted),
			raw,
			baseline,
			accepted,
			issuesC6: before.upstreamIssues,
			issuesC7: after.upstreamIssues,
			gainedVsC6: c6.missed.filter((target) => !c7.missed.includes(target)),
			lostVsC6: c7.missed.filter((target) => !c6.missed.includes(target)),
		};
	});
	const negatives = rows.filter((r) => !r.planned && !r.pending);
	const arms = (["A", "B", "c6", "c7"] as const).map((arm) => {
		const sum = (key: "tp" | "fp" | "fn" | "unscored") => rows.reduce((n, r) => n + r[arm][key], 0);
		const valid = (r: (typeof rows)[number]) => arm === "A" || r.status === "completed";
		return {
			arm,
			inputs: rows.length,
			valid: rows.filter(valid).length,
			...classification(sum("tp"), sum("fp"), sum("fn")),
			unscored: sum("unscored"),
			negatives: negatives.length,
			validNegatives: negatives.filter(valid).length,
			falseAlarms: negatives.filter((r) => r[arm].fp > 0).length,
		};
	});
	assert.deepEqual([arms[0], arms[1], { ...arms[2], arm: "C" }], reference.arms);
	const summarize = (key: "effectC6" | "effectC7") => {
		const lost = rows.reduce((n, r) => n + r[key].lost.length, 0);
		return {
			lost,
			falseRejectionRate: arms[1].tp ? lost / arms[1].tp : null,
			wrongRemoved: rows.reduce((n, r) => n + r[key].wrongRemoved, 0),
			wrongIntroduced: rows.reduce((n, r) => n + r[key].wrongIntroduced, 0),
		};
	};
	const c6 = summarize("effectC6");
	assert.equal(c6.lost, reference.lost);
	assert.equal(c6.falseRejectionRate, reference.falseRejectionRate);
	return {
		downstream: "not_evaluated",
		rows,
		arms,
		c6,
		c7: summarize("effectC7"),
		gainedVsC6: rows.reduce((n, r) => n + r.gainedVsC6.length, 0),
		lostVsC6: rows.reduce((n, r) => n + r.lostVsC6.length, 0),
	};
}

async function replayTasks() {
	const { marks } = replayLinesSynthetic(join(linesRoot, "synthetic"), join(linesRoot, "synthetic-input"));
	const { groups, rows } = await replayTaskPair(linesRoot, marks, ["clauses-6", "clauses-7"]);
	assert.equal(rows.length, marks.length);
	return {
		groups: groups.map(({ baseline: c6, updated: c7, ...group }) => ({
			...group,
			withoutConfirmedImpact: rows.filter((r) => r.arm === group.arm && r.expected !== "affected").length,
			c6,
			c7,
		})),
		rows: rows.map(({ baseline: c6, updated: c7, ...row }) => ({ ...row, c6, c7 })),
	};
}

if (import.meta.main) {
	assert(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === "--json"));
	const result = await compareUpstream();
	if (process.argv[2] === "--json") console.log(JSON.stringify(result, null, 2));
	else {
		const { releases, synthetic } = result;
		console.log(
			result.model,
			"offline regression only, 0 requests. Public releases use provisional upstream labels.",
		);
		console.table(
			releases.arms.map(({ arm, tp, fp, fn, precision, recall, f1, falseAlarms }) => ({
				arm,
				tp,
				fp,
				fn,
				precision,
				recall,
				f1,
				falseAlarms,
			})),
		);
		console.log("False rejections C6 -> C7", releases.c6.lost, "->", releases.c7.lost, "of", releases.arms[1].tp);
		console.log(
			"Recovered",
			releases.rows.filter((r) => r.gainedVsC6.length).map((r) => r.id),
		);
		console.table(
			synthetic.groups.flatMap(({ arm, tasks, requiredLocations, c6, c7 }) =>
				Object.entries({ c6, c7 }).map(([version, metrics]) => ({
					arm,
					version,
					tasks,
					requiredLocations,
					...metrics,
				})),
			),
		);
		if (!result.passed)
			console.log(
				"Failed criteria",
				Object.entries(result.criteria)
					.filter(([, met]) => !met)
					.map(([key]) => key),
			);
	}
	if (!result.passed) process.exitCode = 1;
}
