// Synthetic paired answers. The outcome is whether a text may be shown, never whether it is true.
import assert from "node:assert/strict";
import { test } from "node:test";
import { effects, type Observation } from "../scripts/npm-p0/week3-explain/effects.ts";

function answer(
	caseId: string,
	model: Observation["model"],
	stage: Observation["stage"],
	patch: Partial<Observation> = {},
): Observation {
	return {
		caseId,
		model,
		stage,
		inputDigest: `${caseId}-${stage}`,
		status: "completed",
		decision: stage === "static" ? "risk" : "regression",
		accepted: true,
		verdict: "consistent",
		reason: null,
		...patch,
	};
}

function quartet(caseId: string) {
	return [
		answer(caseId, "flash", "static"),
		answer(caseId, "flash", "public"),
		answer(caseId, "glm", "static"),
		answer(caseId, "glm", "public"),
	];
}

function contrast(report: ReturnType<typeof effects>, fixed: string) {
	const p = report.pairs.find((r) => r.fixed === fixed);
	assert(p);
	return p;
}

test("the same four answers yield opposite model differences at the two stages after gating", (t) => {
	const offline = t.mock.method(globalThis, "fetch", () => assert.fail("network"));
	const answers = quartet("one");
	answers[0].verdict = "conflict";
	answers[3].verdict = "review";
	const report = effects(
		["one"],
		answers.toReversed().map((r) => Object.freeze({ ...r, explanation: "must stay hidden" })),
	);
	assert.deepEqual(report, effects(["one"], answers));
	assert.equal(report.rows.length, 4);
	assert.partialDeepStrictEqual(report.rows[0], { decision: "risk", before: true, after: false, blocked: "conflict" });
	assert.partialDeepStrictEqual(report.rows[3], {
		decision: "regression",
		before: true,
		after: false,
		blocked: "review",
	});
	assert.equal(Object.hasOwn(report.rows[0], "explanation"), false);
	assert.partialDeepStrictEqual(report.groups[0], {
		before: 1,
		after: 0,
		conflicts: 1,
		review: 0,
		blocked: 1,
		blockedRate: 1,
	});
	assert.partialDeepStrictEqual(report.groups[3], {
		before: 1,
		after: 0,
		conflicts: 0,
		review: 1,
		blocked: 1,
		blockedRate: 1,
	});
	assert.partialDeepStrictEqual(contrast(report, "static").accepted, {
		before: { both: 1, net: 0 },
		after: { gains: 1, losses: 0, net: 1 },
		interaction: 1,
	});
	assert.partialDeepStrictEqual(contrast(report, "public").accepted, {
		before: { both: 1, net: 0 },
		after: { gains: 0, losses: 1, net: -1 },
		interaction: -1,
	});
	assert.equal(contrast(report, "flash").accepted.after.net, 1);
	assert.equal(contrast(report, "glm").accepted.after.net, -1);
	assert.deepEqual(report.interaction.accepted, {
		cases: 1,
		before: 0,
		after: -2,
		change: -2,
		beforeRate: 0,
		afterRate: -2,
		changeRate: -2,
	});
	assert.equal(offline.mock.callCount(), 0);
});

test("a structural rejection is not a new block and a supported abstention can retain its explanation", () => {
	const rows = quartet("two");
	rows[0].accepted = false;
	rows[0].verdict = "conflict";
	rows[2].decision = "unknown";
	const r = effects(["two"], rows);
	assert.partialDeepStrictEqual(r.groups[0], {
		completed: 1,
		rejected: 1,
		before: 0,
		after: 0,
		blocked: 0,
		conflicts: 0,
		blockedRate: null,
	});
	assert.partialDeepStrictEqual(r.rows[2], { decision: "unknown", before: true, after: true, blocked: null });
	const pair = contrast(r, "static");
	assert.partialDeepStrictEqual(pair.completed, {
		cases: 1,
		before: { gains: 1 },
		after: { gains: 1 },
		interaction: 0,
	});
	assert.equal(pair.accepted.cases, 0);
	assert.equal(pair.accepted.interactionRate, null);
	assert.equal(r.interaction.completed.cases, 1);
	assert.equal(r.interaction.accepted.cases, 0);
});

