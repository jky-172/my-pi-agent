// Protect the original scoring rules while tracing each change to a fixed proposal and its source.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bindingHistory, bindingSetup } from "../scripts/npm-p0/semantic-binding.ts";

test("C12 preserves all C11 hits, abstentions and evidence levels on each original scoring set", (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected_network"));
	const { overall, batches, sensitivity, rows, newRequests, newCostMicroCny } = bindingHistory();
	assert.equal(network.mock.callCount(), 0);
	assert.equal(newRequests, 0);
	assert.equal(newCostMicroCny, 0);
	assert.equal(rows.length, 400);
	assert.equal(new Set(rows.map((r) => r.repository)).size, 400);
	assert.equal(overall.completed, 399);
	assert.deepEqual(overall.failures, [{ id: "H017", status: "failed", reason: "timeout" }]);
	assert.equal(overall.targets, 313);
	assert.equal(overall.pendingLines, 28);
	assert.partialDeepStrictEqual(overall.raw, { proposals: 417, tp: 276, fp: 118, fn: 37, unscored: 23 });
	assert.partialDeepStrictEqual(overall.c11, { tp: 260, fp: 4, fn: 53, rawTargetsLost: 16, unscored: 13 });
	assert.equal(overall.delta.wrongRemoved, overall.c11.fp);
	assert.equal(overall.delta.gained, 1);
	assert.equal(overall.c12.rawTargetsLost, overall.c11.rawTargetsLost - overall.delta.gained);
	assert.equal(overall.c12.fp, 0);
	assert.deepEqual(batches[0].c12, batches[0].c11);
	for (const group of [overall, ...batches, sensitivity.first, sensitivity.second]) {
		const { c11, c12, delta } = group;
		assert.equal(delta.lost, 0);
		assert.equal(delta.wrongIntroduced, 0);
		assert.equal(delta.newUnscored, 0);
		assert.equal(delta.removedUnscored, 0);
		assert.deepEqual(delta.newFalseAlarmIds, []);
		assert.equal(c12.tp, c11.tp + delta.gained);
		assert.equal(c12.fp, c11.fp - delta.wrongRemoved);
		assert.equal(c12.tp + c12.fn, group.targets);
		assert.equal(c12.precision, c12.tp / (c12.tp + c12.fp));
		assert.equal(c12.recall, c12.tp / group.targets);
		assert.equal(c12.falseRejectionRate, c12.rawTargetsLost / group.raw.tp);
		assert.equal(c12.accepted, c12.tp + c12.fp + c12.unscored);
		assert.equal(c12.path_verified, 0);
		assert.equal(c12.independentSymbols, 0);
	}
	// The single-reader labels still have errors. Their totals must not be replaced by consensus.
	assert(sensitivity.first.c12.fp > 0 && sensitivity.second.c12.fp > 0);
	for (const { c11, c12, raw } of rows) {
		assert.equal(c12.decisions.length, raw.length);
		assert.deepEqual(
			c12.accepted.filter((a) => a.evidenceLevel !== "insufficient"),
			c11.accepted.filter((a) => a.evidenceLevel !== "insufficient"),
		);
		assert.deepEqual(c12.independentSymbols, c11.independentSymbols);
	}
});

test("each unresolved verifier miss and each false positive retains the original line, reviews and two decisions", () => {
	const { audit, overall, rows } = bindingHistory();
	const wrong = audit.filter((a) => a.kind === "false_positive");
	assert.equal(wrong.length, overall.c11.fp);
	assert.equal(audit.length, wrong.length + 1);
	assert.equal(wrong.flatMap((a) => a.targets).length, 5);
	for (const item of audit) {
		const { id, line, release, proposal, proposalIndex, candidate, targets, before, after, decisions } = item;
		const row = rows.find((r) => r.id === id);
		assert(row && release.rawBody);
		const lines = release.rawBody.split(/\r\n?|\n/);
		assert(item.resolved);
		assert.equal(item.first.split(" ")[0], id);
		assert.equal(item.second.split(" ")[0], id);
		assert.deepEqual(item.review, row.review);
		assert.deepEqual(
			targets,
			row.review.targets.filter((t) => t.line === line),
		);
		assert.deepEqual(proposal, candidate.changes[proposalIndex]);
		assert.equal(proposal.releaseId, release.releaseId);
		assert.equal(proposal.evidenceSnippet, lines[line - 1]);
		assert.equal(proposal.exportName, null);
		assert.equal(proposal.importPath, null);
		assert.deepEqual(before.decision, row.c11.decisions[proposalIndex]);
		assert.deepEqual(after.decision, row.c12.decisions[proposalIndex]);
		assert.deepEqual(decisions.c11, row.c11.decisions);
		assert.deepEqual(decisions.c12, row.c12.decisions);
		if (item.kind === "false_positive") {
			assert.equal(before.mark?.reason, "wrong_fields");
			assert.equal(before.decision.kind, "accepted");
			assert(after.decision.kind === "rejected");
			assert.equal(after.decision.reason, "missing_behavior_subject");
			assert.deepEqual(
				after.decision.subjects,
				targets.map((t) => t.exportName),
			);
			assert.equal(after.prediction, null);
			assert.equal(after.mark, null);
			for (const target of targets) assert(row.c12.score.missed.includes(row.review.targets.indexOf(target)));
		} else {
			assert.equal(before.decision.kind, "rejected");
			assert(after.decision.kind === "accepted" && after.decision.qualification);
			const q = after.decision.qualification;
			assert.equal(q.line, line + 1);
			assert.equal(q.text, lines[q.line - 1].slice(q.column - 1));
			assert.equal(after.prediction?.source?.line, line);
			assert.equal(after.prediction?.source?.column, targets[0].column);
			assert.equal(after.prediction?.changeType, "breaking");
			assert.equal(after.prediction?.evidenceLevel, "insufficient");
			assert.equal(after.mark?.target, row.rawScore.marks[proposalIndex].target);
			const second = candidate.changes.findIndex((c) => c.evidenceSnippet === lines[q.line - 1]);
			assert(second >= 0 && second !== proposalIndex);
			assert.deepEqual(decisions.c12[second], { kind: "rejected", reason: "qualification_only" });
			assert.equal(row.c12.accepted.length, 1);
		}
	}
});

test("both setup-go submissions and empty controls retain their decisions, usage and independent fallback", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected_network"));
	const { runs, source } = await bindingSetup();
	assert.equal(network.mock.callCount(), 0);
	assert.equal(source.length, 7);
	assert.deepEqual(
		runs.map((r) => r.counts[1]).map((c) => [c.proposals, c.accepted, c.independent, c.pathVerified, c.locations]),
		[
			[6, 1, 0, 0, 0],
			[9, 0, 1, 0, 0],
		],
	);
	for (const { before, after, empty, originalReplay } of runs) {
		assert.equal(originalReplay, "matched");
		assert.equal(before.version, "clauses-11");
		assert.deepEqual(after, { ...before, version: "clauses-12" });
		assert.deepEqual(empty.after, { ...empty.before, version: "clauses-12" });
		assert.equal(empty.after.decisions.length, 0);
		assert.equal(empty.after.changes.length, 1);
		assert.equal(after.impact.kind, "uncertain");
	}
});
