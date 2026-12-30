// Exercise every synthetic label through the ordinary public predictor and independent judge.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Sample, samples, scoreSample } from "../scripts/rsi/gepa-funsearch/practice.ts";
import { predict, readControl } from "../scripts/rsi/gepa-funsearch/predictor.ts";
import { humanPairs, type Rule, unpack } from "../scripts/rsi/gepa-funsearch/rules.ts";

function observe({ input }: Sample, rule: Rule) {
	const control = readControl(JSON.stringify({ dataset: "multi", rule }));
	return unpack(predict(JSON.stringify(input), control), "primary");
}

const original = humanPairs[0].primary.rule;

test("development splits are disjoint with ordinary and boundary controls before positives", () => {
	const names = new Set<string>();
	const snapshots = new Set<string>();
	for (const split of ["practice", "selection"] as const) {
		const batch = samples(split);
		assert.deepEqual(batch, samples(split));
		const first = batch.findIndex((s) => s.category === "positive");
		assert(first > 0 && batch.slice(first).every((s) => s.category === "positive"));
		assert(batch.some((s) => s.category === "ordinary") && batch.some((s) => s.category === "boundary"));
		for (const { input, category, expected } of batch) {
			assert.equal(expected.calls.length > 0, category === "positive");
			assert(!names.has(input.name) && !snapshots.has(input.client.snapshot));
			names.add(input.name);
			snapshots.add(input.client.snapshot);
		}
	}
});

test("enabling direct calls adds an incorrect binding to a method replaced through a parameter", () => {
	const failures = [];
	for (const sample of samples("practice")) {
		const next = observe(sample, { bindings: ["direct"], order: "rank" });
		const row = scoreSample(sample, observe(sample, original), next);
		if (row.addedErrors.length) {
			assert.equal(sample.category, "boundary");
			assert.equal(row.base.strict.fp, 0);
			assert.equal(row.next.strict.fp, 1);
			failures.push(...row.addedErrors);
		}
	}
	assert.deepEqual(
		failures.map(({ file, line, members }) => [file, line, members]),
		[["standin.cjs", 3, ["run"]]],
	);
});

test("independent edits each gain one top-three case, with old hits and format warnings preserved", () => {
	for (const split of ["practice", "selection"] as const) {
		const batch = samples(split);
		const baseline = batch.map((sample) => observe(sample, original));
		assert.equal(baseline.filter((row) => row.risk).length, 1);
		for (const [rule, gains, sites] of [
			[{ bindings: ["var"], order: "rank" }, 1, split === "practice" ? 2 : 1],
			[{ bindings: ["alias"], order: "rank" }, 1, 1],
			[{ bindings: [], order: "callsFirst" }, 1, 0],
			[{ bindings: ["var", "alias"], order: "callsFirst" }, 3, split === "practice" ? 3 : 2],
		] as const) {
			const rows = batch.map((sample, i) => scoreSample(sample, baseline[i], observe(sample, rule)));
			assert.equal(rows.filter((r) => r.base.top3).length, 1);
			assert.equal(rows.filter((r) => r.next.top3 && !r.base.top3).length, gains);
			assert.equal(rows.flatMap((r) => r.addedHits).length, sites);
			for (const row of rows) {
				assert.equal(row.base.risk, row.risk);
				assert.equal(row.next.risk, row.risk);
				assert.equal(row.next.strict.fp, 0);
				assert.deepEqual(row.lostHits, []);
				assert(!row.base.top3 || row.next.top3);
			}
		}
	}
});
