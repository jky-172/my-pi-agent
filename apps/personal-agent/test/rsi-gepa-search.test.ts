// Exercise the real rule interpreter, search, selection and receipts with no network or Linux requirement.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { assess, type Evaluate } from "../scripts/rsi/gepa-funsearch/fitness.ts";
import { dispatch, register, verifySearch } from "../scripts/rsi/gepa-funsearch/funsearch.ts";
import { probe } from "../scripts/rsi/gepa-funsearch/measure.ts";
import { samples } from "../scripts/rsi/gepa-funsearch/practice.ts";
import { predict, readControl } from "../scripts/rsi/gepa-funsearch/predictor.ts";
import { modelPlan, type ProposalInput, type ProposalResult } from "../scripts/rsi/gepa-funsearch/proposer.ts";
import { unpack } from "../scripts/rsi/gepa-funsearch/rules.ts";
import { type Limits, search, seed } from "../scripts/rsi/gepa-funsearch/search.ts";

const limits: Limits = { rounds: 3, candidates: 6, modelRequests: 0, tokens: 0, microCny: 0, wallMs: 300_000 };
const live = { ...limits, modelRequests: 6, tokens: 6 * modelPlan.tokens, microCny: 6 * modelPlan.microCny };
const evaluate: Evaluate = async (rule, inputs, ms, accept) => {
	assert(ms > 0);
	const control = readControl(JSON.stringify({ dataset: "multi", rule }));
	let count = 0;
	for (const input of inputs) {
		const row = unpack(predict(JSON.stringify(input), control), "primary");
		if (!accept(row, count++)) break;
	}
	return {
		count,
		isolation: probe,
		wallMs: 1,
		cpuUs: 1,
		peakKiB: 1,
		samples: 1,
		runtimeBytes: 1,
		workerBytes: 1,
		peak: { hostKiB: 1, linuxKiB: 1, totalKiB: 2 },
	};
};
const predictor = { worker: "0".repeat(64), evaluate };

function folder(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "rsi-search-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("three rounds find a gain, veto a real false positive before positives, skip duplicates and freeze once", async (t) => {
	const dir = folder(t);
	const plan = register(dir, "fixed", limits, predictor.worker);
	await assert.rejects(dispatch(dir, plan, "model", predictor), /mode_drift/);
	await assert.rejects(dispatch(dir, plan, "fixed", { ...predictor, worker: "1".repeat(64) }), /worker_drift/);
	const { pin, summary } = await dispatch(dir, plan, "fixed", predictor);
	assert(summary.kind === "complete");
	assert.deepEqual(summary.spent, { candidates: 6, modelRequests: 0, tokens: 0, microCny: 0 });
	assert.deepEqual(summary.rule, { bindings: ["var", "alias"], order: "callsFirst" });
	assert.equal(summary.id, 5);
	assert.equal(summary.baseline.top3, 1);
	assert.equal(summary.selected.top3, 4);
	assert.equal(summary.selected.strict, 4);
	assert.equal(summary.selected.errors, 0);
	assert.deepEqual(verifySearch(dir, pin).summary, summary);
	const raw = readFileSync(join(dir, "events.jsonl"), "utf8");
	assert.doesNotMatch(raw, /example-practice|example-selection|standin|private|require\(/);
	const rows = raw
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.deepEqual(
		rows.filter((r) => r.kind === "practice").map((r) => [r.attempt, r.parent, r.counts.top3, r.reason]),
		[
			[1, 0, 2, null],
			[2, 0, 0, "new_false_positive"],
			[3, 1, 3, null],
			[5, 3, 4, null],
		],
	);
	assert.equal(rows.find((r) => r.kind === "practice" && r.attempt === 2).counts.checked, 6);
	assert.deepEqual(
		rows.filter((r) => r.kind === "reject").map((r) => r.reason),
		["duplicate", "invalid_rule"],
	);
	assert.deepEqual(
		rows.filter((r) => r.kind === "freeze").map((r) => r.ids),
		[[0, 1, 3, 5]],
	);
	assert.deepEqual(
		rows.slice(-4).map((r) => [r.kind, r.id]),
		[0, 1, 3, 5].map((id) => ["selection", id]),
	);
	assert.deepEqual(readdirSync(dir).sort(), ["events.jsonl", "manifest.json", "predictions.gz", "seal.json"]);
	await assert.rejects(dispatch(dir, plan, "fixed", predictor), /already_started/);
	assert.throws(() => verifySearch(dir, plan), /seal_drift/);
	appendFileSync(join(dir, "predictions.gz"), "x");
	assert.throws(() => verifySearch(dir, pin), /prediction_drift/);
	appendFileSync(join(dir, "events.jsonl"), "x");
	assert.throws(() => verifySearch(dir, pin), /journal_drift/);
});

