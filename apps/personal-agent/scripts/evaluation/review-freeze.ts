// Lock the new implementation before collecting fresh inputs, then bind each batch to that version.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { flashModel } from "../../src/agent/model.ts";
import { replayFinalBudget } from "./final-budget.ts";
import { beforeLines, digestFile, finalArchive, verifyFreeze } from "./final-freeze.ts";
import { verifyEvidence } from "./score.ts";

const app = join(import.meta.dirname, "../..");
export const reviewRoot = join(app, "experiments/flash-review");
const path = join(reviewRoot, "freeze.json");
const protocol = {
	model: flashModel,
	temperature: 0,
	thinkingBudget: 1024,
	maxOutputTokens: 2048,
	requestMs: 90000,
	extractionMs: 120000,
	idleMs: 45000,
	taskMs: 300000,
	attempts: 4,
	tools: 8,
	retries: 0,
	policy: "optimized",
	flashSchema: "early",
	verifier: "clauses-4",
	baseline: "clauses-3",
	prompt: "upgrade-4",
	previousMicroCny: 8770917,
	capMicroCny: 20000000,
	plan: ["4 new synthetic projects x M0,M1 once each", "8 fresh GitHub releases x one model response"],
	scoring: [
		"strict and validSequence, failures retained",
		"one-to-one full-line match, disagreement pending by line",
		"compare both hosts on identical proposals",
	],
	formalHoldout: "not_run",
	expansion: false,
};

// Only the files replaced after the review use their original, hash-checked bytes.
const superseded = new Set([
	"src/agent/analysis-agent.ts",
	"src/agent/context.ts",
	"src/agent/model.ts",
	"src/agent/verification.ts",
	"src/agent/candidate-payload.ts",
	"scripts/evaluation/review-freeze.ts",
]);

const validationAdapters = new Set([
	"scripts/evaluation/final-budget.ts",
	"scripts/evaluation/final-public.ts",
	"scripts/evaluation/final-synthetic.ts",
]);

function current() {
	verifyFreeze();
	verifyEvidence(finalArchive);
	assert.equal(replayFinalBudget(finalArchive).budgetUsedMicroCny, protocol.previousMicroCny);
	const prior = JSON.parse(readFileSync(join(finalArchive, "freeze.json"), "utf8"));
	const names = new Set([...Object.keys(prior.hashes), "experiments/flash-final/checksums.json"]);
	for (const dir of ["src", "scripts/evaluation", "experiments/flash-review/previous"]) {
		for (const file of readdirSync(join(app, dir), { recursive: true, encoding: "utf8" })) {
			if (!/\.ts(?:\.txt)?$/.test(file)) continue;
			names.add(`${dir}/${file.replaceAll("\\", "/")}`);
		}
	}
	names.delete("src/agent/release-facts.ts");
	names.delete("src/agent/grounded.ts");
	names.delete("src/agent/line-evidence.ts");
	names.delete("src/agent/semantic.ts");
	names.delete("scripts/evaluation/compare-facts.ts");
	const hashes = Object.fromEntries(
		[...names].sort().map((name) => {
			if (validationAdapters.has(name))
				return [name, digestFile(join(app, "experiments/flash-validation/previous", `${basename(name)}.txt`))];
			const file = superseded.has(name)
				? join(app, "experiments/flash-facts/previous", `${basename(name)}.txt`)
				: beforeLines(name);
			return [name, digestFile(file)];
		}),
	);
	return { base: prior.base, protocol, hashes };
}

export function verifyReview() {
	assert.equal(digestFile(path), "87a58097c5789afbb48fe9fe7f8e03c23058ea96f084a78cd74d2ca217f669c1");
	const { frozenAt, node, ...snapshot } = JSON.parse(readFileSync(path, "utf8"));
	assert.equal(new Date(frozenAt).toISOString(), frozenAt);
	assert.deepEqual(snapshot, current(), "Frozen implementation changed");
	return { frozenAt, node, digest: digestFile(path), files: Object.keys(snapshot.hashes).length };
}

export function batchDigests(batch: "synthetic" | "public", root = reviewRoot) {
	const files =
		batch === "synthetic"
			? ["synthetic-input/inputs.json", "synthetic-input/labels.json"]
			: ["public/inputs.json", "public/labels.json", "public/review-b.json", "public/sources.md"];
	return Object.fromEntries(files.map((name) => [name, digestFile(join(root, name))]));
}

if (import.meta.main) {
	assert.equal(process.argv[2], "--seal");
	for (const name of ["synthetic-input", "public", "checksums.json"])
		assert(!existsSync(join(reviewRoot, name)), "New data already present");
	const record = { frozenAt: new Date().toISOString(), node: process.version, ...current() };
	writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx", flush: true });
	console.log(verifyReview());
}
