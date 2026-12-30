// Verify the whole sealed journal before joining labels. Historical C7 and C8 share one model output.
import assert from "node:assert/strict";
import { constants, copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { digestFile } from "../evaluation/final-freeze.ts";
import { reviews } from "./blind.ts";
import { replayHoldout } from "./dispatch.ts";
import { verifyFreeze } from "./freeze.ts";
import { ledgerDir, root } from "./host-lock.ts";
import { metrics } from "./metrics.ts";
import { loadInputs } from "./select.ts";

function results(dir: string) {
	const { samples, digest, at } = verifyFreeze();
	const { records, budget, stop } = replayHoldout(dir, samples, digest);
	const events: { time: string; kind: string }[] = readFileSync(join(dir, "wire.jsonl"), "utf8")
		.trimEnd()
		.split("\n")
		.map((s) => JSON.parse(s));
	assert(events.length && events.every((e) => e.time >= at));
	assert.equal(budget.requests, 200);
	assert.equal(budget.initialMicroCny, 10_100_236);
	assert(budget.budgetUsedMicroCny <= 20_000_000);
	const { items, summary } = loadInputs();
	const labels = reviews(items);
	const scores = metrics(samples, records, labels.first, labels.second, labels.consensus);
	const { primary, bootstrap } = scores;
	assert.equal(primary.dispatched, budget.requests);
	const criteria = {
		allCompleted: primary.completed === 200,
		positiveAndNegative: primary.positives > 0 && primary.negatives > 0,
		rawHits: primary.arms[1].tp > 0,
		fewerRejections: primary.c8.lost < primary.c7.lost,
		noLostTargets: primary.delta.lost === 0,
		noIntroducedErrors: primary.delta.wrongIntroduced === 0,
		noNewNegativeAlarms: primary.newFalseAlarmIds.length === 0,
		positiveLowerLimit: bootstrap.deltaF1.lower !== null && bootstrap.deltaF1.lower > 0,
	};
	const durations = records.flatMap((r) => (r.durationMs === null ? [] : [r.durationMs])).sort((a, b) => a - b);
	const n = durations.length;
	const timing = {
		n,
		medianMs: n ? (durations[Math.floor((n - 1) / 2)] + durations[Math.floor(n / 2)]) / 2 : null,
		p95Ms: n ? durations[Math.ceil(0.95 * n) - 1] : null,
	};
	const failures = records.filter((r) => r.reason).map(({ id, reason, httpStatus }) => ({ id, reason, httpStatus }));
	return {
		mode: "public_release_holdout",
		model: "zai-org/GLM-5.3-Flash",
		labels: "two_blind_AI_reviews_not_human_gold",
		downstream: "not_evaluated",
		freeze: digest,
		at,
		start: events[0].time,
		end: events.at(-1)?.time,
		summary,
		budget,
		stop,
		failures,
		timing,
		criteria,
		passed: Object.values(criteria).every(Boolean),
		diagnostic: { noFalseRejections: primary.c8.lost === 0, noNegativeAlarms: primary.arms[3].falseAlarms === 0 },
		...scores,
	};
}

function hashes() {
	const names = ["freeze.json", "plan.json", "wire.jsonl", "results.json"];
	return Object.fromEntries(names.map((f) => [f, digestFile(join(root, f))]));
}

/** Reconstruct scores and reconcile spend from the archived, immutable files without a model key. */
export function replay() {
	assert.deepEqual(hashes(), JSON.parse(readFileSync(join(root, "checksums.json"), "utf8")));
	const study = results(root);
	assert.deepEqual(study, JSON.parse(readFileSync(join(root, "results.json"), "utf8")), "holdout_replay_mismatch");
	return study;
}

if (import.meta.main) {
	const [mode, ...extra] = process.argv.slice(2);
	assert(!extra.length && (!mode || mode === "--archive" || mode === "--json"));
	if (mode === "--archive") {
		const study = results(ledgerDir);
		for (const name of ["plan.json", "wire.jsonl"])
			copyFileSync(join(ledgerDir, name), join(root, name), constants.COPYFILE_EXCL);
		const write = (name: string, data: object) =>
			writeFileSync(join(root, name), `${JSON.stringify(data, null, 2)}\n`, { flag: "wx", flush: true });
		write("results.json", study);
		write("checksums.json", hashes());
	}
	const report = replay();
	if (mode === "--json") console.log(JSON.stringify(report, null, 2));
	else {
		console.table(report.primary.arms, [
			"arm",
			"valid",
			"tp",
			"fp",
			"fn",
			"precision",
			"recall",
			"f1",
			"falseAlarms",
			"unscored",
		]);
		console.log({
			delta: report.primary.delta,
			interval: report.bootstrap.deltaF1,
			budget: report.budget,
			criteria: report.criteria,
			passed: report.passed,
		});
	}
}
