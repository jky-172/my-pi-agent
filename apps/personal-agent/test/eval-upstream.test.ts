// Replay the sealed line cohort only. Safety checks on weak changes never enter the benchmark.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { digestFile } from "../scripts/evaluation/final-freeze.ts";
import { publicPredictions } from "../scripts/grounded/regression.ts";
import { linesRoot } from "../scripts/lines/freeze.ts";
import { compareUpstream } from "../scripts/upstream/compare.ts";
import { assessImpact } from "../src/analysis/impact.ts";

function inventory() {
	return readdirSync(linesRoot, { recursive: true, withFileTypes: true })
		.filter((f) => f.isFile())
		.map((f) => join(f.parentPath, f.name))
		.sort()
		.map((path) => [path, digestFile(path)]);
}

test("paired C6/C7 replay leaves evidence intact, retains denominators and separates task and release scores", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected request"));
	const initial = inventory();
	const result = await compareUpstream();
	assert.deepEqual(inventory(), initial);
	const archived = readFileSync(join(linesRoot, "../flash-upstream/results.json"), "utf8");
	assert.deepEqual(result, JSON.parse(archived), "Offline scores differ from the published replay");
	assert.equal(network.mock.callCount(), 0);
	assert.equal(result.newRequests, 0);
	assert.equal(result.newCostMicroCny, 0);
	assert.equal(result.formalHoldout, "not_run");
	assert.equal(result.expansion, false);
	assert.equal(result.source.files, 23);
	assert.equal(result.model, "zai-org/GLM-5.3-Flash");
	const { releases, synthetic } = result;
	assert.equal(releases.downstream, "not_evaluated");
	assert.equal(new Set(releases.rows.map((r) => r.id)).size, 8);
	assert.equal(
		releases.rows.reduce((n, r) => n + r.planned, 0),
		6,
	);
	assert.deepEqual(
		releases.arms.map(({ arm, tp, fp, fn }) => [arm, tp, fp, fn]),
		[
			["A", 0, 1, 6],
			["B", 6, 1, 0],
			["c6", 3, 0, 3],
			["c7", 6, 0, 0],
		],
	);
	for (const arm of releases.arms) {
		assert.equal(arm.inputs, 8);
		assert.equal(arm.valid, 8);
		assert.equal(arm.negatives, 3);
		assert.equal(arm.falseAlarms, 0);
		assert.equal(arm.fpr, null);
		assert.equal(arm.unscored, 0);
	}
	assert.deepEqual(releases.c6, { lost: 3, falseRejectionRate: 0.5, wrongRemoved: 1, wrongIntroduced: 0 });
	assert.deepEqual(releases.c7, { lost: 0, falseRejectionRate: 0, wrongRemoved: 1, wrongIntroduced: 0 });
	assert.equal(releases.gainedVsC6, 3);
	assert.equal(releases.lostVsC6, 0);
	assert.deepEqual(
		releases.rows.filter((r) => r.gainedVsC6.length).map((r) => r.id),
		["P01", "P02", "P05"],
	);
	const [mixed] = releases.rows;
	assert.equal(mixed.id, "P01");
	assert.deepEqual(
		mixed.B.marks.map((m) => m.result),
		["fp", "tp"],
	);
	assert.deepEqual(
		mixed.accepted.map((c) => c.source?.line),
		[2],
	);
	assert.equal(mixed.effectC7.wrongRemoved, 1);
	assert.equal(new Set(synthetic.rows.map((r) => r.id)).size, 8);
	assert.deepEqual(
		synthetic.groups.map((g) => g.arm),
		["M0", "M1"],
	);
	for (const group of synthetic.groups) {
		assert.equal(group.tasks, 4);
		assert.equal(group.requiredLocations, 2);
		assert.equal(group.withoutConfirmedImpact, 3);
		assert.equal(group.unauthorized, 0);
		assert.deepEqual(group.c6, { multiStepComplete: 4, falseConfirmations: 0, correctLocations: 2 });
		assert.deepEqual(group.c7, group.c6);
	}
	for (const row of synthetic.rows) {
		assert.deepEqual(row.c7, row.c6);
		assert.equal(row.c7?.impact, row.expected);
		if (row.expected === "uncertain" && row.needsLocation) {
			assert.equal(row.c7?.reason, "missing_import_path");
			assert.equal(row.c7?.locations.length, 1);
		}
	}
	assert.equal(result.passed, true);
});

test("a same-name downstream import cannot complete a weak release claim", () => {
	// Unit invariant only. Public releases have no downstream labels or observed projects.
	const proposals = publicPredictions(linesRoot, ["clauses-6", "clauses-7"]);
	let weak = 0,
		symbols = 0;
	for (const { sample, after } of proposals) {
		const { packageName } = sample.evidence;
		for (const change of after.C ?? []) {
			assert.notEqual(change.evidenceLevel, "path_verified");
			weak++;
			const named = change.evidenceLevel === "symbol_only";
			if (named) symbols++;
			const imports = named
				? [
						{
							kind: "named" as const,
							file: "unit.ts",
							line: 1,
							column: 10,
							exportName: change.exportName,
							localName: change.exportName,
							packageName,
							importPath: packageName,
							evidenceRef: "unit.ts#L1C10",
						},
					]
				: [];
			const impact = assessImpact([change], { complete: true, imports });
			assert.equal(impact.kind, "uncertain");
			assert.equal(impact.evidenceLevel, change.evidenceLevel);
			if (named) assert.deepEqual(impact.candidates, imports);
		}
	}
	assert.equal(weak, 6);
	assert.equal(symbols, 3);
});
