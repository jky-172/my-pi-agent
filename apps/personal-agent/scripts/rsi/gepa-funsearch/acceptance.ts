// Exercise the A→B protocol on synthetic projects only. The CLI cannot accept a private roster or trust keys.
import assert from "node:assert/strict";
import { lstatSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { filePin, put, read, seal, verify } from "../archive.ts";
import type { Input } from "../policy.ts";
import { decideA, decideB, type GroupOutcome, incomplete } from "./adjudicate.ts";
import { compareDevelopment, type DevelopmentRow } from "./comparison.ts";
import type { Evaluate } from "./fitness.ts";
import type { TaskGroup } from "./independence.ts";
import type { Usage } from "./isolate-rule.ts";
import { minimumPairs, pairedPower } from "./paired.ts";
import { account, emptyCost, meter, wallMs } from "./pilot.ts";
import { preflight } from "./preflight.ts";
import { pinOf, protocol, type Registration } from "./registration.ts";
import { exampleRegistration } from "./rehearsal.ts";
import type { Rule } from "./rules.ts";
import { identity } from "./search.ts";
import { buildSeries } from "./series.ts";
import { type Scenario, specimens } from "./specimens.ts";
import { type Side, type Training, transfer } from "./transfer.ts";
import { verifyTransfer } from "./transfer-replay.ts";

type Predictor = { worker: string; evaluate: Evaluate; close?: () => Promise<void> };
type Exercise = Exclude<Scenario, "missing">;
type Manifest = { scenario: Exercise; registration: Registration; policy: ReturnType<typeof protocol> };
type Receipt = { name: string; rule: Rule; usage: Usage; wallMs: number; rows: string };
type Batch = ReturnType<typeof specimens>;
type Practice = { events: unknown[]; trained: Record<Side, Training> };
type Seals = { manifest: string; a: string; b: string | null; elapsedMs: number };

function scenarioOf(name: string): Scenario {
	assert(
		name === "pass" || name === "small" || name === "transfer-tie" || name === "regression" || name === "missing",
		"unknown_scenario",
	);
	return name;
}

/** A new folder is the exclusive writer claim. Never resume a failed exercise as a fresh attempt. */
export async function rehearse(dir: string, scenario: Scenario, build: () => Promise<Predictor>) {
	if (scenario === "missing") return preflight();
	mkdirSync(dir, { mode: 0o700 });
	const start = performance.now();
	const batch = specimens(scenario);
	let manifest: string;
	let a: string;
	let b: string | null = null;
	let stage: "a" | "b" = "a";
	try {
		const predictor = await build();
		try {
			const registration = exampleRegistration(batch, predictor.worker, scenario);
			const plan: Manifest = { scenario, registration, policy: protocol() };
			put(dir, "manifest.json", plan);
			manifest = pinOf(plan);
			assert.equal(filePin(dir, "manifest.json"), manifest, "manifest_drift");
			const left = join(dir, "a");
			mkdirSync(left);
			const receipts = await predict(
				predictor.evaluate,
				batch.a.map((s) => s.input),
				[
					{ name: "H", rule: registration.human },
					{ name: "G", rule: registration.learned },
				],
			);
			put(left, "predictions.json", receipts);
			a = publish(left, { "predictions.json": pinOf(receipts) });
			assert.equal(filePin(dir, "manifest.json"), manifest, "manifest_drift");
			checkLayout(dir, ["manifest.json", "a"]);
			const result = scoreA(left, a, registration, batch);
			assert(result.cost.human.wallMs + result.cost.learned.wallMs <= performance.now() - start, "elapsed_drift");
			if (result.status === "pass") {
				stage = "b";
				b = await runB(join(dir, "b"), registration, batch, predictor.evaluate);
			}
			assert.equal(filePin(dir, "manifest.json"), manifest, "manifest_drift");
			assert.deepEqual(protocol(), plan.policy, "implementation_drift");
		} finally {
			await predictor.close?.();
		}
		const pins: Seals = { manifest, a, b, elapsedMs: performance.now() - start };
		const result = replay(dir, pins);
		put(dir, "pins.json", pins);
		put(dir, "report.json", result);
		const pin = publish(
			dir,
			{ "manifest.json": manifest, "pins.json": pinOf(pins), "report.json": pinOf(result) },
			b === null ? ["a"] : ["a", "b"],
		);
		return { status: "sealed" as const, pin, ...verifyAcceptance(dir, pin) };
	} catch (error) {
		// No label access for partial stages and no seal. Retain the full registered denominator.
		const total = stage === "a" ? batch.roster.a.quota.positive : batch.roster.b.groups.length;
		put(dir, "interrupted.json", { stage, ...incomplete(total) });
		throw error;
	}
}

function checkLayout(dir: string, expected: string[]) {
	assert(lstatSync(dir).isDirectory(), "invalid_stage_directory");
	assert.deepEqual(readdirSync(dir).sort(), expected.sort(), "unregistered_inventory");
}

// A later group must never be able to rewrite an earlier receipt before the batch seal.
function publish(dir: string, files: Record<string, string>, stages: string[] = []) {
	checkLayout(dir, [...Object.keys(files), ...stages]);
	for (const [name, expected] of Object.entries(files)) assert.equal(filePin(dir, name), expected, "receipt_drift");
	const pin = seal(dir);
	assert.deepEqual(read(dir, "seal.json"), { files }, "receipt_drift");
	return pin;
}

function pairPlan(registration: Registration, { first }: TaskGroup) {
	const order: [Side, Side] = first === "initial" ? ["initial", "inherited"] : ["inherited", "initial"];
	return { human: registration.human, inherited: registration.inherited, order, wallMs };
}

async function runB(dir: string, registration: Registration, batch: Batch, evaluate: Evaluate) {
	mkdirSync(dir);
	const files: Record<string, string> = {};
	for (const [i, group] of batch.roster.b.groups.entries()) {
		const plan = pairPlan(registration, group);
		const events: unknown[] = [];
		const trained = await transfer(plan, batch.b[i].practice, evaluate, (e) => events.push(e));
		verifyTransfer(plan, batch.roster.b.practice, events, trained);
		const lock = `practice-${i}.json`;
		put(dir, lock, { events, trained });
		const frozen = pinOf({ events, trained });
		files[lock] = frozen;
		assert.equal(filePin(dir, lock), frozen, "practice_drift");
		const inputs = batch.b[i].evaluation.map((s) => s.input);
		const receipts = await predict(evaluate, inputs, [
			{ name: "H", rule: registration.human },
			...plan.order.map((name) => ({ name, rule: trained[name].rule })),
		]);
		const name = `predictions-${i}.json`;
		put(dir, name, { frozen, receipts });
		files[name] = pinOf({ frozen, receipts });
	}
	return publish(dir, files);
}

async function predict(evaluate: Evaluate, inputs: Input[], rules: Pick<Receipt, "name" | "rule">[]) {
	const receipts: Receipt[] = [];
	for (const { name, rule } of rules) {
		const { run, remaining, finish, cost } = meter(evaluate);
		const rows: DevelopmentRow[] = [];
		const usage = await run(rule, inputs, remaining(), (row, i) => {
			assert(i === rows.length && inputs[i], "prediction_order");
			assert.deepEqual(Object.keys(row).sort(), ["applicable", "risk", "sites"], "unexpected_decision");
			rows.push({ ...row, snapshot: inputs[i].client.snapshot });
			return true;
		});
		assert(usage.count === inputs.length && rows.length === inputs.length, "incomplete_predictions");
		finish();
		receipts.push({
			name,
			rule,
			usage,
			wallMs: cost.wallMs,
			rows: gzipSync(JSON.stringify(rows)).toString("base64"),
		});
	}
	return receipts;
}

/** Recompute from pinned receipts under read-only Node permissions. No model, compiler or worker is invoked. */
export function verifyAcceptance(dir: string, pin: string) {
	verify(dir, pin);
	const pins = read<Seals>(dir, "pins.json");
	checkLayout(dir, ["manifest.json", "report.json", "pins.json", "seal.json", "a", ...(pins.b === null ? [] : ["b"])]);
	const result = replay(dir, pins, pin);
	assert.deepEqual(read(dir, "report.json"), result, "report_drift");
	return result;
}

function replay(dir: string, pins: Seals, archivePin?: string) {
	assert.equal(filePin(dir, "manifest.json"), pins.manifest, "manifest_drift");
	const { scenario, registration, policy } = read<Manifest>(dir, "manifest.json");
	assert(scenarioOf(scenario) !== "missing", "missing_material");
	const batch = specimens(scenario);
	const expected = protocol();
	// Only this externally pinned synthetic archive predates stricter accounting and preflight.
	if (archivePin === "7be2400092cc3fcc4fd35ac60ec6079068de029b59a1a152c42a1a3defb82337") {
		assert.equal(pinOf(policy), "6ef06772f7b1c9fb43c0e72925c64582a23f488b3e6b71a4c3282f9835d85029", "protocol_drift");
		for (const name of [
			"acceptance.ts",
			"pilot.ts",
			"registration.ts",
			"preflight.ts",
			"transfer-replay.ts",
			"paired.ts",
		])
			expected.implementation[name] = policy.implementation[name];
	}
	assert.deepEqual(policy, expected, "protocol_drift");
	const registered = exampleRegistration(batch, registration.worker, scenario);
	assert.deepEqual(registration, { ...registered, protocol: pinOf(expected) }, "registration_drift");
	const a = scoreA(join(dir, "a"), pins.a, registration, batch);
	assert.equal(pins.b !== null, a.status === "pass", "stage_order");
	assert.equal(readdirSync(dir).includes("b"), pins.b !== null, "unregistered_stage");
	const b = pins.b === null ? { status: "not_run" as const } : scoreB(join(dir, "b"), pins.b, registration, batch);
	const { humanMinutes, microCny, wallMs } = registration.development;
	const elapsedMs = pins.elapsedMs;
	let charged = a.cost.human.wallMs + a.cost.learned.wallMs;
	if (b.status !== "not_run") {
		for (const { human, initial, inherited } of b.costs)
			charged +=
				human.wallMs +
				initial.practice.wallMs +
				initial.prediction.wallMs +
				inherited.practice.wallMs +
				inherited.prediction.wallMs;
	}
	assert(Number.isFinite(elapsedMs) && elapsedMs >= charged, "elapsed_drift");
	return {
		scope: "synthetic",
		scenario,
		formal: "not_run",
		limits: policy.limits,
		development: { humanMinutes, microCny, wallMs },
		elapsedMs,
		a,
		b,
	};
}

function scoreA(dir: string, pin: string, registration: Registration, batch: Batch) {
	checkLayout(dir, ["seal.json", "predictions.json"]);
	verify(dir, pin);
	const receipts = read<Receipt[]>(dir, "predictions.json");
	const [human, learned] = predictions(receipts, batch.a.length, [
		{ name: "H", rule: registration.human },
		{ name: "G", rule: registration.learned },
	]);
	return { ...decideA(batch.a, human.rows, learned.rows), cost: { human: human.cost, learned: learned.cost } };
}

function scoreB(dir: string, pin: string, registration: Registration, batch: Batch) {
	checkLayout(dir, [
		"seal.json",
		...batch.roster.b.groups.flatMap((_, i) => [`practice-${i}.json`, `predictions-${i}.json`]),
	]);
	verify(dir, pin);
	const outcomes: GroupOutcome[] = [];
	const costs = [];
	for (const [i, group] of batch.roster.b.groups.entries()) {
		const plan = pairPlan(registration, group);
		const name = `practice-${i}.json`;
		const { events, trained } = read<Practice>(dir, name);
		verifyTransfer(plan, batch.roster.b.practice, events, trained);
		const { frozen, receipts } = read<{ frozen: string; receipts: Receipt[] }>(dir, `predictions-${i}.json`);
		assert.equal(frozen, filePin(dir, name), "practice_drift");
		const [human, first, second] = predictions(receipts, group.evaluation.length, [
			{ name: "H", rule: registration.human },
			...plan.order.map((name) => ({ name, rule: trained[name].rule })),
		]);
		const initial = group.first === "initial" ? first : second;
		const inherited = group.first === "inherited" ? first : second;
		const samples = batch.b[i].evaluation;
		outcomes.push({
			kind: "complete",
			initial: compareDevelopment(samples, human.rows, initial.rows),
			inherited: compareDevelopment(samples, human.rows, inherited.rows),
		});
		function sideCost({ firstGain, cost }: Training, prediction: ReturnType<typeof emptyCost>) {
			return { firstGain, practice: cost, prediction };
		}
		costs.push({
			human: human.cost,
			initial: sideCost(trained.initial, initial.cost),
			inherited: sideCost(trained.inherited, inherited.cost),
		});
	}
	return { ...decideB(batch.roster.b.windows, outcomes), costs };
}

function predictions(receipts: Receipt[], count: number, expected: Pick<Receipt, "name" | "rule">[]) {
	assert.deepEqual(
		receipts.map(({ name, rule }) => ({ name, rule })),
		expected,
		"prediction_rule_or_order",
	);
	const seen = new Map<number, DevelopmentRow[]>();
	return receipts.map((receipt) => {
		const { usage, wallMs: elapsed } = receipt;
		const cost = emptyCost();
		account(cost, usage);
		assert(elapsed >= usage.wallMs && elapsed <= wallMs, "wall_budget");
		cost.wallMs = elapsed;
		const rows: DevelopmentRow[] = JSON.parse(
			gunzipSync(Buffer.from(receipt.rows, "base64"), { maxOutputLength: 4 * 1024 * 1024 }).toString("utf8"),
		);
		assert(usage.count === count && rows.length === count, "incomplete_predictions");
		for (const row of rows)
			assert.deepEqual(Object.keys(row).sort(), ["applicable", "risk", "sites", "snapshot"], "unexpected_decision");
		const key = identity(receipt.rule);
		const previous = seen.get(key);
		if (previous) assert.deepEqual(rows, previous, "nondeterministic_prediction");
		else seen.set(key, rows);
		return { rows, cost };
	});
}

if (import.meta.main) {
	const [command, path, argument, runtime, ...extra] = process.argv.slice(2);
	assert(!extra.length, "extra_arguments");
	if (command === "preflight" && !path) console.log(JSON.stringify(preflight(), null, 2));
	else if (command === "plan" && path && argument && runtime) {
		const [total, win, loss] = [path, argument, runtime].map(Number);
		console.log(
			JSON.stringify(
				{
					total,
					win,
					loss,
					powerBeforeVeto: pairedPower(total, win, loss),
					minimumFor80PercentWithinTotal: minimumPairs(win, loss, total),
				},
				null,
				2,
			),
		);
	} else if (command === "verify" && path && argument && !runtime)
		console.log(JSON.stringify({ pin: argument, ...verifyAcceptance(resolve(path), argument) }, null, 2));
	else if (command === "drill" && path && argument && (runtime || argument === "missing"))
		console.log(
			JSON.stringify(await rehearse(resolve(path), scenarioOf(argument), () => buildSeries(runtime)), null, 2),
		);
	else
		assert.fail(
			"acceptance.ts preflight | plan N WIN_RATE LOSS_RATE | drill NEW_DIR SCENARIO NODE_ARCHIVE | verify DIR SHA256",
		);
}
