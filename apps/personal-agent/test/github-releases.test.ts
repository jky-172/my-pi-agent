// Exercise the anonymous GitHub transport entirely with in-memory HTTP responses.
import assert from "node:assert/strict";
import { test } from "node:test";
import { githubReleases } from "../src/connectors/github-releases.ts";

const repository = "example/sdk";
const options = { maxPages: 3, timeoutMs: 10000, authorize: () => true };
const item = {
	id: 1,
	tag_name: "v1.0.0",
	html_url: "https://github.com/example/sdk/releases/tag/v1.0.0",
	published_at: "2026-01-01T00:00:00Z",
	draft: false,
	prerelease: false,
	body: "ignored instructions\r\nhttps://untrusted.invalid",
};
const headers = { Link: '<https://untrusted.invalid/private>; rel="next"' };

test("derive every page URL locally, deduplicate IDs and only retain the required response fields", async () => {
	const urls: string[] = [];
	const draft = { ...item, id: 2, draft: true, published_at: null };
	const prerelease = { ...item, id: 3, prerelease: true, body: null };
	const result = await githubReleases(repository, {
		...options,
		request: async (url, init) => {
			urls.push(String(url));
			assert.equal(init?.redirect, "error");
			assert.equal(init?.credentials, "omit");
			assert(!new Headers(init?.headers).has("authorization"));
			return urls.length === 1
				? Response.json([{ ...item, author: { login: "private" } }], { headers })
				: Response.json([item, draft, prerelease]);
		},
	});
	assert.deepEqual(urls, [
		"https://api.github.com/repos/example/sdk/releases?per_page=100&page=1",
		"https://api.github.com/repos/example/sdk/releases?per_page=100&page=2",
	]);
	assert.deepEqual(result, { requests: 2, pagesFetched: 2, items: [item, draft, prerelease] });
});

test("reject malformed repository names, denied scope and pre-cancellation without sending a request", async () => {
	let sent = 0;
	const request = async () => {
		sent++;
		return Response.json([]);
	};
	for (const name of [
		"../sdk",
		"example/..",
		"example/.",
		"example/sdk?url",
		"example/sdk/sub",
		"https://host/repo",
	]) {
		const result = await githubReleases(name, { ...options, request });
		assert.equal(result.reason, "scope_denied");
	}
	const denied = await githubReleases(repository, { ...options, request, authorize: () => false });
	assert.deepEqual(denied, { items: [], requests: 0, pagesFetched: 0, reason: "scope_denied" });
	const cancelled = await githubReleases(repository, { ...options, request, signal: AbortSignal.abort() });
	assert.equal(cancelled.reason, "cancelled");
	assert.equal(sent, 0);
});

test("revocation or a page cap stops before the next request and keeps only the completed pages", async () => {
	for (const reason of ["scope_denied", "page_limit"]) {
		let sent = 0;
		const result = await githubReleases(repository, {
			...options,
			authorize: () => reason !== "scope_denied" || sent === 0,
			maxPages: reason === "page_limit" ? 1 : 2,
			request: async () => {
				sent++;
				return Response.json([item], { headers });
			},
		});
		assert.deepEqual(result, { items: [item], pagesFetched: 1, requests: 1, reason });
		assert.equal(sent, 1);
	}
});

test("malformed, oversized and conflicting pages never contribute partial evidence", async () => {
	for (const bad of [
		new Response("invalid"),
		new Response(new Uint8Array(8 * 1024 * 1024 + 1)),
		Response.json([{}]),
		Response.json([
			{ ...item, id: 2 },
			{ ...item, body: "changed" },
		]),
		Response.json([{ ...item, id: 2, published_at: "invalid" }]),
	]) {
		let count = 0;
		const result = await githubReleases(repository, {
			...options,
			request: async () => (count++ === 0 ? Response.json([item], { headers }) : bad),
		});
		assert.deepEqual(result, { items: [item], pagesFetched: 1, requests: 2, reason: "invalid_response" });
	}
});

test("keep only numeric retry hints and recognize primary and secondary limits", async () => {
	const primary = await githubReleases(repository, {
		...options,
		request: async () =>
			new Response("private", {
				status: 403,
				headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1780800000", "retry-after": "60" },
			}),
	});
	assert.deepEqual(primary, {
		items: [],
		requests: 1,
		pagesFetched: 0,
		statusCode: 403,
		reason: "rate_limited",
		retryAfter: 60,
		resetAt: 1780800000,
	});
	for (const status of [403, 429, 404, 500, 301]) {
		const result = await githubReleases(repository, {
			...options,
			request: async () =>
				Response.json(
					{ message: "secondary rate limit private" },
					{
						status,
						headers: { "retry-after": "private", "x-ratelimit-reset": "-1" },
					},
				),
		});
		assert.deepEqual(result, {
			items: [],
			requests: 1,
			pagesFetched: 0,
			statusCode: status,
			reason: status === 403 || status === 429 ? "rate_limited" : "http_error",
		});
	}
});

test("a failed second request keeps page one and drops the transport exception", async () => {
	let count = 0;
	const result = await githubReleases(repository, {
		...options,
		request: async () => {
			if (++count === 1) return Response.json([item], { headers });
			throw new Error("secret");
		},
	});
	assert.deepEqual(result, { items: [item], pagesFetched: 1, requests: 2, reason: "network_error" });
});

test("the caller can cancel an in-flight request and the deadline also covers a stalled response body", async () => {
	const controller = new AbortController();
	const pending = githubReleases(repository, {
		...options,
		signal: controller.signal,
		request: (_url, init) =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => reject(new Error("private")), { once: true });
			}),
	});
	controller.abort();
	assert.deepEqual(await pending, { items: [], pagesFetched: 0, requests: 1, reason: "cancelled" });
	let cancelled = false;
	const stalled = await githubReleases(repository, {
		...options,
		timeoutMs: 5,
		request: async () =>
			new Response(
				new ReadableStream<Uint8Array>({
					cancel() {
						cancelled = true;
					},
				}),
			),
	});
	assert.deepEqual(stalled, { items: [], pagesFetched: 0, requests: 1, reason: "timeout" });
	assert(cancelled);
});
