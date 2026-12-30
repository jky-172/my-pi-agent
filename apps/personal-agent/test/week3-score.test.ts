// Synthetic cases keep the downstream scoring checks separate from the six real upgrades.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type Claim,
	type Group,
	type Label,
	type Prediction,
	type ScoreInput,
	type Site,
	score,
} from "../scripts/npm-p0/week3/score.ts";

const call: Site = {
	file: "src/use.ts",
	line: 12,
	column: 5,
	kind: "call",
	entry: "sdk/legacy",
	exportName: "parse",
	members: ["sync"],
};
const other = { ...call, line: 13 };
const binding: Site = { ...call, kind: "import", line: 1, members: [] };
const diagnostic: Site = { ...binding, kind: "diagnostic", entry: "", exportName: "" };
const versions = { from: "1.0.0", to: "2.0.0" };

function input(caseId: string): ScoreInput {
	return { caseId, upstream: "sdk/source", ...versions };
}

function answer(caseId: string): Label {
	return {
		caseId,
		sites: [call],
		complete: ["call"],
		outcome: "regression",
		independent: true,
		review: "signed",
		evidence: [{ check: `${caseId}-delta`, decisions: ["risk"], sites: [call] }],
	};
}

function predict(caseId: string, group: Group, sites: Site[]): Prediction {
	return {
		caseId,
		group,
		status: "completed",
		sites,
		decision: "unknown",
		reason: null,
		ms: 1,
		microCny: 0,
		claims: [],
	};
}

function assess(sites: Site[], label: Label = answer("one")) {
	const result = score([input("one")], [predict("one", "B", sites)], [label]);
	const group = result.groups.find((g) => g.group === "B");
	const calls = group?.top3.find((s) => s.kind === "call");
	assert(calls);
	return calls;
}

test("hand calculation: each arm finds one of two different calls, one gain cancels one loss", (t) => {
	// B has one true positive, one extra, one miss. C has one true positive, no extras, one miss.
	const expected = {
		cases: 2,
		eligible: 2,
		wins: 1,
		ties: 0,
		losses: 1,
		net: 0,
		deltaMicroCny: 14,
		microCnyPerNetHit: null,
	};
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("offline scoring connected"));
	const rows = [
		predict("one", "B", [call, call]),
		predict("two", "B", [other]),
		{ ...predict("one", "C", []), microCny: 7 },
		{ ...predict("two", "C", [call]), microCny: 7 },
	];
	const result = score(["one", "two"].map(input), rows, ["two", "one"].map(answer));
	const pair = result.pairs.find((p) => p.pair === "C/B");
	assert(pair);
	assert.partialDeepStrictEqual(pair.common, expected);
	assert.deepEqual(pair.planned, pair.common);
	assert.deepEqual(
		pair.rows.map((r) => r.result),
		["loss", "win"],
	);
	assert.deepEqual(pair.rows[0].lostSites, [call]);
	assert.deepEqual(pair.rows[1].gainedSites, [call]);
	assert.partialDeepStrictEqual(result.groups.find((g) => g.group === "B")?.strict, {
		tp: 1,
		fp: 1,
		fn: 1,
		precision: 0.5,
		recall: 0.5,
		f1: 0.5,
	});
	assert.partialDeepStrictEqual(result.groups.find((g) => g.group === "C")?.strict, {
		tp: 1,
		fp: 0,
		fn: 1,
		precision: 1,
		recall: 0.5,
		f1: 2 / 3,
	});
	assert.equal(network.mock.callCount(), 0);
});

test("a line hit cannot prove the old binding, subpath, original export, column or member chain", () => {
	for (const changed of [
		{ entry: "sdk" },
		{ column: 6 },
		{ exportName: "parseAlias" },
		{ members: [] },
		{ members: ["async"] },
	]) {
		const result = assess([{ ...call, ...changed }]);
		assert.equal(result.rate.value, 1);
		assert.partialDeepStrictEqual(result.strict, { tp: 0, fp: 1, fn: 1 });
	}
	for (const wrong of [other, { ...call, file: "test/use.ts" }]) {
		const result = assess([wrong]);
		assert.equal(result.rate.value, 0);
		assert.equal(result.strict?.tp, 0);
	}
	const alias = { ...call, column: 23, entry: "sdk/other" };
	const two = assess([alias, call, alias], { ...answer("one"), sites: [call, alias] });
	assert.partialDeepStrictEqual(two.strict, { tp: 2, fp: 0, fn: 0 });
	assert.equal(two.rate.numerator, 1);
});

