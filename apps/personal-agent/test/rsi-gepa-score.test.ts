// Exercise the local development archives without launching a worker or opening a holdout.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { read } from "../scripts/rsi/archive.ts";
import { indexInputs } from "../scripts/rsi/gepa-funsearch/inputs.ts";
import { scoreReplay } from "../scripts/rsi/gepa-funsearch/score.ts";
import type { Observation } from "../scripts/rsi/policy.ts";

type Predictions = { rows: Observation[] };
const dev45 = join(import.meta.dirname, "../.artifacts/rsi-dev45/run");
const multi = join(import.meta.dirname, "../.artifacts/rsi-multi");

test("a repeated snapshot fails before opening any label", () => {
	const item = { snapshot: "same", name: "lib" };
	assert.throws(() => scoreReplay("dev45", "absent", [item, item], () => assert.fail()), /duplicate_snapshot/);
});

test(
	"partial reviews count only known hits and preserve both control denominators",
	{ skip: !existsSync(dev45) },
	async () => {
		const { cases } = await indexInputs("dev45", dev45);
		const rows = ["baseline", "candidate"].map(
			(key) => read<{ result: Predictions }>(dev45, `predictions/cell-${key}.json`).result.rows,
		);
		const result = scoreReplay("dev45", dev45, cases, (arm, i) => rows[arm][i]);
		assert.equal(result.dataset, "dev45");
		assert.deepEqual(
			[result.matched, result.positives, result.knownCalls, result.completeCases, result.completePositives],
			[90, 30, 147, 43, 28],
		);
		assert.deepEqual(
			[result.base.knownTop3, result.next.knownTop3, result.next.knownSites, result.next.completeTop3],
			[1, 25, 126, 23],
		);
		assert.deepEqual(result.next.strict, { tp: 119, fp: 0, fn: 20 });
		assert.deepEqual(
			result.next.controls.map((c) => [c.total, c.falsePositiveCases]),
			[
				[5, 0],
				[10, 0],
			],
		);
		// A shifted column can keep the same top-three hit. Equality covers every field.
		rows[1][0].sites[0].column++;
		assert.throws(() => scoreReplay("dev45", dev45, cases, (arm, i) => rows[arm][i]), /prediction_drift/);
	},
);

test(
	"seven fixed policies are each checked once per case and both directions use the original menu",
	{ skip: !existsSync(multi) },
	async () => {
		const { cases } = await indexInputs("multi", multi);
		const { cells } = read<{ cells: Predictions[] }>(multi, "grid/observations.json");
		const visited = new Set<Observation>();
		const result = scoreReplay("multi", multi, cases, (arm, i) => {
			const row = cells[arm].rows[i];
			assert(!visited.has(row));
			visited.add(row);
			return row;
		});
		assert.equal(result.dataset, "multi");
		assert.deepEqual(
			[visited.size, result.matched, result.positives, result.knownCalls, result.controls, result.formatPositives],
			[112, 112, 11, 25, 5, 4],
		);
		assert.deepEqual(
			result.fixed.map((p) => p.callTop3),
			[4, 5, 5, 10, 4, 9, 9],
		);
		assert.deepEqual(
			result.fixed.map((p) => p.strict.tp),
			[16, 16, 16, 25, 16, 25, 25],
		);
		assert.deepEqual(
			result.fixed.map((p) => p.formatHits),
			[0, 0, 4, 0, 4, 4, 0],
		);
		assert(result.fixed.every((p) => !p.falseWarnings && !p.controlErrors && !p.strict.fp));
		assert.deepEqual(result.original, { M0: 2, M1: 1 });
		assert.deepEqual(result.reverse, result.original);
		assert.deepEqual(
			result.fixed.map((p) => p.original),
			[0, 0, 2, 1, 2, 3, 1],
		);
		cells[6].rows[15].risk = !cells[6].rows[15].risk;
		assert.throws(() => scoreReplay("multi", multi, cases, (arm, i) => cells[arm].rows[i]), /prediction_drift/);
	},
);
