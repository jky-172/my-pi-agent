// Host-side execution policies. Only reviewed, content-pinned input sets can start checks.
import assert from "node:assert/strict";
import { join } from "node:path";
import { rank, scanClient } from "../../src/analysis/call-index.ts";
import { safeRead } from "../../src/tools/project.ts";
import { base, publish } from "./inputs.ts";
import { type Grant, grants, hash } from "./projects.ts";
import { verifyStatic } from "./static.ts";

export const archive = join(base, "days-9-10");
const checkout: Grant = {
	kind: "project",
	projectId: "checkout",
	repo: "actions/checkout",
	sha: "9839dc14a02ddc6b6995e69eb3ecb98132fc8b6b",
	packageName: "eslint-plugin-jest",
	targetVersion: "28.2.0",
	manifest: "a466e15c566e8d15e8c56b519bdea9dc16b384a80604b32fa1a0bda7eb4c210f",
	lock: "4f2f84940c7cf0c0759c288c9e4a280615fe06fbfec65057ed208608296baa99",
};
const setupPython: Grant = {
	kind: "project",
	projectId: "setup-python",
	repo: "actions/setup-python",
	sha: "6ca8e8598faa206f7140a65ba31b899bebe16f58",
	packageName: "semver",
	targetVersion: "7.7.1",
	manifest: "f602cb079b917089f4b2a005065822da7c5fcd1a9c2ce070faa7e9fc705cff09",
	lock: "7f8407372d9be382496f0af04ee976e4ff92b43efe565dcf38f592b67100ac85",
};
export const allowedProjects = [...grants, checkout, setupPython];
const policies = [
	{ projectId: "js-wacz", input: "4a25fba743dcbd7e749ea3fbe88af38fa0938865d986a3cebfb177e7f300dcff", check: "esm" },
	{ projectId: "setup-go", input: "488fdafd889507649dccd32de8b2a7478d8924cee6a7e2f8deaf6b73f7888c65", check: "jest" },
	{ projectId: "checkout", input: "cfd1b3d4fe1823c76d0c43fd1244732b634731158a8a7ff29ad6fa3465a2e922", check: "lint" },
] as const;
export const order = ["A1", "B1", "A2", "B2"] as const;
export type Label = (typeof order)[number];
export type Job = { task: string; projectId: string; input: string; label: Label; runId: string };
type Side = { sha: string; archive: string; manifest: string; lock: string; files: Record<string, string> };
type Plan = {
	projectId: string;
	package: string;
	fromFile: string;
	sides: { A: Side; B: Side };
	sources: Record<string, string>;
	env: { nodeSha256: string };
	commands: Record<string, string[]>;
	smoke: Record<string, string[]>;
	generate: string[] | null;
	timeout: number;
};
export type Entry = { version: string; resolved: string; integrity: string; optional?: boolean };
export function authorize(task: string, allowed: Grant[]) {
	// A separate closeout run leaves the historical three-project manifest intact.
	const policy =
		task === "close-setup-python"
			? {
					projectId: setupPython.projectId,
					input: "62a9dd2bb043a55856a98ce80a38590c3bfe427fb314d194f6b23e9e8ba99dca",
					check: "jest" as const,
				}
			: policies.find(
					(p) =>
						task === `ab-${p.projectId}` ||
						task === `close-${p.projectId}` ||
						(task === "flight-js-wacz" && p.projectId === "js-wacz"),
				);
	assert(policy, "unknown_task");
	const grant = allowedProjects.find((g) => g.projectId === policy.projectId);
	assert(grant?.kind === "project", "scope_denied");
	assert.deepEqual(
		allowed.find((g) => g.projectId === grant.projectId),
		grant,
		"grant_revoked_or_changed",
	);
	return { grant, policy };
}
export function jobs(task: string, allowed: Grant[]): Job[] {
	const {
		policy: { projectId, input },
	} = authorize(task, allowed);
	return order.map((label) => ({ task, projectId, input, label, runId: hash(`${task}/${input}/${label}`) }));
}
function readSide(side: Side, name: string) {
	assert.equal(hash(side.manifest), side.files["package.json"]);
	assert.equal(hash(side.lock), side.files["package-lock.json"]);
	const manifest = JSON.parse(side.manifest);
	const lock = JSON.parse(side.lock);
	assert([2, 3].includes(lock.lockfileVersion));
	const section = manifest.dependencies?.[name] ? "dependencies" : "devDependencies";
	assert(manifest[section][name]);
	assert.deepEqual(lock.packages[""][section], manifest[section]);
	const tree: Record<string, Entry> = { ...lock.packages };
	delete tree[""];
	return { tree, root: tree[`node_modules/${name}`], manifest, section };
}
export function readPlan(dir: string, grant: Extract<Grant, { kind: "project" }>, input: string) {
	const { projectId } = grant;
	const text = safeRead(dir, `inputs/${projectId}.json`);
	assert.equal(hash(text), input, "input_digest");
	const plan: Plan = JSON.parse(text);
	const { A, B } = plan.sides;
	assert.equal(plan.projectId, projectId);
	assert.equal(plan.package, grant.packageName);
	assert.equal(A.sha, grant.sha);
	assert.equal(A.files["package.json"], grant.manifest);
	assert.equal(A.files["package-lock.json"], grant.lock);
	assert.equal(plan.timeout, 600);
	const left = readSide(A, plan.package),
		right = readSide(B, plan.package);
	assert.equal(right.root.version, grant.targetVersion);
	left.manifest[left.section][plan.package] = right.manifest[left.section][plan.package];
	assert.deepEqual(left.manifest, right.manifest, "additional_direct_change");
	const other = ({ ...files }: Record<string, string>) => {
		delete files["package.json"];
		delete files["package-lock.json"];
		return files;
	};
	assert.deepEqual(other(A.files), other(B.files), "business_drift");
	const files = Object.entries(plan.sources).map(([file, source]) => {
		assert.equal(hash(source), A.files[file], "source_digest");
		return { file, source };
	});
	const delta = [...new Set([...Object.keys(left.tree), ...Object.keys(right.tree)])].sort().flatMap((path) => {
		const before = left.tree[path]?.version ?? null,
			after = right.tree[path]?.version ?? null;
		return before === after ? [] : [{ path, before, after }];
	});
	return { plan, left, right, files, delta };
}
export async function buildPlans(dir: string, allowed: Grant[]) {
	const bindings = policies.map((p) => authorize(`ab-${p.projectId}`, allowed));
	for (const g of grants)
		assert.deepEqual(
			allowed.find((a) => a.projectId === g.projectId),
			g,
			"grant_revoked_or_changed",
		);
	const parent = join(base, "days-6-8");
	assert.equal(
		hash(safeRead(parent, "seal.json")),
		"227c7d1b7e2f57f875e6c413931a383ea2dbce525d692085fd98e67ed27124e5",
	);
	const { results, inputs } = await verifyStatic(parent, "study", allowed);
	return bindings.map(({ policy, grant }) => {
		const { projectId, input, check } = policy;
		const task = `ab-${projectId}`;
		const { plan, left, right, files, delta } = readPlan(dir, grant, input);
		const { A, B } = plan.sides;
		const history = results.find((r) => r.projectId === projectId);
		const origin = inputs.find((i) => i.origin.grant.projectId === projectId)?.origin;
		if (history) {
			assert.deepEqual(origin?.grant, grant);
			assert.equal(history.api?.before.integrity, left.root.integrity);
			assert.equal(history.api?.after.integrity, right.root.integrity);
		} else assert.equal(check, "lint");
		const scan = scanClient(plan.package, {
			files: files.filter((f) => f.file !== ".eslintrc.json").sort((a, b) => (a.file < b.file ? -1 : 1)),
			manifest: A.manifest,
			snapshot: history?.locations.snapshot ?? input,
			gaps: [],
		});
		const { ranked } = rank(scan, history?.api?.entries ?? []);
		if (history) assert.deepEqual(ranked, history.locations.ranked, "historical_binding");
		const config = plan.sources[".eslintrc.json"];
		const plugin = config
			?.split(/\r?\n/)
			.findIndex((l) => l.includes('"plugins"') && l.includes(`"${plan.package.replace(/^eslint-plugin-/, "")}"`));
		const configRef = plugin >= 0 ? `${input}/.eslintrc.json#L${plugin + 1}` : null;
		const prediction = {
			task,
			grant,
			input,
			check,
			version: "paired-1",
			order,
			from: left.root.version,
			to: right.root.version,
			targetSource: B.sha,
			lockB: B.files["package-lock.json"],
			delta,
			origin: origin ?? null,
			release: history?.release ?? null,
			api: history?.api ?? null,
			ranked,
			configRef,
			scanned: scan.scanned,
			gaps: history?.locations.gaps ?? scan.gaps,
			status: ranked.length ? "located" : configRef || scan.gaps.length ? "insufficient" : "unmatched",
			jobs: jobs(task, allowed),
		};
		return { prediction, plan, left, right };
	});
}
export type Prepared = Awaited<ReturnType<typeof buildPlans>>[number];

export async function freezePlans(dir: string, allowed: Grant[]) {
	const plans = await buildPlans(dir, allowed);
	const predictions = plans.map((p) => p.prediction);
	publish(dir, "manifest.json", predictions);
	return predictions.map(({ task, from, to, ranked, delta }) => ({
		task,
		from,
		to,
		sites: ranked.length,
		changes: delta.length,
	}));
}
