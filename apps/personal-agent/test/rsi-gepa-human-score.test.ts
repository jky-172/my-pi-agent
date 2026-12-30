// Feed synthetic changes to the post-seal scorer without running a worker or changing any archive.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Site } from "../scripts/npm-p0/week3/score.ts";
import { read } from "../scripts/rsi/archive.ts";
import { scoreHuman } from "../scripts/rsi/gepa-funsearch/human-score.ts";
import { indexInputs } from "../scripts/rsi/gepa-funsearch/inputs.ts";
import type { Observation } from "../scripts/rsi/policy.ts";

const dev45 = join(import.meta.dirname, "../.artifacts/rsi-dev45/run");
const multi = join(import.meta.dirname, "../.artifacts/rsi-multi");
type Predictions = { rows: Observation[] };

test("duplicate rule names and snapshots fail before opening labels", () => {
	const item = { snapshot: "shared", name: "example" };
	assert.throws(() => scoreHuman("multi", "absent", [item], () => assert.fail(), ["old", "old"]), /invalid_arms/);
	assert.throws(() => scoreHuman("dev45", "absent", [item, item], () => assert.fail(), ["old"]), /duplicate_snapshot/);
});

test(
	"partial reviews count only known sites and complete errors veto top-three gains",
	{ skip: !existsSync(dev45) },
	async () => {
		const { cases } = await indexInputs("dev45", dev45);
		const { result } = read<{ result: Predictions }>(dev45, "predictions/cell-candidate.json");
		const refs = read<{ sites: Site[]; gap: string | null; category: string }[]>(
			dev45,
			"private/reference-calls.json",
		);
		const wrong: Site = { ...refs[0].sites[0], file: "synthetic.cjs" };
		const summary = scoreHuman(
			"dev45",
			dev45,
			cases,
			(arm, i) => {
				const base = result.rows[i];
				if (!arm) return base;
				const { gap, sites, category } = refs[i];
				if (arm === 1) return { ...base, sites: gap ? [...sites, wrong] : sites };
				if (arm === 2) return { ...base, sites: category === "普通反例" ? [wrong] : sites };
				return { ...base, sites: gap ? [] : base.sites };
			},
			["old", "partial-extra", "false-binding", "partial-loss"],
		);
		assert.equal(summary.dataset, "dev45");
		assert.deepEqual(
			[
				summary.positives,
				summary.completePositives,
				summary.completeCases,
				summary.knownCalls,
				summary.completeCalls,
			],
			[30, 28, 43, 147, 139],
		);
		assert.equal(summary.formatPositives, null);
		const [old, extra, wrongBinding, lost] = summary.fixed;
		assert.deepEqual([old.knownTop3, old.completeTop3, old.knownSites], [25, 23, 126]);
		assert.deepEqual(old.strict, { tp: 119, fp: 0, fn: 20 });
		assert.deepEqual(
			[extra.knownTop3, extra.gained, extra.gainedSites, extra.addedErrorsOnComplete, extra.regressed],
			[30, 5, 21, 0, false],
		);
		assert.deepEqual([wrongBinding.gained, wrongBinding.addedErrorsOnComplete, wrongBinding.regressed], [5, 5, true]);
		assert.deepEqual(
			wrongBinding.controls.map((c) => [c.total, c.falsePositiveCases]),
			[
				[5, 5],
				[10, 0],
			],
		);
		assert.deepEqual([lost.lost, lost.lostSites, lost.regressed], [2, 7, true]);
		assert.deepEqual(lost.strict, old.strict);
		assert.throws(
			() => scoreHuman("dev45", dev45, cases, (arm, i) => ({ ...result.rows[i], risk: !!arm }), ["old", "warning"]),
			/unexpected_warning/,
		);
		result.rows[0].sites[0].column++;
		assert.throws(() => scoreHuman("dev45", dev45, cases, (_, i) => result.rows[i], ["old"]), /prediction_drift/);
	},
);

test(
	"the 16-case judge retains group directions and flags independent binding and warning losses",
	{ skip: !existsSync(multi) },
	async () => {
		const { cases } = await indexInputs("multi", multi);
		const { cells } = read<{ cells: Predictions[] }>(multi, "grid/observations.json");
		const old = cells[5].rows;
		const seen = [new Set<number>(), new Set<number>(), new Set<number>()];
		const summary = scoreHuman(
			"multi",
			multi,
			cases,
			(arm, i) => {
				assert(!seen[arm].has(i));
				seen[arm].add(i);
				const row = old[i];
				if (arm === 1) return { ...row, risk: !row.risk };
				if (arm === 2) {
					// Moving all call columns preserves physical lines and loses every strict binding.
					return {
						...row,
						sites: row.sites.map((s) => (s.kind === "call" ? { ...s, column: s.column + 10000 } : s)),
					};
				}
				return row;
			},
			["old", "warnings", "moved"],
		);
		assert.equal(summary.dataset, "multi");
		assert(seen.every((set) => set.size === 16));
		assert.deepEqual(
			[summary.positives, summary.controls, summary.knownCalls, summary.formatPositives, summary.groups],
			[11, 5, 25, 4, 4],
		);
		const [base, warnings, moved] = summary.fixed;
		assert.deepEqual([base.knownTop3, base.knownSites, base.formatHits, base.falseWarnings], [9, 25, 4, 0]);
		assert.deepEqual([base.original, base.reverse, base.regressed], [3, 3, false]);
		assert.deepEqual([warnings.lostRisk, warnings.falseRisk, warnings.regressed], [4, 12, true]);
		assert.deepEqual(
			[moved.knownTop3, moved.lost, moved.lostSites, moved.addedErrorsOnComplete, moved.regressed],
			[9, 0, 25, 25, true],
		);
		old[0].risk = !old[0].risk;
		assert.throws(() => scoreHuman("multi", multi, cases, (_, i) => old[i], ["old"]), /prediction_drift/);
	},
);
