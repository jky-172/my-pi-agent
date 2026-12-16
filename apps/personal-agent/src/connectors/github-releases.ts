// Fetch public GitHub Release pages without following links or exposing transport errors.
import { arr, bool, compile, int, nullable, obj, type Static, str } from "@earendil-works/pi-schema";

const release = obj(
	{
		id: int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
		tag_name: str({ minLength: 1 }),
		html_url: str({ minLength: 1 }),
		draft: bool(),
		prerelease: bool(),
		published_at: nullable(str()),
		body: nullable(str()),
	},
	{ open: true },
);
const pageSchema = compile(arr(release, { maxItems: 100 }));

export type GithubRelease = Static<typeof release>;

export type GithubResult = {
	items: GithubRelease[];
	pagesFetched: number;
	requests: number;
	reason?:
		| "scope_denied"
		| "cancelled"
		| "timeout"
		| "page_limit"
		| "network_error"
		| "invalid_response"
		| "http_error"
		| "rate_limited";
	statusCode?: number;
	retryAfter?: number;
	resetAt?: number;
};

type Options = {
	request: typeof fetch;
	maxPages: number;
	timeoutMs: number;
	signal?: AbortSignal;
	authorize: () => boolean;
	onPage?: (received: number) => void;
};

export async function githubReleases(repository: string, options: Options): Promise<GithubResult> {
	const result: GithubResult = { items: [], pagesFetched: 0, requests: 0 };
	if (!/^[a-z0-9][a-z0-9-]*\/(?!\.{1,2}$)[a-z0-9_.-]+$/i.test(repository))
		return { ...result, reason: "scope_denied" };
	if (options.signal?.aborted) return { ...result, reason: "cancelled" };
	if (options.timeoutMs <= 0) return { ...result, reason: "timeout" };
	const seen = new Map<number, GithubRelease>();
	const timeout = new AbortController();
	const timer = setTimeout(() => timeout.abort(), options.timeoutMs);
	const signal = options.signal ? AbortSignal.any([options.signal, timeout.signal]) : timeout.signal;
	try {
		for (let page = 1; page <= options.maxPages; page++) {
			signal.throwIfAborted();
			if (!options.authorize()) return { ...result, reason: "scope_denied" };
			result.requests++;
			const response = await options.request(
				`https://api.github.com/repos/${repository}/releases?per_page=100&page=${page}`,
				{
					headers: {
						Accept: "application/vnd.github+json",
						"X-GitHub-Api-Version": "2026-03-10",
						"User-Agent": "personal-agent-release-study",
					},
					signal,
					credentials: "omit",
					redirect: "error",
				},
			);
			signal.throwIfAborted();
			if (response.status !== 200) return await httpFailure(response, result, signal);
			const raw = await readBody(response, signal, 8 * 1024 * 1024);
			signal.throwIfAborted();
			if (!pageSchema.check(raw) || !appendPage(raw, seen, result.items))
				return { ...result, reason: "invalid_response" };
			result.pagesFetched++;
			options.onPage?.(raw.length);
			// Only the relation matters. Never follow a URL supplied by a response.
			if (!/\brel\s*=\s*"?next\b/i.test(response.headers.get("link") ?? "")) return result;
		}
		return { ...result, reason: "page_limit" };
	} catch (error) {
		if (options.signal?.aborted) return { ...result, reason: "cancelled" };
		if (timeout.signal.aborted || (error instanceof Error && error.name === "TimeoutError"))
			return { ...result, reason: "timeout" };
		return { ...result, reason: "network_error" };
	} finally {
		clearTimeout(timer);
	}
}

async function httpFailure(response: Response, result: GithubResult, signal: AbortSignal): Promise<GithubResult> {
	const { status, headers } = response;
	result.statusCode = status;
	for (const [header, key] of [
		["retry-after", "retryAfter"],
		["x-ratelimit-reset", "resetAt"],
	] as const) {
		const value = headers.get(header);
		if (value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))) result[key] = Number(value);
	}
	let limited =
		status === 429 ||
		(status === 403 && (headers.get("x-ratelimit-remaining") === "0" || result.retryAfter !== undefined));
	if (status === 403 && !limited) {
		// A secondary limit may be identified only in GitHub's error message.
		const error = await readBody(response, signal, 16384);
		signal.throwIfAborted();
		limited =
			!!error &&
			typeof error === "object" &&
			"message" in error &&
			typeof error.message === "string" &&
			/rate limit/i.test(error.message);
	} else await response.body?.cancel();
	return { ...result, reason: limited ? "rate_limited" : "http_error" };
}

async function readBody(response: Response, signal: AbortSignal, limit: number): Promise<unknown> {
	if (!response.body) return;
	// Content-Length may be absent or refer to compressed bytes. Count bytes after decoding the transport.
	const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
	const cancel = () => {
		void reader.cancel().catch(() => {});
	};
	signal.addEventListener("abort", cancel, { once: true });
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	try {
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) break;
			bytes += chunk.value.byteLength;
			if (bytes > limit) {
				cancel();
				return;
			}
			chunks.push(chunk.value);
		}
	} finally {
		signal.removeEventListener("abort", cancel);
		reader.releaseLock();
	}
	try {
		return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
	} catch {
		return;
	}
}

function appendPage(page: GithubRelease[], seen: Map<number, GithubRelease>, items: GithubRelease[]) {
	const accepted: GithubRelease[] = [];
	for (const { id, tag_name, html_url, draft, prerelease, published_at, body } of page) {
		if (published_at !== null && !Number.isFinite(Date.parse(published_at))) return false;
		const previous = seen.get(id);
		if (previous) {
			if (
				previous.tag_name !== tag_name ||
				previous.html_url !== html_url ||
				previous.draft !== draft ||
				previous.prerelease !== prerelease ||
				previous.published_at !== published_at ||
				previous.body !== body
			)
				return false;
			continue;
		}
		// Do not retain unrelated GitHub fields such as author profiles or asset metadata.
		const item = { id, tag_name, html_url, draft, prerelease, published_at, body };
		accepted.push(item);
		seen.set(id, item);
	}
	items.push(...accepted);
	return true;
}
