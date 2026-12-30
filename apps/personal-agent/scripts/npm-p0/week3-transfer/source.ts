// Only published npm archives are sent through the static scanner. Do not read installed package code.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { type Artifact, collectArtifact, type Lock, openArtifact } from "../registry.ts";
import { dir } from "../week3/cases.ts";

export const root = join(dir, "transfer");
export const evidence = join(root, "evidence");
type Pin = Lock & { version: string };
type Freeze = {
	code: Record<string, string>;
	cases: [string, string, string][];
	lock: string;
	detail: string;
	arms: string[];
	capMicroCny: number;
	maxRequests: number;
};
export function frozen() {
	const raw = safeRead(root, "freeze.json");
	assert.equal(hash(raw), "cd0849f09dd54baa06a0ce699cc9ddd627365aa746db0972a1f09da76904cb66");
	assert.equal(
		hash(safeRead(root, "protocol.md")),
		"308cd5a3cc1f4885213d9b68867b693f08e2916bef77e87f879109ed06aaee6b",
	);
	const plan: Freeze = JSON.parse(raw);
	for (const [name, digest] of Object.entries(plan.code))
		assert.equal(hash(readFileSync(join(import.meta.dirname, "..", name))), digest, name);
	return plan;
}

export function artifact(name: string, version: string, pin?: Lock) {
	const data: Artifact = JSON.parse(safeRead(evidence, `${name}-${version}.json`));
	return openArtifact(data, name, version, pin);
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["collect"]);
	const plan = frozen();
	const raw = readFileSync(join(import.meta.dirname, "../../../../../package-lock.json"));
	assert.equal(hash(raw), plan.lock);
	const packages: Record<string, Pin> = JSON.parse(raw.toString()).packages;
	mkdirSync(evidence, { recursive: true });
	const pins: Record<string, Pin> = {};
	for (const [client, name] of plan.cases) {
		assert(!packages[`node_modules/${client}/node_modules/${name}`]);
		for (const n of [client, name]) {
			const { version, integrity, resolved } = packages[`node_modules/${n}`];
			pins[n] = { version, integrity, resolved };
		}
	}
	const save = (file: string, value: unknown) => storeOnce(evidence, file, `${JSON.stringify(value, null, 2)}\n`);
	save("pins.json", pins);
	for (const [client, name, target] of plan.cases) {
		for (const [n, v] of [
			[client, pins[client].version],
			[name, pins[name].version],
			[name, target],
		]) {
			const file = `${n}-${v}.json`;
			if (!existsSync(join(evidence, file))) save(file, await collectArtifact(n, v, fetch));
			artifact(n, v, pins[n].version === v ? pins[n] : undefined);
			console.log(file);
		}
	}
}
