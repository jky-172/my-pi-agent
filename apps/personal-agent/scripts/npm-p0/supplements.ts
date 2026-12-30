// Collect only lock-bound inputs missing from the original static study. Never install them.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../src/tools/project.ts";
import type { Prepared } from "./ab-plan.ts";
import { prepareTask } from "./close-paired.ts";
import { base, publish } from "./inputs.ts";
import { collectArtifact, openArtifact } from "./registry.ts";

export const acceptance = join(base, "acceptance");
const packages = join(acceptance, "packages");

function required(p: Prepared) {
	const { task, grant } = p.prediction;
	if (task === "close-setup-go") {
		const name = "@types/semver";
		const key = `node_modules/${name}`;
		const lock = p.left.tree[key];
		assert(lock && lock.version === "7.5.6");
		assert.deepEqual(lock, p.right.tree[key], "declarations_changed");
		return [{ name, lock, file: "types-semver.json" }];
	}
	assert.equal(task, "close-checkout");
	return [p.left.root, p.right.root].map((lock) => ({
		name: grant.packageName,
		lock,
		file: `jest-${lock.version}.json`,
	}));
}

export function verifiedPackages(p: Prepared) {
	return required(p).map(({ name, lock, file }) =>
		openArtifact(JSON.parse(safeRead(packages, file)), name, lock.version, lock),
	);
}

if (import.meta.main) {
	for (const task of ["close-setup-go", "close-checkout"]) {
		const p = await prepareTask(task);
		for (const { name, lock, file } of required(p)) {
			if (existsSync(join(packages, file))) continue;
			const artifact = await collectArtifact(name, lock.version, fetch);
			openArtifact(artifact, name, lock.version, lock);
			publish(packages, file, artifact);
		}
		console.log(verifiedPackages(p).map(({ ref }) => [ref.name, ref.version, ref.sha256]));
	}
}
