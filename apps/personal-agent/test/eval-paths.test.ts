// Exercise the paired offline ablation, distinct scoring denominators and read-only replay.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
	loadPathCases,
	type PathResult,
	predictPath,
	preparePathInput,
	replayPaths,
	runPaths,
	scorePaths,
} from "../scripts/evaluation/paths.ts";
import { isolated } from "../scripts/proactive-fixtures.ts";
import { extractChanges } from "../src/extraction.ts";

const rows = loadPathCases();
const prepared = rows.map((row) => {
	const input = preparePathInput(row);
	return { input, changes: input.releases.flatMap((r) => extractChanges(r, input.packageName)) };
});

test("the projection excludes labels, rejects a sealed row and filters the release interval before extraction", () => {
	assert.equal(rows.length, 10);
	const row = structuredClone(rows[0]);
	row.expectedOutcome = rows[1].expectedOutcome;
	row.scenario = row.annotationReason = "not an input";
	assert.deepEqual(preparePathInput(row), prepared[0].input);
	assert.throws(() => preparePathInput({ ...row, split: "holdout" }), /Sealed/);
	const { input, changes } = prepared[5];
	assert.deepEqual(input.outside, [200]);
	assert.deepEqual(
		input.releases.map((r) => r.releaseId),
		[150],
	);
	assert.deepEqual(changes, []);
	assert.equal(predictPath(input, prepared[0].changes).notification, "review");
});

test("match the same export on the same complete index and keep original locations and preference filtering", () => {
	const [a, b, direct, , , , other, , , preference] = prepared;
	assert.deepEqual(a.changes, b.changes);
	const v1 = predictPath(a.input, a.changes, "V1");
	assert.equal(v1.impact, "affected");
	assert.equal(v1.locations[0].importPath, "example-sdk");
	assert.equal(v1.notification, "send");
	const v2 = predictPath(a.input, a.changes);
	assert.equal(v2.impact, "not_found");
	assert.equal(v2.notification, "skip");
	for (const version of ["V1", "V2"] as const) {
		const hit = predictPath(b.input, b.changes, version);
		assert.equal(hit.notification, "send");
		assert.equal(hit.impact, "affected");
		assert.partialDeepStrictEqual(hit.locations[0], {
			file: "src/index.ts",
			line: 1,
			column: 10,
			importPath: "example-sdk/legacy",
			exportName: "parse",
			localName: "parseLegacy",
		});
		assert.equal(predictPath(other.input, other.changes, version).impact, "not_found");
		assert.equal(predictPath(direct.input, direct.changes, version).notification, "send");
		assert.partialDeepStrictEqual(predictPath(preference.input, preference.changes, version), {
			impact: "affected",
			notification: "skip",
		});
	}
});

test("unverified paths and coverage gaps cannot be promoted by the broad query", () => {
	const [, , , symbol, pr, , , barrel, yaml] = prepared;
	assert.deepEqual(yaml.input.range.coverage.gaps, ["unverified_collection"]);
	assert.deepEqual(yaml.input.scanGaps, [{ reason: "excerpt" }]);
	for (const version of ["V1", "V2"] as const) {
		for (const { input, changes } of [symbol, pr, barrel, yaml]) {
			const result = predictPath(input, changes, version);
			assert.equal(result.impact, "uncertain");
			assert.equal(result.notification, "review");
			assert.deepEqual(result.locations, []);
		}
		assert.equal(predictPath(symbol.input, symbol.changes, version).candidates.length, 1);
		assert.equal(predictPath(barrel.input, barrel.changes, version).reason, "incomplete_scan");
		assert.equal(predictPath(pr.input, pr.changes, version).candidates.length, 0);
	}
});

