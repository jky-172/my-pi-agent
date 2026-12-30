// Freeze every practice search before opening the shared selection set. Evaluation never feeds back into search.
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import type { DevelopmentRow } from "./comparison.ts";
import { development } from "./development.ts";
import { type Arm, evolve, type RecordEvent } from "./evolve.ts";
import { assess, type Evaluate, type Fitness } from "./fitness.ts";
import { type Instruction, initial } from "./instruction.ts";
import type { Usage } from "./isolate-rule.ts";
import { probe } from "./measure.ts";
import { humanPairs, type Rule, selectHuman } from "./rules.ts";
import { type Candidate, compare, identity } from "./search.ts";

export const batches = [1, 2] as const;
export const arms = ["H", "F", "G", "reset"] as const;
export const wallMs = 300_000;
export type Batch = (typeof batches)[number];
type Method = (typeof arms)[number];
type Search = Awaited<ReturnType<typeof evolve>>;
type Cost = ReturnType<typeof emptyCost>;
export type Final = {
	batch: Batch;
	arm: Method;
	rule: Rule;
	cost: Cost;
	attempts: number;
	reflections: number;
	firstGain: number | null;
};
type Trial = { batch: Batch; arm: Arm["kind"]; search: Search; cost: Cost };
const menu = humanPairs.flatMap(({ primary, alternate }) => [primary, alternate]);

/** The only state carried to the next practice group is a four-edit instruction. */
export async function pilot(evaluate: Evaluate, record: RecordEvent) {
	const trials: Trial[] = [];
	let prior: Instruction = initial;
	for (const batch of batches) {
		const practice = development(batch, "practice");
		const methods: Arm[] = [{ kind: "F" }, { kind: "G", prior }, { kind: "reset" }];
		if (batch === 2) methods.reverse();
		for (const method of methods) {
			const arm = method.kind;
			const { cost, run, remaining, finish } = meter(evaluate);
			const search = await evolve(method, practice, run, (event) => record({ ...event, batch, arm }), remaining);
			finish();
			if (arm === "G") prior = search.instruction;
			trials.push({ batch, arm, search, cost });
		}
		if (batch === batches[0]) checkColdStart(trials, (trial) => trial.search);
	}
	const { human, selectionCost, ratings } = await select(trials, evaluate, record);
	const chosen: Final[] = [];
	for (const batch of batches) {
		chosen.push({
			batch,
			arm: "H",
			rule: human.rule,
			attempts: 0,
			reflections: 0,
			firstGain: null,
			cost: emptyCost(),
		});
		for (const trial of trials.filter((t) => t.batch === batch)) {
			const { arm, search, cost } = trial;
			const { attempts, reflections, firstGain } = search;
			let best: Candidate = human;
			for (const { id, rule } of search.finalists) {
				const fitness = ratings.get(identity(rule));
				assert(fitness, "missing_rating");
				const candidate = { id, rule, fitness };
				if (!fitness.rejection && !(human.fitness.hits & ~fitness.hits) && compare(candidate, best) < 0)
					best = candidate;
			}
			chosen.push({ batch, arm, rule: best.rule, cost, attempts, reflections, firstGain });
		}
	}
	record({ kind: "lock", rules: lockedRules(chosen) });
	return { chosen, selectionCost };
}

/** Only the second batch may differ as a result of inherited guidance. */
export function checkColdStart<T extends Pick<Final, "arm" | "batch">>(
	rows: readonly T[],
	project: (row: T) => unknown,
) {
	const g = rows.find((row) => row.batch === batches[0] && row.arm === "G");
	const reset = rows.find((row) => row.batch === batches[0] && row.arm === "reset");
	assert(g && reset, "missing_arm");
	assert.deepEqual(project(g), project(reset), "cold_start_drift");
}

/** Derive the exact lock recorded before evaluation and checked on replay. */
export function lockedRules(chosen: readonly Final[]) {
	checkColdStart(chosen, ({ rule, firstGain }) => ({ rule, firstGain }));
	return chosen.map(({ batch, arm, rule }) => ({ batch, arm, rule }));
}

