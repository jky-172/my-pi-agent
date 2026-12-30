// Fetch only pinned public npm artifacts. Verify all old scoring code and the new detector before sampling.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { collectArtifact, openArtifact } from "../registry.ts";
import { encode } from "../week3-transfer/dispatch.ts";
import { frozen as parent, root as previous } from "../week3-transfer/source.ts";
import { root } from "./regression.ts";

export { root };
export const evidence = join(root, "evidence");
type Freeze = {
	code: Record<string, string>;
	cases: [string, string, string, string, string][];
	regression: string;
	transfer: string;
	maxRequests: number;
	capMicroCny: number;
	arms: string[];
	detail: string;
};

export function frozen() {
	parent();
	const raw = safeRead(root, "freeze.json");
	assert.equal(hash(raw), "bd1023d4e4004f95608c14afc0f056fb734222262a2aeae9ecc8df77f5ff2c12");
	assert.equal(
		hash(safeRead(root, "protocol.md")),
		"6401ea67133c5eef42a20f6c6a949d3159523f35c9770b9f690a548bec6a5be6",
	);
	const plan: Freeze = JSON.parse(raw);
	assert.equal(hash(safeRead(previous, "freeze.json")), plan.transfer);
	assert.equal(hash(safeRead(root, "regression.json")), plan.regression);
	for (const [name, digest] of Object.entries(plan.code))
		assert.equal(hash(readFileSync(join(import.meta.dirname, name))), digest, name);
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
