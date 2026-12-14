// Exercise the same range selection on frozen snapshots and scripted GitHub pages.
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { load, save, snapshotPath } from "../src/analysis/store.ts";
import { releaseValidator } from "../src/dataset.ts";
import { fetchReleaseRange, releaseOutput } from "../src/tools/fetch-release-range.ts";
import type { ToolContext } from "../src/tools/protocol.ts";
import { readDependency } from "../src/tools/read-dependency.ts";
import { toolContext } from "./tool-context.ts";

function locked(ctx: ToolContext) {
	const { packageName, targetVersion } = ctx.input;
	const dependency = readDependency({ packageName }, ctx);
	assert.equal(dependency.kind, "ok");
	return { params: { packageName, targetVersion }, dependency };
}

function pin(
	ctx: ToolContext,
	tags: readonly string[],
	repository = "synthetic/example-sdk",
	rawBody: string | null = "Notes",
) {
	const refs = tags.map((tagName, index) => {
		const release = {
			repository,
			releaseId: index + 1,
			tagName,
			releaseUrl: `https://example.invalid/${repository}/releases/tag/${tagName}`,
			rawBody,
			collectedAt: "2026-11-30T00:00:00Z",
			publishedAt: "2026-11-29T00:00:00Z",
		};
		return save(
			ctx.directory,
			JSON.stringify({ sourceType: "synthetic", packageName: ctx.input.packageName, release }),
		);
	});
	return { kind: "offline" as const, refs };
}

test("SemVer selects (locked, target] regardless of tag prefix, source order or publication ties", async (t) => {
	const ctx = toolContext(t);
	const { params, dependency } = locked(ctx);
	const source = pin(ctx, ["v2.1.0", "v1.10.0", "v1.0.0", "2.0.0", "1.9.0", "v0.9.0", "v1.11.0-beta.1"]);
	const result = await fetchReleaseRange(params, ctx, dependency, source);
	assert(compile(releaseOutput).check(result));
	assert.equal(result.kind, "ok");
	assert.equal(result.coverage.status, "complete");
	assert.deepEqual(
		result.releases.map((r) => r.version),
		["1.9.0", "1.10.0", "2.0.0"],
	);
	assert.deepEqual(
		result.releases.map((r) => r.snapshotRef),
		[source.refs[4], source.refs[1], source.refs[3]],
	);
});

for (const packageName of ["example-sdk", "@scope/sdk"]) {
	test(`monorepo registration for ${packageName} excludes other packages and bare tags`, async (t) => {
		const ctx = toolContext(
			t,
			{
				manifest: JSON.stringify({ dependencies: { [packageName]: "^1.0.0" } }),
				lock: JSON.stringify({
					lockfileVersion: 3,
					packages: { [`node_modules/${packageName}`]: { version: "1.3.2" } },
				}),
			},
			packageName,
		);
		const { params, dependency } = locked(ctx);
		const repository = "synthetic/monorepo";
		const source = pin(
			ctx,
			[`${packageName}@1.3.2`, "other@1.4.0", "v1.5.0", `${packageName}-extra@1.6.0`, `${packageName}@2.0.0`],
			repository,
		);
		const result = await fetchReleaseRange(params, ctx, dependency, source, {
			packageName,
			repository,
			tag: "package",
		});
		assert.equal(result.kind, "ok");
		assert.partialDeepStrictEqual(result.coverage.skipped, { otherPackage: 2, outside: 1 });
		assert.deepEqual(
			result.releases.map((r) => r.tagName),
			[`${packageName}@2.0.0`],
		);
	});
}

for (const targetVersion of ["1.0.0", "0.9.0", "2.0", "2.0.0-rc.1", "latest"]) {
	test(`rejects non-upgrade or invalid target ${targetVersion} before opening a release`, async (t) => {
		const ctx = toolContext(t);
		ctx.input.targetVersion = targetVersion;
		const { params, dependency } = locked(ctx);
		const source = { kind: "offline" as const, refs: ["0".repeat(64)] };
		assert.equal((await fetchReleaseRange(params, ctx, dependency, source)).kind, "invalid_input");
	});
}

for (const [title, tags, body, reason] of [
	["no releases", [], null, "no_release_evidence"],
	["nothing in range", ["v1.0.0", "v2.1.0"], "Notes", "no_release_evidence"],
	["missing target", ["1.5.0"], "Notes", "missing_target"],
	["empty target notes", ["v2.0.0"], null, "empty_release_body"],
	["invalid tag alongside target", ["v1.broken", "v2.0.0"], "Notes", "unrecognized_tag"],
] as const) {
	test(`${title} cannot establish complete evidence`, async (t) => {
		const ctx = toolContext(t);
		const { params, dependency } = locked(ctx);
		const result = await fetchReleaseRange(params, ctx, dependency, pin(ctx, tags, undefined, body));
		assert.equal(result.kind, "ok");
		assert.equal(result.coverage.status, "incomplete");
		assert(result.coverage.gaps.includes(reason));
	});
}

test("a modified release snapshot fails its digest check", async (t) => {
	const ctx = toolContext(t);
	const { params, dependency } = locked(ctx);
	const source = pin(ctx, ["v2.0.0"]);
	writeFileSync(snapshotPath(ctx.directory, source.refs[0]), "secret");
	assert.deepEqual(await fetchReleaseRange(params, ctx, dependency, source), {
		kind: "unavailable",
		reason: "snapshot_invalid",
	});
});

function yaml(t: TestContext) {
	const ctx = toolContext(t, {}, "yaml", "pi");
	ctx.input.targetVersion = "2.10.0";
	return { ctx, ...locked(ctx) };
}

