// Pin the old experiment and compare C8 on the same releases without re-dispatching failed calls.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { classification, type Prediction } from "../scripts/evaluation/claims.ts";
import { digestFile } from "../scripts/evaluation/final-freeze.ts";
import { root } from "../scripts/holdout/screen.ts";
import { changes, compareRegression } from "../scripts/regression/compare.ts";

test("replacing one duplicate FP by a different FP cannot conceal a new error behind a flat total", () => {
	const score = {
		...classification(0, 2, 0),
		missed: [],
		unscored: 0,
		marks: [0, 1].map((index) => ({ index, result: "fp", reason: "extra", target: null })),
	};
	const first: Prediction = {
		releaseId: 1,
		quote: "First change",
		source: { line: 1, column: 1 },
		changeType: "behavior",
		evidenceLevel: "insufficient",
		exportName: null,
		importPath: null,
	};
	for (const replacement of [
		{ ...first, changeType: "breaking" as const },
		{ ...first, source: { line: 2, column: 1 } },
	]) {
		assert.deepEqual(changes(score, score, [first, first], [replacement, first]), {
			lost: [],
			gained: [],
			removed: [1],
			introduced: [0],
		});
	}
});

test("the 200-row regression keeps the frozen candidates, failed call and disputed positions", (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("offline regression attempted to connect"));
	const file = join(root, "wire.jsonl");
	const before = digestFile(file);
	const report = compareRegression();
	const { primary, rows, sensitivity } = report;
	assert.equal(network.mock.callCount(), 0);
	assert.equal(before, digestFile(file));
	assert.equal(report.newRequests, 0);
	assert.equal(report.newCostMicroCny, 0);
	assert.equal(report.expansion, false);
	assert.equal(report.formalHoldout, "not_run");
	assert.equal(report.downstream, "not_evaluated");
	assert.equal(new Set(rows.map((r) => r.repository)).size, 200);
	assert.equal(primary.inputs, 200);
	assert.equal(primary.completed, 199);
	assert.equal(primary.failed, 1);
	const timeout = rows.find((r) => r.status === "failed");
	assert(timeout);
	assert.equal(timeout.reason, "timeout");
	assert.equal(timeout.c8.fn, 1);
	assert.equal(timeout.accepted.length, 0);
	assert.equal(primary.targets, 176);
	assert.equal(primary.positives, 117);
	assert.equal(primary.negatives, 75);
	assert.equal(primary.unknown, 8);
	assert.equal(primary.pendingLines, 13);
	assert.equal(sensitivity.first.targets, 183);
	assert.equal(sensitivity.second.targets, 186);
	assert.deepEqual(
		primary.arms.slice(0, 3).map((a) => [a.arm, a.tp, a.fp, a.fn, a.unscored, a.falseAlarms]),
		[
			["A", 0, 4, 176, 0, 2],
			["B", 155, 64, 21, 10, 28],
			["c7", 73, 13, 103, 7, 10],
		],
	);
	assert.equal(primary.c7.lost, 82);
	assert.equal(primary.c7.wrongRemoved, 51);
	const [, raw, old, current] = primary.arms;
	assert.deepEqual([current.tp, current.fp, current.fn, current.unscored], [155, 0, 21, 7]);
	assert.equal(primary.recoveredRejections, 82);
	assert.equal(current.tp + current.fn, primary.targets);
	assert.equal(current.tp, old.tp + primary.delta.gained - primary.delta.lost);
	assert.equal(current.fp, old.fp - primary.delta.wrongRemoved + primary.delta.wrongIntroduced);
	assert.equal(current.tp, raw.tp - primary.c8.lost + primary.c8.gained);
	assert.equal(current.fp, raw.fp - primary.c8.wrongRemoved + primary.c8.wrongIntroduced);
	assert.equal(primary.evidence.accepted, current.tp + current.fp + current.unscored);
	assert.equal(primary.evidence.unlocated, 0);
	assert.equal(primary.missing.length, current.fn);
	assert.equal(primary.missing.filter((m) => m.reason === "rejected").length, primary.c8.lost);
	assert.equal(primary.evidence.uncertain, primary.evidence.accepted);
	assert.equal(primary.evidence.path_verified, 0);
	// The last proposal on this line is the valid runtime change. Two earlier duplicates cannot shadow it.
	const runtime = rows.find((r) => r.id === "H140");
	assert(runtime);
	assert.deepEqual(
		runtime.raw.map((p) => p.changeType),
		["behavior", "behavior", "breaking"],
	);
	assert.equal(runtime.c7.tp, 0);
	assert.equal(runtime.c8.tp, 1);
	// The same source line supports both deprecated exports and a separate behavioral change.
	const multi = rows.find((r) => r.id === "H179");
	assert(multi);
	assert.equal(multi.c7.tp, 0);
	assert.equal(multi.c8.tp, 3);
	assert.deepEqual(
		multi.accepted.map((p) => p.source?.line),
		[5, 5, 5],
	);
	for (const row of rows) {
		assert.deepEqual(row.delta.introduced, [], row.id);
		assert.deepEqual(row.delta.lost, [], row.id);
		for (const m of row.c8.marks) {
			const claim = row.accepted[m.index];
			if (row.review.pending.some((p) => p.line === claim.source?.line)) assert.equal(m.result, "unscored");
		}
	}
	assert(primary.c8.lost < primary.c7.lost);
	assert.equal(primary.recoveredRejections, primary.c7.lost - primary.c8.lost);
	for (const result of [primary, sensitivity.first, sensitivity.second]) {
		assert.equal(result.delta.lost, result.lostTargets.length);
		assert.equal(result.delta.lost, 0);
		assert.equal(result.delta.wrongRemoved, result.removedErrors.length);
		assert.equal(result.delta.wrongIntroduced, 0);
		assert.deepEqual(result.introducedErrors, []);
		assert.deepEqual(result.newFalseAlarmIds, []);
	}
	assert.equal(report.passed, true);
});
