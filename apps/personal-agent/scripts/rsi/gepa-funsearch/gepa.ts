// Write and verify a two-batch, zero-model GEPA development run. This entry point cannot open a formal task.
import assert from "node:assert/strict";
import { createHash, hash } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { filePin, put, read } from "../archive.ts";
import { compareDevelopment, type DevelopmentRow } from "./comparison.ts";
import { development } from "./development.ts";
import { type RecordEvent, rounds } from "./evolve.ts";
import type { Evaluate } from "./fitness.ts";
import { initial, instructionText } from "./instruction.ts";
import { verifyLedger } from "./ledger.ts";
import { probe } from "./measure.ts";
import { arms, type Batch, batches, type Final, pilot, predictFinals, wallMs } from "./pilot.ts";
import { lock } from "./receipts.ts";
import { humanPairs, readRule } from "./rules.ts";
import { identity, seed } from "./search.ts";
import { buildSeries } from "./series.ts";

type Predictor = { worker: string; evaluate: Evaluate; close?: () => Promise<void> };
type Seal = {
	manifest: string;
	events: string;
	predictions: string;
	chosen: Final[];
	selectionCost: Awaited<ReturnType<typeof pilot>>["selectionCost"];
	elapsedMs: number;
};

/** One writer, one execution, no retry. A missing seal never counts as a completed comparison. */
export async function runGepa(dir: string, predictor: Predictor) {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const unlock = lock(dir);
	try {
		assert.deepEqual(readdirSync(dir), [".writer"], "already_started");
		const plan = registration(predictor.worker);
		put(dir, "manifest.json", plan);
		const manifest = filePin(dir, "manifest.json");
		const start = performance.now();
		const log = join(dir, "events.jsonl");
		const journal = createHash("sha256");
		writeFileSync(log, "", { flag: "wx", flush: true });
		const record: RecordEvent = (event) => {
			const line = `${JSON.stringify(event)}\n`;
			appendFileSync(log, line, { flush: true });
			journal.update(line);
		};
		record({ kind: "registered", manifest });
		const { chosen, selectionCost, bytes } = await execute(predictor, record);
		const elapsedMs = performance.now() - start;
		const events = journal.digest("hex");
		checkJournal(dir, { events, chosen, selectionCost, elapsedMs });
		assert.equal(filePin(dir, "manifest.json"), manifest, "manifest_drift");
		assert.deepEqual(registration(predictor.worker), plan, "implementation_drift");
		const predictions = hash("sha256", bytes);
		writeFileSync(join(dir, "predictions.gz"), bytes, { flag: "wx", flush: true });
		assert.equal(filePin(dir, "predictions.gz"), predictions, "prediction_drift");
		const seal: Seal = { manifest, events, predictions, chosen, selectionCost, elapsedMs };
		put(dir, "seal.json", seal);
		return filePin(dir, "seal.json");
	} finally {
		unlock();
	}
}

async function execute(predictor: Predictor, record: RecordEvent) {
	try {
		const { chosen, selectionCost } = await pilot(predictor.evaluate, record);
		const bytes = await predictFinals(chosen, predictor.evaluate, record);
		return { chosen, selectionCost, bytes };
	} finally {
		await predictor.close?.();
	}
}

function checkJournal(dir: string, seal: Pick<Seal, "events" | "chosen" | "selectionCost" | "elapsedMs">) {
	const journal = readFileSync(join(dir, "events.jsonl"));
	assert.equal(hash("sha256", journal), seal.events, "journal_drift");
	verifyLedger(journal.toString("utf8"), seal.chosen, seal.selectionCost, seal.elapsedMs);
}

const seriesFiles = ["series.py", "series.ts", "ledger.ts"];

function registration(worker: string) {
	assert.match(worker, /^[0-9a-f]{64}$/, "invalid_worker");
	const snapshots = new Set<string>();
	const packages = new Set<string>();
	const groups = batches.flatMap((batch) =>
		(["practice", "selection", "evaluation"] as const).map((split) => {
			const samples = development(batch, split);
			const references = samples.map(({ input }) => {
				const { name, client } = input;
				assert(!snapshots.has(client.snapshot) && !packages.has(name), "overlapping_project");
				snapshots.add(client.snapshot);
				packages.add(name);
				return client.snapshot;
			});
			const positives = samples.filter((s) => s.category === "positive").length;
			assert(
				positives &&
					samples.some((s) => s.category === "ordinary") &&
					samples.some((s) => s.category === "boundary"),
				"missing_controls",
			);
			return { batch, split, positives, references };
		}),
	);
	const files = [
		...seriesFiles,
		"gepa.ts",
		"pilot.ts",
		"evolve.ts",
		"reflection.ts",
		"instruction.ts",
		"development.ts",
		"comparison.ts",
		"search.ts",
		"fitness.ts",
		"practice.ts",
		"rules.ts",
		"bindings.ts",
		"project.ts",
		"predictor.ts",
		"isolate-rule.ts",
		"receipts.ts",
		"target.ts",
		"measure.ts",
		"stream.py",
		"meter.py",
		"../judge.ts",
		"../archive.ts",
		"../policy.ts",
		"../validation/sandbox.py",
		"../../npm-p0/prepare.py",
		"../../npm-p0/isolate.py",
		"../../npm-p0/week3/score.ts",
		"../../npm-p0/week3-closeout/seal.ts",
		"../../evaluation/claims.ts",
		"../../../src/evolution/policy.ts",
		"../../../src/evolution/static.ts",
		"../../../src/analysis/frozen-program.ts",
		"../../../src/analysis/import-index.ts",
		"../../../src/analysis/call-index.ts",
		"../../../src/analysis/package-api.ts",
	];
	return {
		scope: "synthetic-gepa",
		schema: 1,
		worker,
		host: { node: process.version, platform: process.platform, arch: process.arch },
		isolation: probe,
		groups,
		arms,
		humanPairs,
		seed,
		initial,
		instruction: instructionText(initial),
		limits: {
			rounds,
			candidates: 2 * rounds,
			reflections: rounds,
			wallMs,
			selectionWallMs: wallMs,
			modelRequests: 0,
			tokens: 0,
			microCny: 0,
			retries: 0,
			externalRuns: 0,
		},
		stopAfter: 2,
		implementation: Object.fromEntries(files.map((f) => [f, filePin(import.meta.dirname, f)])),
	};
}

