// Network tests use in-memory responses. Real-data tests read only the frozen development snapshot.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { arr, compile } from "@earendil-works/pi-schema";
import { collect } from "../scripts/collect-releases.ts";
import { replay, summarize } from "../scripts/report-releases.ts";
import { changeSchema } from "../src/extraction.ts";
import { cutoff, experiment, readSnapshot, repository } from "../src/releases.ts";

test("sampling checks every page, excludes the cutoff, deduplicates and keeps empty notes", async () => {
	const entry = {
		id: 1,
		tag_name: "v1",
		body: "first\r\nsecond",
		published_at: "2026-01-01T00:00:00Z",
		html_url: "https://github.com/sindresorhus/execa/releases/tag/v1",
		draft: false,
		prerelease: false,
	};
	let page = 0;
	const result = await collect(async (url, init) => {
		page++;
		assert.equal(url, `https://api.github.com/repos/sindresorhus/execa/releases?per_page=100&page=${page}`);
		assert(!new Headers(init?.headers).has("authorization"));
		if (page === 1)
			return Response.json(
				[1, 2, 3, 4, 5].map((id) => ({ ...entry, id })),
				{ headers: { Link: '<https://api.github.com/repositories/123/releases?page=2>; rel="next"' } },
			);
		return Response.json([
			entry,
			{ ...entry, id: 6, body: null, published_at: "2026-12-11T23:59:59Z" },
			{ ...entry, id: 7, draft: true },
			{ ...entry, id: 8, prerelease: true },
			{ ...entry, id: 9, published_at: cutoff },
			{ ...entry, id: 10, published_at: null },
		]);
	});
	assert.equal(result.pages, 2);
	assert.deepEqual(
		result.releases.map((r) => r.releaseId),
		[6, 5, 4, 3, 2],
	);
	assert.equal(result.releases[0].rawBody, null);
	assert.equal(result.releases[1].rawBody, entry.body);
});

test("bad pages fail closed without disclosing response bodies or transport exceptions", async () => {
	await assert.rejects(
		collect(async () => new Response("secret", { status: 403 })),
		{ message: "HTTP 403 on page 1" },
	);
	await assert.rejects(
		collect(async () => Response.json([{ body: "secret" }])),
		{ message: "Invalid GitHub response on page 1" },
	);
	await assert.rejects(
		collect(async () => {
			throw new Error("secret");
		}),
		{ message: "Network failure on page 1" },
	);
	const result = await collect(async () => Response.json([]));
	assert.deepEqual(result.releases, []);
	assert.match(summarize([]).ratio, /不适用/);
});

test("real snapshot has the five selected releases and preserves Markdown line endings", async () => {
	const { releases, collectedAt } = await readSnapshot();
	assert.deepEqual(
		releases.map((r) => r.releaseId),
		[421647517, 416260671, 411379008, 404917083, 362814140],
	);
	for (const r of releases) {
		assert.equal(r.repository, repository);
		assert(Date.parse(r.publishedAt) < Date.parse(cutoff));
		assert.equal(r.collectedAt, collectedAt);
		assert.equal(r.releaseUrl, `https://github.com/${repository}/releases/tag/${r.tagName}`);
		assert(r.rawBody?.includes("\r\n"));
	}
});

test("real evidence round-trips to the original line and column, including the heading", async () => {
	const { releases } = await readSnapshot();
	const { changes } = await replay();
	assert.deepEqual(
		releases.map((r) => changes.filter((c) => c.releaseId === r.releaseId).map((c) => c.sourceLocation.line)),
		[[], [5, 6, 7], [], [5, 6, 7, 8, 9, 10, 11], []],
	);
	for (const change of changes) {
		const lines = releases.find((r) => r.releaseId === change.releaseId)?.rawBody?.split("\r\n");
		assert(lines);
		const { line, column, sectionLine } = change.sourceLocation;
		assert.equal(lines[line - 1].slice(column - 1), change.evidenceSnippet);
		assert.equal(sectionLine, 1);
		assert.equal(lines[sectionLine - 1], "### Behavior changes");
		assert.equal(change.changeType, "other");
		assert.equal(change.reason, "missing_export_name");
	}
});

test("offline replay reproduces the frozen output, including the denominator", async () => {
	const { changes, markdown } = await replay();
	const saved: unknown = JSON.parse(await readFile(new URL("changes.json", experiment), "utf8"));
	assert(compile(arr(changeSchema)).check(saved));
	assert.deepEqual(changes, saved);
	assert.deepEqual(summarize(changes), {
		total: 10,
		withCandidates: 2,
		path_verified: 0,
		symbol_only: 0,
		insufficient: 10,
		ratio: "0.0% (0/10)",
	});
	assert.equal(markdown, (await readFile(new URL("report.md", experiment), "utf8")).replaceAll("\r\n", "\n"));
});
