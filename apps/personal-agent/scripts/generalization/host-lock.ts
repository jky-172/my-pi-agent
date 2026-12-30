// Freeze the live host, legacy policies and request contract before discovering the next cohort.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { digestFile } from "../evaluation/final-freeze.ts";

export const app = join(import.meta.dirname, "../..");
export const root = join(app, "experiments/flash-c8-200");
export const cache = join(app, ".artifacts/evaluation/flash-c8-200-pool");
export const ledgerDir = join(app, ".artifacts/evaluation/flash-c8-200");
export const parent = join(app, "experiments/flash-200");
const lock = join(root, "host-lock.json");

function snapshot() {
	const regression = join(app, "experiments/flash-regression");
	const manifest = join(regression, "checksums.json");
	assert.equal(digestFile(manifest), "164ef92c4eabe8c7f74575e916953fa07fc5ed4962424ac49389ec36210f32ce");
	const entries: Record<string, string> = JSON.parse(readFileSync(manifest, "utf8"));
	for (const [file, digest] of Object.entries(entries)) assert.equal(digestFile(join(regression, file)), digest, file);
	const files = [
		"package.json",
		"../../package-lock.json",
		"../../docs/annotation-spec.md",
		"experiments/flash-c8-200/protocol.json",
		"experiments/flash-regression/checksums.json",
		"experiments/flash-200/rubric.md",
		"experiments/flash-200/history.json",
		"experiments/flash-200/screening.json",
		"scripts/compare-extraction.ts",
		"scripts/score-extraction.ts",
		"scripts/generalization/host-lock.ts",
	];
	for (const dir of ["src", "scripts/holdout", "scripts/evaluation", "scripts/regression"])
		for (const file of readdirSync(join(app, dir), { recursive: true, encoding: "utf8" })) {
			if (file.endsWith(".ts") || file.endsWith(".py")) files.push(`${dir}/${file.replaceAll("\\", "/")}`);
		}
	return Object.fromEntries(files.sort().map((f) => [f, digestFile(join(app, f))]));
}

/** Recompute hashes against the actual executable files, including both frozen verifier revisions. */
export function checkHost() {
	const frozen = JSON.parse(readFileSync(lock, "utf8"));
	assert.equal(new Date(frozen.at).toISOString(), frozen.at);
	assert.deepEqual(snapshot(), frozen.hashes, "host drift");
	return { digest: digestFile(lock), at: frozen.at };
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["--freeze"]);
	const hashes = snapshot();
	writeFileSync(
		lock,
		`${JSON.stringify({ at: new Date().toISOString(), node: process.version, hashes }, null, 2)}\n`,
		{ flag: "wx", flush: true },
	);
	console.log(checkHost(), Object.keys(hashes).length);
}