/** Recompute paired scores from the pinned final predictions, without executing a worker or requesting a model. */
export function verifyGepa(dir: string, pin: string) {
	assert.equal(filePin(dir, "seal.json"), pin, "seal_drift");
	const seal = read<Seal>(dir, "seal.json");
	assert.equal(filePin(dir, "manifest.json"), seal.manifest, "manifest_drift");
	const plan = read<ReturnType<typeof registration>>(dir, "manifest.json");
	const expected = registration(plan.worker);
	// Only this sealed pilot predates shared startup. Recompute its scores and check every original charge.
	if (pin === "ec6511c155f57bfd8bfdcd300a95ab954e632df2563d5a2b280e04aab9f65356") {
		expected.implementation["gepa.ts"] = "6700998a50e87559bfd115459f4970fe12f02d38930d727328a590164f52f2f1";
		expected.implementation["pilot.ts"] = "07385146a77d90a34decbc574742475e2727d83f1c9581d5c4f86ce0621c3a38";
		expected.implementation["evolve.ts"] = "ce99926d9ccec2c8a4d7efc38e150b40b89322361bf17132cce87a319b1ad3a4";
		expected.implementation["reflection.ts"] = "8cbe98fc926fd0f715c4beede1988a088c758400713b85df3e15a3add07206f6";
		expected.implementation["isolate-rule.ts"] = "e8643bd7abca7e4242d15a47d95a21943c250e1450478d117179d858ccf69750";
		expected.implementation["stream.py"] = "259842950bc79465e75fba4818273561e9c93a96ad3c5d7df9c55c9ddd47c55a";
		for (const file of seriesFiles) delete expected.implementation[file];
	}
	assert.deepEqual(plan, expected, "implementation_drift");
	checkJournal(dir, seal);
	const data = readFileSync(join(dir, "predictions.gz"));
	assert.equal(hash("sha256", data), seal.predictions, "prediction_drift");
	const blocks = gunzipSync(data, { maxOutputLength: 4 * 1024 * 1024 })
		.toString("utf8")
		.trimEnd()
		.split("\n")
		.map((line) => {
			const block: { batch: Batch; key: number; rows: DevelopmentRow[] } = JSON.parse(line);
			return block;
		});
	const used = new Set<(typeof blocks)[number]>();
	const { chosen, selectionCost, elapsedMs } = seal;
	assert(chosen.length === arms.length * batches.length && selectionCost.wallMs <= wallMs, "incomplete_pilot");
	const results = batches.map((batch) => {
		function rows(arm: Final["arm"]) {
			const final = chosen.find((c) => c.batch === batch && c.arm === arm);
			assert(final, "missing_arm");
			assert(final.cost.wallMs > 0 && final.cost.wallMs <= wallMs && final.cost.workers > 0, "invalid_cost");
			assert.equal(final.attempts, arm === "H" ? 0 : 2 * rounds, "candidate_count");
			assert.equal(final.reflections, arm === "G" || arm === "reset" ? rounds : 0, "reflection_count");
			const key = identity(readRule(final.rule));
			const block = blocks.find((b) => b.batch === batch && b.key === key);
			assert(block, "missing_predictions");
			used.add(block);
			return block.rows;
		}
		const evaluation = development(batch, "evaluation");
		const h = rows("H"),
			f = rows("F"),
			g = rows("G"),
			reset = rows("reset");
		const fixed = compareDevelopment(evaluation, h, f);
		const learned = compareDevelopment(evaluation, h, g);
		const cleared = compareDevelopment(evaluation, h, reset);
		const reflection = compareDevelopment(evaluation, f, g);
		const transfer = compareDevelopment(evaluation, reset, g);
		// Both reflective searches start cold in batch one. A tie there says nothing about transfer.
		const transferEligible = batch !== batches[0];
		const gained = learned.improved && reflection.improved;
		return { batch, fixed, learned, cleared, reflection, transfer, transferEligible, gained };
	});
	assert.equal(used.size, blocks.length, "extra_predictions");
	const human = chosen.filter((c) => c.arm === "H");
	assert.deepEqual(human[0].rule, human[1].rule, "changing_human");
	const stopped = results.slice(-plan.stopAfter).every((row) => !row.gained);
	return {
		scope: plan.scope,
		limits: plan.limits,
		elapsedMs,
		selectionCost,
		chosen,
		results,
		decision: stopped ? "stop_no_gain" : "pilot_complete",
		reference: "H",
		formal: "not_run",
	};
}

if (import.meta.main) {
	const [command, output, argument, ...extra] = process.argv.slice(2);
	assert(
		(command === "drill" || command === "verify") && output && argument && !extra.length,
		"gepa.ts drill DIR NODE_ARCHIVE | verify DIR SEAL_SHA256",
	);
	const dir = resolve(output);
	const pin = command === "drill" ? await runGepa(dir, await buildSeries(argument)) : argument;
	console.log(JSON.stringify({ pin, ...verifyGepa(dir, pin) }, null, 2));
}