test("duplicates and a member on the same line use one rank; fourth place misses Top-3 but not the full pool", () => {
	const member: Site = { ...other, kind: "member", column: 10 };
	const first = [binding, other, other, member];
	assert.equal(assess([...first, call]).rate.value, 1);
	const fourth = assess([...first, { ...other, line: 14 }, call]);
	assert.equal(fourth.rate.value, 0);
	assert.equal(fourth.strict?.tp, 1);
	for (const sites of [[], [binding], [{ ...call, kind: "import" as const }], [member]]) {
		const result = assess(sites);
		assert.equal(result.rate.value, 0);
		assert.equal(result.strict?.fn, 1);
	}
});

test("non-exhaustive targets can report known hits only; a complete empty set has no precision, recall or F1", () => {
	const partial = assess([other, call], { ...answer("one"), complete: [] });
	assert.equal(partial.strict, null);
	assert.deepEqual(partial.rate, { numerator: 0, denominator: 0, value: null });
	assert.deepEqual(partial.partial, { cases: 1, knownTop: 1, known: 1 });
	const negative = assess([], { ...answer("one"), sites: [] });
	assert.partialDeepStrictEqual(negative.strict, { precision: null, recall: null, f1: null });
	assert.equal(assess([call], { ...answer("one"), sites: [] }).strict?.fp, 1);
});

test("A scores imports only; diagnostic lines are separate from calls and do not earn strict credit", () => {
	const labels: Label[] = [
		{ ...answer("one"), complete: ["call", "import", "diagnostic"], sites: [call, binding, diagnostic] },
	];
	const result = score(
		[{ ...input("one"), tsNamed: true }],
		[
			predict("one", "A", [binding]),
			predict("one", "B", [binding, call]),
			predict("one", "D", [{ ...diagnostic, column: 1 }]),
			predict("one", "E", [call]),
		],
		labels,
	);
	const a = result.groups.find((g) => g.group === "A");
	const d = result.groups.find((g) => g.group === "D");
	assert.deepEqual(
		a?.top3.map((s) => s.kind),
		["import"],
	);
	assert.equal(a?.strict?.tp, 1);
	assert.equal(d?.strict, null);
	assert.equal(d?.top3[0].rate.value, 1);
	assert.equal(result.pairs.find((p) => p.pair === "E/D")?.common.losses, 1);
	assert.equal(result.pairs.find((p) => p.pair === "B/A")?.tsNamed?.ties, 1);
});

test("timeouts, failed, absent, skipped and empty predictions remain misses; common support still includes failures", () => {
	const ids = ["timeout", "failed", "missing", "not_run", "empty"];
	const rows: Prediction[] = [
		...ids.map((id) => predict(id, "B", [call])),
		{ ...predict("timeout", "C", [call]), status: "timeout", ms: 300000, microCny: null },
		{ ...predict("failed", "C", []), status: "failed" },
		{ ...predict("not_run", "C", []), status: "not_run" },
		predict("empty", "C", []),
	];
	const result = score(ids.map(input), rows, ids.map(answer));
	assert.partialDeepStrictEqual(
		result.groups.find((g) => g.group === "C"),
		{
			planned: 5,
			timeout: 1,
			failed: 1,
			missing: 1,
			notRun: 1,
			completed: 1,
			impact: { missed: 5, coverage: { value: 0 } },
			strict: { fn: 5 },
		},
	);
	const pair = result.pairs.find((p) => p.pair === "C/B");
	assert.equal(pair?.planned.losses, 5);
	assert.partialDeepStrictEqual(pair?.common, { cases: 3, bothCompleted: 1, losses: 3, deltaMicroCny: null });
});

test("shared logs do not certify independent outcomes; forced guesses and false confirmations have separate counts", () => {
	const ids = ["broken", "passes", "shared", "insufficient"];
	const labels = ids.map(answer);
	labels[1].outcome = "passed";
	labels[2].independent = false;
	labels[3].outcome = "insufficient";
	const rows = ids.flatMap((id): Prediction[] => [
		{ ...predict(id, "B", [call]), decision: "risk" },
		{ ...predict(id, "D", [diagnostic]), decision: "unknown" },
		{ ...predict(id, "E", [diagnostic]), decision: "regression" },
	]);
	const result = score(ids.map(input), rows, labels);
	for (const group of ["B", "E"]) {
		assert.partialDeepStrictEqual(result.groups.find((g) => g.group === group)?.impact, {
			regression: { total: 1, positive: 1 },
			passed: { total: 1, positive: 1 },
			sharedOnly: 1,
			forced: 1,
			falseConfirmations: 1,
			coverage: { numerator: 2, denominator: 2, value: 1 },
		});
	}
	assert.equal(result.pairs.find((p) => p.pair === "E/D")?.common.extraFalseConfirmations, 1);
	const shared = score([input("shared")], [], [labels[2]]);
	assert(shared.groups.every((g) => g.impact.coverage.value === null && g.impact.recall.value === null));
});

