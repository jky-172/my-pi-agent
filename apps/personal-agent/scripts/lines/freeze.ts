// Freeze the line protocol and bind it to the same observations, schedule and budget as the quoted baseline.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { replayGroundedBudget } from "../evaluation/final-budget.ts";
import { beforeUpstream, digestFile } from "../evaluation/final-freeze.ts";
import { batchDigests } from "../evaluation/review-freeze.ts";
import { verifyEvidence } from "../evaluation/score.ts";
import { groundedRoot, verifyGrounded } from "../grounded/freeze.ts";

const app = join(import.meta.dirname, "../..");
export const linesRoot = join(app, "experiments/flash-lines");
const plan = join(linesRoot, "protocol.json");
const seal = join(linesRoot, "freeze.json");

function protocol() {
	const baseline = verifyGrounded();
	assert.equal(baseline.digest, "8f27804a8396b45897a12e83d4f53b4fb739172bd90ad6c168f2e386065d58d0");
	const priorManifestSha256 = digestFile(join(groundedRoot, "checksums.json"));
	assert.equal(priorManifestSha256, "f1c21c27c0896737dcc31c37cff3bf6fe9ee520c1988a36eea921e1318563b82");
	verifyEvidence(groundedRoot);
	const previousMicroCny = replayGroundedBudget(groundedRoot).budgetUsedMicroCny;
	assert.equal(previousMicroCny, 9_480_355);
	const {
		frozenAt: _registered,
		hashes: _sources,
		...parent
	} = JSON.parse(readFileSync(join(groundedRoot, "protocol.json"), "utf8"));
	return {
		...parent,
		baseline: "flash-grounded",
		priorManifestSha256,
		previousMicroCny,
		flashSchema: "lines",
		extractionPrompt: "single-lines-1",
		sampling: [
			"Paired regression on the exact existing projects, releases, provisional labels and execution order. No new data. Each planned task once.",
		],
		scoring: [
			parent.scoring[0],
			"Host materializes the cited physical line. Same line/field matching and clauses-6 verification on both runs. Keep failed requests.",
			"Primary latency is the median post-lookup model time including any draft, on tasks with outputs in both batches. Report paired differences plus all-attempt medians, strict completion, timeouts and usage separately.",
			"Compare with historical receipts. No concurrent control. The expansion gate remains diagnostic only.",
		],
	};
}
function snapshot() {
	assert.deepEqual(JSON.parse(readFileSync(plan, "utf8")), protocol());
	const inputs = { ...batchDigests("synthetic", linesRoot), ...batchDigests("public", linesRoot) };
	for (const batch of ["synthetic", "public"] as const)
		assert.deepEqual(batchDigests(batch, linesRoot), batchDigests(batch, groundedRoot), "Unpaired data");
	const files = [
		"package.json",
		"../../package-lock.json",
		"../../docs/annotation-spec.md",
		"scripts/compare-extraction.ts",
		"scripts/score-extraction.ts",
	];
	for (const dir of [
		"src",
		"scripts/evaluation",
		"scripts/validation",
		"scripts/grounded",
		"scripts/lines",
		"experiments/flash-lines/previous",
	]) {
		for (const name of readdirSync(join(app, dir), { recursive: true, encoding: "utf8" })) {
			const path = `${dir}/${name.replaceAll("\\", "/")}`;
			if (path !== "src/agent/semantic.ts" && (name.endsWith(".ts") || name.endsWith(".txt"))) files.push(path);
		}
	}
	return {
		protocolDigest: digestFile(plan),
		inputs,
		hashes: Object.fromEntries(files.sort().map((f) => [f, digestFile(beforeUpstream(f))])),
	};
}

/** Check both versions and the original cumulative opening balance before live dispatch or offline scoring. */
export function verifyLines() {
	const { node, frozenAt, ...record } = JSON.parse(readFileSync(seal, "utf8"));
	assert.equal(new Date(frozenAt).toISOString(), frozenAt);
	assert.deepEqual(snapshot(), record, "Line evaluation drift");
	return { node, frozenAt, digest: digestFile(seal) };
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["--seal"]);
	assert(!existsSync(join(app, ".artifacts/evaluation/flash-lines")));
	assert(!existsSync(join(linesRoot, "checksums.json")));
	writeFileSync(plan, `${JSON.stringify(protocol(), null, 2)}\n`, { flag: "wx", flush: true });
	const snapshotBeforeRun = snapshot();
	writeFileSync(
		seal,
		`${JSON.stringify({ node: process.version, frozenAt: new Date().toISOString(), ...snapshotBeforeRun }, null, 2)}\n`,
		{ flag: "wx", flush: true },
	);
	console.log(verifyLines());
}