test("a capped drill stops before the next attempt, retaining the seed and no partial selection", async (t) => {
	const dir = folder(t);
	const plan = register(dir, "fixed", { ...limits, candidates: 2 }, predictor.worker);
	const { pin, summary } = await dispatch(dir, plan, "fixed", predictor);
	assert(summary.kind === "stopped");
	assert.equal(summary.reason, "candidate_budget");
	assert.equal(summary.spent.candidates, 2);
	assert.deepEqual(summary.rule, seed);
	assert.deepEqual(verifySearch(dir, pin).summary, summary);
	assert(!readdirSync(dir).includes("predictions.gz"));
});

test("the first durable event blocks reusing an interrupted registration, including model dispatch", async (t) => {
	const dir = folder(t);
	assert.throws(() => register(dir, "fixed", live, predictor.worker), /fixed_only/);
	assert.throws(() => register(dir, "model", { ...live, microCny: 1 }, predictor.worker), /invalid_reservation/);
	assert.throws(() => register(dir, "model", { ...live, rounds: 4 }, predictor.worker), /invalid_search_size/);
	const pin = register(dir, "model", live, predictor.worker);
	await assert.rejects(dispatch(dir, "wrong", "model", predictor), /manifest_drift/);
	writeFileSync(join(dir, "events.jsonl"), '{"kind":"reserve"}\n');
	await assert.rejects(dispatch(dir, pin, "model", predictor), /already_started/);
	assert.throws(() => register(dir, "model", live, predictor.worker), /not_empty/);
});

test("a failed model preflight seals a zero-request stop without running the predictor", async (t) => {
	const dir = folder(t);
	t.mock.method(globalThis, "fetch", async () => new Response("", { status: 503 }));
	const pin = register(dir, "model", live, predictor.worker);
	const result = await dispatch(dir, pin, "model", predictor);
	const { summary } = verifySearch(dir, result.pin);
	assert(summary.kind === "stopped");
	assert.equal(summary.reason, "model_preflight");
	assert.equal(summary.spent.modelRequests, 0);
	assert.equal(summary.pending, null);
});

function reply(value: unknown): ProposalResult {
	return { kind: "settled", text: JSON.stringify(value), tokens: 100, microCny: 25, status: "stop", bodyHash: null };
}

test("a local generator uses the scored parents, including complementary hits, and charges every response", async () => {
	const events: Record<string, unknown>[] = [];
	const prompts: ProposalInput[] = [];
	const changes = [
		{ bindings: ["var"], order: "rank" },
		{ bindings: ["alias"], order: "rank" },
		{ bindings: ["var"], order: "callsFirst" },
		{ bindings: ["alias", "var"], order: "rank" },
		{ bindings: [], order: "rank" },
		{ ...seed, code: "private" },
	];
	const propose = async (input: ProposalInput) => {
		assert.equal(events.at(-1)?.kind, "reserve");
		prompts.push(input);
		return reply(changes[input.attempt - 1]);
	};
	const result = await search({ kind: "model", propose }, live, evaluate, (row) => events.push(row));
	assert(result.kind === "complete");
	assert.deepEqual(result.spent, { candidates: 6, modelRequests: 6, tokens: 600, microCny: 150 });
	assert.deepEqual(prompts[1].tried, ["var"]);
	assert.deepEqual(
		prompts.slice(2).map((p) => p.parent),
		[changes[0], changes[1], changes[2], changes[1]],
	);
	assert.deepEqual(
		events.filter((e) => e.kind === "reject").map((e) => e.reason),
		["invalid_rule", "multiple_edits", "invalid_rule"],
	);
	assert.doesNotMatch(JSON.stringify(events), /private/);
	assert.deepEqual(result.rule, changes[2]);
});

