// Verify scoring against constructed releases only. Nothing in these tests uses the held-out records.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Review, Target } from "../scripts/evaluation/claims.ts";
import type { ResponseRecord } from "../scripts/evaluation/extract-request.ts";
import type { Sample } from "../scripts/evaluation/inputs.ts";
import { metrics } from "../scripts/generalization/metrics.ts";

const empty: Review = { complete: true, targets: [], excluded: [], pending: [] };

function example(releaseId: number, rawBody = "1. Preserve tabs when quoting output.") {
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
	const fields = { changeType: "behavior" as const, exportName: null, importPath: null };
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

test("pair each repository on the same candidate, retain duplicate counts and compute the pooled F1 interval", (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected model request"));
	const positive = example(1);
	assert(positive.record.candidate);
	positive.record.candidate.changes.push({ ...positive.record.candidate.changes[0] });
	const negative = { ...example(2, "1. Preserve spaces when writing output."), review: empty };
	const { primary, rows, bootstrap } = score(positive, negative);
	assert.deepEqual(
		primary.arms.slice(1).map((s) => [s.arm, s.tp, s.fp, s.fn, s.falseAlarms]),
		[
			["B", 1, 2, 0, 1],
			["c7", 0, 0, 1, 0],
			["c8", 1, 1, 0, 1],
		],
	);
	assert.equal(primary.c7.falseRejectionRate, 1);
	assert.equal(primary.c8.falseRejectionRate, 0);
	assert.equal(primary.c8.eliminationRate, 0.5);
	assert.equal(primary.c8.wrongIntroduced, 0);
	assert.equal(primary.recoveredRejections, 1);
	assert.deepEqual(primary.byType, [{ changeType: "behavior", targets: 1, A: 0, B: 1, c7: 0, c8: 1 }]);
	assert.equal(primary.missingC7[0].reason, "rejected");
	assert.deepEqual(primary.missing, []);
	assert.deepEqual(rows[0].effectC8.removed, [1]);
	assert.deepEqual(rows[1].effectC8.introduced, []);
	assert.equal(primary.evidence.uncertain, 2);
	assert.equal(primary.evidence.insufficient, 2);
	assert.equal(primary.evidenceC7.accepted, 0);
	assert.deepEqual(primary.newFalseAlarmIds, [negative.sample.id]);
	assert.equal(primary.delta.gained, 1);
	assert.equal(primary.delta.wrongIntroduced, 1);
	assert.equal(primary.deltaF1, 2 / 3);
	assert.equal(bootstrap.iterations, 5000);
	assert.equal(bootstrap.c8.valid, 5000);
	assert(bootstrap.c7.valid > 3500 && bootstrap.c7.valid < 4000);
	assert.equal(bootstrap.deltaF1.valid, bootstrap.c7.valid);
	assert.equal(bootstrap.deltaF1.estimate, primary.delta.deltaF1);
	assert.equal(bootstrap.deltaF1.lower, 2 / 3);
	assert.equal(bootstrap.deltaF1.upper, 1);
	assert.deepEqual(bootstrap, score(positive, negative).bootstrap);
	assert.equal(network.mock.callCount(), 0);
});

test("the same false alarm count cannot conceal an error in a different release", () => {
	const a = example(1, "1. Fixes #754");
	const b = example(2);
	a.review = empty;
	b.review = empty;
	const { primary } = score(a, b);
	assert.equal(primary.arms[2].fp, 1);
	assert.equal(primary.arms[3].fp, 1);
	assert.deepEqual(primary.clearedFalseAlarmIds, [a.sample.id]);
	assert.deepEqual(primary.newFalseAlarmIds, [b.sample.id]);
	assert.equal(primary.delta.wrongIntroduced, 1);
	assert.equal(primary.delta.wrongRemoved, 1);
	assert.equal(primary.removedErrors[0].id, a.sample.id);
	assert.equal(primary.introducedErrors[0].id, b.sample.id);
});

test("a disputed line is ignored only by consensus, leaving both single-review results reproducible", () => {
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
	assert.equal(result.primary.c8.falseRejectionRate, null);
	assert.equal(result.sensitivity.first.arms[3].tp, 1);
	assert.equal(result.sensitivity.second.arms[3].fp, 1);
	assert.deepEqual(result.bootstrap.deltaF1, { estimate: null, lower: null, upper: null, valid: 0 });
});

test("failed and undispatched targets are misses and failed negatives do not dilute false alarms", () => {
	const rows = [example(1), example(2), example(3), example(4)];
	for (const [i, status] of (["failed", "not_run", "failed"] as const).entries()) {
		rows[i].record = { ...rows[i].record, status, candidate: null, usage: null, httpStatus: null, reason: status };
	}
	rows[2].review = empty;
	rows[3].review = empty;
	const { primary } = score(...rows);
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
	assert.deepEqual(
		primary.missing.map((m) => m.reason),
		["no_output", "no_output"],
	);
	assert.deepEqual(primary.missingC7, primary.missing);
});

test("a wrong field on a target line is distinguished from an omitted line", () => {
	const wrong = example(1),
		absent = example(2);
	assert(wrong.record.candidate && absent.record.candidate);
	wrong.record.candidate.changes[0].exportName = "absent";
	absent.record.candidate.changes = [];
	const { primary, rows } = score(wrong, absent);
	assert.deepEqual(
		primary.missing.map((m) => m.reason),
		["wrong_fields", "missed"],
	);
	assert.deepEqual(rows[0].B.mismatches, [{ index: 0, line: 1, differences: ["evidenceLevel", "exportName"] }]);
	assert.equal(primary.arms[1].fp, 1);
	assert.equal(primary.c8.wrongRemoved, 1);
});

test("mispaired releases, records and labels cannot change the paired denominator", () => {
	const a = example(1),
		b = example(2);
	assert.throws(() => score(a, { ...b, review: a.review }), /Review does not match/);
	assert.throws(() => score(a, { ...b, review: { ...empty, complete: false } }), /Partial review/);
	assert.throws(() => metrics([a.sample], [], [a.review], [a.review], [a.review]));
	assert.throws(() => score(a, { ...b, record: a.record }));
	b.sample.evidence.repository = a.sample.evidence.repository.toUpperCase();
	assert.throws(() => score(a, b), /Multiple samples/);
});
