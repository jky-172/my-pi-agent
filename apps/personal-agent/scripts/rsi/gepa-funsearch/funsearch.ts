// Write-once synthetic development runs. Only explicitly pinned model registrations may use the network.
import assert from "node:assert/strict";
import { createHash, hash } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { filePin, put, read } from "../archive.ts";
import { type Evaluate, rescore } from "./fitness.ts";
import { buildPredictor, buildWorker } from "./isolate-rule.ts";
import { probe } from "./measure.ts";
import { samples } from "./practice.ts";
import { modelPlan, openProposer } from "./proposer.ts";
import { lock } from "./receipts.ts";
import { readRule } from "./rules.ts";
import { type Limits, search, seed } from "./search.ts";

type Mode = "fixed" | "model";
type Result = Awaited<ReturnType<typeof search>>;
type Summary = Omit<Extract<Result, { kind: "complete" }>, "control" | "winner"> | Extract<Result, { kind: "stopped" }>;
type Seal = {
	manifest: string;
	events: string;
	predictions: string | null;
	controlBytes: number;
	summary: Summary;
	wallMs: number;
};

/** Register the budget before looking up credentials or calling a provider. */
export function register(dir: string, mode: Mode, limits: Limits, worker: string) {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const unlock = lock(dir);
	try {
		assert.deepEqual(readdirSync(dir), [".writer"], "not_empty");
		put(dir, "manifest.json", manifest(dir, mode, limits, worker));
		return filePin(dir, "manifest.json");
	} finally {
		unlock();
	}
}

const accountingFiles = [
	"receipts.ts",
	"../archive.ts",
	"../../npm-p0/week3-closeout/seal.ts",
	"../../npm-p0/projects.ts",
	"../../evaluation/budget.ts",
	"../../../src/agent/analysis-agent.ts",
	"../../../src/evolution/policy.ts",
];

function manifest(dir: string, mode: Mode, limits: Limits, worker: string) {
	assert.match(worker, /^[a-f0-9]{64}$/, "invalid_worker");
	const { rounds, candidates, modelRequests, tokens, microCny, wallMs } = limits;
	for (const value of [rounds, candidates, modelRequests, tokens, microCny, wallMs])
		assert(Number.isSafeInteger(value) && value >= 0, "invalid_budget");
	assert(rounds > 0 && rounds <= 3 && candidates > 0 && candidates <= 2 * rounds, "invalid_search_size");
	assert(wallMs > 0 && wallMs <= 300_000, "invalid_deadline");
	if (mode === "fixed") assert(!modelRequests && !tokens && !microCny, "fixed_only");
	else
		assert(
			mode === "model" &&
				modelRequests === candidates &&
				tokens >= modelPlan.tokens &&
				microCny >= modelPlan.microCny,
			"invalid_reservation",
		);
	const files = [
		"funsearch.ts",
		"search.ts",
		"fitness.ts",
		"practice.ts",
		"proposer.ts",
		"isolate-rule.ts",
		"measure.ts",
		"meter.py",
		"stream.py",
		"target.ts",
		"predictor.ts",
		"rules.ts",
		"bindings.ts",
		"project.ts",
		"../judge.ts",
		"../policy.ts",
		"../validation/sandbox.py",
		"../../npm-p0/prepare.py",
		"../../npm-p0/isolate.py",
		"../../npm-p0/week3/score.ts",
		"../../npm-p0/week3-explain/transport.ts",
		"../../npm-p0/week3-live/transport.ts",
		"../../evaluation/flash-budget.ts",
		"../../evaluation/claims.ts",
		"../../../src/agent/model.ts",
		"../../../src/analysis/frozen-program.ts",
		"../../../src/analysis/import-index.ts",
		"../../../src/analysis/call-index.ts",
		"../../../src/analysis/package-api.ts",
		"../../../src/evolution/static.ts",
		...accountingFiles,
	];
	return {
		schema: 1,
		scope: "synthetic",
		worker,
		mode,
		directory: mode === "model" ? realpathSync(dir) : null,
		seed,
		model: mode === "model" ? modelPlan : null,
		limits: { rounds, candidates, modelRequests, tokens, microCny, wallMs },
		retries: 0,
		externalRuns: 0,
		host: { node: process.version, platform: process.platform, arch: process.arch },
		isolation: probe,
		implementation: Object.fromEntries(files.map((f) => [f, filePin(import.meta.dirname, f)])),
	};
}

