// Fetch only pinned public npm artifacts. Verify all old scoring code and the new detector before sampling.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { collectArtifact, openArtifact } from "../registry.ts";
import { frozen as parent, root as previous } from "../week3-claims/source.ts";
import { encode } from "../week3-transfer/dispatch.ts";
import { root } from "./regression.ts";

export { root };
export const evidence = join(root, "evidence");
type Freeze = {
	code: Record<string, string>;
	cases: [string, string, string, string, string][];
	regression: string;
	claims: string;
	maxRequests: number;
	capMicroCny: number;
	arms: string[];
	detail: string;
};

export function frozen() {
	parent();
	const raw = safeRead(root, "freeze.json");
	assert.equal(hash(raw), "97bcc9b03c581268eec18809af0aeb7aebabcb1a1745bc18604b6ff71bab2154");
	assert.equal(
		hash(safeRead(root, "protocol.md")),
		"c1437765fdfe0f51e545047ef2e8c4f5a98c321269552cc142d3431664b14474",
	);
	const plan: Freeze = JSON.parse(raw);
	assert.equal(hash(safeRead(previous, "freeze.json")), plan.claims);
	assert.equal(hash(safeRead(root, "regression.json")), plan.regression);
	for (const [name, digest] of Object.entries(plan.code))
		assert.equal(hash(readFileSync(join(import.meta.dirname, name))), digest, name);
	// Keep the failed tarball pinned. The immutable registry reader rejected its tar entry type.
	const rawChange = safeRead(root, "preflight.json");
	assert.equal(hash(rawChange), "e08e68b0df3ddeb81a9b19f248bf3a2762456dc984be4114e141e7aae1ab6457");
	const change = JSON.parse(rawChange);
	assert.equal(hash(safeRead(evidence, change.failed)), change.sha256);
	assert.throws(() => artifact("keyv", "4.5.4"), /tar_type/);
	plan.cases[change.index] = change.replacement;
	return plan;
}

export function artifact(name: string, version: string) {
	const data = JSON.parse(safeRead(evidence, `${name}-${version}.json`));
	const { files, ref } = openArtifact(data, name, version);
	const url: string = JSON.parse(data.metadata).repository.url;
	const repo = url
		.split("github.com/")[1]
		.replace(/\.git$/, "")
		.toLowerCase();
	const { role: _, ...verified } = ref;
	return { files, ref: { ...verified, repo } };
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["collect"]);
	const plan = frozen();
	mkdirSync(evidence, { recursive: true });
	for (const [client, version, dep, from, to] of plan.cases) {
		for (const [name, v] of [
			[client, version],
			[dep, from],
			[dep, to],
		]) {
			const file = `${name}-${v}.json`;
			if (!existsSync(join(evidence, file)))
				storeOnce(evidence, file, encode(await collectArtifact(name, v, fetch)));
			const archive = artifact(name, v);
			console.log(
				file,
				archive.ref.repo,
				JSON.parse(archive.files.get("package.json") ?? "{}").dependencies?.[dep] ?? "",
			);
		}
	}
}
