// Pin the previously uncommitted production tree and original scoring inputs before new observations.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { replayFlashBudget } from "./flash-budget.ts";
import { verifyEvidence } from "./score.ts";

const app = join(import.meta.dirname, "../..");
export const finalArchive = join(app, "experiments/flash-final");

// Original bytes recovered from the sealed replay ZIP. Only these files were superseded.
const superseded = new Set([
	"src/agent/verification.ts",
	"src/agent/removals.ts",
	"src/agent/model.ts",
	"src/agent/candidate-payload.ts",
	"src/agent/analysis-agent.ts",
	"src/agent/context.ts",
	"scripts/evaluation/final-agent.ts",
	"scripts/evaluation/final-freeze.ts",
	"scripts/evaluation/final-synthetic.ts",
	"scripts/evaluation/final-budget.ts",
	"scripts/evaluation/final-public.ts",
]);

/** Reconstruct the C7 manifest from the sealed 200-release archive, before regression work. */
export function beforeRegression(name: string) {
	const prior = join(
		app,
		"experiments/flash-regression/previous",
		`${name.replace(/^\.\.\/\.\.\/docs\//, "docs/")}.txt`,
	);
	return existsSync(prior) ? prior : join(app, name);
}

/** Use the line run's original bytes when C7 supersedes a file shared with the offline baseline. */
export function beforeUpstream(name: string) {
	const prior = join(
		app,
		"experiments/flash-upstream/previous",
		`${name.replace(/^\.\.\/\.\.\/docs\//, "docs/")}.txt`,
	);
	return existsSync(prior) ? prior : beforeRegression(name);
}

/** Historical manifests hash the original bytes before the line protocol replaced shared files. */
export function beforeLines(name: string) {
	const prior = join(app, "experiments/flash-lines/previous", `${name.replace(/^\.\.\/\.\.\/docs\//, "docs/")}.txt`);
	return existsSync(prior) ? prior : beforeUpstream(name);
}

export function previousDigest(name: string) {
	return digestFile(
		superseded.has(name)
			? join(app, "experiments/flash-review/previous", `${basename(name)}.txt`)
			: beforeLines(name),
	);
}

export function digestFile(file: string) {
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

export function verifyFreeze() {
	const path = join(finalArchive, "freeze.json");
	const digest = digestFile(path);
	assert.equal(digest, "5822035da47c0dc54e560fe0b4ff6c1bc274b9d2eb3f6d9f1c4aa7ee3cef09bb", "Frozen protocol changed");
	const { hashes, previousMicroCny, capMicroCny, frozenAt } = JSON.parse(readFileSync(path, "utf8"));
	for (const [name, expected] of Object.entries(hashes)) {
		assert.equal(previousDigest(name), expected, `Frozen source drift: ${name}`);
	}
	const prior = join(app, "experiments/glm-53-flash");
	verifyEvidence(prior);
	assert.equal(replayFlashBudget(prior).budgetUsedMicroCny, previousMicroCny);
	return { digest, files: Object.keys(hashes).length, previousMicroCny, capMicroCny, frozenAt };
}
