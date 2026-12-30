// Compare two fixed development rules on the same complete batch after selection.
import assert from "node:assert/strict";
import type { Observation } from "../policy.ts";
import { type Sample, scoreSample } from "./practice.ts";

// An empty prediction has no site from which to recover its project identity.
export type DevelopmentRow = Observation & { snapshot: string };

type Reason = "lost_top3" | "lost_strict" | "new_false_positive" | "false_risk" | "lost_risk";

/** Count paired wins per positive project and veto any new error or loss relative to the control. */
export function compareDevelopment(
	batch: Sample[],
	baseline: readonly DevelopmentRow[],
	candidate: readonly DevelopmentRow[],
) {
	assert.equal(baseline.length, batch.length, "missing_baseline");
	assert.equal(candidate.length, batch.length, "missing_candidate");
	const seen = new Set<string>();
	const base = counts();
	const next = counts();
	let positives = 0;
	let formatPositives = 0;
	let wins = 0;
	let losses = 0;
	let bothHit = 0;
	let bothMiss = 0;
	let strictGained = 0;
	let strictLost = 0;
	let addedErrors = 0;
	let addedFalseRisk = 0;
	let lostRisk = 0;
	for (const [index, sample] of batch.entries()) {
		const { snapshot } = sample.input.client;
		assert(!seen.has(snapshot), "duplicate_snapshot");
		seen.add(snapshot);
		checkSnapshot(baseline[index], snapshot);
		checkSnapshot(candidate[index], snapshot);
		const row = scoreSample(sample, baseline[index], candidate[index]);
		assert.equal(row.base.top3 !== null, sample.category === "positive", "inconsistent_label");
		record(base, sample, row.base);
		record(next, sample, row.next);
		if (sample.category === "positive") {
			positives++;
			if (row.base.top3 && row.next.top3) bothHit++;
			else if (row.base.top3) losses++;
			else if (row.next.top3) wins++;
			else bothMiss++;
		}
		formatPositives += Number(row.risk);
		strictGained += row.addedHits.length;
		strictLost += row.lostHits.length;
		// Equal error totals can hide one corrected binding and a different new error.
		addedErrors += row.addedErrors.length;
		addedFalseRisk += Number(row.falseRisk);
		lostRisk += Number(row.lostRisk);
	}
	assert(positives > 0 && positives < batch.length, "missing_positive_or_control");
	const reasons: Reason[] = [];
	if (losses) reasons.push("lost_top3");
	if (strictLost) reasons.push("lost_strict");
	if (addedErrors) reasons.push("new_false_positive");
	if (addedFalseRisk) reasons.push("false_risk");
	if (lostRisk) reasons.push("lost_risk");
	const regressed = reasons.length > 0;
	return {
		positives,
		wins,
		losses,
		bothHit,
		bothMiss,
		net: (wins - losses) / positives,
		strictGained,
		strictLost,
		addedErrors,
		formatPositives,
		addedFalseRisk,
		lostRisk,
		base,
		next,
		reasons,
		regressed,
		improved: wins > 0 && !regressed,
	};
}

function counts() {
	return {
		top3: 0,
		strict: 0,
		sites: 0,
		errors: 0,
		format: 0,
		falseRisk: 0,
		ordinary: 0,
		ordinaryErrors: 0,
		boundary: 0,
		boundaryErrors: 0,
	};
}

function checkSnapshot(row: DevelopmentRow, snapshot: string) {
	assert.equal(row.snapshot, snapshot, "prediction_order");
	// Archived worker locations carry their own snapshot. The shared scoring Site format omits it.
	const sites: readonly (Observation["sites"][number] & { snapshot?: string })[] = row.sites;
	for (const site of sites) if (site.snapshot !== undefined) assert.equal(site.snapshot, snapshot, "foreign_site");
}

function record(totals: ReturnType<typeof counts>, sample: Sample, result: ReturnType<typeof scoreSample>["base"]) {
	totals.top3 += Number(result.top3);
	totals.strict += result.strict.tp;
	totals.sites += result.strict.tp + result.strict.fn;
	totals.errors += result.strict.fp;
	totals.format += Number(sample.expected.risk && result.risk);
	totals.falseRisk += Number(!sample.expected.risk && result.risk);
	if (sample.category === "positive") return;
	totals[sample.category]++;
	if (result.strict.fp) {
		if (sample.category === "ordinary") totals.ordinaryErrors++;
		else totals.boundaryErrors++;
	}
}
