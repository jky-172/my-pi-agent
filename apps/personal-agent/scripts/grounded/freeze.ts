// Pin C6 and the unchanged C5 scoring contract before sampling. Bind labels in a second step before inference.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { replayValidationBudget } from "../evaluation/final-budget.ts";
import { beforeLines, digestFile } from "../evaluation/final-freeze.ts";
import { batchDigests } from "../evaluation/review-freeze.ts";
import { verifyEvidence } from "../evaluation/score.ts";
import { validationRoot, verifyValidation } from "../validation/freeze.ts";

const app = join(import.meta.dirname, "../..");
export const groundedRoot = join(app, "experiments/flash-grounded");
const protocolFile = join(groundedRoot, "protocol.json");
const freezeFile = join(groundedRoot, "freeze.json");

function protocol() {
	const parent = verifyValidation();
	assert.equal(parent.digest, "fa2e83df093f32bddebe7547d8675bb29d5c69356becd2c8fab32aabfffc3872");
	const archive = digestFile(join(validationRoot, "checksums.json"));
	assert.equal(archive, "1febe43933cea4d7c15f801bad918a060c6ab4eb9fa7c33f60a9027d3f450428");
	verifyEvidence(validationRoot);
	const previousMicroCny = replayValidationBudget(validationRoot).budgetUsedMicroCny;
	assert.equal(previousMicroCny, 9_094_772);
	const {
		frozenAt: _registered,
		priorManifestSha256: _ancestor,
		scoring,
		...previous
	} = JSON.parse(readFileSync(join(validationRoot, "protocol.json"), "utf8"));
	const files = ["package.json", "../../package-lock.json", "../../docs/annotation-spec.md"];
	for (const dir of ["src", "scripts/evaluation", "scripts/validation", "scripts/grounded"]) {
		for (const name of readdirSync(join(app, dir), { recursive: true, encoding: "utf8" })) {
			const path = `${dir}/${name.replaceAll("\\", "/")}`;
			if (name.endsWith(".ts") && path !== "src/agent/line-evidence.ts" && path !== "src/agent/semantic.ts")
				files.push(path);
		}
	}
	return {
		...previous,
		priorManifestSha256: archive,
		previousMicroCny,
		flashSchema: "grounded",
		verifier: "clauses-6",
		baseline: "clauses-5",
		scoring: [
			scoring[0],
			"Existing one-to-one full-line extraction scoring. Same raw proposals for C5 and C6. Both provisional annotation sets scored separately.",
		],
		hashes: Object.fromEntries(files.sort().map((name) => [name, digestFile(beforeLines(name))])),
	};
}

function snapshot() {
	const { frozenAt, ...saved } = JSON.parse(readFileSync(protocolFile, "utf8"));
	assert.equal(new Date(frozenAt).toISOString(), frozenAt);
	assert.deepEqual(saved, protocol(), "Frozen C6 protocol changed");
	return {
		protocolDigest: digestFile(protocolFile),
		registeredAt: frozenAt,
		inputs: { ...batchDigests("synthetic", groundedRoot), ...batchDigests("public", groundedRoot) },
	};
}

/** Verify production code, parent ledger, adapters, scoring, frozen inputs and annotations without a key. */
export function verifyGrounded() {
	const { frozenAt, node, ...saved } = JSON.parse(readFileSync(freezeFile, "utf8"));
	assert.equal(new Date(frozenAt).toISOString(), frozenAt);
	assert(saved.registeredAt <= frozenAt);
	assert.deepEqual(saved, snapshot(), "Frozen evidence changed");
	return { frozenAt, node, digest: digestFile(freezeFile) };
}

function independent() {
	const roots = ["flash-final", "flash-review", "flash-validation", "flash-grounded"].map((n) =>
		join(app, "experiments", n),
	);
	const read = (dir: string, file: string) => JSON.parse(readFileSync(join(dir, file), "utf8"));
	const projects = roots.flatMap((dir) => read(dir, "synthetic-input/inputs.json"));
	const labels = roots.flatMap((dir) => read(dir, "synthetic-input/labels.json"));
	assert.equal(projects.length, 16);
	assert.equal(labels.length, 16);
	for (const key of ["projectId", "packageName", "source", "file"])
		assert.equal(new Set(projects.map((r) => r[key])).size, 16, key);
	const used = new Set(labels.slice(0, -4).map((r) => r.exportName));
	for (const [i, label] of labels.slice(-4).entries()) {
		const fixture = projects[i + 12];
		assert.equal(label.id, fixture.id);
		assert(!used.has(label.exportName));
		used.add(label.exportName);
		const loc = label.location;
		if (!loc) continue;
		assert.equal(loc.file, fixture.file);
		assert.equal(loc.exportName, label.exportName);
		assert(
			fixture.source
				.split("\n")
				[loc.line - 1].slice(loc.column - 1)
				.startsWith(loc.exportName),
		);
	}
	const all = [...projects, ...roots.flatMap((dir) => read(dir, "public/inputs.json"))];
	assert.equal(all.length, 48);
	for (const key of ["repository", "releaseId", "rawBody"])
		assert.equal(new Set(all.map((r) => r.release[key])).size, all.length, key);
}

if (import.meta.main) {
	assert(!existsSync(join(app, ".artifacts/evaluation/flash-grounded")));
	assert(!existsSync(join(groundedRoot, "checksums.json")));
	const write = (name: string, record: object) =>
		writeFileSync(name, `${JSON.stringify({ frozenAt: new Date().toISOString(), ...record }, null, 2)}\n`, {
			flag: "wx",
			flush: true,
		});
	if (process.argv[2] === "--lock") {
		for (const dir of ["synthetic-input", "public"]) assert(!existsSync(join(groundedRoot, dir)));
		write(protocolFile, protocol());
		console.log(digestFile(protocolFile));
	} else {
		assert.deepEqual(process.argv.slice(2), ["--seal"]);
		independent();
		write(freezeFile, { node: process.version, ...snapshot() });
		console.log(verifyGrounded());
	}
}
