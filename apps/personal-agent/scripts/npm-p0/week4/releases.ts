// Project archived public pages by package, version interval and event time. Raw pages stay in custody.
import assert from "node:assert/strict";
import semver from "semver";
import type { Candidate } from "../week3-closeout/screen.ts";
import { digest } from "../week3-closeout/seal.ts";

type Page = { url: string; at: string; raw: string; sha256: string };
type Entry = {
	id: number;
	draft: boolean;
	prerelease: boolean;
	tag_name: string;
	published_at: string;
	body: string | null;
	html_url: string;
};

export function windowFor(
	c: Pick<Candidate, "upstream" | "package" | "from" | "to" | "cutoff">,
	pages: Page[],
	gap: string | null,
	tags: Page[] = [],
) {
	const repository = c.upstream.toLowerCase();
	const ids = new Set<number>();
	const entries = pages.flatMap((p, i) => {
		assert.equal(
			p.url,
			`https://api.github.com/repos/${repository}/releases?per_page=100&page=${i + 1}`,
			"release_page",
		);
		assert.equal(digest(p.raw), p.sha256, "page_drift");
		assert(Date.parse(p.at) <= Date.now(), "collection_time");
		const items: Entry[] = JSON.parse(p.raw);
		assert(
			Array.isArray(items) &&
				items.length <= 100 &&
				(items.length === 100) === (i + 1 < pages.length || gap !== null),
			"pagination",
		);
		return items;
	});
	for (const tag of tags) {
		assert.equal(digest(tag.raw), tag.sha256, "tag_drift");
		const item: Entry = JSON.parse(tag.raw);
		assert(
			[c.to, `v${c.to}`, `${c.package}@${c.to}`].includes(item.tag_name) &&
				tag.url === `https://api.github.com/repos/${repository}/releases/tags/${encodeURIComponent(item.tag_name)}`,
			"tag_source",
		);
		if (!entries.some((e) => e.id === item.id)) entries.push(item);
	}
	const releases = entries.flatMap((entry) => {
		assert(Number.isSafeInteger(entry.id) && !ids.has(entry.id), "release_identity");
		ids.add(entry.id);
		const prefix = `${c.package}@`;
		const version = semver.clean(
			entry.tag_name.startsWith(prefix) ? entry.tag_name.slice(prefix.length) : entry.tag_name,
		);
		if (
			entry.draft ||
			entry.prerelease ||
			!version ||
			semver.prerelease(version) ||
			!semver.gt(version, c.from) ||
			!semver.lte(version, c.to) ||
			!(Date.parse(entry.published_at) <= Date.parse(c.cutoff))
		)
			return [];
		assert(
			entry.html_url.toLowerCase().startsWith(`https://github.com/${repository}/releases/tag/`),
			"release_source",
		);
		assert(entry.body === null || typeof entry.body === "string", "release_text");
		return [{ id: entry.id, version, published: entry.published_at, url: entry.html_url, body: entry.body }];
	});
	assert((pages.length || gap) && Date.parse(c.cutoff) > 0, "missing_window");
	return {
		repository,
		package: c.package,
		from: c.from,
		to: c.to,
		cutoff: c.cutoff,
		releases,
		gap,
		target: releases.some((r) => r.version === c.to) ? "present" : gap ? "unknown" : "missing",
	};
}
