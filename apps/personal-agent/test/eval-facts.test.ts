// Fixed observations stay intact while production tools reconstruct the provenance of every replay.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { compareFacts } from "../scripts/evaluation/compare-facts.ts";
import { digestFile, finalArchive } from "../scripts/evaluation/final-freeze.ts";
import { reviewRoot } from "../scripts/evaluation/review-freeze.ts";

function inventory() {
	return [reviewRoot, finalArchive].map((root) =>
		readdirSync(root, { recursive: true, withFileTypes: true })
			.filter((f) => f.isFile())
			.map((f) => join(f.parentPath, f.name))
			.sort()
			.map((file) => [file, digestFile(file)]),
	);
}

test("counterfactual replay keeps every original observation, citation, disagreement and archived byte", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected request"));
	const before = inventory();
	const result = await compareFacts();
	assert.equal(network.mock.callCount(), 0);
	assert.deepEqual(inventory(), before);
	assert.equal(result.mode, "offline_counterfactual");
	assert.equal(result.newRequests, 0);
	assert.equal(result.formalHoldout, "not_run");
	assert.equal(result.model, "zai-org/GLM-5.3-Flash");

	const { groups, rows } = result.synthetic;
	assert.equal(new Set(rows.map((r) => r.id)).size, 8);
	assert.equal(groups.length, 2);
	for (const group of groups) {
		assert.equal(group.tasks, 4);
		assert.equal(group.observed, 1);
		assert.equal(group.counterfactual, group.tasks);
		assert.equal(group.requiredLocations, 2);
		assert.equal(group.correctLocations, group.requiredLocations);
		assert.equal(group.modelFieldsMatch, 4);
		assert.equal(group.falseConfirmations, 0);
		assert.equal(group.counterfactual, rows.filter((r) => r.arm === group.arm && r.c5.multiStepComplete).length);
	}
	for (const row of rows) {
		assert.equal(row.c5.correctLocation, true);
		assert.equal(row.c5.locations.length, Number(row.needsLocation));
		assert.deepEqual(row.c5.issues, []);
	}

	for (const batch of [result.releases, result.regression]) {
		assert.equal(batch.rows.length, 8);
		assert.equal(batch.lostVsC4, 0);
		assert.equal(batch.lost, 0);
		for (const table of [batch, batch.sensitivity.first, batch.sensitivity.second]) {
			const [model, c4, c5] = table.arms;
			assert.equal(c5.tp + c5.fn, model.tp + model.fn);
			assert.equal(c5.tp, model.tp - table.lost + table.gained);
			assert.equal(c5.tp, c4.tp - table.lostVsC4 + table.gainedVsC4);
			assert.equal(c5.negatives, 3);
			assert.equal(c5.falseAlarms, 0);
		}
	}
	assert.deepEqual(
		result.releases.rows.filter((r) => r.pending).map((r) => r.id),
		["P02", "P03"],
	);
	assert.deepEqual(
		result.releases.rows.flatMap((r) => r.modelErrors),
		["unlocated", "unlocated", "extra"],
	);
	assert.deepEqual(
		result.releases.arms.map((r) => r.tp + r.fn),
		[3, 3, 3],
	);
	assert.equal(result.releases.sensitivity.first.arms[0].tp, 2);
	assert.equal(result.releases.sensitivity.second.arms[0].tp, 3);
	assert.equal(result.releases.gainedVsC4, 3);
	assert.equal(result.releases.gained, 1);
	const [runtime, , fragment] = result.releases.rows;
	assert.deepEqual(runtime.gained, [0]);
	assert.equal(runtime.modelQuotes?.[0], "Node 8+-only");
	assert(runtime.acceptedQuotes?.[0].endsWith("Node 8+-only"));
	assert.notEqual(runtime.modelQuotes[0], runtime.acceptedQuotes?.[0]);
	assert.deepEqual(fragment.acceptedQuotes, []);
	assert.equal(result.regression.arms[1].tp, 5);
});