function checked(dir: string, pin: string, sealPin?: string) {
	assert.equal(filePin(dir, "manifest.json"), pin, "manifest_drift");
	const plan = read<ReturnType<typeof manifest>>(dir, "manifest.json");
	const expected = manifest(dir, plan.mode, plan.limits, plan.worker);
	// Only the published drill can be rescored with its original journal writer. Dispatch
	// never accepts an old registration, and the scorer and predictor must still match.
	if (sealPin === "8310552404da45db391ba4f320c63700419812d54ef3628ad6342d27d6863c72") {
		expected.implementation["funsearch.ts"] = "b84c2832341601681f474b8ca3bf417ed629f1b380b58c21a92842ab8b857d59";
		expected.implementation["search.ts"] = "770ed156f2ab4d27a751304a24248386d5e48736163ec7ab24d27380de7559ea";
		expected.implementation["isolate-rule.ts"] = "e8643bd7abca7e4242d15a47d95a21943c250e1450478d117179d858ccf69750";
		expected.implementation["stream.py"] = "259842950bc79465e75fba4818273561e9c93a96ad3c5d7df9c55c9ddd47c55a";
		for (const file of accountingFiles) delete expected.implementation[file];
	}
	assert.deepEqual(plan, expected, "plan_drift");
	return plan;
}

/** Claim the registration once. Crashes and incomplete charges leave the reservation closed to retries. */
export async function dispatch(
	dir: string,
	pin: string,
	mode: Mode,
	predictor: { worker: string; evaluate: Evaluate },
) {
	const unlock = lock(dir);
	try {
		assert.deepEqual(readdirSync(dir).sort(), [".writer", "manifest.json"], "already_started");
		const { limits, mode: registered, worker } = checked(dir, pin);
		assert.equal(mode, registered, "mode_drift");
		assert.equal(predictor.worker, worker, "worker_drift");
		const start = performance.now();
		const deadline = start + limits.wallMs;
		const path = join(dir, "events.jsonl");
		const first = `${JSON.stringify({ kind: "start", manifest: pin, worker: predictor.worker })}\n`;
		writeFileSync(path, first, { flag: "wx", flush: true });
		const journal = createHash("sha256").update(first);
		function record(event: unknown) {
			const line = `${JSON.stringify(event)}\n`;
			appendFileSync(path, line, { flush: true });
			journal.update(line);
		}
		async function run(): Promise<Result> {
			if (mode === "fixed") return search({ kind: "fixed" }, limits, predictor.evaluate, record, deadline);
			let model: Awaited<ReturnType<typeof openProposer>>;
			try {
				model = await openProposer(process.env.SILICONFLOW_API_KEY?.trim() ?? "", deadline - performance.now());
			} catch {
				const reason = performance.now() >= deadline ? "wall_budget" : "model_preflight";
				const spent = { candidates: 0, modelRequests: 0, tokens: 0, microCny: 0 };
				record({ kind: "stopped", reason, spent, pending: null });
				return { kind: "stopped", reason, spent, pending: null, rule: seed };
			}
			record({ kind: "tariff", pricingHash: model.pricingHash });
			return search({ kind: "model", propose: model.propose }, limits, predictor.evaluate, record, deadline);
		}
		const result = await run();
		const wallMs = performance.now() - start;
		const events = journal.digest("hex");
		assert.equal(filePin(dir, "events.jsonl"), events, "journal_drift");
		checked(dir, pin);
		let summary: Summary;
		let predictions: string | null = null;
		let controlBytes = 0;
		if (result.kind === "complete") {
			assert(wallMs <= limits.wallMs, "budget_exceeded");
			const { control, winner, ...rest } = result;
			summary = rest;
			controlBytes = control.reduce((n, b) => n + b.length, 0);
			const bytes = Buffer.concat(control === winner ? control : [...control, ...winner]);
			writeFileSync(join(dir, "predictions.gz"), bytes, { flag: "wx", flush: true });
			predictions = filePin(dir, "predictions.gz");
		} else summary = result;
		const seal: Seal = {
			manifest: pin,
			events,
			predictions,
			controlBytes,
			summary,
			wallMs,
		};
		put(dir, "seal.json", seal);
		return { pin: filePin(dir, "seal.json"), summary, wallMs };
	} finally {
		unlock();
	}
}

