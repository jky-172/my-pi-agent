// Score frozen predictions without rerunning the model, the extractor or any project code.
import assert from "node:assert/strict";
import type { NamedImport } from "../../src/analysis/import-index.ts";
import type { EvalCase } from "../../src/dataset.ts";
import type { PathPrediction } from "./path-match.ts";

export type PathResult = PathPrediction | "failed" | "not_run";
type Location = Pick<NamedImport, "file" | "line" | "importPath" | "exportName" | "localName">;
type Cell = ReturnType<typeof cell>;

// Distinct preference variants count twice for suggested delivery, once for the underlying upgrade.
export function uniqueUpgrades(rows: EvalCase[]) {
	return rows.filter(
		(row, i) =>
			!rows
				.slice(0, i)
				.some(
					(earlier) =>
						earlier.projectSnapshotRef === row.projectSnapshotRef &&
						earlier.packageName === row.packageName &&
						earlier.installedVersion === row.installedVersion &&
						earlier.targetVersion === row.targetVersion &&
						earlier.releaseSnapshotRefs.length === row.releaseSnapshotRefs.length &&
						earlier.releaseSnapshotRefs.every((ref, j) => ref === row.releaseSnapshotRefs[j]),
				),
	);
}

function cell() {
	return { affected: 0, not_found: 0, uncertain: 0, failed: 0, missing: 0, not_run: 0 };
}

function rate(numerator: number, denominator: number) {
	return { numerator, denominator, value: denominator ? numerator / denominator : null };
}

function classification(tp: number, fp: number, fn: number) {
	return { tp, fp, fn, precision: rate(tp, tp + fp), recall: rate(tp, tp + fn), f1: rate(2 * tp, 2 * tp + fp + fn) };
}

// v0.2 only annotates lines. A column from the parser cannot serve as its own gold label.
function sameLine(a: Location, b: Location) {
	return (
		a.file === b.file &&
		a.line === b.line &&
		a.importPath === b.importPath &&
		a.exportName === b.exportName &&
		a.localName === b.localName
	);
}

function sum(row: Cell) {
	return Object.values(row).reduce((n, k) => n + k, 0);
}

export function scorePaths(rows: EvalCase[], predictions: ReadonlyMap<string, PathResult>) {
	const distinct = uniqueUpgrades(rows);
	const plan = { cases: rows.length, upgrades: distinct.length };
	if (rows.length && rows.every((r) => predictions.get(r.caseId) === "not_run"))
		return { status: "not_run" as const, plan };
	const confusion = { affected: cell(), not_found: cell(), uncertain: cell(), excluded: cell() };
	let exact = 0,
		first = 0,
		locationTP = 0,
		locationFP = 0;
	for (const row of distinct) {
		const outcome = row.expectedOutcome;
		const prediction = predictions.get(row.caseId);
		const counts = confusion[outcome.kind];
		if (!prediction || prediction === "failed" || prediction === "not_run") {
			counts[prediction ?? "missing"]++;
			continue;
		}
		assert.equal(prediction.projectSnapshotRef, row.projectSnapshotRef, "Wrong project snapshot");
		counts[prediction.impact]++;
		if (outcome.kind !== "affected" && outcome.kind !== "not_found") continue;
		const sites = prediction.locations.filter((p, i, list) => list.findIndex((q) => sameLine(p, q)) === i);
		const hit = outcome.kind === "affected" && sites.some((p) => sameLine(p, outcome.location));
		locationTP += Number(hit);
		locationFP += sites.length - Number(hit);
		exact += Number(hit && sites.length === 1);
		first += Number(hit && sameLine(sites[0], outcome.location));
	}
	const { affected, not_found, uncertain, excluded } = confusion;
	const positives = sum(affected),
		negatives = sum(not_found);
	const tp = affected.affected,
		fp = not_found.affected,
		fn = positives - tp;
	const judged = [affected, not_found, uncertain];
	const review = judged.reduce((n, c) => n + c.uncertain, 0);
	const notifications = { expectedSend: 0, sent: 0, falseSend: 0, missed: 0, reviewToSend: 0, correct: 0 };
	let missing = 0,
		failed = 0,
		notRun = 0;
	for (const row of rows) {
		const expected = row.expectedOutcome.notification;
		const prediction = predictions.get(row.caseId);
		if (!prediction) missing++;
		else if (prediction === "failed") failed++;
		else if (prediction === "not_run") notRun++;
		const actual =
			!prediction || prediction === "failed" || prediction === "not_run" ? null : prediction.notification;
		notifications.expectedSend += Number(expected === "send");
		notifications.sent += Number(actual === "send");
		notifications.falseSend += Number(actual === "send" && expected !== "send");
		notifications.missed += Number(expected === "send" && actual !== "send");
		notifications.reviewToSend += Number(expected === "review" && actual === "send");
		notifications.correct += Number(actual === expected);
	}
	return {
		status: missing + failed + notRun ? ("incomplete" as const) : ("complete" as const),
		plan,
		failed: rate(failed, rows.length),
		missing,
		notRun,
		confusion,
		impact: {
			...classification(tp, fp, fn),
			fpr: rate(fp, negatives),
			fnr: rate(fn, positives),
			explicitMiss: rate(affected.not_found, positives),
			correctlyExcluded: rate(not_found.not_found, negatives),
			coverage: rate(tp + affected.not_found + fp + not_found.not_found, positives + negatives),
			review: rate(review, distinct.length - sum(excluded)),
			weakConfirmed: rate(uncertain.affected + uncertain.not_found, sum(uncertain)),
		},
		locations: {
			unit: "line",
			exact: rate(exact, positives),
			first: rate(first, positives),
			...classification(locationTP, locationFP, positives - locationTP),
		},
		notifications,
	};
}
