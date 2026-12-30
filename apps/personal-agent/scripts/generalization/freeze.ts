// Three one-way locks: unchanged production host, ranked public inputs, then both independent reviews.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { digestFile } from "../evaluation/final-freeze.ts";
import { replayHoldout as oldLedger } from "../holdout/dispatch.ts";
import { verifyFreeze as oldFreeze } from "../holdout/freeze.ts";
import { reviews } from "./blind.ts";
import { preflightHoldout } from "./dispatch.ts";
import { checkHost, ledgerDir, parent, root } from "./host-lock.ts";
import { loadInputs } from "./select.ts";

const sampleLock = join(root, "sample-lock.json");
const seal = join(root, "freeze.json");
const anchor = "2963329795141c88f7e6fff3822f4f126803dd38033b7d746457b16dce87a467";

function opening() {
	const host = checkHost();
	assert.equal(host.digest, anchor);
	const old = oldFreeze();
	const { budget } = oldLedger(parent, old.samples, old.digest);
	assert.equal(budget.budgetUsedMicroCny, 10_100_236);
	assert.equal(budget.capMicroCny, 20_000_000);
	const hashes = Object.fromEntries(
		[
			"frame.json",
			"screening.json",
			"inputs.json",
			"../../scripts/generalization/frame.ts",
			"../../scripts/generalization/collect.ts",
			"../../scripts/generalization/select.ts",
			"../../scripts/generalization/blind.ts",
		].map((name) => [name, digestFile(join(root, name))]),
	);
	return { host, hashes, openingMicroCny: budget.budgetUsedMicroCny, capMicroCny: budget.capMicroCny };
}

function approved() {
	const { at, ...saved } = JSON.parse(readFileSync(sampleLock, "utf8"));
	assert.deepEqual(opening(), saved);
	assert(new Date(at).toISOString() === at && saved.host.at < at);
	const files = readdirSync(import.meta.dirname)
		.filter((f) => f.endsWith(".ts"))
		.sort();
	const scripts = Object.fromEntries(files.map((f) => [f, digestFile(join(import.meta.dirname, f))]));
	return {
		sampleLock: digestFile(sampleLock),
		atInputs: at,
		scripts,
		reviews: ["review-a.txt", "review-b.txt"].map((f) => digestFile(join(root, f))),
	};
}

/** Only raw public samples and their content binding ever cross the dispatch boundary. */
export function verifyFreeze() {
	const { at, node, ...saved } = JSON.parse(readFileSync(seal, "utf8"));
	assert.deepEqual(approved(), saved);
	assert(new Date(at).toISOString() === at && saved.atInputs < at);
	return { digest: digestFile(seal), at, node, samples: loadInputs().samples };
}

if (import.meta.main) {
	const [action, ...extra] = process.argv.slice(2);
	assert(!extra.length);
	const save = (file: string, data: object) =>
		writeFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...data }, null, 2)}\n`, {
			flag: "wx",
			flush: true,
		});
	if (action === "--inputs") {
		assert(
			!existsSync(ledgerDir) && !existsSync(join(root, "review-a.txt")) && !existsSync(join(root, "review-b.txt")),
		);
		const info = opening();
		console.log(loadInputs().summary);
		save(sampleLock, info);
		console.log(digestFile(sampleLock));
	} else if (action === "--preflight") {
		assert.deepEqual(opening().hashes, JSON.parse(readFileSync(sampleLock, "utf8")).hashes);
		console.log(await preflightHoldout(loadInputs().samples, digestFile(sampleLock)));
	} else {
		if (action === "--seal") {
			assert(!existsSync(ledgerDir) && !existsSync(seal));
			const info = approved();
			reviews(loadInputs().items);
			save(seal, { node: process.version, ...info });
		} else assert.equal(action, "--verify");
		const { digest, at, samples } = verifyFreeze();
		console.log({ digest, at, n: samples.length });
	}
}