test("failed, missing and abstained positives count against recall while unstarted groups get no score", () => {
	const all = new Map<string, PathResult>(rows.map((row) => [row.caseId, "not_run"]));
	assert.deepEqual(scorePaths(rows, all), { status: "not_run", plan: { cases: 10, upgrades: 9 } });
	all.delete("D01");
	all.set("D02", "failed");
	all.set("D03", predictPath(prepared[2].input, []));
	const score = scorePaths(rows, all);
	assert.equal(score.status, "incomplete");
	assert.equal(score.failed.numerator, 1);
	assert.equal(score.missing, 1);
	assert.equal(score.impact.precision.value, null);
	assert.equal(score.impact.fn, 2);
	assert.equal(score.impact.fnr.value, 1);
	assert.equal(score.impact.explicitMiss.numerator, 0);
	assert.equal(score.confusion.affected.failed, 1);
	assert.equal(score.confusion.affected.uncertain, 1);
	assert.equal(score.confusion.not_found.missing, 1);
	assert.equal(score.impact.correctlyExcluded.numerator, 0);
	const real = scorePaths([rows[8]], new Map([["D09", "failed"]]));
	assert.equal(real.status, "incomplete");
	assert.equal(real.impact.fpr.value, null);
	assert.equal(real.locations.exact.value, null);
});

test("line-level gold rejects extra locations and incorrect aliases, without double counting a duplicate", () => {
	const { input, changes } = prepared[1];
	const base = predictPath(input, changes);
	const [hit] = base.locations;
	const extra = { ...hit, line: 11 };
	for (const [sites, tp, fp, exact, first] of [
		[[hit, hit], 1, 0, 1, 1],
		[[hit, extra], 1, 1, 0, 1],
		[[extra, hit], 1, 1, 0, 0],
		[[{ ...hit, localName: "parse" }], 0, 1, 0, 0],
		[[], 0, 0, 0, 0],
	] as const) {
		const score = scorePaths([rows[1]], new Map([["D02", { ...base, locations: [...sites] }]]));
		assert.equal(score.status, "complete");
		assert.partialDeepStrictEqual(score.locations, {
			tp,
			fp,
			fn: 1 - tp,
			exact: { numerator: exact },
			first: { numerator: first },
		});
	}
	assert.throws(() => scorePaths([rows[0]], new Map([["D01", base]])), /Wrong project snapshot/);
});

test("run all 10 pairs, check Durable V2, pin versions across rollback, then replay without overwriting files", async () => {
	await isolated(async (root) => {
		const directory = join(root, "paths");
		const result = await runPaths(directory);
		assert.equal(result.validPairs, 10);
		assert.equal(result.hostAgrees, 10);
		assert.deepEqual(result.wins, { V1: 0, V2: 1, tied: 7, incomplete: 0 });
		assert.partialDeepStrictEqual(result.V1, {
			impact: { tp: 2, fp: 1, fn: 0, review: { numerator: 4, denominator: 8 } },
			notifications: { falseSend: 1, missed: 0, correct: 8 },
			locations: { tp: 2, fp: 1, fn: 0 },
		});
		assert.partialDeepStrictEqual(result.V2, {
			impact: { tp: 2, fp: 0, fn: 0, coverage: { numerator: 4, denominator: 4 } },
			notifications: { falseSend: 0, missed: 0, correct: 9 },
			locations: { tp: 2, fp: 0, fn: 0 },
		});
		assert.partialDeepStrictEqual(result.pairs[5], {
			excluded: true,
			expectedNotification: "skip",
			suggestionV2: "review",
		});
		assert.partialDeepStrictEqual(result.pairs[8], {
			truth: "uncertain",
			V2: "uncertain",
			reasonMatches: false,
			expectedLevels: ["insufficient", "insufficient"],
			observedLevels: [],
		});
		assert.partialDeepStrictEqual(JSON.parse(readFileSync(join(directory, "switch.json"), "utf8")), {
			scope: "manifest_only",
			events: [
				{ event: "E1", pinned: "V1", active: "V2", impact: "affected" },
				{ event: "E2", pinned: "V2", active: "V1", impact: "not_found" },
				{ event: "E3", pinned: "V1", active: "V1", impact: "affected" },
			],
		});
		assert.deepEqual(await replayPaths(directory), result);
		await assert.rejects(runPaths(directory), { code: "EEXIST" });
		const path = join(directory, "observations.jsonl");
		const observations = readFileSync(path, "utf8").trimEnd().split("\n");
		assert.equal(observations.length, 20);
		observations[1] = observations[0];
		writeFileSync(path, observations.join("\n"));
		await assert.rejects(replayPaths(directory), /digest mismatch/);
	});
});
