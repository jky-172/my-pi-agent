// Pin the already completed C7 version, new holdout inputs, blind reviews and scorer before spending money.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { replayLinesBudget } from "../evaluation/final-budget.ts";
import { beforeRegression, digestFile } from "../evaluation/final-freeze.ts";
import { verifyEvidence } from "../evaluation/score.ts";
import { linesRoot } from "../lines/freeze.ts";
import { preflightHoldout } from "./dispatch.ts";
import { reviews } from "./reviews.ts";
import { root } from "./screen.ts";
import { loadInputs } from "./select.ts";

const app = join(root, "../..");
const lock = join(root, "freeze.json");
export const ledgerDir = join(app, ".artifacts/evaluation/flash-200");
const anchors: Record<string, string> = {
	"protocol.json": "992caf78f05c9e40eed8519524b14d834694451e9dd2198cad4b60c06e45020d",
	"sampling.md": "2bcbcbc6944a6ade857b83eaf1eaedad3ac769cff144465a182ca2727a9331cd",
	"rubric.md": "d90c9b61b31e047e9e3f7764becdd2b39ed5c2c4da8018e67d7890a9dffe81e1",
	"screening.json": "b31b920dfefaffdf64f29dbdcf3aac8218427fd6ec0f2ba8d417450177d2c475",
	"inputs.json": "26ca60cba8a4025ea6967e3d063ab8acaa8d26686a8613ac6f0b52e3c366f4cc",
	"../flash-upstream/checksums.json": "e09bc319993ff0f1d8692c17102bdc373b78638bb259af9b7868ba6e3556b4a9",
};

function baseline() {
	for (const [file, expected] of Object.entries(anchors)) assert.equal(digestFile(join(root, file)), expected, file);
	const upstream: Record<string, string> = JSON.parse(
		readFileSync(join(root, "../flash-upstream/checksums.json"), "utf8"),
	);
	assert.equal(Object.keys(upstream).length, 165);
	for (const [file, digest] of Object.entries(upstream)) {
		// The decision log is append-only. Pin the full pre-D040 text, just like the previous replay.
		const original =
			file === "../../docs/DECISION_LOG.md" ? join(root, "DECISION_LOG.previous.txt") : beforeRegression(file);
		assert.equal(digestFile(original), digest, file);
	}
	verifyEvidence(linesRoot);
	const opening = replayLinesBudget(linesRoot);
	assert.equal(opening.budgetUsedMicroCny, 9_527_215);
	assert.equal(opening.capMicroCny, 20_000_000);
	return { opening: opening.budgetUsedMicroCny, cap: opening.capMicroCny, anchors };
}

function snapshot() {
	const files = [
		"history.json",
		"review-a.txt",
		"review-b.txt",
		...[
			"catalog.py",
			"collect.ts",
			"dispatch.ts",
			"diverse.ts",
			"exclude.ts",
			"freeze.ts",
			"live.ts",
			"metrics.ts",
			"replay.ts",
			"reserves.ts",
			"reviews.ts",
			"screen.ts",
			"select.ts",
			"sources.ts",
		].map((f) => `../../scripts/holdout/${f}`),
	];
	const hashes = Object.fromEntries(
		files.map((f) => [f, digestFile(f.startsWith("../../scripts/") ? beforeRegression(f.slice(6)) : join(root, f))]),
	);
	return { ...baseline(), hashes };
}

/** Check label digests but return only the fixed input projection and a binding to the frozen protocol. */
export function verifyFreeze() {
	const { at, node, ...saved } = JSON.parse(readFileSync(lock, "utf8"));
	assert.equal(new Date(at).toISOString(), at);
	assert.match(node, /^v\d+\.\d+\.\d+$/);
	assert.deepEqual(snapshot(), saved, "frozen release experiment drift");
	return { digest: digestFile(lock), samples: loadInputs().samples, at };
}

if (import.meta.main) {
	const [action, ...extra] = process.argv.slice(2);
	assert(!extra.length);
	if (action === "--preflight") {
		baseline();
		console.log(await preflightHoldout(loadInputs().samples, anchors["inputs.json"]));
	} else {
		if (action === "--seal") {
			assert(!existsSync(ledgerDir) && !existsSync(lock));
			const data = snapshot();
			const { items } = loadInputs();
			reviews(items);
			const record = { at: new Date().toISOString(), node: process.version, ...data };
			writeFileSync(lock, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx", flush: true });
		} else assert.equal(action, "--verify");
		const { digest, samples, at } = verifyFreeze();
		console.log({ digest, n: samples.length, at });
	}
}
