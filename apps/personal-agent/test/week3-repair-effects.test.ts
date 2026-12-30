// Synthetic paired outcomes. No repair request, archived answer or executable client is needed.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Group, Label, Prediction, Site } from "../scripts/npm-p0/week3/score.ts";
import { effects } from "../scripts/npm-p0/week3-repair/effects.ts";

const call: Site = {
	file: "index.ts",
	line: 40,
	column: 7,
	entry: "parser",
	exportName: "parse",
	members: [],
	kind: "call",
};
const binding: Site = { ...call, line: 1, kind: "import" };
const near = { ...call, line: 10 };
const other = { ...call, line: 20 };
const diagnostic: Site = { ...binding, kind: "diagnostic", entry: "", exportName: "" };

function sample(caseId: string) {
	const input = { caseId, upstream: "example/parser", from: "1.0.0", to: "2.0.0", tsNamed: true };
	const label: Label = {
		caseId,
		sites: [call, binding, diagnostic],
		complete: ["call", "import", "diagnostic"],
		outcome: "regression",
		independent: false,
		review: "pending",
		evidence: [],
	};
	const p = (group: Group, sites: Site[]): Prediction => ({
		caseId,
		group,
		sites,
		status: "completed",
		decision: "unknown",
		reason: null,
		ms: 15,
		microCny: 1,
		claims: [],
	});
	const first = p("C", [call, binding, other]);
	const control = p("C", [binding, near, other]);
	// The independent control can cost more than the lookup branch.
	control.ms = 90;
	control.microCny = 10;
	const final = p("C", [call, other, binding]);
	const explanation = p("E", [diagnostic, call]);
	const current = [
		p("A", [binding]),
		p("B", [binding, near, other, call]),
		final,
		p("D", [diagnostic]),
		explanation,
		p("R", [binding, call, near, other]),
	];
	const previous = structuredClone(current);
	return { input, label, first, control, final, explanation, current, previous, lookups: 2 };
}

function run(...samples: ReturnType<typeof sample>[]) {
	return effects(
		samples.map((r) => r.input),
		samples.map((r) => r.label).reverse(),
		samples.flatMap((r) => r.previous),
		samples.flatMap((r) => r.current).reverse(),
		samples.map((r) => r.first).reverse(),
		samples.map((r) => r.control).reverse(),
		samples.map((r) => r.lookups),
	);
}

function pair(report: ReturnType<typeof effects>, name: string) {
	const comparison = report.pairs.find((p) => p.pair === name);
	assert(comparison);
	return comparison;
}

test("the fourth static line moves up, down on repeat and up on lookup without a new binding", (t) => {
	const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network"));
	const result = run(sample("one"));
	assert.deepEqual(
		result.pairs.map((p) => p.pair),
		["C/B", "C-first/B", "control/C-first", "C/control", "E/C", "E/D", "B/A", "R/B"],
	);
	assert.partialDeepStrictEqual(result.tools.rows[0], {
		poolLines: 4,
		first: [4, 1, 3],
		control: [1, 2, 3],
		final: [4, 3, 1],
	});
	assert.equal(result.tools.outsidePool, 0);
	assert.partialDeepStrictEqual(pair(result, "C-first/B").paired, { wins: 1, gainedLines: 1, gainedSites: 0 });
	assert.partialDeepStrictEqual(pair(result, "control/C-first").paired, {
		losses: 1,
		lostLines: 1,
		coverageLosses: 0,
	});
	assert.partialDeepStrictEqual(pair(result, "C/control").paired, { wins: 1, gainedLines: 1, gainedSites: 1 });
	assert.equal(Object.hasOwn(pair(result, "C/control").rows[0], "deltaMicroCny"), false);
	assert.equal(pair(result, "B/A").tsNamed?.ties, 1);
	assert.equal(pair(result, "E/C").kind, "call");
	assert.equal(pair(result, "E/D").kind, "diagnostic");
	assert.equal(fetch.mock.callCount(), 0);
});

