// Select stable releases from a registered upstream, then publish the raw notes before returning citations.
import { arr, compile, int, lit, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-schema";
import semver from "semver";
import { load, save } from "../analysis/store.ts";
import { type GithubRelease, githubReleases } from "../connectors/github-releases.ts";
import { releaseValidator } from "../dataset.ts";
import {
	AnalysisError,
	checkAccess,
	digest,
	failureKinds,
	packageNameSchema,
	snapshotFailure,
	stable,
	stableVersion,
	type ToolContext,
	type Upstream,
	upstreams,
} from "./protocol.ts";
import type { Dependency } from "./read-dependency.ts";

export { type Upstream, upstreams } from "./protocol.ts";

export type ReleaseSource =
	| { kind: "offline"; refs: string[]; origin?: "github" }
	| { kind: "github"; request: typeof fetch; maxPages: number };

export const releaseParams = obj({ packageName: packageNameSchema, targetVersion: stableVersion });
const args = compile(releaseParams);
const count = int({ minimum: 0 });
const coverageSchema = obj({
	status: oneOf(["complete", "incomplete"]),
	source: oneOf(["offline", "github"]),
	pagesFetched: count,
	requests: count,
	gaps: arr(str()),
	versionHistory: oneOf(["fixture", "unverified"]),
	records: count,
	skipped: obj({ draft: count, prerelease: count, otherPackage: count, invalidTag: count, outside: count }),
	statusCode: opt(int()),
	retryAfter: opt(int()),
	resetAt: opt(int()),
});
const success = obj({
	kind: lit("ok"),
	packageName: packageNameSchema,
	installedVersion: stableVersion,
	targetVersion: stableVersion,
	repository: str(),
	releases: arr(
		obj({
			version: stableVersion,
			releaseId: int(),
			tagName: str(),
			releaseUrl: str(),
			snapshotRef: digest,
			repository: str(),
			collectedAt: str(),
		}),
	),
	coverage: coverageSchema,
});
export const releaseOutput = union([
	success,
	obj({ kind: failureKinds, reason: str(), coverage: opt(coverageSchema) }),
]);
export type ReleaseRange = Static<typeof success>;
type Snapshot = ReturnType<typeof readRelease>;
type Coverage = Static<typeof coverageSchema>;

// Discovery and analysis must agree about which tags address the configured package.
export function classifyTag(tagName: string, { packageName, tag }: Upstream) {
	const prefix = `${packageName}@`;
	if (tag === "package" && !tagName.startsWith(prefix) && tagName.includes("@"))
		return { kind: "otherPackage" } as const;
	const version =
		tag === "package" ? (tagName.startsWith(prefix) ? tagName.slice(prefix.length) : "") : tagName.replace(/^v/, "");
	if (semver.valid(version) && semver.prerelease(version)) return { kind: "prerelease" } as const;
	if (!stable.check(version)) return { kind: "invalidTag" } as const;
	return { kind: "stable", version } as const;
}

export function releaseSnapshot(
	item: GithubRelease,
	{ packageName, repository }: Upstream,
	collectedAt: string,
): Snapshot {
	if (!item.published_at) throw new AnalysisError("snapshot_invalid", "Missing publication date");
	return {
		sourceType: repository.startsWith("synthetic/") ? "synthetic" : "real",
		packageName,
		release: {
			repository,
			releaseId: item.id,
			tagName: item.tag_name,
			releaseUrl: item.html_url,
			collectedAt,
			publishedAt: item.published_at,
			rawBody: item.body,
		},
	};
}

export function verifyReleaseOrigin({ sourceType, release }: Snapshot) {
	const { repository, tagName, releaseUrl, collectedAt, publishedAt } = release;
	const host = sourceType === "synthetic" ? "https://example.invalid" : "https://github.com";
	const base = `${host}/${repository}/releases/tag/`;
	if (
		(releaseUrl !== base + tagName &&
			releaseUrl !== base + encodeURIComponent(tagName) &&
			releaseUrl !== base + tagName.replaceAll("/", "%2F")) ||
		!Number.isFinite(Date.parse(collectedAt)) ||
		!Number.isFinite(Date.parse(publishedAt))
	)
		throw new AnalysisError("snapshot_invalid", "Invalid release provenance");
}

export function readRelease(directory: string, ref: string) {
	const text = load(directory, ref);
	try {
		const parsed: unknown = JSON.parse(text);
		if (releaseValidator.check(parsed)) return parsed;
	} catch {
		throw new AnalysisError("snapshot_invalid", "Malformed release JSON");
	}
	throw new AnalysisError("snapshot_invalid", "Invalid release snapshot");
}

export async function fetchReleaseRange(
	raw: unknown,
	ctx: ToolContext,
	dependency: Dependency,
	source: ReleaseSource,
	upstream = upstreams.find((item) => item.packageName === ctx.input.packageName),
): Promise<Static<typeof releaseOutput>> {
	const deadline = performance.now() + (ctx.timeoutMs ?? 30000);
	if (
		!args.check(raw) ||
		raw.targetVersion !== ctx.input.targetVersion ||
		!stable.check(dependency.installedVersion) ||
		!semver.gt(raw.targetVersion, dependency.installedVersion)
	)
		return { kind: "invalid_input", reason: "invalid_upgrade" };
	const { packageName, targetVersion } = raw;
	const accessFailure = () => checkAccess(ctx, packageName, "fetch_release_range", upstream);
	const denied = accessFailure();
	if (denied) return denied;
	// Scheduled GitHub tasks retain their original scope even when replaying frozen files.
	const origin = source.kind === "offline" ? (source.origin ?? source.kind) : source.kind;
	if (
		dependency.projectSnapshotRef !== ctx.input.projectSnapshotRef ||
		dependency.packageName !== packageName ||
		!upstream ||
		(ctx.input.source && origin !== ctx.input.source) ||
		upstream.packageName !== packageName ||
		!/^[\w-]+\/[\w.-]+$/.test(upstream.repository) ||
		/^\.+$/.test(upstream.repository.split("/")[1]) ||
		upstream.repository.startsWith("synthetic/") !== (dependency.sourceType === "synthetic") ||
		(origin === "github" && dependency.sourceType !== "real")
	)
		return { kind: "scope_denied", reason: "upstream_denied" };
	const { repository } = upstream;
	const { installedVersion, sourceType } = dependency;
	const coverage: Coverage = {
		status: "complete",
		source: origin,
		requests: 0,
		pagesFetched: 0,
		records: 0,
		gaps: [],
		versionHistory: sourceType === "real" ? "unverified" : "fixture",
		skipped: { draft: 0, prerelease: 0, otherPackage: 0, invalidTag: 0, outside: 0 },
	};
	const releases: ReleaseRange["releases"] = [];
	const seen = new Set<number>();
	const gaps = new Set<string>();
	function stopped() {
		const failure =
			accessFailure() ??
			(performance.now() >= deadline ? { kind: "unavailable" as const, reason: "timeout" } : undefined);
		if (!failure) return;
		coverage.status = "incomplete";
		coverage.gaps.push(failure.reason);
		return { ...failure, coverage };
	}

	function select(snapshot: Snapshot, registration: Upstream, ref?: string) {
		const { release } = snapshot;
		const { releaseId, tagName, releaseUrl, collectedAt } = release;
		if (
			snapshot.packageName !== packageName ||
			snapshot.sourceType !== sourceType ||
			release.repository !== repository ||
			seen.has(releaseId)
		)
			throw new AnalysisError("snapshot_invalid", "Invalid release provenance");
		seen.add(releaseId);
		const parsed = classifyTag(tagName, registration);
		if (parsed.kind !== "stable") {
			coverage.skipped[parsed.kind]++;
			if (parsed.kind === "invalidTag") gaps.add("unrecognized_tag");
			return;
		}
		const { version } = parsed;
		if (!semver.gt(version, installedVersion) || semver.gt(version, targetVersion)) {
			coverage.skipped.outside++;
			return;
		}
		verifyReleaseOrigin(snapshot);
		if (!release.rawBody?.trim()) gaps.add("empty_release_body");
		const snapshotRef = ref ?? save(ctx.directory, JSON.stringify(snapshot));
		releases.push({ version, releaseId, tagName, releaseUrl, snapshotRef, repository, collectedAt });
	}

	try {
		if (source.kind === "github") {
			const { items, reason, ...stats } = await githubReleases(repository, {
				request: source.request,
				maxPages: source.maxPages,
				timeoutMs: deadline - performance.now(),
				signal: ctx.signal,
				authorize: () => !accessFailure(),
			});
			Object.assign(coverage, stats);
			coverage.records = items.length;
			if (reason) {
				coverage.gaps.push(reason);
				coverage.status = "incomplete";
				if (reason === "scope_denied" || reason === "cancelled") return { kind: reason, reason, coverage };
				if (!stats.pagesFetched || reason === "timeout") return { kind: "unavailable", reason, coverage };
			}
			const collectedAt = new Date().toISOString();
			for (const item of items) {
				const failure = stopped();
				if (failure) return failure;
				if (item.draft || !item.published_at) {
					coverage.skipped.draft++;
					continue;
				}
				if (item.prerelease) {
					coverage.skipped.prerelease++;
					continue;
				}
				select(releaseSnapshot(item, upstream, collectedAt), upstream);
			}
		} else {
			coverage.records = source.refs.length;
			// A list of files cannot prove that the original API traversal reached the last page.
			if (sourceType === "real") gaps.add("unverified_collection");
			for (const ref of source.refs) {
				const failure = stopped();
				if (failure) return failure;
				select(readRelease(ctx.directory, ref), upstream, ref);
			}
		}
	} catch (error) {
		if (error instanceof AnalysisError) return snapshotFailure(error);
		if (error instanceof Error && "code" in error) return { kind: "unavailable", reason: "snapshot_write_failed" };
		throw error;
	}
	releases.sort((a, b) => semver.compare(a.version, b.version) || a.releaseId - b.releaseId);
	const failure = stopped();
	if (failure) return failure;
	if (!releases.length) gaps.add("no_release_evidence");
	if (!releases.some((r) => r.version === targetVersion)) gaps.add("missing_target");
	coverage.gaps.push(...gaps);
	if (coverage.gaps.length) coverage.status = "incomplete";
	return { kind: "ok", packageName, installedVersion, targetVersion, repository, coverage, releases };
}
