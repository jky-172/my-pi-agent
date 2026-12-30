// Check the archived experiment without repeating provider calls or conditioning success on a higher F1.
import assert from "node:assert/strict";
import { test } from "node:test";
import { replay } from "../scripts/generalization/replay.ts";

test("sealed C7/C8 runs preserve the full denominator, paired decisions, spending and preregistered gates", (t) => {
	const offline = t.mock.method(globalThis, "fetch", () => assert.fail("offline replay connected"));
	const study = replay();
	const { primary, budget, summary, bootstrap } = study;
	assert.equal(offline.mock.callCount(), 0);
	assert.equal(study.downstream, "not_evaluated");
	assert.equal(study.labels, "two_blind_AI_reviews_not_human_gold");
	assert.equal(study.model, "zai-org/GLM-5.3-Flash");
	assert.equal(budget.requests, 200);
	assert.equal(primary.completed + primary.failed, 200);
	assert.equal(primary.notRun, 0);
	assert.equal(study.failures.length, primary.failed);
	assert.equal(primary.unknownReceipts, 200 - budget.knownRequests);
	assert.equal(summary.selected, 200);
	assert.equal(budget.initialMicroCny, 10_100_236);
	assert.equal(budget.budgetUsedMicroCny, 10_100_236 + budget.estimatedMicroCny + 149_914 * primary.unknownReceipts);
	assert(budget.budgetUsedMicroCny <= 20_000_000);
	assert.equal(bootstrap.iterations, 5000);
	assert.equal(bootstrap.unit, "repository");
	assert.equal(bootstrap.deltaF1.estimate, primary.deltaF1);
	for (const sample of [primary, study.sensitivity.first, study.sensitivity.second]) {
		const [, raw, old, next] = sample.arms;
		assert.equal(sample.positives + sample.negatives + sample.unknown, 200);
		assert.equal(sample.targets, next.tp + next.fn);
		assert.equal(sample.targets, old.tp + old.fn);
		assert.equal(next.tp, old.tp + sample.delta.gained - sample.delta.lost);
		assert.equal(next.fp, old.fp + sample.delta.wrongIntroduced - sample.delta.wrongRemoved);
		assert.equal(sample.c8.lost, raw.tp + sample.c8.gained - next.tp);
		assert.equal(sample.c7.lost, raw.tp + sample.c7.gained - old.tp);
		assert.equal(sample.missing.length, next.fn);
		assert.equal(sample.missingC7.length, old.fn);
		assert.equal(sample.evidence.uncertain, sample.evidence.accepted);
		assert.equal(sample.evidenceC7.uncertain, sample.evidenceC7.accepted);
	}
	assert.equal(study.passed, Object.values(study.criteria).every(Boolean));
	for (const row of study.rows) {
		if (row.status !== "completed") {
			assert.deepEqual(row.raw, []);
			assert.equal(row.c7.fn, row.review.targets.length);
			assert.equal(row.c8.fn, row.review.targets.length);
		}
		for (const mark of row.c8.marks) {
			const claim = row.accepted[mark.index];
			if (row.review.pending.some((p) => p.line === claim.source?.line)) assert.equal(mark.result, "unscored");
		}
	}
});
