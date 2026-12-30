// Fetch only pinned public npm artifacts. Verify all old scoring code and the new detector before sampling.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { collectArtifact, openArtifact } from "../registry.ts";
import { frozen as parent, root as previous } from "../week3-entries/source.ts";
import { encode } from "../week3-transfer/dispatch.ts";
import { root } from "./regression.ts";

export { root };
export const evidence = join(root, "evidence");
type Freeze = {
	code: Record<string, string>;
	cases: [string, string, string, string, string][];
	regression: string;
	entries: string;
	maxRequests: number;
	capMicroCny: number;
};

export function frozen() {
	parent();
	const raw = safeRead(root, "freeze.json");
	assert.equal(hash(raw), "1e2046b4857d203a6ff237e85cb4d235c8788595b2906a21303465e815af2a08");
	assert.equal(
		hash(safeRead(root, "protocol.md")),
		"706723c9f65f036aa858d0ef0844922644ecc553462e3edabf64c71bdafa3de3",
	);
	const plan: Freeze = JSON.parse(raw);
	assert.equal(hash(safeRead(previous, "freeze.json")), plan.entries);
	assert.equal(hash(safeRead(root, "regression.json")), plan.regression);
	for (const [name, digest] of Object.entries(plan.code))
		assert.equal(hash(readFileSync(join(import.meta.dirname, name))), digest, name);
	const supplement = safeRead(root, "supplement.json");
	assert.equal(hash(supplement), "64950edb86b9222dc43444bc3c2be17c874fef1d5c114fde4118b89d5b3229df");
	plan.cases.push(...JSON.parse(supplement).cases);
	return plan;
}

export function artifact(name: string, version: string) {
	const data = JSON.parse(safeRead(evidence, `${encodeURIComponent(name)}-${version}.json`));
	assert(!data.unavailable, data.reason ?? "registry_failed");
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
	const wanted = new Map<string, [string, string]>();
	for (const [client, version, dep, from, to] of plan.cases) {
		for (const [name, v] of [
			[client, version],
			[dep, from],
			[dep, to],
		])
			wanted.set(`${encodeURIComponent(name)}-${v}.json`, [name, v]);
	}
	const queue = Array.from(wanted);
	for (let i = 0; i < queue.length; i += 4) {
		await Promise.all(
			queue.slice(i, i + 4).map(async ([file, [name, v]]) => {
				if (existsSync(join(evidence, file))) return;
				try {
					const artifact = await collectArtifact(name, v, fetch);
					storeOnce(evidence, file, encode(artifact));
				} catch (e) {
					if (
						!(e instanceof assert.AssertionError) ||
						!["registry_failed", "registry_limit", "invalid_registry_identity"].includes(e.message)
					)
						throw e;
					storeOnce(evidence, file, encode({ unavailable: true, name, v, reason: e.message }));
					console.log(file, e.message);
				}
			}),
		);
	}
	console.log(queue.length);
}
