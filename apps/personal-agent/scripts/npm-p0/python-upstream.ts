// Rebuild setup-python's semver interval solely from an archived GitHub page and its public note snapshots.
import assert from "node:assert/strict";
import { join } from "node:path";
import semver from "semver";
import { classifyTag, readRelease, releaseSnapshot, verifyReleaseOrigin } from "../../src/tools/fetch-release-range.ts";
import { safeRead } from "../../src/tools/project.ts";
import { upstreams } from "../../src/tools/protocol.ts";
import { base } from "./inputs.ts";
import { hash } from "./projects.ts";
import { type Lock, openArtifact } from "./registry.ts";
import type { Page } from "./transport.ts";

const packageName = "semver";
const from = "7.6.0";
const to = "7.7.1";
const directory = "closeout/retry/live/close-setup-go";
const checksumsSha256 = "05cdf13604d5baa0b356450915d3dba2f9116f43cbaead9daf81c331f4587942";

/** Both versions are pinned by the client's corresponding lockfile. No installs or network reads occur here. */
export function pythonUpstream(before: Lock, after: Lock) {
	const folder = join(base, "acceptance/proof-setup-python/upstream");
	function open(version: string, lock: Lock, sha256: string) {
		const raw = safeRead(folder, `semver-${version}.json`);
		// The lock binds the tarball. Pin the registry metadata and collection time as well.
		assert.equal(hash(raw), sha256, "registry_capture_changed");
		return openArtifact(JSON.parse(raw), packageName, version, lock);
	}
	return {
		before: open(from, before, "76383f41007850c8fa138bea911780d1e7768c2134980af5aba0951437382475"),
		after: open(to, after, "9c6a2623be68a43894e4ff7da4e724f63e3a9dbfc997c3b2f22f8110f340c4ef"),
		release: archivedReleases(),
	};
}

function archivedReleases() {
	const upstream = upstreams.find((u) => u.packageName === packageName);
	assert(upstream && upstream.repository === "npm/node-semver");
	const { repository } = upstream;
	const folder = join(base, directory);
	const manifest = safeRead(folder, "checksums.json");
	assert.equal(hash(manifest), checksumsSha256, "untrusted_release_archive");
	const sums: Record<string, string> = JSON.parse(manifest);
	const events = safeRead(folder, "events.jsonl");
	const eventsSha256 = hash(events);
	assert.equal(eventsSha256, sums["events.jsonl"], "release_page_changed");
	// The pinned transport log retained seven fields per item and recorded the original HTTP body digest.
	const records: ((Page | { kind: "github_get"; url: string }) & { at: string })[] = events
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line))
		.filter((e: { kind: string }) => e.kind === "github_get" || e.kind === "page");
	const [request, page] = records;
	const url = `https://api.github.com/repos/${repository}/releases?per_page=100&page=1`;
	assert(records.length === 2 && request.kind === "github_get" && request.url === url);
	assert(page.kind === "page" && page.url === url && page.status === 200 && page.next === false);
	assert.match(page.sha256, /^[a-f0-9]{64}$/);
	assert(Date.parse(request.at) <= Date.parse(page.at));
	const source = {
		kind: "archived_page" as const,
		directory,
		checksumsSha256,
		eventsSha256,
		pageSha256: page.sha256,
		url,
		at: page.at,
	};

	// The capture assigned a single collection time to all notes. Reconstruct their content addresses
	// without reading the other project's run, its proposal or its verdict.
	const collectedAt = "2026-12-20T06:01:18.575Z";
	const seen = new Set<number>();
	const selected = [];
	for (const item of page.items) {
		assert(!seen.has(item.id) && !item.draft && !item.prerelease && item.published_at, "unexpected_release");
		seen.add(item.id);
		const tag = classifyTag(item.tag_name, upstream);
		assert(tag.kind === "stable", "unexpected_release_tag");
		const { version } = tag;
		if (semver.lte(version, from) || semver.gt(version, to)) continue;
		const note = releaseSnapshot(item, upstream, collectedAt);
		verifyReleaseOrigin(note);
		const snapshotRef = hash(JSON.stringify(note));
		assert.equal(sums[`snapshots/${snapshotRef}.json`], snapshotRef, "release_not_archived");
		assert.deepEqual(readRelease(folder, snapshotRef), note, "release_page_mismatch");
		const { releaseId, tagName, releaseUrl, publishedAt } = note.release;
		const body = note.release.rawBody ?? "";
		assert(body.trim(), "empty_release_body");
		const ref = { version, releaseId, tagName, releaseUrl, snapshotRef, publishedAt, collectedAt };
		const lines = body
			.split(/\r\n?|\n/)
			.flatMap((text, i) => (text.trim() ? [{ ref: snapshotRef, version, line: i + 1, text }] : []));
		selected.push({ ref, lines });
	}
	selected.sort((a, b) => semver.compare(a.ref.version, b.ref.version));
	const refs = selected.map((r) => r.ref);
	const versions = refs.map((r) => r.version);
	assert(versions.at(-1) === to && new Set(versions).size === refs.length, "ambiguous_release_range");
	const lines = selected.flatMap((r) => r.lines);
	const coverage = {
		status: "complete" as const,
		source: "github" as const,
		versionHistory: "unverified" as const,
		records: page.items.length,
		outside: page.items.length - refs.length,
		pagesFetched: 1,
		requests: 0,
		gaps: [],
	};
	return { packageName, repository, from, to, versions, refs, lines, coverage, source };
}
