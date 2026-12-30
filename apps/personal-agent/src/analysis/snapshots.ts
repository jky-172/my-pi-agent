// Freeze a host-selected project and release source before enqueueing the request.
import { join } from "node:path";
import { arr, compile, lit, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-schema";
import { flashModel, glmPolicyFor, modelSettings } from "../agent/model.ts";
import { fixtures } from "../dataset.ts";
import { baselineVersion, extractChanges, extractorVersion } from "../extraction.ts";
import { type ReleaseRange, readRelease } from "../tools/fetch-release-range.ts";
import { captureProject, safeRead } from "../tools/project.ts";
import { AnalysisError, digest, type ProjectScope, packageNameSchema, stableVersion } from "../tools/protocol.ts";
import { load, save } from "./store.ts";

export { AnalysisError } from "../tools/protocol.ts";
export { snapshotPath } from "./store.ts";

const id = str({ pattern: "^[A-Za-z0-9_-]+$", maxLength: 128 });
export const subscriptionAnalysisId = /^event_[\da-f-]{36}_\d+$/;
const fixture = str({ pattern: "^[a-z0-9][a-z0-9-]*$", maxLength: 128 });
const fields = {
	ownerId: id,
	analysisId: id,
	projectId: fixture,
	packageName: packageNameSchema,
	targetVersion: stableVersion,
};
const requestValidator = compile(
	obj({ ...fields, releaseIds: arr(fixture, { minItems: 1, maxItems: 100, uniqueItems: true }) }),
);
const githubRequest = compile(obj(fields));
export const versions = { inputVersion: 2, skillVersion: "static-imports-2", extractorVersion } as const;
const inputSchema = obj({
	...fields,
	inputVersion: lit(versions.inputVersion),
	skillVersion: lit(versions.skillVersion),
	extractorVersion: oneOf([baselineVersion, extractorVersion]),
	projectSnapshotRef: digest,
	releaseSnapshotRefs: arr(digest, { maxItems: 100, uniqueItems: true }),
	source: oneOf(["offline", "github"]),
	maxPages: oneOf([0, 10]),
	agent: opt(modelSettings),
});
const inputValidator = compile(inputSchema);
export type AnalysisInput = Static<typeof inputSchema>;

export function demoRequest(analysisId: string, projectId = "project-b") {
	return {
		analysisId,
		ownerId: "demo",
		projectId,
		packageName: "example-sdk",
		targetVersion: "2.0.0",
		releaseIds: ["legacy-2"],
	};
}

// The shipped demo fixtures are public. Private snapshots require a host grant on every tool invocation.
export function demoAccess(scope: ProjectScope) {
	return (
		scope.source === "offline" &&
		scope.ownerId === "demo" &&
		["project-a", "project-b", "direct", "barrel", "other", "pi"].includes(scope.projectId)
	);
}

export function freezeInput(directory: string, request: unknown, root = fixtures): AnalysisInput {
	if (!requestValidator.check(request)) throw new AnalysisError("invalid_input", "Invalid analysis request");
	const { releaseIds, ...identity } = request;
	if (identity.ownerId !== "demo") throw new AnalysisError("scope_denied", "Demo owner required");
	return validateInput({
		...identity,
		...versions,
		source: "offline",
		maxPages: 0,
		projectSnapshotRef: freezeDemoProject(directory, identity.projectId, root),
		releaseSnapshotRefs: releaseIds.map((name) => save(directory, safeRead(root, `releases/${name}.json`))),
	});
}

// Subscriptions can be confirmed before any target version exists.
export function freezeDemoProject(directory: string, projectId: string, root = fixtures) {
	const metadata = safeRead(root, `projects/${projectId}/snapshot.json`);
	const snapshot = captureProject(join(root, "projects", projectId), projectId, { metadata });
	return save(directory, JSON.stringify(snapshot));
}

// Only trusted host code supplies the root. A fixture excerpt is a distinct, explicit acquisition mode.
export function freezeGithubInput(
	directory: string,
	request: unknown,
	grant: { ownerId: string; projectId: string; root: string; kind: "project" | "excerpt" },
): AnalysisInput {
	if (!githubRequest.check(request)) throw new AnalysisError("invalid_input", "Invalid GitHub analysis request");
	if (request.ownerId !== grant.ownerId || request.projectId !== grant.projectId)
		throw new AnalysisError("scope_denied", "Project access denied");
	const metadata = grant.kind === "excerpt" ? safeRead(grant.root, "snapshot.json") : undefined;
	const snapshot = captureProject(grant.root, grant.projectId, { metadata });
	return validateInput({
		...request,
		...versions,
		source: "github",
		maxPages: 10,
		projectSnapshotRef: save(directory, JSON.stringify(snapshot)),
		releaseSnapshotRefs: [],
	});
}

export function validateInput(value: unknown): AnalysisInput {
	if (
		!inputValidator.check(value) ||
		// Scheduled GitHub analyses keep the original grant but consume the already published page snapshots.
		(value.maxPages === 0
			? !value.releaseSnapshotRefs.length ||
				(value.source === "github" && !subscriptionAnalysisId.test(value.analysisId))
			: value.source !== "github" || value.releaseSnapshotRefs.length !== 0)
	)
		throw new AnalysisError("invalid_input", "Invalid analysis input or unsupported version");
	return value;
}

export function sameInput(a: AnalysisInput, b: AnalysisInput): boolean {
	return (
		a.agent?.provider === b.agent?.provider &&
		a.agent?.modelId === b.agent?.modelId &&
		glmPolicyFor(a.agent) === glmPolicyFor(b.agent) &&
		(a.agent?.modelId !== flashModel ||
			(b.agent?.modelId === flashModel && a.agent.flashSchema === b.agent.flashSchema)) &&
		a.agent?.start === b.agent?.start &&
		a.agent?.promptVersion === b.agent?.promptVersion &&
		a.agent?.maxModelAttempts === b.agent?.maxModelAttempts &&
		a.agent?.maxOutputTokens === b.agent?.maxOutputTokens &&
		a.agent?.requestTimeoutMs === b.agent?.requestTimeoutMs &&
		a.agent?.toolTimeoutMs === b.agent?.toolTimeoutMs &&
		a.agent?.taskTimeoutMs === b.agent?.taskTimeoutMs &&
		a.agent?.maxToolCalls === b.agent?.maxToolCalls &&
		a.source === b.source &&
		a.maxPages === b.maxPages &&
		a.analysisId === b.analysisId &&
		a.ownerId === b.ownerId &&
		a.projectId === b.projectId &&
		a.packageName === b.packageName &&
		a.targetVersion === b.targetVersion &&
		a.inputVersion === b.inputVersion &&
		a.skillVersion === b.skillVersion &&
		a.extractorVersion === b.extractorVersion &&
		a.projectSnapshotRef === b.projectSnapshotRef &&
		a.releaseSnapshotRefs.length === b.releaseSnapshotRefs.length &&
		a.releaseSnapshotRefs.every((ref, i) => ref === b.releaseSnapshotRefs[i])
	);
}

export function verifySnapshots(directory: string, input: AnalysisInput, range?: ReleaseRange) {
	load(directory, input.projectSnapshotRef);
	for (const ref of input.releaseSnapshotRefs) load(directory, ref);
	if (range && input.maxPages > 0) for (const release of range.releases) load(directory, release.snapshotRef);
}

export function extractChangesFromReleases(directory: string, input: AnalysisInput, range: ReleaseRange) {
	return range.releases.flatMap((item) => {
		const { release, packageName } = readRelease(directory, item.snapshotRef);
		if (
			release.releaseId !== item.releaseId ||
			release.repository !== item.repository ||
			release.tagName !== item.tagName ||
			packageName !== input.packageName
		)
			throw new AnalysisError("snapshot_invalid", "Mismatched release citation");
		return extractChanges(release, input.packageName, input.extractorVersion);
	});
}
