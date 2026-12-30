// Verify scoring against constructed releases only. Nothing in these tests uses the held-out records.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Review, Target } from "../scripts/evaluation/claims.ts";
import type { ResponseRecord } from "../scripts/evaluation/extract-request.ts";
import type { Sample } from "../scripts/evaluation/inputs.ts";
import { metrics } from "../scripts/holdout/metrics.ts";

const empty: Review = { complete: true, targets: [], excluded: [], pending: [] };

function example(releaseId: number, rawBody = "1. Declared Node >= 18 in package.json") {
	const id = `test-${releaseId}`;
	const repository = `synthetic/${id}`;
	const release = {
		repository,
		releaseId,
		rawBody,
		tagName: "v2.0.0",
		releaseUrl: `https://example.invalid/${repository}/releases/tag/v2.0.0`,
		publishedAt: "2026-05-01T00:00:00Z",
		collectedAt: "2026-05-02T00:00:00Z",
	};
	const sample: Sample = {
		id,
		cohort: "public",
		evidence: {
			repository,
			packageName: id,
			installedVersion: "1.0.0",
			targetVersion: "2.0.0",
			queries: [],
			releases: [{ ref: "r1", version: "2.0.0", release, snapshotRef: "1".repeat(64) }],
		},
	};
	const position = { releaseId, line: 1, column: 4 };
	const fields = { changeType: "breaking" as const, exportName: null, importPath: null };
	const target: Target = { ...fields, ...position, evidenceLevel: "insufficient" };
	const review: Review = { ...empty, targets: [target] };
	const record: ResponseRecord = {
		id,
		status: "completed",
		reason: null,
		httpStatus: 200,
		durationMs: 10,
		usage: { input: 10, output: 10, total: 20 },
		candidate: {
			reviewed: ["r1"],
			locations: [],
			changes: [{ ...fields, evidenceRef: "r1", releaseId, evidenceSnippet: rawBody }],
		},
	};
	return { sample, record, review, position };
}

function score(...entries: ReturnType<typeof example>[]) {
	const labels = entries.map((e) => e.review);
	return metrics(
		entries.map((e) => e.sample),
		entries.map((e) => e.record),
		labels,
		labels,
		labels,
	);
}

test("numbered lines preserve an inherited FP, count a removed duplicate once and keep paired denominators", () => {
	const positive = example(1);
	assert(positive.record.candidate);
	positive.record.candidate.changes.push({ ...positive.record.candidate.changes[0] });
	const negative = { ...example(2, "2. Declared Node >= 20 in package.json"), review: empty };
	const { primary, criteria, rows, bootstrap } = score(positive, negative);
	assert.equal(primary.targets, 1);
	assert.equal(primary.positives, 1);
	assert.equal(primary.negatives, 1);
	assert.deepEqual(
		primary.arms.slice(1).map((s) => [s.arm, s.tp, s.fp, s.fn, s.falseAlarms]),
		[
			["B", 1, 2, 0, 1],
			["c6", 0, 0, 1, 0],
			["c7", 1, 1, 0, 1],
		],
	);
	assert.equal(primary.c6.lost, 1);
	assert.equal(primary.c6.falseRejectionRate, 1);
	assert.equal(primary.c7.lost, 0);
	assert.equal(primary.c7.wrongIntroduced, 0);
	assert.equal(primary.c7.wrongRemoved, 1);
	assert.equal(primary.c7.eliminationRate, 0.5);
	assert.equal(primary.wrongIntroducedVsC6, 1);
	assert.equal(primary.gainedVsC6, 1);
	assert.deepEqual(rows[0].effectC7.removed, [1]);
	assert.deepEqual(rows[1].effectC7.introduced, []);
	assert.equal(criteria.noIntroducedErrors, true);
	assert.equal(criteria.noNegativeFalseAlarms, false);
	assert.equal(primary.deltaF1, 2 / 3);
	assert.equal(bootstrap.iterations, 5000);
	assert.equal(bootstrap.c7.valid, 5000);
	assert(bootstrap.c6.valid > 3500 && bootstrap.c6.valid < 4000);
	assert.equal(bootstrap.deltaF1.valid, bootstrap.c6.valid);
	assert.equal(bootstrap.deltaF1.lower, 2 / 3);
	assert.equal(bootstrap.deltaF1.upper, 1);
	assert.deepEqual(bootstrap, score(positive, negative).bootstrap);
});