test("claims must cite this version, project, position and supporting decision, with no blanket coverage", () => {
	const claim: Claim = { ...versions, site: call, check: "one-delta", scope: "static", decision: "risk" };
	const prediction: Prediction = { ...predict("one", "B", [call]), decision: "risk", claims: [claim] };
	const evaluate = (p: Prediction) => score([input("one"), input("two")], [p], [answer("one"), answer("two")]);
	const good = evaluate(prediction);
	const record = good.rows.find((r) => r.status === "completed");
	assert.deepEqual(record?.issues, []);
	assert.deepEqual(good.blind, [
		{ id: record?.reviewId, caseId: "one", decision: "risk", claims: [claim], review: "pending" },
	]);
	const result = evaluate({
		...prediction,
		claims: [
			{ ...claim, check: null },
			{ ...claim, check: "two-delta" },
			{ ...claim, to: "3.0.0" },
			{ ...claim, site: other },
			{ ...claim, decision: "no_risk" },
			{ ...claim, scope: "all" },
		],
	});
	assert.partialDeepStrictEqual(result.groups.find((g) => g.group === "B")?.explanations, {
		missing: 1,
		wrong: 3,
		unsupported: 1,
		overclaim: 1,
		withoutIssues: 0,
	});
	// A rewritten prediction and its matching rewritten claim still contradict the separately held check.
	const rewritten = evaluate({ ...prediction, decision: "no_risk", claims: [{ ...claim, decision: "no_risk" }] });
	assert.equal(rewritten.groups.find((g) => g.group === "B")?.explanations.unsupported, 1);
});

test("a ranking win and a new site are different; verified incremental cost needs a positive net denominator", () => {
	const inputs = [input("one"), input("two"), { ...input("three"), upstream: "org/other" }];
	const labels = inputs.map((i) => answer(i.caseId));
	const hidden = [binding, other, { ...other, line: 17 }, call];
	const rows = inputs.flatMap(({ caseId }): Prediction[] => [
		predict(caseId, "B", caseId === "one" ? hidden : []),
		{ ...predict(caseId, "C", caseId === "three" ? [] : [call]), ms: 3, microCny: 10 },
	]);
	const result = score(inputs, rows, labels);
	const pair = result.pairs.find((p) => p.pair === "C/B");
	assert(pair);
	assert.deepEqual(pair.rows[0].gainedLines, [call]);
	assert.deepEqual(pair.rows[0].gainedSites, []);
	assert.deepEqual(pair.rows[1].gainedSites, [call]);
	assert.partialDeepStrictEqual(pair.common, {
		wins: 2,
		ties: 1,
		losses: 0,
		net: 2,
		deltaMs: 6,
		deltaMicroCny: 30,
		microCnyPerNetHit: 15,
		macroNetRate: { value: 0.5 },
	});
	assert.equal(result.groups.find((g) => g.group === "C")?.macro.top3.value, 0.5);
	rows[1].microCny = null;
	assert.equal(score(inputs, rows, labels).pairs.find((p) => p.pair === "C/B")?.common.microCnyPerNetHit, null);
});

test("reject duplicate, unplanned, wrong-stage and misaligned records, invalid source coordinates and invented costs", () => {
	const p = predict("one", "B", [call]);
	const run = (rows: Prediction[], labels = [answer("one")]) => score([input("one")], rows, labels);
	assert.throws(() => run([p, p]), /duplicate_prediction/);
	assert.throws(() => run([p], []), /label_count/);
	assert.throws(() => run([p], [answer("two")]), /missing_label/);
	assert.throws(() => run([{ ...p, caseId: "other" }]), /unplanned_prediction/);
	assert.throws(() => run([{ ...p, decision: "regression" }]), /wrong_phase/);
	assert.throws(() => run([{ ...p, sites: [{ ...call, line: 0 }] }]), /source_coordinates/);
	assert.throws(() => run([{ ...p, sites: [{ ...call, file: "../src/use.ts" }] }]), /source_path/);
	assert.throws(() => run([{ ...p, microCny: -1 }]));
});
