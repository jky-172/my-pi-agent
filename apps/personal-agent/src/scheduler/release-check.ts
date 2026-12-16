// Build a complete, immutable upgrade range outside the transaction, only for unseen triggers.
import semver from "semver";
import type { ModelSettings } from "../agent/model.ts";
import { requireAccess, taskContext } from "../analysis/execution.ts";
import { toolError } from "../analysis/impact.ts";
import { type AnalysisInput, validateInput, versions } from "../analysis/snapshots.ts";
import { save } from "../analysis/store.ts";
import type { ToolPolicy } from "../analysis/task.ts";
import type { GithubRelease } from "../connectors/github-releases.ts";
import type { Subscription } from "../subscriptions/subscription.ts";
import { classifyTag, releaseSnapshot, verifyReleaseOrigin } from "../tools/fetch-release-range.ts";
import { AnalysisError, upstreams } from "../tools/protocol.ts";
import { readDependency } from "../tools/read-dependency.ts";

export type Position = { publishedAt: number; releaseId: number };
export type EventInput = Position & { input?: AnalysisInput };

export function prepareBatch(
	sub: Subscription,
	items: GithubRelease[],
	existing: Set<number>,
	directory: string,
	policy: ToolPolicy,
	model?: ModelSettings,
): EventInput[] {
	const { packageName, repository, ownerId, projectId, projectSnapshotRef, source, installedVersion } = sub;
	const upstream = upstreams.find((u) => u.packageName === packageName && u.repository === repository);
	if (!upstream) throw new AnalysisError("scope_denied", "upstream_denied");
	const collectedAt = new Date().toISOString();
	const releases: { version?: string; snapshot: ReturnType<typeof releaseSnapshot>; ref?: string }[] = [];
	const candidates: (Position & { version: string })[] = [];
	for (const item of items) {
		if (item.draft || item.prerelease || item.published_at === null) continue;
		const tag = classifyTag(item.tag_name, upstream);
		if (tag.kind === "otherPackage" || tag.kind === "prerelease") continue;
		if (tag.kind === "stable" && !semver.gt(tag.version, installedVersion)) continue;
		const snapshot = releaseSnapshot(item, upstream, collectedAt);
		verifyReleaseOrigin(snapshot);
		// Preserve unrecognized tags as coverage gaps. They cannot be targets.
		if (tag.kind === "invalidTag") {
			releases.push({ snapshot });
			continue;
		}
		releases.push({ version: tag.version, snapshot });
		const publishedAt = Date.parse(item.published_at);
		if (!overlapsActiveTime(sub, item.published_at, publishedAt)) continue;
		candidates.push({ publishedAt, releaseId: item.id, version: tag.version });
	}
	candidates.sort((a, b) => a.publishedAt - b.publishedAt || a.releaseId - b.releaseId);
	let checkedProject = false;
	// A later target can reject the entire batch. Validate every range before publishing any files.
	const plans = candidates.map(({ publishedAt, releaseId, version: targetVersion }) => {
		if (existing.has(releaseId)) return { publishedAt, releaseId };
		const scope = { source, ownerId, projectId, projectSnapshotRef, packageName, targetVersion };
		const tools = taskContext(directory, scope, policy);
		requireAccess(tools);
		if (!checkedProject) {
			const lock = readDependency({ packageName }, tools);
			if (lock.kind !== "ok") throw toolError(lock);
			if (
				lock.installedVersion !== installedVersion ||
				(lock.sourceType === "synthetic") !== repository.startsWith("synthetic/")
			)
				throw new AnalysisError("snapshot_invalid", "Invalid dependency snapshot");
			checkedProject = true;
		}
		const range = releases.filter((r) => !r.version || semver.lte(r.version, targetVersion));
		if (range.length > 100) throw new AnalysisError("invalid_input", "release_limit");
		return { publishedAt, releaseId, plan: { scope, tools, range } };
	});
	return plans.map(({ publishedAt, releaseId, plan }) => {
		if (!plan) return { publishedAt, releaseId };
		const { scope, tools, range } = plan;
		const releaseSnapshotRefs = range.map((r) => {
			if (!r.ref) {
				requireAccess(tools);
				r.ref = save(directory, JSON.stringify(r.snapshot));
			}
			return r.ref;
		});
		const input = validateInput({
			...scope,
			...versions,
			analysisId: `event_${sub.subscriptionId}_${releaseId}`,
			maxPages: 0,
			releaseSnapshotRefs,
			...(model && { agent: model }),
		});
		return { publishedAt, releaseId, input };
	});
}

function overlapsActiveTime(sub: Subscription, timestamp: string, publishedAt: number) {
	// Without fractional seconds, publication could be anywhere in that second. Explicit .000 is millisecond precision.
	const wholeSecond = /T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp);
	const end = publishedAt + (wholeSecond ? 1000 : 1);
	let first = Math.max(publishedAt, sub.startAt);
	// Confirmed skips are appended in time order. Adjacent skips can cover the remaining interval together.
	for (const { from, to } of sub.skipped) {
		if (first >= end) return false;
		if (first >= from && first < to) first = to;
	}
	return first < end;
}