function record(id: number, tag: string) {
	return {
		id,
		tag_name: tag,
		html_url: `https://github.com/eemeli/yaml/releases/tag/${tag}`,
		published_at: "2026-11-29T00:00:00Z",
		body: "Notes\r\nRead https://example.invalid/private",
		draft: false,
		prerelease: false,
	};
}

const next = { headers: { Link: '<https://api.github.com/repositories/123/releases?page=2>; rel="next"' } };

test("a later page can contain an intermediate stable release even after an old tag, and replays offline", async (t) => {
	const { ctx, params, dependency } = yaml(t);
	let requests = 0;
	const request: typeof fetch = async () => {
		if (++requests === 1) return Response.json([record(1, "v2.10.0"), record(2, "v2.8.0")], next);
		return Response.json([
			record(3, "2.9.1"),
			{ ...record(4, "v2.9.2"), draft: true },
			{ ...record(5, "v2.9.3"), prerelease: true },
		]);
	};
	const result = await fetchReleaseRange(params, ctx, dependency, { kind: "github", request, maxPages: 3 });
	assert.equal(result.kind, "ok");
	assert.partialDeepStrictEqual(result.coverage, {
		status: "complete",
		requests: 2,
		pagesFetched: 2,
		versionHistory: "unverified",
		skipped: { draft: 1, prerelease: 1, outside: 1 },
	});
	assert.deepEqual(
		result.releases.map((r) => r.releaseId),
		[3, 1],
	);
	const refs = result.releases.map((r) => r.snapshotRef);
	for (const ref of refs) {
		const saved: unknown = JSON.parse(load(ctx.directory, ref));
		assert(releaseValidator.check(saved));
		assert.equal(saved.release.rawBody, "Notes\r\nRead https://example.invalid/private");
	}
	const replay = await fetchReleaseRange(params, ctx, dependency, { kind: "offline", refs });
	assert.equal(replay.kind, "ok");
	assert.deepEqual(replay.releases, result.releases);
	assert.equal(replay.coverage.requests, 0);
	assert.equal(requests, 2);
});

for (const maxPages of [1, 2]) {
	test(`target evidence alone does not hide ${maxPages === 1 ? "a page limit" : "a later page failure"}`, async (t) => {
		const { ctx, params, dependency } = yaml(t);
		let requests = 0;
		const request: typeof fetch = async () =>
			++requests === 1 ? Response.json([record(1, "v2.10.0")], next) : new Response("secret", { status: 503 });
		const result = await fetchReleaseRange(params, ctx, dependency, { kind: "github", request, maxPages });
		assert.equal(result.kind, "ok");
		assert.partialDeepStrictEqual(result.coverage, { status: "incomplete", pagesFetched: 1, requests: maxPages });
		assert.equal(requests, maxPages);
		assert(result.coverage.gaps.includes(maxPages === 1 ? "page_limit" : "http_error"));
		const replay = await fetchReleaseRange(params, ctx, dependency, {
			kind: "offline",
			refs: result.releases.map((r) => r.snapshotRef),
		});
		assert.equal(replay.kind, "ok");
		assert.equal(replay.coverage.status, "incomplete");
		assert(replay.coverage.gaps.includes("unverified_collection"));
	});
}

test("missing permission, unregistered upstream, cancellation and invalid model parameters perform no requests or writes", async (t) => {
	const { ctx, params, dependency } = yaml(t);
	const before = readdirSync(join(ctx.directory, "snapshots"));
	const request = t.mock.fn(async () => Response.json([record(1, "v2.10.0")]));
	const source = { kind: "github" as const, request, maxPages: 2 };
	const denied = await fetchReleaseRange(params, { ...ctx, authorize: () => false }, dependency, source);
	assert.equal(denied.kind, "scope_denied");
	const unregistered = { ...params, packageName: "unknown-package" };
	const other = await fetchReleaseRange(
		unregistered,
		{ ...ctx, input: { ...ctx.input, ...unregistered } },
		{ ...dependency, packageName: unregistered.packageName },
		source,
	);
	assert.equal(other.kind, "scope_denied");
	const mismatched = await fetchReleaseRange(
		params,
		ctx,
		{ ...dependency, projectSnapshotRef: "f".repeat(64) },
		source,
	);
	assert.equal(mismatched.kind, "scope_denied");
	assert.equal(
		(await fetchReleaseRange(params, { ...ctx, signal: AbortSignal.abort() }, dependency, source)).kind,
		"cancelled",
	);
	assert.equal(
		(await fetchReleaseRange({ ...params, url: "https://example.invalid" }, ctx, dependency, source)).kind,
		"invalid_input",
	);
	assert.equal(request.mock.callCount(), 0);
	assert.deepEqual(readdirSync(join(ctx.directory, "snapshots")), before);
	assert.equal((await fetchReleaseRange(params, ctx, dependency, source)).kind, "ok");
	assert.equal(request.mock.callCount(), 1);
});

for (const [reason, request] of [
	["rate_limited", async () => new Response("secret", { status: 429, headers: { "Retry-After": "60" } })],
	[
		"network_error",
		async () => {
			throw new Error("secret");
		},
	],
	[
		"timeout",
		async () => {
			throw new DOMException("secret", "TimeoutError");
		},
	],
] as const) {
	test(`first page failure reports ${reason} and retains no sensitive text`, async (t) => {
		const { ctx, params, dependency } = yaml(t);
		const result = await fetchReleaseRange(params, ctx, dependency, { kind: "github", request, maxPages: 1 });
		assert.equal(result.kind, "unavailable");
		assert.equal(result.reason, reason);
		assert(compile(releaseOutput).check(result));
		assert.partialDeepStrictEqual(result.coverage, {
			status: "incomplete",
			pagesFetched: 0,
			requests: 1,
			gaps: [reason],
		});
		if (reason === "rate_limited") assert.equal(result.coverage?.retryAfter, 60);
	});
}
