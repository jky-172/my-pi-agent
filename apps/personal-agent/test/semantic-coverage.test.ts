// Check fixed historical denominators, exact pairing and separation of later audit notes from scoring.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setupComparison } from "../scripts/npm-p0/coverage-replay.ts";
import { coverageHistory, joinReviews } from "../scripts/npm-p0/semantic-coverage.ts";

test("both immutable ledgers reproduce C10 before comparing fixed proposals under C11", (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected_network"));
	const result = coverageHistory();
	assert.equal(network.mock.callCount(), 0);
	assert.equal(result.newRequests, 0);
	assert.equal(result.newCostMicroCny, 0);
	const { overall, batches, rows, sensitivity, audit, classification } = result;
	assert.equal(rows.length, 400);
	assert.equal(overall.completed, 399);
	assert.deepEqual(overall.failures, [{ id: "H017", status: "failed", reason: "timeout" }]);
	assert.equal(overall.targets, 313);
	assert.equal(overall.pendingLines, 28);
	assert.partialDeepStrictEqual(overall.raw, { proposals: 417, tp: 276, fp: 118, fn: 37, unscored: 23 });
	assert.partialDeepStrictEqual(overall.c10, {
		tp: 218,
		fp: 16,
		fn: 95,
		unscored: 13,
		rawTargetsLost: 58,
		accepted: 247,
	});
	assert.deepEqual(
		batches.map((b) => b.c10.rawTargetsLost),
		[0, 58],
	);
	for (const group of [overall, ...batches, sensitivity.first, sensitivity.second]) {
		const { c10, c11, delta, raw } = group;
		for (const arm of [c10, c11]) {
			assert.equal(arm.falseRejectionRate, arm.rawTargetsLost / raw.tp);
			assert.equal(arm.recall, arm.tp / group.targets);
			assert.equal(arm.precision, arm.tp / (arm.tp + arm.fp));
			assert.equal(arm.tp + arm.fn, group.targets);
			assert.equal(arm.accepted, arm.tp + arm.fp + arm.unscored);
			assert.equal(arm.accepted, arm.insufficient + arm.symbol_only);
			assert.equal(arm.path_verified, 0);
		}
		assert.equal(c11.tp - c10.tp, delta.gained - delta.lost);
		assert.equal(c10.fp, delta.wrongRetained + delta.wrongRemoved);
		assert.equal(c11.fp, delta.wrongRetained + delta.wrongIntroduced);
		assert.equal(c11.unscored - c10.unscored, delta.newUnscored - delta.removedUnscored);
		assert.equal(delta.lost, 0);
		assert.equal(delta.wrongIntroduced, 0);
		assert.equal(delta.newUnscored, 0);
		assert.deepEqual(delta.newFalseAlarmIds, []);
		assert.equal(c11.independentSymbols, c10.independentSymbols);
	}
	assert(overall.c11.rawTargetsLost < overall.c10.rawTargetsLost);
	assert(overall.c11.fp < overall.c10.fp);
	assert.equal(audit.length, 58);
	assert.equal(
		classification.reduce((n, r) => n + r.total, 0),
		58,
	);
	assert.equal(
		classification.reduce((n, r) => n + r.recovered, 0),
		audit.filter((r) => r.recovered).length,
	);
	for (const item of audit) {
		const row = rows.find((r) => r.id === item.id);
		assert(row);
		assert.equal(item.first.split(" ")[0], item.id);
		assert.equal(item.second.split(" ")[0], item.id);
		assert.deepEqual(item.target, row.review.targets[item.index]);
		assert.equal(row.rawScore.marks[item.proposalIndex].target, item.index);
		assert.equal(item.release.rawBody?.split(/\r\n?|\n/)[item.line - 1], item.proposal.evidenceSnippet);
		assert.equal(item.before.kind, "rejected");
		assert.deepEqual(item.before, row.c10.decisions[item.proposalIndex]);
		assert.deepEqual(item.after, row.c11.decisions[item.proposalIndex]);
		assert.equal(item.recovered, !row.c11.score.missed.includes(item.index));
		if (item.recovered) {
			assert.equal(item.category, "verifier");
			assert(item.after.kind === "accepted" && item.after.basis);
			assert.equal(item.after.evidenceLevel, "insufficient");
		}
	}
	for (const { raw, c10, c11 } of rows)
		for (const arm of [c10, c11]) {
			assert.equal(arm.decisions.length, raw.length);
			assert.equal(arm.accepted.length, arm.decisions.filter((d) => d.kind === "accepted").length);
			if (arm.independentSymbols.length) assert.equal(arm.accepted.length, 0);
		}
});

test("both setup-go replies retain their original proposal decisions, usage, impact and independent evidence", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected_network"));
	const { source, runs } = await setupComparison();
	assert.equal(network.mock.callCount(), 0);
	assert.equal(source.length, 7);
	assert.deepEqual(
		runs.map((r) => r.counts.map((c) => [c.proposals, c.accepted, c.independent, c.pathVerified, c.locations])),
		[
			[
				[6, 1, 0, 0, 0],
				[6, 1, 0, 0, 0],
			],
			[
				[9, 0, 1, 0, 0],
				[9, 0, 1, 0, 0],
			],
		],
	);
	for (const { before, after, empty } of runs) {
		assert.deepEqual(after, { ...before, version: "clauses-11" });
		assert.deepEqual(empty.after, { ...empty.before, version: "clauses-11" });
		assert.equal(after.impact.kind, "uncertain");
	}
});

test("new review notes cannot replace a frozen target, alter its score or skip a repeated release", () => {
	const { audit } = coverageHistory();
	const [a, b] = audit;
	assert.equal(a.id, b.id);
	assert.notEqual(a.index, b.index);
	const reviews = [a, b].map(({ id, index, line, category, reason }) => ({ id, index, line, category, reason }));
	const [x, y] = reviews;
	const items = joinReviews([a, b], [[y], [x]]);
	assert.deepEqual(items, [a, b]);
	const alternative = joinReviews([a, b], [[{ ...x, category: "annotation" }, y]]);
	assert.deepEqual(alternative[0].target, a.target);
	assert.equal(alternative[0].recovered, a.recovered);
	assert.throws(() => joinReviews([a, b], [[x]]), /missing_or_duplicate_review/);
	assert.throws(() => joinReviews([a, b], [[x, y, x]]), /missing_or_duplicate_review/);
	assert.throws(() => joinReviews([a], [[x, y]]), /unexpected_review/);
	assert.throws(() => joinReviews([a], [[{ ...x, line: x.line + 1 }]]), /review_line_changed/);
	assert.throws(() => joinReviews([a], [[{ ...x, category: "ignore" }]]), /invalid_review_file/);
	assert.throws(() => joinReviews([a], [[{ ...x, reason: "  " }]]), /invalid_review_file/);
	assert.throws(() => joinReviews([a], [[{ ...x, recovered: true }]]), /invalid_review_file/);
});