/** Verify the pinned journal and independently score only the two retained selection predictions. */
export function verifySearch(dir: string, pin: string) {
	assert.equal(filePin(dir, "seal.json"), pin, "seal_drift");
	const seal = read<Seal>(dir, "seal.json");
	const { mode, limits } = checked(dir, seal.manifest, pin);
	assert.equal(filePin(dir, "events.jsonl"), seal.events, "journal_drift");
	const { summary, controlBytes, wallMs } = seal;
	readRule(summary.rule);
	if (summary.kind === "complete") {
		assert(wallMs <= limits.wallMs && summary.spent.candidates === 2 * limits.rounds, "incomplete_run");
		for (const key of ["modelRequests", "tokens", "microCny", "candidates"] as const)
			assert(summary.spent[key] <= limits[key], "budget_exceeded");
		assert.equal(filePin(dir, "predictions.gz"), seal.predictions, "prediction_drift");
		const data = readFileSync(join(dir, "predictions.gz"));
		const batch = samples("selection");
		const base = rescore(batch, data.subarray(0, controlBytes));
		const next = summary.id === 0 ? base : rescore(batch, data.subarray(controlBytes), base);
		if (summary.id === 0) assert.equal(data.length, controlBytes);
		assert.deepEqual(base.counts, summary.baseline, "baseline_drift");
		assert.deepEqual(next.counts, summary.selected, "selection_drift");
	} else {
		assert.equal(seal.predictions, null);
		assert.deepEqual(summary.rule, seed);
	}
	return { scope: "synthetic", mode, summary, wallMs };
}

if (import.meta.main) {
	const [command, output, ...args] = process.argv.slice(2);
	assert(output, "funsearch.ts drill|register|model|verify DIR ...");
	const dir = resolve(output);
	if (command === "verify") {
		assert.equal(args.length, 1, "verify DIR SEAL_SHA256");
		console.log(JSON.stringify(verifySearch(dir, args[0])));
	} else if (command === "register") {
		assert.equal(args.length, 4, "register DIR ROUNDS TOKENS MICRO_CNY WALL_MS");
		const [rounds, tokens, microCny, wallMs] = args.map(Number);
		const limits = { rounds, candidates: rounds * 2, modelRequests: rounds * 2, tokens, microCny, wallMs };
		const worker = hash("sha256", await buildWorker());
		console.log(JSON.stringify({ pin: register(dir, "model", limits, worker), limits, modelPlan }));
	} else {
		const [runtime, option] = args;
		assert(
			runtime && args.length <= 2 && (command === "drill" || (command === "model" && option)),
			"drill DIR NODE_ARCHIVE [CANDIDATE_LIMIT] | model DIR NODE_ARCHIVE MANIFEST_SHA256",
		);
		const mode = command === "drill" ? "fixed" : "model";
		const predictor = await buildPredictor(runtime);
		const pin =
			mode === "fixed"
				? register(
						dir,
						mode,
						{
							rounds: 3,
							candidates: Number(option ?? 6),
							modelRequests: 0,
							tokens: 0,
							microCny: 0,
							wallMs: 300_000,
						},
						predictor.worker,
					)
				: option;
		const result = await dispatch(dir, pin, mode, predictor);
		console.log(JSON.stringify(result));
		if (result.summary.kind === "stopped") process.exitCode = 1;
	}
}
