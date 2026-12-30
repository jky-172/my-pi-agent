// Score complete synthetic labels one at a time. Only the host ever sees expected bindings.
import assert from "node:assert/strict";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Observation } from "../policy.ts";
import type { buildPredictor } from "./isolate-rule.ts";
import { type Sample, scoreSample } from "./practice.ts";
import type { Rule } from "./rules.ts";

export type Evaluate = Awaited<ReturnType<typeof buildPredictor>>["evaluate"];
export type Fitness = ReturnType<ReturnType<typeof scorer>["finish"]>;

const empty: Observation = { sites: [], risk: false, applicable: [] };

/** Score controls before positives. A single violation ends the worker's input stream. */
export async function assess(
	evaluate: Evaluate,
	batch: Sample[],
	rule: Rule,
	limitMs: number,
	parent?: Fitness,
	archive?: Buffer[],
) {
	const score = scorer(batch, parent);
	const usage = await evaluate(
		rule,
		batch.map((s) => s.input),
		limitMs,
		(row, index) => {
			const proceed = score.accept(row, index);
			if (archive) archive.push(gzipSync(`${JSON.stringify(row)}\n`));
			return proceed;
		},
	);
	const fitness = score.finish();
	assert.equal(usage.count, fitness.counts.checked, "count_drift");
	return { fitness, usage };
}

/** Recompute the final pair from concatenated gzip members without invoking a model or predictor. */
export function rescore(batch: Sample[], data: Buffer, parent?: Fitness) {
	const score = scorer(batch, parent);
	const rows = gunzipSync(data, { maxOutputLength: 4 * 1024 * 1024 })
		.toString("utf8")
		.trimEnd()
		.split("\n");
	assert.equal(rows.length, batch.length, "incomplete_selection");
	for (const [i, row] of rows.entries()) assert(score.accept(JSON.parse(row), i), "unsafe_selection");
	return score.finish();
}

function scorer(batch: Sample[], parent?: { hits: bigint }) {
	const counts = {
		checked: 0,
		positives: 0,
		sites: 0,
		top3: 0,
		strict: 0,
		format: 0,
		ordinary: 0,
		boundary: 0,
		ordinaryErrors: 0,
		boundaryErrors: 0,
		errors: 0,
	};
	let hits = 0n;
	let rejection: "new_false_positive" | "lost_top3" | "lost_strict" | "false_risk" | "lost_risk" | null = null;
	let bit = 1n;
	function mark(hit: boolean, reason: "lost_top3" | "lost_strict" | "lost_risk") {
		if (hit) hits |= bit;
		else if (parent && parent.hits & bit) rejection ??= reason;
		bit <<= 1n;
	}
	function accept(row: Observation, i: number) {
		assert.equal(i, counts.checked, "out_of_order");
		counts.checked++;
		assert(!rejection && batch[i], "unexpected_row");
		const sample = batch[i];
		// The synthetic seed is required to be clean. Against an empty row, addedHits lists
		// every exact match, including distinct columns on the same physical line.
		const { next, addedHits, falseRisk } = scoreSample(sample, empty, row);
		if (next.strict.fp) rejection = "new_false_positive";
		if (falseRisk) rejection ??= "false_risk";
		counts.errors += next.strict.fp;
		if (sample.category === "positive") counts.positives++;
		else {
			counts[sample.category]++;
			if (next.strict.fp) {
				if (sample.category === "ordinary") counts.ordinaryErrors++;
				else counts.boundaryErrors++;
			}
		}
		counts.top3 += Number(next.top3);
		counts.strict += next.strict.tp;
		counts.sites += sample.expected.calls.length;
		counts.format += Number(next.risk);
		mark(!!next.top3, "lost_top3");
		mark(next.risk, "lost_risk");
		// The judge already compared entry, export and members. Each synthetic target
		// has a unique file/line/column within its project.
		for (const target of sample.expected.calls)
			mark(
				addedHits.some((s) => s.file === target.file && s.line === target.line && s.column === target.column),
				"lost_strict",
			);
		return !rejection;
	}
	function finish() {
		assert(rejection || counts.checked === batch.length, "incomplete_predictions");
		return { counts, hits, rejection };
	}
	return { accept, finish };
}