test("a reviewer disagreement withholds only that line and sensitivity uses the unchanged predictions", () => {
	const { sample, record, review, position } = example(1);
	const pending = { ...empty, pending: [position] };
	const result = metrics([sample], [record], [review], [empty], [pending]);
	assert.equal(result.primary.pendingLines, 1);
	assert.equal(result.primary.pendingReleases, 1);
	assert.equal(result.primary.unknown, 1);
	assert.equal(result.primary.negatives, 0);
	assert.equal(result.primary.arms[3].unscored, 1);
	assert.equal(result.primary.arms[3].fp, 0);
	assert.equal(result.primary.arms[3].f1, null);
	assert.equal(result.primary.c7.falseRejectionRate, null);
	assert.equal(result.sensitivity.first.arms[3].tp, 1);
	assert.equal(result.sensitivity.second.arms[3].fp, 1);
	assert.deepEqual(result.bootstrap.deltaF1, { estimate: null, lower: null, upper: null, valid: 0 });
	assert.equal(result.passed, false);
});

test("failed and undispatched positives are misses, and failed negatives never dilute valid-only false alarms", () => {
	const rows = [example(1), example(2), example(3), example(4)];
	for (const [i, status] of (["failed", "not_run", "failed"] as const).entries()) {
		rows[i].record = { ...rows[i].record, status, candidate: null, usage: null, httpStatus: null, reason: status };
	}
	rows[2].review = empty;
	rows[3].review = empty;
	const { primary, criteria } = score(...rows);
	assert.deepEqual(
		[primary.dispatched, primary.completed, primary.failed, primary.notRun, primary.unknownReceipts],
		[3, 1, 2, 1, 2],
	);
	assert.equal(primary.arms[0].valid, 4);
	for (const arm of primary.arms.slice(1)) {
		assert.equal(arm.valid, 1);
		assert.equal(arm.fn, 2);
		assert.equal(arm.negatives, 2);
		assert.equal(arm.validNegatives, 1);
		assert.equal(arm.fpr, null);
	}
	assert.equal(primary.arms[3].falseAlarmRate, 1);
	assert.equal(criteria.allCompleted, false);
	assert.equal(criteria.rawTarget, false);
	assert.equal(criteria.fullCohort, false);
});

test("a proposal with multiple wrong fields counts as one FP and one miss", () => {
	const entry = example(5);
	assert(entry.record.candidate);
	const claim = entry.record.candidate.changes[0];
	claim.exportName = "node";
	claim.changeType = "behavior";
	const { primary, rows } = score(entry);
	const raw = primary.arms[1];
	assert.equal(raw.fp, 1);
	assert.equal(raw.fn, 1);
	assert.equal(raw.wrongFields, 1);
	assert.deepEqual(raw.fieldErrors, { changeType: 1, evidenceLevel: 1, exportName: 1, importPath: 0 });
	assert.deepEqual(rows[0].B.mismatches, [
		{ index: 0, line: 1, differences: ["changeType", "evidenceLevel", "exportName"] },
	]);
	assert.equal(primary.c7.wrongRemoved, 1);
});

test("a swapped release, missing record or duplicate repository cannot change the paired sample", () => {
	const a = example(1),
		b = example(2);
	assert.throws(() => score(a, { ...b, review: a.review }), /Review does not match/);
	assert.throws(() => metrics([a.sample], [], [a.review], [a.review], [a.review]));
	b.sample.evidence.repository = a.sample.evidence.repository.toUpperCase();
	assert.throws(() => score(a, b), /Multiple samples/);
});
