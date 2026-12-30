// Audit boundaries and full paired regression. Historical loss and sensitivity are different denominators.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bindFindings, disputeHistory, readOpinions } from "../scripts/npm-p0/semantic-disputes.ts";

test("opinion identity includes the release, target, proposal and exact start column", () => {
	const a = {
		id: "sample",
		index: 1,
		proposalIndex: 0,
		priorCategory: "insufficient",
		target: { line: 3, column: 5, releaseId: 31 },
	};
	const b = { ...a, index: 2, proposalIndex: 1 };
	const row = {
		id: a.id,
		index: a.index,
		proposalIndex: a.proposalIndex,
		category: a.priorCategory,
		...a.target,
		finding: "observable_result",
		reason: "Missing condition",
		boundary: "Need an outcome",
	};
	const second = { ...row, index: b.index, proposalIndex: b.proposalIndex };
	assert.deepEqual(bindFindings([a, b], [second, row]), [row, second]);
	for (const input of [
		[row],
		[row, row],
		[row, second, { ...row, index: 9 }],
		[row, { ...second, reason: " " }],
		[row, { ...second, ownerApproved: true }],
	]) {
		assert.throws(() => bindFindings([a, b], input));
	}
	for (const change of [
		{ releaseId: 30 },
		{ line: 2 },
		{ column: 4 },
		{ proposalIndex: 2 },
		{ category: "annotation" },
	])
		assert.throws(() => bindFindings([a], [{ ...row, ...change }]), /target_changed/);
});

test("frozen consensus, independent re-reading and disputed predictions stay separately reproducible", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected_network"));
	const { summary, rows, audit, changed, regressions, setup } = await disputeHistory();
	assert.equal(network.mock.callCount(), 0);
	assert.equal(summary.newRequests, 0);
	assert.equal(summary.newCostMicroCny, 0);
	assert.equal(summary.ownerApproved, false);
	const { overall, candidateOnly, sensitivity } = summary;
	assert.equal(new Set(rows.map((r) => r.repository)).size, 400);
	assert.equal(overall.completed, 399);
	assert.deepEqual(overall.failures, [{ id: "H017", status: "failed", reason: "timeout" }]);
	assert.equal(overall.targets, 313);
	assert.equal(overall.pendingLines, 28);
	assert.partialDeepStrictEqual(overall.raw, { proposals: 417, tp: 276, fp: 118, fn: 37, unscored: 23 });
	assert.partialDeepStrictEqual(overall.c12, { tp: 261, fp: 0, fn: 52, rawTargetsLost: 15, unscored: 13 });
	assert.partialDeepStrictEqual(overall.c13, { tp: 259, fp: 0, fn: 54, rawTargetsLost: 17, unscored: 13 });
	assert.equal(overall.delta.lost, 2);
	assert.equal(overall.delta.gained, 0);
	assert.equal(regressions.length, overall.delta.lost);
	for (const r of regressions) {
		assert(!audit.some((a) => a.id === r.id && a.index === r.index));
		assert.equal(r.before.kind, "accepted");
		assert.equal(r.after.kind, "rejected");
		assert.equal(r.proposal.releaseId, r.target.releaseId);
	}
	for (const group of [overall, ...summary.batches, sensitivity.first, sensitivity.second, candidateOnly]) {
		assert.equal(group.delta.wrongIntroduced, 0);
		assert.equal(group.delta.newUnscored, 0);
		assert.equal(group.delta.removedUnscored, 0);
		assert.equal(group.c13.tp + group.c13.fn, group.targets);
		assert.equal(group.c13.rawTargetsLost, group.c12.rawTargetsLost + group.delta.lost);
		assert.equal(group.c13.path_verified, 0);
		assert.equal(group.c13.recall, group.c13.tp / group.targets);
		assert.equal(group.c13.falseRejectionRate, group.c13.rawTargetsLost / group.raw.tp);
	}
	assert(sensitivity.first.c13.fp > 0 && sensitivity.second.c13.fp > 0);
	assert.equal(audit.length, overall.c12.rawTargetsLost);
	assert.equal(audit.filter((r) => r.priorCategory === "annotation").length, 5);
	assert.equal(audit.filter((r) => r.priorCategory === "insufficient").length, 10);
	assert.equal(audit.filter((r) => r.reading.matches).length, 12);
	for (const r of audit) {
		const row = rows.find((x) => x.id === r.id);
		assert(row);
		assert.equal(r.ownerApproved, false);
		assert(row.c12.vsRaw.lost.includes(r.index) && row.c13.vsRaw.lost.includes(r.index));
		assert.deepEqual(row.review.targets[r.index], r.target);
		assert.deepEqual(r.proposal, r.candidate.changes[r.proposalIndex]);
		assert.equal(r.proposal.evidenceSnippet, r.item.release.rawBody.split(/\r\n?|\n/)[r.target.line - 1]);
		assert.equal(row.rawScore.marks[r.proposalIndex].target, r.index);
		assert.deepEqual(r.reading.c.review, r.reading.d.review);
		assert.equal(r.reading.pending, false);
		assert.equal(r.c13.kind, "rejected");
		assert.equal(r.reading.excluded, r.finding.finding === "erratum");
	}
	const items = new Map(audit.map((r) => [r.id, r.item]));
	const opinions = audit.map((r) => r.reading.d.text);
	assert.throws(() => readOpinions(items, opinions.slice(1).join("\n")), /missing_release/);
	assert.throws(() => readOpinions(items, [...opinions, opinions[0]].join("\n")), /duplicate_release/);
	assert.throws(() => readOpinions(items, `${opinions.join("\n")}\nUnknown - | sample`), /unknown_or_duplicate/);
	assert.throws(() => readOpinions(items, `${audit[0].id} 99999:behavior | invalid`));
	assert.equal(changed.length, 3);
	assert.equal(candidateOnly.targets, overall.targets - changed.length);
	assert.equal(candidateOnly.negatives, overall.negatives + changed.length);
	assert.equal(candidateOnly.pendingLines, overall.pendingLines);
	assert.equal(candidateOnly.raw.fp, overall.raw.fp + changed.length);
	for (const scenario of changed) {
		const original = rows.find((r) => r.id === scenario.id);
		assert(original);
		assert.equal(original.review.targets.length, 1);
		assert.deepEqual(scenario.review.targets, []);
		assert.equal(original.rawScore.tp, 1);
		assert.equal(scenario.rawScore.fp, 1);
		assert.deepEqual(scenario.raw, original.raw);
		assert.deepEqual(scenario.c12.decisions, original.c12.decisions);
		assert.deepEqual(scenario.c13.decisions, original.c13.decisions);
	}
	assert.equal(setup.source.length, 7);
	assert.deepEqual(
		setup.runs
			.map((r) => r.counts[1])
			.map((c) => [c.proposals, c.accepted, c.independent, c.pathVerified, c.locations]),
		[
			[6, 1, 0, 0, 0],
			[9, 0, 1, 0, 0],
		],
	);
	for (const { originalReplay, before, after, empty } of setup.runs) {
		assert.equal(originalReplay, "matched");
		assert.equal(before.version, "clauses-12");
		assert.deepEqual(after, { ...before, version: "clauses-13" });
		assert.equal(after.impact.kind, "uncertain");
		assert.deepEqual(empty.after, { ...empty.before, version: "clauses-13" });
		assert.equal(empty.after.changes.length, 1);
	}
});
