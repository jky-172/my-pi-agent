// Reuse independently verified earlier lockfiles. Never feed old verdicts or diagnostics into the locator.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { requireAccess, taskContext } from "../../src/analysis/execution.ts";
import { load, save } from "../../src/analysis/store.ts";
import { readProject, safeRead } from "../../src/tools/project.ts";
import { readDependency } from "../../src/tools/read-dependency.ts";
import { type Grant, hash, permissions, projectMode, retest, withSource } from "./projects.ts";
import { replay } from "./recompute.ts";
import { type Artifact, collectArtifact, type Lock, openArtifact } from "./registry.ts";
import type { Run } from "./session.ts";

export const base = join(import.meta.dirname, "../../experiments/npm-p0");
export const parents = ["js-public", retest.analysisId, "pi-offline"];
const limits = {
	exclude: [".git", "node_modules", "dist", "build", "coverage", "out", ".next", ".cache", ".turbo"],
	files: 1000,
	fileBytes: 1048576,
	totalBytes: 16777216,
};

export function publish(dir: string, name: string, value: unknown) {
	if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
	if (existsSync(join(dir, name))) assert.deepEqual(JSON.parse(safeRead(dir, name)), value, "checkpoint_conflict");
	else writeFileSync(join(dir, name), `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", flush: true });
}
export async function prior(id: string, allowed: Grant[]) {
	assert(parents.includes(id));
	const folder = id === retest.analysisId ? retest.archive : "days-3-5";
	const archive = join(base, folder);
	const directory = join(archive, projectMode(id), id);
	const parentDigest = hash(safeRead(directory, "checksums.json"));
	const result = await replay(archive, id, allowed);
	assert.equal(result.status, "matched");
	const run: Run = JSON.parse(safeRead(directory, "run.json"));
	const { input, grant, source } = run.binding;
	const ctx = taskContext(directory, input, permissions(input));
	requireAccess(ctx, true);
	const project = readProject(directory, input);
	const dep = readDependency({ packageName: input.packageName }, ctx);
	assert(dep.kind === "ok" && project.lock && run.range && run.journal);
	const lock: Lock = JSON.parse(project.lock).packages[dep.evidence.packageEntry];
	assert(lock.integrity && lock.resolved);
	const origin = {
		id,
		parentDigest,
		grant,
		projectSnapshotRef: input.projectSnapshotRef,
		locked: dep.installedVersion,
		entry: dep.evidence.packageEntry,
		lockDigest: hash(project.lock),
	};
	const release = {
		coverage: run.range.coverage,
		refs: run.range.releases.map((r) => ({ version: r.version, snapshotRef: r.snapshotRef, releaseId: r.releaseId })),
	};
	return { ctx, origin, lock, source, project, release, queries: run.journal.facts.queries, old: run.diagnostic };
}
export type Parent = Awaited<ReturnType<typeof prior>>;
export type Frozen = { origin: Parent["origin"]; locked: string | null; target: string | null; source: string | null };
type Extra = { url: string; sha256: string; collectedAt: string; files: { file: string; source: string }[] };

function selection(files: Record<string, string>) {
	const names: string[] = [],
		excluded: string[] = [];
	for (const file of Object.keys(files).sort()) {
		if (!/(\.[cm]?[jt]sx?$|(?:^|\/)tsconfig(?:\..+)?\.json$)/i.test(file)) continue;
		const parts = file.split("/");
		if (
			parts
				.slice(0, -1)
				.some(
					(part, i) =>
						limits.exclude.includes(part.toLowerCase()) ||
						Object.hasOwn(files, `${parts.slice(0, i + 1).join("/")}/package.json`),
				)
		)
			excluded.push(file);
		else names.push(file);
	}
	assert(names.length <= limits.files, "file_limit");
	return { names, excluded };
}

export async function collect(dir: string, allowed: Grant[], request: typeof fetch) {
	const inputs: Frozen[] = [];
	for (const id of parents) {
		const p = await prior(id, allowed);
		const { origin, lock } = p;
		const { grant } = origin;
		const item: Frozen = { origin, locked: null, target: null, source: null };
		const checkpoint = `${id}.json`;
		if (existsSync(join(dir, checkpoint))) {
			const priorItem: Frozen = JSON.parse(safeRead(dir, checkpoint));
			thaw(dir, p, priorItem);
			inputs.push(priorItem);
			continue;
		}
		if (grant.kind === "project") {
			for (const role of ["locked", "target"] as const) {
				const version = role === "locked" ? origin.locked : grant.targetVersion;
				console.log("registry", grant.packageName, version);
				const a = await collectArtifact(grant.packageName, version, request);
				openArtifact(a, grant.packageName, version, role === "locked" ? lock : undefined);
				item[role] = save(dir, JSON.stringify(a));
			}
			console.log("source", grant.repo, grant.sha);
			item.source = await withSource(grant, request, console.log, (root, { files, ...archive }) => {
				assert.deepEqual(files, p.source?.files, "old_tree_mismatch");
				const selected = selection(files).names.map((file) => ({ file, source: safeRead(root, file) }));
				return save(dir, JSON.stringify({ ...archive, files: selected }));
			});
		}
		thaw(dir, p, item);
		publish(dir, checkpoint, item);
		inputs.push(item);
	}
	publish(dir, "inputs.json", inputs);
}

export function thaw(dir: string, p: Parent, item: Frozen) {
	const { origin, ctx, project, source } = p;
	requireAccess(ctx, true);
	assert.deepEqual(item.origin, origin, "parent_conflict");
	const { grant, locked } = origin;
	if (grant.kind === "excerpt") {
		assert(item.locked === null && item.target === null && item.source === null);
		return { files: project.files, excluded: [], packages: null, snapshot: origin.projectSnapshotRef, limits: null };
	}
	assert(item.locked && item.target && item.source && source);
	function read(ref: string, version: string, lock?: Lock) {
		const a: Artifact = JSON.parse(load(dir, ref));
		return openArtifact(a, grant.packageName, version, lock);
	}
	const packages = { before: read(item.locked, locked, p.lock), after: read(item.target, grant.targetVersion) };
	const extra: Extra = JSON.parse(load(dir, item.source));
	assert.equal(extra.url, source.url);
	assert.match(extra.sha256, /^[0-9a-f]{64}$/);
	const { names, excluded } = selection(source.files);
	assert.deepEqual(
		extra.files.map((f) => f.file),
		names,
	);
	let total = 0;
	for (const f of extra.files) {
		const size = Buffer.byteLength(f.source);
		total += size;
		assert(size <= limits.fileBytes && total <= limits.totalBytes, "source_limit");
		assert.equal(hash(f.source), source.files[f.file], "source_digest");
	}
	assert.deepEqual(
		extra.files.filter((f) => /\.(tsx?|mts|cts)$/i.test(f.file)),
		project.files,
		"ts_set_changed",
	);
	return { files: extra.files, excluded, packages, snapshot: item.source, limits };
}