test("requests, tokens and cost are reserved in full before each call, including duplicates", async () => {
	for (const [field, cap, reason] of [
		["modelRequests", 1, "request_budget"],
		["tokens", modelPlan.tokens, "token_budget"],
		["microCny", modelPlan.microCny, "cost_budget"],
	] as const) {
		let sent = 0;
		const result = await search(
			{
				kind: "model",
				propose: async () => {
					sent++;
					return reply(seed);
				},
			},
			{ ...live, [field]: cap },
			evaluate,
			() => {},
		);
		assert(result.kind === "stopped");
		assert.equal(result.reason, reason);
		assert.equal(sent, 1);
		assert.equal(result.spent.tokens, 100);
	}
});

test("unsettled requests, overcharges, worker failure and an expired clock cannot promote a rule", async () => {
	for (const [reason, propose] of [
		["unsettled", async () => ({ kind: "unsettled", status: "timeout", bodyHash: null }) as const],
		[
			"unsettled",
			async () => {
				throw new Error("private");
			},
		],
		[
			"reservation_exceeded",
			async () =>
				({
					kind: "settled",
					text: null,
					tokens: 1,
					microCny: modelPlan.microCny + 1,
					status: "stop",
					bodyHash: null,
				}) as const,
		],
	] as const) {
		const result = await search({ kind: "model", propose }, live, evaluate, () => {});
		assert(result.kind === "stopped");
		assert.equal(result.reason, reason);
		assert.equal(result.spent.modelRequests, 1);
		assert.deepEqual(
			result.pending,
			reason === "unsettled" ? { tokens: modelPlan.tokens, microCny: modelPlan.microCny } : null,
		);
		assert.deepEqual(result.rule, seed);
	}
	const fail: Evaluate = async () => {
		throw new Error("worker");
	};
	for (const [deadline, reason] of [
		[0, "wall_budget"],
		[undefined, "prediction_failed"],
	] as const) {
		const result = await search({ kind: "fixed" }, limits, fail, () => {}, deadline);
		assert(result.kind === "stopped");
		assert.equal(result.reason, reason);
	}
});

test("the selection set can veto every practice improvement without feeding back another proposal", async () => {
	const choose: Evaluate = (rule, inputs, ms, accept) =>
		evaluate(inputs[0].name.startsWith("example-selection") ? seed : rule, inputs, ms, accept);
	const result = await search({ kind: "fixed" }, limits, choose, () => {});
	assert(result.kind === "complete");
	assert.equal(result.id, 0);
	assert.equal(result.winner, result.control);
});

test("lost hits on a shared line and warning regressions veto otherwise strong candidates", async () => {
	const batch = samples("practice");
	const rule = { bindings: ["var"], order: "rank" } as const;
	const base = await assess(evaluate, batch, rule, 5000);
	for (const reason of ["lost_strict", "lost_risk", "false_risk", "lost_top3"] as const) {
		const changed: Evaluate = (rule, inputs, ms, accept) =>
			evaluate(rule, inputs, ms, (row, i) => {
				if (reason === "lost_strict" && row.sites.length === 2) row.sites.pop();
				if (reason === "lost_risk") row.risk = false;
				if (reason === "false_risk") row.risk = true;
				if (reason === "lost_top3" && i === 6) row.sites = [];
				return accept(row, i);
			});
		const { fitness } = await assess(changed, batch, rule, 5000, base.fitness);
		assert.equal(fitness.rejection, reason);
	}
});
