import assert from "node:assert/strict";
import { test } from "node:test";
import { replay } from "../scripts/npm-p0/week3-claims/replay.ts";

test("signed batch retains the structural rejection, natural miss and separate challenge denominator", async () => {
	const { groups, independent, pending, controlDisagreements } = await replay();
	assert.equal(independent, 0);
	assert.equal(pending, 0);
	assert.deepEqual(controlDisagreements, []);
	const { originals, controls, original, detail } = groups;
	assert.equal(originals.answers, 12);
	assert.equal(originals.affectedProjects, 2);
	assert.equal(originals.eligibleConflicts, 2);
	assert.deepEqual(originals.changedFromScoped, ["EC84AF"]);
	assert.deepEqual(originals.changedFromPrevious, ["EC84AF"]);
	assert.deepEqual(
		originals.results.map((r) => r.eligible.falseBlocks.numerator),
		[5, 5, 4],
	);
	assert.deepEqual(
		originals.results.map((r) => r.combined.shown),
		[5, 5, 6],
	);
	for (const r of originals.results) {
		assert.equal(r.alreadyRejected, 1);
		assert.equal(r.eligible.falseBlocks.denominator, 9);
		assert.deepEqual(r.text.missedConflicts, { numerator: 2, denominator: 3, value: 2 / 3 });
		assert.deepEqual(r.eligible.missedConflicts, { numerator: 1, denominator: 2, value: 0.5 });
		assert.equal(r.combined.conflict.structural, 1);
	}
	assert.equal(original.results[2].eligible.missedConflicts.value, 0);
	assert.equal(detail.results[2].eligible.missedConflicts.value, 1);
	assert.equal(controls.answers, 6);
	for (const r of controls.results) {
		assert.equal(r.alreadyRejected, 0);
		assert.equal(r.eligible.conflict.conflict, 3);
		assert.equal(r.eligible.supported.shown, 3);
	}
});
