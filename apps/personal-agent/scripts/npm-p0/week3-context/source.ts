// Fetch only pinned public npm artifacts. Verify all old scoring code and the new detector before sampling.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { collectArtifact, openArtifact } from "../registry.ts";
import { frozen as parent, root as previous } from "../week3-fields/source.ts";
import { encode } from "../week3-transfer/dispatch.ts";
import { root } from "./regression.ts";

export { root };
export const evidence = join(root, "evidence");
type Freeze = {
	code: Record<string, string>;
	cases: [string, string, string, string, string][];
	regression: string;
	fields: string;
	maxRequests: number;
	capMicroCny: number;
};

export function frozen() {
	parent();
	const raw = safeRead(root, "freeze.json");
	assert.equal(hash(raw), "1ca117704c2f66c3c961dba7cf535f24fdfb09fa579bf23537b03593885b76ed");
	assert.equal(
		hash(safeRead(root, "protocol.md")),
		"93b0bd84db29de6d350dcd8edfc4a78b0e8f770f2f6627227f1fff3140c3f7de",
	);
	const plan: Freeze = JSON.parse(raw);
	assert.equal(hash(safeRead(previous, "freeze.json")), plan.fields);
	assert.equal(hash(safeRead(root, "regression.json")), plan.regression);
	for (const [name, digest] of Object.entries(plan.code))
		assert.equal(hash(readFileSync(join(import.meta.dirname, name))), digest, name);
	return plan;
}

export function artifact(name: string, version: string) {
	const data = JSON.parse(safeRead(evidence, `${name}-${version}.json`));
	assert(!data.unavailable, "registry_failed");
	const { files, ref } = openArtifact(data, name, version);
	const url: string = JSON.parse(data.metadata).repository?.url ?? "";
	assert(url.includes("github.com/"), "unknown_repository");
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
			if (!existsSync(join(evidence, file))) {
				try {
					storeOnce(evidence, file, encode(await collectArtifact(name, v, fetch)));
				} catch (e) {
					if (!(e instanceof assert.AssertionError) || e.message !== "registry_failed") throw e;
					storeOnce(evidence, file, encode({ unavailable: true, name, v, reason: e.message }));
				}
			}
			try {
				artifact(name, v);
				console.log(file);
			} catch (e) {
				if (
					!(e instanceof assert.AssertionError) ||
					!["tar_type", "registry_failed", "unknown_repository"].includes(e.message)
				)
					throw e;
				console.log(file, e.message);
				break;
			}
		}
	}
}
