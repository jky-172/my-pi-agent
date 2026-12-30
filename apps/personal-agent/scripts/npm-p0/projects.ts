// Only the host chooses a commit, upstream, model and writable state directory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flashModel, settings } from "../../src/agent/model.ts";
import {
	type AnalysisInput,
	freezeGithubInput,
	freezeInput,
	validateInput,
	versions,
} from "../../src/analysis/snapshots.ts";
import type { ToolPolicy } from "../../src/analysis/task.ts";
import { readProject } from "../../src/tools/project.ts";
import { type ProjectScope, toolNames, upstreams } from "../../src/tools/protocol.ts";

export type Grant = { projectId: string; repo: string; sha: string; packageName: string; targetVersion: string } & (
	| { kind: "project"; manifest: string; lock: string }
	| { kind: "excerpt"; releaseIds: string[] }
);
const mainProject: Grant = {
	kind: "project",
	projectId: "setup-go",
	repo: "actions/setup-go",
	sha: "0c52d547c9bc32b1aa3301fd7a9cb496313a4491",
	packageName: "semver",
	targetVersion: "7.7.2",
	manifest: "5542f0118f730d563151ef6163f766977f3c9c3cd163a2e9c48f92f63582b55d",
	lock: "c45344bdc8e82ee4aee9e28c922df6faacbc84905aa31b90cfb1b59aead7152a",
};
export const grants: Grant[] = [
	mainProject,
	{
		kind: "project",
		projectId: "js-wacz",
		repo: "harvard-lil/js-wacz",
		sha: "167febc84b6183c4c971e5aec743e79406a4f847",
		packageName: "glob",
		targetVersion: "10.3.3",
		manifest: "e79227eb463fbdb883ef257cf4253019da3c1f4b0698805ed2035bf51fef6118",
		lock: "10e7dbe49d854b657351169ad0d353a624c22eefbf477b17ede522b144eff432",
	},
	{
		kind: "excerpt",
		projectId: "pi",
		repo: "earendil-works/pi",
		sha: "867444aa64f64a5dd69efe74a620530fa5fd37ea",
		packageName: "yaml",
		targetVersion: "2.9.1",
		releaseIds: ["yaml-291"],
	},
];
export const paid = { analysisId: "go-flash", project: mainProject, capMicroCny: 600000 };
export const closeGrant = { analysisId: "close-setup-go", closed: true, previousTools: 2 };
// Separate authorization and task identity. The original is retained for resume and replay only.
export const retest = {
	analysisId: "go-flash-v5",
	archive: "release-review-retest",
	baselineDigest: "6aa373e5f26c4c57e85bc4af1b048d0b91cdc79a0790f8765b9acce012341173",
};
export function projectMode(id: string): Mode {
	return id === paid.analysisId || id === retest.analysisId || id === closeGrant.analysisId ? "live" : "faux";
}
export type Mode = "live" | "faux";
export function configuration(mode: Mode, policy: "original" | "retest" | "current" = "current") {
	return mode === "live"
		? settings("siliconflow", "prepared", {
				PA_MODEL_ID: flashModel,
				PA_GLM_POLICY: "optimized",
				PA_PROMPT_VERSION: policy === "original" ? "upgrade-4" : "upgrade-5",
				PA_FLASH_SCHEMA: policy === "current" ? "semantic-9" : "semantic",
			})
		: settings("faux", "prepared", {});
}
export function hash(data: string | Buffer) {
	return createHash("sha256").update(data).digest("hex");
}

export function permissions(input: AnalysisInput): ToolPolicy {
	const upstream = upstreams.find((u) => u.packageName === input.packageName);
	assert(upstream);
	const authorize = (s: ProjectScope) =>
		s.ownerId === input.ownerId &&
		s.source === input.source &&
		s.projectId === input.projectId &&
		s.projectSnapshotRef === input.projectSnapshotRef &&
		s.packageName === input.packageName &&
		s.targetVersion === input.targetVersion;
	return {
		authorize,
		allowedTools: toolNames,
		allowRepository: (s, repo) => authorize(s) && repo === upstream.repository,
	};
}

export type Binding = {
	grant: Grant;
	input: AnalysisInput;
	mode: Mode;
	source: { url: string; sha256: string; collectedAt: string; files: Record<string, string> } | null;
};
export function checkBinding(binding: Binding, analysisId: string, allowed: Grant[]) {
	const { grant, input, mode } = binding;
	assert(mode === "live" || mode === "faux");
	assert.deepEqual(
		grant,
		allowed.find((g) => g.projectId === grant.projectId),
		"grant_revoked_or_changed",
	);
	assert.equal(mode, projectMode(analysisId), "model_conflict");
	if (mode === "live") assert.deepEqual(grant, paid.project);
	validateInput(input);
	const agent = configuration(
		mode,
		analysisId === closeGrant.analysisId ? "current" : analysisId === retest.analysisId ? "retest" : "original",
	);
	// The unauthenticated 403 is a frozen attempt with all eight slots. The retry inherits six.
	if (
		analysisId === closeGrant.analysisId &&
		input.agent?.maxToolCalls === agent.maxToolCalls - closeGrant.previousTools
	)
		agent.maxToolCalls -= closeGrant.previousTools;
	const { projectId, packageName, targetVersion } = grant;
	assert.deepEqual(input, {
		...versions,
		ownerId: "demo",
		analysisId,
		projectId,
		packageName,
		targetVersion,
		projectSnapshotRef: input.projectSnapshotRef,
		agent,
		source: grant.kind === "project" ? "github" : "offline",
		maxPages: grant.kind === "project" ? 10 : 0,
		releaseSnapshotRefs: grant.kind === "project" ? [] : input.releaseSnapshotRefs,
	});
}