test("only exposed cases count, distinguishing attempted failures, unsupported controls and partial labels", () => {
	const same = sample("same"),
		failed = sample("failed"),
		partial = sample("partial"),
		unsupported = sample("unsupported"),
		reused = sample("reused");
	same.control.sites = same.final.sites;
	failed.control.sites = [call];
	failed.final.status = "timeout";
	failed.final.reason = "deadline";
	partial.label.complete = ["import"];
	unsupported.control.status = "not_run";
	unsupported.control.reason = "missing_first";
	reused.lookups = 0;
	reused.final.sites = reused.control.sites;
	const r = run(same, failed, partial, unsupported, reused);
	assert.partialDeepStrictEqual(r.tools, {
		planned: 5,
		lookups: 8,
		queried: 4,
		reused: 1,
		changed: 1,
		unchanged: 1,
		incomplete: 2,
		paired: 2,
	});
	const contrast = pair(r, "C/control");
	assert.deepEqual(
		contrast.rows.map((s) => s.caseId),
		["same", "failed", "partial", "unsupported"],
	);
	assert.partialDeepStrictEqual(contrast.planned, {
		cases: 4,
		eligible: 3,
		ties: 1,
		wins: 1,
		losses: 1,
		net: 0,
		coverageWins: 1,
		coverageLosses: 1,
	});
	assert.partialDeepStrictEqual(contrast.common, { cases: 3, eligible: 2, net: -1, baseHits: 2, nextHits: 1 });
	assert.partialDeepStrictEqual(contrast.paired, {
		cases: 2,
		eligible: 1,
		ties: 1,
		complete: { cases: 1 },
		partial: { cases: 1, gainedLines: 1 },
	});
	assert.equal(contrast.rows[2].result, null);
	assert.equal(contrast.rows[2].addedErrors, null);
	assert.equal(r.tools.rows[1].final, null);
	assert.equal(r.tools.rows[4].changed, null);
});

test("post-repair completion and missing execution are distinct from rank wins on completed pairs", () => {
	const a = sample("a"),
		b = sample("b");
	a.previous[2].status = "failed";
	a.previous[2].reason = "lookup_refused";
	a.previous[4].status = "not_run";
	a.previous[4].reason = "missing_C";
	b.explanation.status = "not_run";
	b.explanation.reason = "missing_log";
	const r = run(a, b);
	assert.deepEqual(r.coverage.primary, {
		planned: 10,
		previousCompleted: 8,
		currentCompleted: 9,
		recovered: 2,
		lost: 1,
	});
	assert.partialDeepStrictEqual(
		r.coverage.groups.find((g) => g.group === "C"),
		{ recovered: 1, recoveredHits: 1, lostHits: 0 },
	);
	assert.partialDeepStrictEqual(
		r.coverage.groups.find((g) => g.group === "E"),
		{ recovered: 1, recoveredHits: 1, lost: 1, lostHits: 1 },
	);
	assert.partialDeepStrictEqual(
		r.coverage.rows.find((p) => p.caseId === "a" && p.group === "C"),
		{
			previous: { status: "failed", reason: "lookup_refused", top3: false },
			current: { status: "completed", top3: true },
			gainedLines: [call],
		},
	);
	assert.partialDeepStrictEqual(pair(r, "E/D").planned, { cases: 2, losses: 1, coverageLosses: 1 });
	assert.partialDeepStrictEqual(pair(r, "E/D").common, { cases: 1, ties: 1, losses: 0 });
});

test("upstream averages use only eligible positives and an empty lookup subset has no net estimate", () => {
	const a = sample("a"),
		b = sample("b"),
		c = sample("c");
	c.input.upstream = "another/lib";
	c.current[1].sites = [call, binding, near, other];
	for (const r of [a, b, c]) {
		r.lookups = 0;
		if (r !== c) r.control.sites = [call];
		r.final.sites = r.control.sites;
	}
	const r = run(a, b, c);
	assert.partialDeepStrictEqual(pair(r, "C/B").paired, {
		wins: 2,
		losses: 1,
		net: 1,
		macroNetRate: { upstreams: 2, value: 0 },
	});
	assert.partialDeepStrictEqual(pair(r, "C/control").paired, {
		cases: 0,
		eligible: 0,
		net: null,
		macroNetRate: { upstreams: 0, value: null },
	});
	assert.equal(r.tools.unchanged, 0);
});

test("an invalid selector or refused lookup stays a failed C even with a completed independent control", () => {
	const invalid = sample("invalid_selector"),
		refused = sample("lookup_refused");
	invalid.first.status = "failed";
	for (const sample of [invalid, refused]) {
		sample.lookups = 0;
		sample.final.status = "failed";
		sample.final.reason = sample.input.caseId;
		sample.final.sites = [];
		sample.control.sites = [call];
	}
	const report = run(invalid, refused);
	assert.partialDeepStrictEqual(report.tools, {
		planned: 2,
		queried: 0,
		reused: 0,
		invalidSelector: 1,
		lookupRefused: 1,
	});
	assert.deepEqual(
		report.tools.rows.map((r) => r.state),
		["invalid_selector", "lookup_refused"],
	);
	assert.equal(pair(report, "C/control").planned.cases, 0);
	assert.equal(pair(report, "control/C-first").planned.nextHits, 2);
	assert.equal(pair(report, "C/B").planned.nextCompleted, 0);
});

test("reject missing arms, fabricated control reuse and changed bindings in the second ranking", () => {
	const s = sample("bad");
	s.lookups = 0;
	assert.throws(() => run(s), /control_not_reused/);
	s.control.sites = [{ ...call, entry: "parser/other" }];
	assert.throws(() => run(s), /outside_pool/);
	s.control.group = "A";
	assert.throws(() => run(s), /control_plan/);
	s.previous.pop();
	assert.throws(() => run(s), /previous_plan/);
});
