// Keep archived upstream extraction metrics and independent fallback separate.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sample } from "../scripts/evaluation/inputs.ts";
import { historyScorer, semanticHistory } from "../scripts/npm-p0/semantic-history.ts";

test("both fixed upstream ledgers retain failures and disputed lines without dispatching a request", (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("offline replay attempted a request"));
	const report = semanticHistory();
	assert.equal(network.mock.callCount(), 0);
	assert.equal(report.newRequests, 0);
	assert.equal(report.newCostMicroCny, 0);
	const { batches, overall, sensitivity } = report;
	assert.deepEqual(
		batches.map(({ archive, inputs, completed, targets, c8 }) => [
			archive,
			inputs,
			completed,
			targets,
			c8.tp,
			c8.fp,
			c8.fn,
			c8.unscored,
		]),
		[
			["flash-200", 200, 199, 176, 155, 0, 21, 7],
			["flash-c8-200", 200, 200, 137, 63, 16, 74, 6],
		],
	);
	assert.deepEqual(overall.failures, [{ id: "H017", status: "failed", reason: "timeout" }]);
	assert.equal(overall.pendingLines, 28);
	assert.equal(overall.raw.proposals, 417);
	assert.equal(overall.raw.tp, 276);
	assert.equal(overall.raw.unscored, 23);
	for (const group of [...batches, overall, sensitivity.first, sensitivity.second]) {
		for (const arm of [group.c8, group.c9, group.c10]) {
			assert.equal(arm.tp + arm.fn, group.targets);
			assert.equal(arm.tp, group.raw.tp - arm.rawTargetsLost + arm.rawTargetsGained);
			assert.equal(arm.accepted, arm.tp + arm.fp + arm.unscored);
			assert.equal(arm.accepted, arm.insufficient + arm.symbol_only);
			assert.equal(arm.path_verified, 0);
		}
		for (const delta of [group.c8To9, group.c9To10]) {
			assert.equal(delta.lost, 0);
			assert.equal(delta.wrongIntroduced, 0);
			assert.deepEqual(delta.independentChanged, []);
		}
	}
});

test("a correctly extracted independent symbol cannot rescue a rejected model proposal in the score", () => {
	const repository = "example/cipher";
	const rawBody = "- Deprecated `fold`.";
	const release = {
		releaseId: 12,
		repository,
		rawBody,
		tagName: "v2.0.0",
		releaseUrl: "https://github.com/example/cipher/releases/tag/v2.0.0",
		publishedAt: "2026-01-01T00:00:00Z",
		collectedAt: "2026-01-02T00:00:00Z",
	};
	const sample: Sample = {
		id: "synthetic",
		cohort: "public",
		evidence: {
			packageName: "cipher",
			repository,
			installedVersion: "1.0.0",
			targetVersion: "2.0.0",
			queries: [],
			releases: [{ release, version: "2.0.0", snapshotRef: "a".repeat(64), ref: "r1" }],
		},
	};
	const score = historyScorer(sample, {
		id: sample.id,
		status: "completed",
		reason: null,
		usage: null,
		httpStatus: null,
		durationMs: null,
		candidate: {
			reviewed: ["r1"],
			locations: [],
			changes: [
				{
					releaseId: 12,
					evidenceRef: "r1",
					evidenceSnippet: rawBody,
					changeType: "deprecation",
					exportName: "unfold",
					importPath: null,
				},
			],
		},
	});
	const row = score({
		complete: true,
		excluded: [],
		pending: [],
		targets: [
			{
				releaseId: 12,
				line: 1,
				column: 3,
				changeType: "deprecation",
				exportName: "fold",
				importPath: null,
				evidenceLevel: "symbol_only",
			},
		],
	});
	assert.equal(row.rawScore.fp, 1);
	for (const arm of [row.c8, row.c9, row.c10]) {
		assert.deepEqual(arm.accepted, []);
		assert.equal(arm.independentSymbols.length, 1);
		assert.equal(arm.independentSymbols[0].exportName, "fold");
		assert.equal(arm.score.tp, 0);
		assert.equal(arm.score.fn, 1);
	}
});
