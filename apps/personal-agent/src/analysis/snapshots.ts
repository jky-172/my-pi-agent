// Pin only raw fixture files. A running task never reopens the source directory.
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { arr, compile, lit, obj, type Static, str, type Validator } from "@earendil-works/pi-schema";
import { fixtures, lockValidator, projectValidator, releaseValidator } from "../dataset.ts";
import { type Change, extractChanges, extractorVersion } from "../extraction.ts";

type ErrorCode =
	| "invalid_input"
	| "snapshot_missing"
	| "snapshot_invalid"
	| "dependency_not_found"
	| "evidence_missing"
	| "request_conflict";

export class AnalysisError extends Error {
	readonly code: ErrorCode;

	constructor(code: ErrorCode, message: string) {
		super(message);
		this.code = code;
	}
}

const id = str({ pattern: "^[A-Za-z0-9_-]+$", maxLength: 128 });
const fixture = str({ pattern: "^[a-z0-9][a-z0-9-]*$" });
const digestPattern = /^[a-f0-9]{64}$/;
const digest = str({ pattern: digestPattern.source });
const part = "(?:0|[1-9][0-9]{0,14})";
const version = str({ pattern: `^${part}\\.${part}\\.${part}$` });
const fields = {
	ownerId: id,
	analysisId: id,
	projectId: fixture,
	packageName: str({ pattern: "^(?:@[a-z0-9_-]+/)?[a-z0-9][a-z0-9._-]*$" }),
	targetVersion: version,
};
const requestValidator = compile(obj({ ...fields, releaseIds: arr(fixture, { minItems: 1, uniqueItems: true }) }));
const skillVersion = "static-imports-1";
const inputSchema = obj({
	...fields,
	inputVersion: lit(1),
	skillVersion: lit(skillVersion),
	extractorVersion: lit(extractorVersion),
	projectSnapshotRef: digest,
	releaseSnapshotRefs: arr(digest, { minItems: 1, uniqueItems: true }),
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

export function freezeInput(directory: string, request: unknown, root = fixtures): AnalysisInput {
	if (!requestValidator.check(request)) throw new AnalysisError("invalid_input", "Invalid analysis request");
	const { releaseIds, ...identity } = request;
	const project = join(root, "projects", identity.projectId);
	const metadata = read(join(project, "snapshot.json"));
	const meta = parse(metadata, projectValidator);
	const content = JSON.stringify({
		projectId: identity.projectId,
		metadata,
		lock: read(join(project, meta.lockfile)),
		source: read(join(project, meta.sourceFile)),
	});
	mkdirSync(join(directory, "snapshots"), { recursive: true });
	return validateInput({
		...identity,
		inputVersion: 1,
		skillVersion,
		extractorVersion,
		projectSnapshotRef: save(directory, content),
		releaseSnapshotRefs: releaseIds.map((name) => save(directory, read(join(root, "releases", `${name}.json`)))),
	});
}

export function validateInput(value: unknown): AnalysisInput {
	if (!inputValidator.check(value))
		throw new AnalysisError("invalid_input", "Invalid analysis input or unsupported version");
	return value;
}

export function sameInput(a: AnalysisInput, b: AnalysisInput): boolean {
	return (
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

export function snapshotPath(directory: string, ref: string) {
	if (!digestPattern.test(ref)) throw new AnalysisError("invalid_input", "Invalid snapshot reference");
	return join(directory, "snapshots", `${ref}.json`);
}

function read(path: string) {
	let content: Buffer;
	try {
		content = readFileSync(path);
	} catch (error) {
		if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR"))
			throw new AnalysisError("snapshot_missing", `Missing snapshot ${path}`);
		throw new AnalysisError("snapshot_invalid", `Unreadable snapshot ${path}`);
	}
	// Reject bad bytes before decoding, so the digest never hashes replacement characters.
	if (!isUtf8(content)) throw new AnalysisError("snapshot_invalid", `Invalid UTF-8 in snapshot ${path}`);
	return content.toString("utf8");
}

function save(directory: string, content: string) {
	const ref = createHash("sha256").update(content).digest("hex");
	const path = snapshotPath(directory, ref);
	if (existsSync(path)) load(directory, ref);
	else {
		// Only the guarded writer publishes these files. A crash before rename leaves no partial snapshot at ref.
		const temp = `${path}.tmp`;
		writeFileSync(temp, content);
		renameSync(temp, path);
	}
	return ref;
}

function load(directory: string, ref: string) {
	const content = read(snapshotPath(directory, ref));
	if (createHash("sha256").update(content).digest("hex") !== ref)
		throw new AnalysisError("snapshot_invalid", `Snapshot digest mismatch ${ref}`);
	return content;
}

export function verifySnapshots(directory: string, input: AnalysisInput) {
	load(directory, input.projectSnapshotRef);
	for (const ref of input.releaseSnapshotRefs) load(directory, ref);
}

function parse<T>(content: string, validator: Validator<T>): T {
	let raw: unknown;
	try {
		raw = JSON.parse(content);
	} catch {
		throw new AnalysisError("snapshot_invalid", "Malformed snapshot JSON");
	}
	if (!validator.check(raw)) throw new AnalysisError("snapshot_invalid", "Invalid snapshot structure");
	return raw;
}

const projectValidatorV1 = compile(obj({ projectId: fixture, metadata: str(), source: str(), lock: str() }));

export function readProject(directory: string, input: AnalysisInput) {
	const project = parse(load(directory, input.projectSnapshotRef), projectValidatorV1);
	if (project.projectId !== input.projectId) throw new AnalysisError("snapshot_invalid", "Project reference mismatch");
	const meta = parse(project.metadata, projectValidator);
	if (meta.sourceType === "real" && !Number.isFinite(Date.parse(meta.collectedAt)))
		throw new AnalysisError("snapshot_invalid", "Invalid project timestamp");
	return { sourceFile: meta.sourceFile, sourceType: meta.sourceType, source: project.source, lock: project.lock };
}

// The offline fixtures use stable X.Y.Z only, with an optional v on release tags.
const versionValidator = compile(version);
function compareVersions(a: string, b: string) {
	const [major, minor, patch] = a.split(".").map(Number);
	const [otherMajor, otherMinor, otherPatch] = b.split(".").map(Number);
	return major - otherMajor || minor - otherMinor || patch - otherPatch;
}

export function readDependency(directory: string, input: AnalysisInput) {
	const { packageName, targetVersion, projectSnapshotRef } = input;
	const { lock, sourceType } = readProject(directory, input);
	const installedVersion = parse(lock, lockValidator).packages[`node_modules/${packageName}`]?.version;
	if (!installedVersion) throw new AnalysisError("dependency_not_found", `Missing locked dependency ${packageName}`);
	if (!versionValidator.check(installedVersion)) throw new AnalysisError("snapshot_invalid", "Invalid locked version");
	if (compareVersions(installedVersion, targetVersion) >= 0)
		throw new AnalysisError("invalid_input", "Target must exceed installed version");
	return { packageName, installedVersion, targetVersion, projectSnapshotRef, sourceType };
}

type ReleaseEvidence = {
	releaseId: number;
	tagName: string;
	repository: string;
	releaseUrl: string;
	snapshotRef: string;
};

export function loadReleases(directory: string, input: AnalysisInput, dependency: ReturnType<typeof readDependency>) {
	const { packageName, installedVersion, targetVersion, sourceType } = dependency;
	const selected: ReleaseEvidence[] = [];
	const seen = new Set<number>();
	const host = sourceType === "synthetic" ? "https://example.invalid" : "https://github.com";
	// The only real fixture pair with a locked downstream excerpt is yaml from eemeli/yaml.
	const expectedRepo =
		sourceType === "synthetic" ? `synthetic/${packageName}` : packageName === "yaml" ? "eemeli/yaml" : undefined;
	for (const snapshotRef of input.releaseSnapshotRefs) {
		const snapshot = parse(load(directory, snapshotRef), releaseValidator);
		const { repository, releaseId, tagName, releaseUrl, collectedAt, publishedAt } = snapshot.release;
		const tag = tagName.replace(/^v/, "");
		if (
			snapshot.packageName !== packageName ||
			sourceType !== snapshot.sourceType ||
			repository !== expectedRepo ||
			releaseUrl !== `${host}/${repository}/releases/tag/${tagName}` ||
			!Number.isFinite(Date.parse(collectedAt)) ||
			!Number.isFinite(Date.parse(publishedAt)) ||
			!versionValidator.check(tag) ||
			seen.has(releaseId)
		)
			throw new AnalysisError("snapshot_invalid", `Invalid release provenance or tag ${snapshotRef}`);
		seen.add(releaseId);
		if (compareVersions(tag, installedVersion) > 0 && compareVersions(tag, targetVersion) <= 0)
			selected.push({ repository, releaseId, tagName, releaseUrl, snapshotRef });
	}
	if (!selected.some((r) => r.tagName.replace(/^v/, "") === targetVersion))
		throw new AnalysisError("snapshot_invalid", "Missing target release");
	return selected;
}

export function extractChangesFromReleases(
	directory: string,
	input: AnalysisInput,
	releases: ReleaseEvidence[],
): Change[] {
	return releases.flatMap(({ snapshotRef }) => {
		const { release } = parse(load(directory, snapshotRef), releaseValidator);
		return extractChanges(release, input.packageName);
	});
}
