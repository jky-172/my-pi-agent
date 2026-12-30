// Link the independently locked C5 production snapshot to the adapters and both pre-inference batches.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { replayReviewBudget } from "../evaluation/final-budget.ts";
import { beforeLines, digestFile, finalArchive } from "../evaluation/final-freeze.ts";
import { batchDigests, reviewRoot, verifyReview } from "../evaluation/review-freeze.ts";
import { verifyEvidence } from "../evaluation/score.ts";

const app = join(import.meta.dirname, "../..");
export const validationRoot = join(app, "experiments/flash-validation");
const path = join(validationRoot, "freeze.json");
const adapters = [
	"scripts/evaluation/final-budget.ts",
	"scripts/evaluation/final-public.ts",
	"scripts/evaluation/final-synthetic.ts",
	"scripts/evaluation/review-freeze.ts",
	"package.json",
];
const replaced = new Set([...adapters, "README.md", "../../docs/DECISION_LOG.md"]);

// The next campaign archives the precise C5 sources that its production code or adapters supersede.
const superseded = new Set([
	...adapters,
	"scripts/validation/freeze.ts",
	"scripts/validation/compare.ts",
	"src/agent/analysis-agent.ts",
	"src/agent/context.ts",
	"src/agent/candidate-payload.ts",
	"src/agent/model.ts",
	"src/agent/release-facts.ts",
	"src/agent/verification.ts",
	"test/agent-early.test.ts",
	"test/analysis-input.test.ts",
	"test/compare-extraction.test.ts",
]);

function original(name: string) {
	return superseded.has(name)
		? join(app, "experiments/flash-grounded/previous", `${basename(name)}.txt`)
		: beforeLines(name);
}

function current() {
	const protocolFile = join(validationRoot, "protocol.json");
	const protocolDigest = digestFile(protocolFile);
	assert.equal(protocolDigest, "bb94b4efae8fcee03dd6897da0c8dbe30ebea136f2bd4085222da44301aa599e");
	const protocol = JSON.parse(readFileSync(protocolFile, "utf8"));
	const parent = join(app, "experiments/flash-facts/checksums.json");
	assert.equal(digestFile(parent), protocol.priorManifestSha256);
	const previous: Record<string, string> = JSON.parse(readFileSync(parent, "utf8"));
	for (const [name, expected] of Object.entries(previous)) {
		const file = replaced.has(name) ? join(validationRoot, "previous", `${basename(name)}.txt`) : original(name);
		assert.equal(digestFile(file), expected, `Frozen source drift: ${name}`);
	}
	verifyReview();
	verifyEvidence(reviewRoot);
	assert.equal(replayReviewBudget(reviewRoot).budgetUsedMicroCny, protocol.previousMicroCny);

	const files = [
		...adapters,
		"scripts/validation/freeze.ts",
		"scripts/validation/live.ts",
		"scripts/validation/compare.ts",
	];
	const hashes = Object.fromEntries(files.map((name) => [name, digestFile(original(name))]));
	const inputs = { ...batchDigests("synthetic", validationRoot), ...batchDigests("public", validationRoot) };
	return { protocolDigest, previousFiles: Object.keys(previous).length, hashes, inputs };
}

/** Check all production, scoring, model policy and annotation bytes prior to dispatch and replay. */
export function verifyValidation() {
	const { frozenAt, node, ...snapshot } = JSON.parse(readFileSync(path, "utf8"));
	assert.equal(new Date(frozenAt).toISOString(), frozenAt);
	assert.deepEqual(snapshot, current(), "Validation freeze changed");
	return { frozenAt, node, digest: digestFile(path) };
}

function independent() {
	const read = (dir: string, name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));
	const cohorts = [finalArchive, reviewRoot, validationRoot];
	const projects = cohorts.flatMap((dir) => read(dir, "synthetic-input/inputs.json"));
	assert.equal(projects.length, 12);
	for (const key of ["projectId", "packageName", "source", "file"])
		assert.equal(new Set(projects.map((r) => r[key])).size, projects.length, key);
	const labels = cohorts.flatMap((dir) => read(dir, "synthetic-input/labels.json"));
	const used = new Set(labels.slice(0, 8).map((r) => r.exportName));
	for (const [i, label] of labels.slice(8).entries()) {
		const fixture = projects[i + 8];
		assert.equal(label.id, fixture.id);
		assert(!used.has(label.exportName));
		used.add(label.exportName);
		const location = label.location;
		if (!location) continue;
		assert.equal(location.file, fixture.file);
		assert.equal(location.exportName, label.exportName);
		assert(
			fixture.source
				.split("\n")
				[location.line - 1].slice(location.column - 1)
				.startsWith(location.exportName),
		);
	}
	const all = [...projects, ...cohorts.flatMap((dir) => read(dir, "public/inputs.json"))];
	for (const key of ["repository", "releaseId", "rawBody"])
		assert.equal(new Set(all.map((r) => r.release[key])).size, all.length, key);
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["--seal"]);
	assert(!existsSync(join(app, ".artifacts/evaluation/flash-validation")));
	assert(!existsSync(join(validationRoot, "checksums.json")));
	independent();
	const snapshot = current();
	const record = { frozenAt: new Date().toISOString(), node: process.version, ...snapshot };
	writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx", flush: true });
	console.log(verifyValidation());
}