export function provenance(directory: string, { input, grant, source }: Binding) {
	const p = readProject(directory, input);
	assert.equal(p.sourceType, "real");
	assert(p.lock);
	if (grant.kind === "excerpt") {
		assert(!source && p.metadata);
		const meta = JSON.parse(p.metadata);
		assert.equal(meta.commit, grant.sha);
		assert.equal(meta.repository, grant.repo);
		return { scope: "excerpt", typescript: p.files.length, lock: hash(p.lock), gaps: p.gaps };
	}
	assert(source && p.manifest && !p.metadata);
	assert.equal(source.url, archiveUrl(grant));
	assert.match(source.sha256, /^[a-f0-9]{64}$/);
	assert.equal(hash(p.manifest), grant.manifest, "manifest_digest");
	assert.equal(hash(p.lock), grant.lock, "lock_digest");
	assert.equal(source.files["package.json"], grant.manifest);
	assert.equal(source.files["package-lock.json"], grant.lock);
	const included = new Set(["package.json", "package-lock.json"]);
	for (const { file, source: text } of p.files) {
		assert.equal(source.files[file], hash(text));
		included.add(file);
	}
	const skipped = { javascript: 0, config: 0, excludedOrLimitedTS: 0, other: 0 };
	const names = Object.keys(source.files);
	for (const name of names) {
		if (included.has(name)) continue;
		if (/\.[cm]?jsx?$/i.test(name)) skipped.javascript++;
		else if (/(^|\/)tsconfig(\..+)?\.json$/i.test(name)) skipped.config++;
		else if (/\.(?:tsx?|mts|cts)$/i.test(name)) skipped.excludedOrLimitedTS++;
		else skipped.other++;
	}
	return {
		scope: "project",
		total: names.length,
		included: included.size,
		typescript: p.files.length,
		skipped,
		gaps: p.gaps,
	};
}
function archiveUrl(g: Grant) {
	return `https://codeload.github.com/${g.repo}/zip/${g.sha}`;
}

export async function acquire(
	directory: string,
	grant: Grant,
	analysisId: string,
	mode: Mode,
	request: typeof fetch,
	log: (e: object) => void,
): Promise<Binding> {
	const { projectId, packageName, targetVersion } = grant;
	const identity = { ownerId: "demo", analysisId, projectId, packageName, targetVersion };
	const agent = configuration(mode);
	if (analysisId === closeGrant.analysisId) agent.maxToolCalls -= closeGrant.previousTools;
	if (grant.kind === "excerpt")
		return {
			grant,
			input: { ...freezeInput(directory, { ...identity, releaseIds: grant.releaseIds }), agent },
			mode,
			source: null,
		};
	return withSource(grant, request, log, (root, source) => {
		const input = {
			...freezeGithubInput(directory, identity, { ownerId: identity.ownerId, projectId, root, kind: "project" }),
			agent,
		};
		return { grant, input, mode, source };
	});
}

export async function withSource<T>(
	grant: Extract<Grant, { kind: "project" }>,
	request: typeof fetch,
	log: (e: object) => void,
	inspect: (root: string, source: NonNullable<Binding["source"]>) => T,
): Promise<T> {
	const { repo, sha } = grant;
	assert.match(sha, /^[a-f0-9]{40}$/);
	assert.match(repo, /^[\w-]+\/[\w-][\w.-]*$/);
	const url = archiveUrl(grant);
	let bytes: Buffer | undefined;
	for (let i = 0; i < 4; i++) {
		try {
			const r = await request(url, { signal: AbortSignal.timeout(30000), redirect: "error", credentials: "omit" });
			log({ kind: "source", url, status: r.status });
			assert(r.ok && r.body);
			const parts: Uint8Array[] = [];
			let size = 0;
			for await (const chunk of r.body) {
				size += chunk.length;
				assert(size <= 64 * 1024 * 1024);
				parts.push(chunk);
			}
			bytes = Buffer.concat(parts);
			break;
		} catch (error) {
			log({ kind: "source_error", url, reason: error instanceof Error ? error.name : "unknown" });
			if (!(error instanceof TypeError)) throw error;
		}
	}
	assert(bytes, "source_unavailable");
	const root = mkdtempSync(join(tmpdir(), "npm-project-"));
	try {
		let files: Record<string, string>;
		try {
			files = JSON.parse(
				execFileSync("python", ["-I", join(import.meta.dirname, "source.py"), root, repo, sha], {
					input: bytes,
					encoding: "utf8",
					maxBuffer: 8 * 1024 * 1024,
					stdio: ["pipe", "pipe", "pipe"],
				}),
			);
		} catch {
			log({ kind: "archive_rejected", sha256: hash(bytes) });
			throw new Error("source_verification_failed");
		}
		return inspect(root, { url, sha256: hash(bytes), collectedAt: new Date().toISOString(), files });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