test("missing, skipped, unsupported and failed attempts stay in their respective denominators", () => {
	const unavailable = { accepted: false, verdict: null, decision: "unknown" } as const;
	const rows = [
		answer("fail", "flash", "static", { ...unavailable, status: "timeout", reason: "deadline" }),
		answer("fail", "glm", "static"),
		answer("fail", "flash", "public", { ...unavailable, status: "failed", reason: "invalid_json" }),
		answer("fail", "glm", "public"),
		answer("none", "flash", "static", { ...unavailable, status: "not_run" }),
		answer("none", "glm", "static"),
		answer("none", "flash", "public", { ...unavailable, status: "unsupported" }),
		...quartet("both"),
	];
	const report = effects(["both", "fail", "none", "absent"], rows);
	assert.equal(report.rows.length, 16);
	assert.partialDeepStrictEqual(report.groups[0], {
		planned: 4,
		attempted: 2,
		completed: 1,
		timeout: 1,
		notRun: 1,
		missing: 1,
		beforeRate: 0.25,
	});
	assert.partialDeepStrictEqual(report.groups[1], { planned: 4, failed: 1, unsupported: 1, missing: 1 });
	assert.partialDeepStrictEqual(report.groups[3], { planned: 4, completed: 2, missing: 2, afterRate: 0.5 });
	assert.partialDeepStrictEqual(report.rows[4], {
		reason: "deadline",
		decision: "unknown",
		before: false,
		after: false,
	});
	const pair = contrast(report, "static");
	assert.partialDeepStrictEqual(pair.planned, {
		cases: 4,
		after: { both: 1, gains: 2, losses: 0, neither: 1, deltaRate: 0.5 },
	});
	assert.partialDeepStrictEqual(pair.common, { cases: 2, after: { both: 1, gains: 1 } });
	assert.partialDeepStrictEqual(pair.completed, { cases: 1, after: { both: 1, gains: 0 } });
	assert.partialDeepStrictEqual(report.interaction, {
		planned: { cases: 4 },
		common: { cases: 2 },
		completed: { cases: 1 },
		accepted: { cases: 1 },
	});
});

test("stage-specific pairs cannot substitute for a jointly observed four-cell interaction", () => {
	const rows = [
		answer("a", "flash", "static"),
		answer("a", "glm", "static", { verdict: "review" }),
		answer("b", "flash", "public", { verdict: "conflict" }),
		answer("b", "glm", "public"),
	];
	const report = effects(["a", "b"], rows);
	assert.equal(contrast(report, "static").completed.after.net, -1);
	assert.equal(contrast(report, "public").completed.after.net, 1);
	assert.equal(report.interaction.planned.change, 2);
	assert.partialDeepStrictEqual(report.interaction.completed, {
		cases: 0,
		beforeRate: null,
		afterRate: null,
		changeRate: null,
	});
	const missing = effects(["a"], []);
	assert.equal(missing.groups[0].blockedRate, null);
	assert.equal(missing.groups[0].afterRate, 0);
	assert.equal(contrast(missing, "public").common.after.deltaRate, null);
});

test("reject mismatched model evidence, duplicate or foreign cells and impossible accepted records", () => {
	const row = answer("x", "glm", "public");
	assert.throws(() => effects(["x", "x"], []), /duplicate_case/);
	assert.throws(() => effects(["y"], [row]), /unplanned_observation/);
	assert.throws(() => effects(["x"], [row, row]), /duplicate_observation/);
	assert.throws(
		() => effects(["x"], [row, answer("x", "flash", "public", { inputDigest: "other" })]),
		/unmatched_model_inputs/,
	);
	assert.throws(() => effects(["x"], [{ ...row, inputDigest: "" }]), /missing_input/);
	assert.throws(() => effects(["x"], [{ ...row, status: "failed" }]), /unfinished_acceptance/);
	assert.throws(() => effects(["x"], [{ ...row, verdict: null }]), /missing_verdict/);
});