// All methods use the same selection cases. A deterministic rule needs only one rating after all pools freeze.
async function select(trials: Trial[], evaluate: Evaluate, record: RecordEvent) {
	const selection = batches
		.flatMap((batch) => development(batch, "selection"))
		.sort((a, b) => Number(a.category === "positive") - Number(b.category === "positive"));
	const ratings = new Map<number, Fitness>();
	const { cost, run, remaining, finish } = meter(evaluate);
	const planned = [...menu, ...trials.flatMap((t) => t.search.finalists)];
	const scores = [];
	let baseline: Fitness | undefined;
	for (const [index, { rule }] of planned.entries()) {
		const key = identity(rule);
		if (ratings.has(key)) continue;
		const { fitness, usage } = await assess(run, selection, rule, remaining(), baseline);
		baseline ??= fitness;
		ratings.set(key, fitness);
		const { counts, rejection } = fitness;
		record({ kind: "selection", rule, counts, reason: rejection, usage });
		if (index < menu.length)
			scores.push({ id: menu[index].id, knownTop3: counts.top3, knownSites: counts.strict, regressed: !!rejection });
	}
	const selected = selectHuman(scores);
	const fitness = ratings.get(identity(selected.rule));
	assert(fitness && !fitness.rejection, "invalid_human");
	finish();
	return { human: { id: 0, rule: selected.rule, fitness }, selectionCost: cost, ratings };
}

/** Independently execute all four arms. Retain a matching prediction only once per batch and rule. */
export async function predictFinals(chosen: Final[], evaluate: Evaluate, record: RecordEvent) {
	const blocks: Buffer[] = [];
	for (const batch of batches) {
		const evaluation = development(batch, "evaluation");
		const inputs = evaluation.map((s) => s.input);
		const written = new Map<number, DevelopmentRow[]>();
		for (const final of chosen.filter((c) => c.batch === batch)) {
			const { arm, rule, cost } = final;
			const { run, remaining, finish } = meter(evaluate, cost);
			const rows: DevelopmentRow[] = [];
			const usage = await run(rule, inputs, remaining(), (row, index) => {
				assert(index === rows.length && inputs[index], "prediction_order");
				rows.push({ ...row, snapshot: inputs[index].client.snapshot });
				return true;
			});
			assert(usage.count === inputs.length && rows.length === inputs.length, "incomplete_predictions");
			finish();
			const key = identity(rule);
			const prior = written.get(key);
			if (prior) assert.deepEqual(rows, prior, "nondeterministic_prediction");
			else {
				written.set(key, rows);
				blocks.push(gzipSync(`${JSON.stringify({ batch, key, rows })}\n`));
			}
			record({ kind: "evaluation", batch, arm, key, usage });
		}
	}
	return Buffer.concat(blocks);
}

/** Allocate an independent account for each arm and for shared selection. */
export function emptyCost() {
	return { wallMs: 0, cpuUs: 0, peakKiB: 0, combinedKiB: 0, workers: 0, rows: 0 };
}

/** Apply the same receipt checks to live and archived workers. */
export function account(cost: Cost, usage: Usage) {
	assert.deepEqual(usage.isolation, probe, "isolation_failed");
	assert(Number.isFinite(usage.wallMs) && usage.wallMs > 0 && usage.wallMs <= wallMs, "invalid_usage");
	for (const value of [usage.cpuUs, usage.peakKiB, usage.samples, usage.peak.hostKiB, usage.peak.linuxKiB])
		assert(Number.isSafeInteger(value) && value > 0, "invalid_usage");
	assert(
		Number.isSafeInteger(usage.runtimeBytes) &&
			usage.runtimeBytes > 0 &&
			Number.isSafeInteger(usage.workerBytes) &&
			usage.workerBytes > 0 &&
			Number.isSafeInteger(usage.peak.totalKiB) &&
			usage.peak.totalKiB === usage.peak.hostKiB + usage.peak.linuxKiB,
		"missing_settlement",
	);
	cost.workers++;
	cost.rows += usage.count;
	cost.cpuUs += usage.cpuUs;
	cost.peakKiB = Math.max(cost.peakKiB, usage.peakKiB);
	cost.combinedKiB = Math.max(cost.combinedKiB, usage.peak.totalKiB);
}

/** Charge serial work to a fixed budget, including any earlier work on this arm. */
export function meter(evaluate: Evaluate, cost = emptyCost(), limitMs = wallMs) {
	assert(Number.isSafeInteger(limitMs) && limitMs > 0 && limitMs <= wallMs, "wall_budget");
	const started = performance.now();
	const available = limitMs - cost.wallMs;
	let workerMs = 0;
	// Worker times are serial and included in host time. Never add the same interval twice.
	const elapsed = () => Math.max(workerMs, performance.now() - started);
	function remaining() {
		const ms = Math.floor(available - elapsed());
		assert(ms > 0, "wall_budget");
		return ms;
	}
	const run: Evaluate = async (rule, inputs, ms, accept) => {
		const usage = await evaluate(rule, inputs, ms, accept);
		assert(usage.wallMs <= ms, "wall_budget");
		account(cost, usage);
		workerMs += usage.wallMs;
		return usage;
	};
	function finish() {
		cost.wallMs += elapsed();
		assert(cost.wallMs <= limitMs, "wall_budget");
	}
	return { cost, run, remaining, finish };
}
