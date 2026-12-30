// Counterfactual checks protect the dataset, procedure and denominator, not the score of a new verifier.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { digestFile, finalArchive } from "../scripts/evaluation/final-freeze.ts";
import { reviewRoot } from "../scripts/evaluation/review-freeze.ts";
import { compareGrounded } from "../scripts/grounded/regression.ts";
import { validationRoot } from "../scripts/validation/freeze.ts";

function inventory() {
	return [validationRoot, reviewRoot, finalArchive, join(reviewRoot, "../flash-facts")].flatMap((root) =>
		readdirSync(root, { recursive: true, withFileTypes: true })
			.filter((f) => f.isFile())
			.map((f) => join(f.parentPath, f.name))
			.sort()
			.map((file) => [file, digestFile(file)]),
	);
}

test("offline replay preserves frozen evidence, timeouts, disagreements and old host scores", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected request"));
	const initial = inventory();
	const result = await compareGrounded();
	assert.equal(network.mock.callCount(), 0);
	assert.deepEqual(inventory(), initial);
	assert.equal(result.newRequests, 0);
	assert.equal(result.formalHoldout, "not_run");
	const { synthetic, releases } = result;
	for (const { rows, groups } of Object.values(synthetic)) {
		assert.equal(new Set(rows.map((r) => r.id)).size, 8);
		assert.deepEqual(
			groups.map((g) => g.arm),
			["M0", "M1"],
		);
		for (const group of groups) {
			assert.equal(group.tasks, 4);
			assert.equal(group.requiredLocations, 2);
			const runs = rows.filter((r) => r.arm === group.arm);
			for (const key of ["c5", "c6"] as const) {
				assert.equal(group[key].multiStepComplete, runs.filter((r) => r[key]?.multiStepComplete).length);
				assert.equal(
					group[key].correctLocations,
					runs.filter((r) => r.needsLocation && r[key]?.correctLocation).length,
				);
				assert.equal(
					group[key].falseConfirmations,
					runs.filter((r) => r.expected !== "affected" && r[key]?.impact === "affected").length,
				);
			}
		}
	}
	assert.deepEqual(
		synthetic.validation.groups.map((g) => g.c5.multiStepComplete),
		[0, 0],
	);
	assert.deepEqual(
		synthetic.review.groups.map((g) => g.c5.multiStepComplete),
		[4, 4],
	);
	const failures = synthetic.validation.rows.filter((r) => r.status !== "completed");
	assert.deepEqual(
		failures.map((r) => r.id),
		["S4-M0"],
	);
	assert.equal(failures[0].observedReason, "timeout");
	assert.equal(failures[0].c5, null);
	assert.equal(failures[0].c6, null);
	assert.deepEqual(
		releases.validation.rows.filter((r) => r.pending).map((r) => r.id),
		["P01"],
	);
	assert.deepEqual(
		releases.review.rows.filter((r) => r.pending).map((r) => r.id),
		["P02", "P03"],
	);
	assert.deepEqual(
		releases.final.rows.filter((r) => r.pending).map((r) => r.id),
		["P03"],
	);
	for (const [batch, count] of [
		[releases.validation, 6],
		[releases.review, 3],
		[releases.final, 5],
	] as const) {
		assert.equal(batch.rows.length, 8);
		assert.equal(
			batch.rows.reduce((n, r) => n + r.planned, 0),
			count,
		);
		for (const table of [batch, batch.sensitivity.first, batch.sensitivity.second]) {
			const [rule, raw, c5, c6] = table.arms;
			for (const score of [rule, c5, c6]) assert.equal(score.tp + score.fn, raw.tp + raw.fn);
			assert.equal(c6.tp, raw.tp - table.lost + table.gained);
			assert.equal(c6.tp, c5.tp - table.lostVsC5 + table.gainedVsC5);
			assert.equal(c6.fp, raw.fp - table.wrongRemoved + table.wrongIntroduced);
			assert.equal(table.falseRejectionRate, raw.tp ? table.lost / raw.tp : null);
		}
	}
});
