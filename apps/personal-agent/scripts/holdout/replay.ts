// Reproduce the frozen experiment without any model calls. The ledger is sealed before joining the reviews.
import assert from "node:assert/strict";
import { constants, copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { flashModel } from "../../src/agent/model.ts";
import { digestFile } from "../evaluation/final-freeze.ts";
import { replayHoldout } from "./dispatch.ts";
import { ledgerDir, verifyFreeze } from "./freeze.ts";
import { metrics } from "./metrics.ts";
import { reviews } from "./reviews.ts";
import { root } from "./screen.ts";
import { loadInputs } from "./select.ts";

const archive = ["plan.json", "wire.jsonl", "freeze.json", "results.json", "../../scripts/holdout/replay.ts"];

function results(directory: string) {
	const { digest, samples, at } = verifyFreeze();
	const { records, budget, stop } = replayHoldout(directory, samples, digest);
	const { items } = loadInputs();
	const { first, second, consensus } = reviews(items);
	const scores = metrics(samples, records, first, second, consensus);
	const failureCounts: Record<string, number> = {};
	for (const row of records) if (row.reason) failureCounts[row.reason] = (failureCounts[row.reason] ?? 0) + 1;
	const decisionTimes = records.flatMap((r) => (r.durationMs === null ? [] : [r.durationMs])).sort((a, b) => a - b);
	const n = decisionTimes.length;
	const elapsedMs = {
		n,
		median: n ? (decisionTimes[Math.floor((n - 1) / 2)] + decisionTimes[Math.floor(n / 2)]) / 2 : null,
		p95: n ? decisionTimes[Math.ceil(n * 0.95) - 1] : null,
	};
	const byType = [...new Set(consensus.flatMap((review) => review.targets.map((t) => t.changeType)))]
		.sort()
		.map((changeType) => {
			const targets = scores.rows.flatMap((row) =>
				row.review.targets.flatMap((t, i) => (t.changeType === changeType ? [{ row, i }] : [])),
			);
			return {
				changeType,
				targets: targets.length,
				...Object.fromEntries(
					(["A", "B", "c6", "c7"] as const).map((arm) => [
						arm,
						targets.filter(({ row, i }) => !row[arm].missed.includes(i)).length,
					]),
				),
			};
		});
	const missing = scores.rows.flatMap((row) =>
		row.c7.missed.map((i) => ({
			id: row.id,
			target: i,
			reason:
				row.status !== "completed"
					? "no_output"
					: !row.B.missed.includes(i)
						? "rejected"
						: row.B.mismatches.some((m) => m.line === row.review.targets[i].line)
							? "wrong_fields"
							: "missed",
		})),
	);
	const uniqueOwners = new Set(samples.map((s) => s.evidence.repository.toLowerCase().split("/")[0])).size;
	const disputed = consensus.filter((r) => r.pending.length).length;
	const times: { kind: string; time: string }[] = readFileSync(join(directory, "wire.jsonl"), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l));
	assert(times.length && times.every((line) => line.time >= at));
	assert.equal(scores.primary.dispatched, budget.requests);
	return {
		mode: "public_release_holdout",
		model: flashModel,
		freeze: digest,
		at,
		start: times[0].time,
		end: times.at(-1)?.time,
		uniqueOwners,
		downstream: "not_evaluated",
		labels: "two_blind_AI_reviews_not_human_gold",
		withoutPending: items.length - disputed,
		disputed,
		budget,
		stop,
		failureCounts,
		elapsedMs,
		byType,
		missing,
		...scores,
	};
}

function hashes() {
	return Object.fromEntries(archive.map((name) => [name, digestFile(join(root, name))]));
}

/** Compare raw receipts, proposal identities, classifications and all aggregates with the published scores. */
export function replay() {
	assert.deepEqual(hashes(), JSON.parse(readFileSync(join(root, "checksums.json"), "utf8")));
	const study = results(root);
	assert(
		isDeepStrictEqual(study, JSON.parse(readFileSync(join(root, "results.json"), "utf8"))),
		"holdout_replay_mismatch",
	);
	return study;
}

if (import.meta.main) {
	assert(
		process.argv.length === 2 || (process.argv.length === 3 && ["--archive", "--json"].includes(process.argv[2])),
	);
	if (process.argv[2] === "--archive") {
		const run = results(ledgerDir);
		assert(run.budget.requests === 200 || run.stop === "insufficient_headroom");
		for (const file of ["plan.json", "wire.jsonl"])
			copyFileSync(join(ledgerDir, file), join(root, file), constants.COPYFILE_EXCL);
		const save = (name: string, data: object) =>
			writeFileSync(join(root, name), `${JSON.stringify(data, null, 2)}\n`, { flag: "wx", flush: true });
		save("results.json", run);
		save("checksums.json", hashes());
	}
	const { rows: _rows, missing: _missing, ...report } = replay();
	if (process.argv[2] === "--json") console.log(JSON.stringify(report, null, 2));
	else {
		const { primary, bootstrap, criteria, budget } = report;
		console.log(report.model, report.labels, "Public releases only. No downstream projects.");
		console.table(
			primary.arms.map(({ arm, inputs, valid, tp, fp, fn, precision, recall, f1, unscored, falseAlarms }) => ({
				arm,
				inputs,
				valid,
				tp,
				fp,
				fn,
				precision,
				recall,
				f1,
				unscored,
				falseAlarms,
			})),
		);
		console.log({
			primaryTargets: primary.targets,
			disputes: primary.pendingLines,
			verifier: primary.c7,
			bootstrap,
			criteria,
			passed: report.passed,
			budget,
		});
	}
}
