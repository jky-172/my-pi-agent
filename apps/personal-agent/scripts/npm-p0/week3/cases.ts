// Fixed source grants for the development batch. No prior verdict or model selection is an input.
import assert from "node:assert/strict";
import { join } from "node:path";
import semver from "semver";
import { safeRead } from "../../../src/tools/project.ts";
import { allowedProjects, authorize, order, readPlan } from "../ab-plan.ts";
import { base } from "../inputs.ts";
import { type Grant, hash } from "../projects.ts";
import { openArtifact } from "../registry.ts";

export const dir = join(base, "week-3");
export const ids = ["js-wacz", "setup-go", "checkout", "setup-python", "setup-node", "stale"] as const;
export type Id = (typeof ids)[number];
const newcomers = {
	"setup-node": {
		sha: "40337cb8f758cccdfe3475af609daa63f81c7e23",
		packageName: "uuid",
		targetVersion: "11.1.0",
		input: "3a9da449aca810099e1b9d8b75edec54fd7007d7b2e294eeccb42c9077533fdc",
		manifest: "ba014d521c74ecd961d22c2244cc82122df92e81bd1928ef905487a0af36396e",
		lock: "305be913489002f16e06a36bc9bd3b83b2790aa32b71545a4f52172e25a87c70",
	},
	stale: {
		sha: "03af7c36d33f4905e618fac0a1bb7e6d05f0d41b",
		packageName: "semver",
		targetVersion: "7.4.0",
		input: "2c3eb3c115750c8ed984e9688aad400f95a3b0d95cbdb82895769c4f7a768bfa",
		manifest: "70a30a99d2160a8b70d275af26318c251d0e2fae037e3caf29826c3edb63ad73",
		lock: "a6abc4ecc360c4953fd3e71e08f4bf420dc0b65489d81d9121eb6a100bbb2811",
	},
};
const extraCompiler = {
	"setup-go": "8b765ba91a211d019909b2704ac16a3247e45348f0f2ab62710ad25cb955f883",
	checkout: "997989f277793cd79ec81e50ca381e386589e7344cf43abe8bcd07dc351a9b2e",
};
const sources = {
	"js-wacz": [
		"isaacs/node-glob",
		"days-6-8/snapshots/af8a7f00be31820f36a262cbc09682ddb004ffb149443468f80db3489b4ed3e9.json",
		"days-6-8/snapshots/96df91bc6ac5bf629275ea02552a1c91303b2493562bb0782cec00b96afc3c10.json",
	],
	"setup-go": [
		"npm/node-semver",
		"days-6-8/snapshots/65fed078a9d7a55db8369191c67ae804508f70ceca00030fe7dcc59e099f28ff.json",
		"days-6-8/snapshots/70199c9579dabc7be74e0eba828545e6450c9ac3bf159a61cda81b4ee2a250cc.json",
	],
	checkout: [
		"jest-community/eslint-plugin-jest",
		"acceptance/packages/jest-25.7.0.json",
		"acceptance/packages/jest-28.2.0.json",
	],
	"setup-python": [
		"npm/node-semver",
		"acceptance/proof-setup-python/upstream/semver-7.6.0.json",
		"acceptance/proof-setup-python/upstream/semver-7.7.1.json",
	],
	"setup-node": [
		"uuidjs/uuid",
		"week-3/evidence/packages/uuid-9.0.1.json",
		"week-3/evidence/packages/uuid-11.1.0.json",
	],
	stale: [
		"npm/node-semver",
		"week-3/evidence/packages/semver-7.3.8.json",
		"week-3/evidence/packages/semver-7.4.0.json",
	],
};
export const grants: Grant[] = [
	...allowedProjects,
	...Object.entries(newcomers).map(([projectId, { input: _, ...rest }]) => ({
		kind: "project" as const,
		projectId,
		repo: `actions/${projectId}`,
		...rest,
	})),
];
export const cutoff = "2026-12-20T08:59:59.999Z";
export type Release = { version: string; id: number; published: string; url: string; body: string };

export function digest(value: unknown) {
	return hash(JSON.stringify(value));
}

function policy(id: Id, allowed: Grant[]) {
	if (id === "setup-node" || id === "stale") {
		const { input, ...fields } = newcomers[id];
		const grant = { kind: "project" as const, repo: `actions/${id}`, projectId: id, ...fields };
		assert.deepEqual(
			allowed.find((g) => g.projectId === id),
			grant,
			"grant_revoked_or_changed",
		);
		return { grant, input, folder: "week-3/evidence" };
	}
	const { grant, policy } = authorize(id === "setup-python" ? "close-setup-python" : `ab-${id}`, allowed);
	return { grant, input: policy.input, folder: id === "setup-python" ? "acceptance/proof-setup-python" : "days-9-10" };
}

export function taskFor(id: Id, allowed: Grant[]) {
	const { grant, input, folder } = policy(id, allowed);
	const { plan, files, left, right, delta } = readPlan(join(base, folder), grant, input);
	assert.equal(plan.projectId, id);
	const { A, B } = plan.sides;
	const { version: from } = left.root,
		{ version: to } = right.root;
	assert(semver.gt(to, from) && !semver.prerelease(to) && !semver.prerelease(from));
	const [upstream, oldPackage, newPackage] = sources[id];
	let execution = input;
	if (id === "setup-go" || id === "checkout") {
		execution = extraCompiler[id];
		plan.commands.typecheck = ["node_modules/typescript/bin/tsc", "--noEmit", "--pretty", "false"];
	}
	const task = (id === "js-wacz" ? "ab-" : "w3-") + id;
	const jobs = order.map((label) => ({
		task,
		projectId: id,
		label,
		input: execution,
		runId: hash(`${task}/${execution}/${label}`),
	}));
	const info = {
		caseId: id,
		repo: grant.repo,
		sha: grant.sha,
		upstream,
		packageName: plan.package,
		from,
		to,
		cutoff,
		oldLock: grant.lock,
		targetLock: B.files["package-lock.json"],
		source: `${folder}/inputs/${id}.json`,
		input,
		execution,
		environment: digest(plan.env),
		oldPackage,
		newPackage,
		publicCheck: id === "js-wacz" ? "load" : "typecheck",
		commands: digest(plan.commands),
		knownAnswer: id !== "setup-node" && id !== "stale",
		sourceDigest: digest(A.files),
		delta,
		tsVersion: left.tree["node_modules/typescript"]?.version ?? null,
	};
	return { info, files, plan, jobs, left, right };
}
export type Task = ReturnType<typeof taskFor>;

export function packages({ info, left, right }: Task) {
	const { packageName, oldPackage, newPackage, from, to } = info;
	return {
		before: openArtifact(JSON.parse(safeRead(base, oldPackage)), packageName, from, left.root),
		after: openArtifact(JSON.parse(safeRead(base, newPackage)), packageName, to, right.root),
	};
}

export function notes({ info }: Task) {
	const { upstream, from, to } = info;
	const archive: { repository: string; items: Release[] } = JSON.parse(
		safeRead(dir, `evidence/releases/${upstream.split("/")[1]}.json`),
	);
	assert.equal(archive.repository, upstream);
	const selected = archive.items.filter((r) => semver.gt(r.version, from) && semver.lte(r.version, to));
	for (const note of selected) {
		assert(
			note.url.startsWith(`https://github.com/${upstream}/releases/tag/`) &&
				Date.parse(note.published) <= Date.parse(cutoff),
			"release_scope",
		);
		assert.equal(semver.clean(note.url.split("/").at(-1) ?? ""), note.version);
	}
	return selected;
}
