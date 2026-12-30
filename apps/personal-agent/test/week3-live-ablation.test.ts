// Counterexamples for the live-stage comparison using invented locations and illustrative cumulative costs.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Group, Label, Prediction, Site } from "../scripts/npm-p0/week3/score.ts";
import { ablation } from "../scripts/npm-p0/week3-live/ablation.ts";

const call: Site = {
	file: "client.ts",
	line: 40,
	column: 10,
	entry: "lib",
	exportName: "parse",
	members: [],
	kind: "call",
};
const binding: Site = { ...call, kind: "import", line: 1 };
const other = { ...call, line: 15 };
const member: Site = { ...other, column: 16, kind: "member", members: ["sync"] };
const near = { ...call, line: 20 };
const fault: Site = { ...binding, kind: "diagnostic", column: 1, entry: "", exportName: "" };

function example(caseId: string) {
	const input = { caseId, upstream: "test/lib", from: "1.0.0", to: "2.0.0", tsNamed: true };
	const label: Label = {
		caseId,
		sites: [call, binding, fault],
		complete: ["call", "import", "diagnostic"],
		outcome: "regression",
		independent: true,
		review: "signed",
		evidence: [],
	};
	const p = (group: Group, sites: Site[], ms: number, microCny: number): Prediction => ({
		caseId,
		group,
		sites,
		ms,
		microCny,
		status: "completed",
		decision: "unknown",
		claims: [],
		reason: null,
	});
	const first = p("C", [call, other, binding], 30, 7);
	const final = p("C", [call, other, binding], 40, 13);
	const after = p("E", [fault, call], 60, 20);
	after.decision = "regression";
	const rows = [
		p("A", [binding], 10, 3),
		p("B", [binding, other, member, near, call], 2, 0),
		final,
		p("D", [fault], 10000, 0),
		after,
		p("R", [binding, call, other, near, member], 4, 0),
	];
	return { input, label, rows, first, final, after, lookups: 2 };
}

function run(...examples: ReturnType<typeof example>[]) {
	return ablation(
		examples.map((r) => r.input),
		examples.map((r) => r.label),
		examples.flatMap((r) => r.rows).reverse(),
		examples.map((r) => r.first).reverse(),
		examples.map((r) => r.lookups),
	);
}

test("the fourth distinct line moves to the top without introducing a new binding", (t) => {
	const offline = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected request"));
	const result = run(example("one"));
	assert.deepEqual(
		result.pairs.map((p) => p.pair),
		["C/B", "C-first/B", "C/C-first", "E/C", "E/D", "B/A", "R/B"],
	);
	for (const pair of result.pairs.filter((p) => ["C/B", "C-first/B", "R/B"].includes(p.pair))) {
		assert.partialDeepStrictEqual(pair.common, { wins: 1, baseHits: 0, nextHits: 1, gainedLines: 1, lostLines: 0 });
		assert.deepEqual(pair.rows[0].gainedLines, [call]);
		assert.deepEqual(pair.rows[0].gainedSites, []);
	}
	assert.deepEqual(result.ranking[0].first?.[0], { site: call, bindingRank: 5, lineRank: 4 });
	assert.deepEqual(result.pool, { completed: 1, added: 0 });
	assert.equal(result.tools.counts.unchanged, 1);
	assert.equal(result.pairs.find((p) => p.pair === "B/A")?.tsNamed?.ties, 1);
	assert.equal(offline.mock.callCount(), 0);
});

test("cumulative spend is charged once and model time cannot be reduced by reusing a long execution", () => {
	const r = run(example("one"));
	assert.deepEqual(r.cost.total, {
		proposal: { ms: 10, microCny: 3 },
		firstRanking: { ms: 20, microCny: 4 },
		afterFirst: { ms: 10, microCny: 6 },
		explanation: { ms: 20, microCny: 7 },
		model: { ms: 60, microCny: 20 },
		staticMs: 2,
		ruleExtraMs: 2,
		executionMs: 10000,
	});
	assert.partialDeepStrictEqual(r.pairs.find((p) => p.pair === "E/D")?.planned, {
		deltaMs: null,
		deltaModelMs: 60,
		deltaMicroCny: 20,
	});
	assert.partialDeepStrictEqual(r.pairs.find((p) => p.pair === "E/C")?.planned, {
		deltaMs: 20,
		deltaModelMs: 20,
		deltaMicroCny: 7,
	});
	assert.equal(r.pairs.find((p) => p.pair === "C/C-first")?.common.deltaMicroCny, 6);
	const bad = example("bad");
	bad.final.microCny = 1;
	assert.throws(() => run(bad), /cumulative_cost/);
	bad.final.microCny = null;
	assert.equal(run(bad).cost.total.afterFirst.microCny, null);
});

test("failed lookups stay in paired support and missing final answers never reuse the first ranking", () => {
	const none = example("none"),
		same = example("same"),
		changed = example("changed"),
		failure = example("failure"),
		skipped = example("skipped");
	none.lookups = 0;
	changed.final.sites = [near, other, binding];
	changed.label.complete = [];
	failure.final.status = "timeout";
	failure.final.reason = "deadline";
	skipped.lookups = 0;
	skipped.first.status = skipped.final.status = skipped.after.status = "not_run";
	for (const row of [skipped.first, skipped.final, skipped.after]) {
		row.sites = [];
		row.ms = 10;
		row.microCny = 3;
	}
	const r = run(none, same, changed, failure, skipped);
	assert.deepEqual(r.tools.counts, { noLookup: 1, unchanged: 1, changed: 1, failed: 1, notRun: 1 });
	assert.equal(r.tools.lookups, 6);
	assert.equal(r.ranking[3].final, null);
	assert.equal(r.tools.rows[3].changed, null);
	const pair = r.pairs.find((p) => p.pair === "C/C-first");
	assert(pair);
	assert.partialDeepStrictEqual(pair.planned, { cases: 5, eligible: 4, nextCoverage: { completed: 3, total: 5 } });
	assert.partialDeepStrictEqual(pair.common, { cases: 4, eligible: 3, bothCompleted: 3, losses: 1, lostLines: 2 });
	assert.equal(pair.rows[2].result, null);
	assert.deepEqual(pair.rows[2].lostLines, [call]);
	assert.equal(pair.rows[3].result, "loss");
	assert.deepEqual(r.cost.rows[4].model, { ms: 10, microCny: 3 });
});

test("a changed binding on the same line, repeated lines, incorrect stage or incomplete plans are rejected", () => {
	const trial = example("bad");
	trial.final.sites = [{ ...call, entry: "lib/legacy" }];
	assert.throws(() => run(trial), /outside_pool/);
	trial.final.sites = [other, member];
	assert.throws(() => run(trial), /repeated_line/);
	trial.final.sites = [binding, other, near, call];
	assert.throws(() => run(trial), /too_many_sites/);
	trial.first.group = "A";
	assert.throws(() => run(trial), /first_stage/);
	trial.rows.pop();
	assert.throws(() => run(trial), /incomplete_plan/);
});
