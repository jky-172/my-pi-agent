// Separate public reads from the single paid task. Never persist request headers or chat transcripts.
import assert from "node:assert/strict";
import { contentText, type FauxResponseFactory, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { flashModel, type ModelSettings, siliconFlow } from "../../src/agent/model.ts";
import type { GithubRelease } from "../../src/connectors/github-releases.ts";
import { glmReserve } from "../evaluation/budget.ts";
import { verifyFlashTariff } from "../evaluation/flash-budget.ts";
import { hash, paid } from "./projects.ts";

type Log = (event: object) => void;
export const emptyReview: FauxResponseFactory = ({ messages }) => {
	const m = messages.find((m) => m.role === "user");
	assert(m);
	const data: { releases: { ref: string; truncated: boolean }[] } = JSON.parse(
		contentText(m.content).split("\n").at(-1) ?? "",
	);
	return fauxAssistantMessage(
		JSON.stringify({
			reviewed: data.releases.filter((r) => !r.truncated).map((r) => r.ref),
			changes: [],
			locations: [],
		}),
	);
};

export type Page = { kind: "page"; url: string; status: number; next: boolean; sha256: string; items: GithubRelease[] };

export function releasePages(request: typeof fetch, log: Log): typeof fetch {
	return async (url, init) => {
		let r: Response | undefined;
		for (let i = 0; i < 4; i++) {
			init?.signal?.throwIfAborted();
			log({ kind: "github_get", url: String(url) });
			try {
				r = await request(url, init);
				break;
			} catch (e) {
				log({ kind: "github_error", reason: e instanceof Error ? e.name : "unknown" });
				if (!(e instanceof TypeError)) throw e;
			}
		}
		assert(r);
		if (!r.ok) {
			log({ kind: "github_status", status: r.status });
			return r;
		}
		// Bound the audit copy just like the connector. Preserve only its seven public fields.
		const parts: Uint8Array[] = [];
		let bytes = 0;
		if (r.body)
			for await (const chunk of r.body) {
				bytes += chunk.length;
				if (bytes > 8388608) return new Response("null");
				parts.push(chunk);
			}
		const data = Buffer.concat(parts);
		try {
			const rows: GithubRelease[] = JSON.parse(data.toString("utf8"));
			const items = rows.map(({ id, tag_name, html_url, draft, prerelease, published_at, body }) => ({
				id,
				tag_name,
				html_url,
				draft,
				prerelease,
				published_at,
				body,
			}));
			log({
				kind: "page",
				url: String(url),
				status: r.status,
				next: /\brel\s*=\s*"?next\b/i.test(r.headers.get("link") ?? ""),
				sha256: hash(data),
				items,
			} satisfies Page);
		} catch {
			log({ kind: "invalid_page", sha256: hash(data) });
		}
		return new Response(data, { headers: r.headers, status: r.status });
	};
}

export async function liveRuntime(log: Log, config: ModelSettings, priorSends = 0) {
	const reserve = Math.ceil(glmReserve / 10);
	assert(config.maxModelAttempts * reserve <= paid.capMicroCny);
	let sends = priorSends;
	const runtime = siliconFlow(config, undefined, async (url, init) => {
		assert(typeof init?.body === "string" && Buffer.byteLength(init.body) <= 32768);
		const body = JSON.parse(init.body);
		assert(
			body.model === flashModel &&
				body.max_tokens === 2048 &&
				body.enable_thinking === false &&
				body.thinking_budget === 1024 &&
				body.stream_options?.include_usage === true &&
				(body.n ?? 1) === 1,
		);
		assert(
			!/image_url|input_audio|video_url|SILICONFLOW_API_KEY|Bearer sk-|ground_truth|expectedOutcome|annotationReason|[A-Za-z]:\\\\/.test(
				init.body,
			),
		);
		init.signal?.throwIfAborted();
		assert(sends < config.maxModelAttempts && (sends + 1) * reserve <= paid.capMicroCny, "request_cap");
		sends++;
		log({
			kind: "provider_send",
			sha256: hash(init.body),
			bytes: Buffer.byteLength(init.body),
			turn: body.response_format ? "submit" : "tools",
			reserveMicroCny: reserve,
		});
		const response = await fetch(url, init);
		log({ kind: "provider_response", status: response.status });
		return response;
	});
	for (let i = 0; i < 4; i++) {
		log({ kind: "price_get" });
		try {
			const page = await fetch("https://www.siliconflow.cn/pricing", {
				redirect: "error",
				signal: AbortSignal.timeout(30000),
			});
			assert(page.ok, "tariff_unavailable");
			log({ kind: "tariff", ...verifyFlashTariff(await page.text()), capMicroCny: paid.capMicroCny, reserve });
			return runtime;
		} catch (error) {
			if (!(error instanceof TypeError)) throw error;
		}
	}
	throw new Error("tariff_unavailable");
}
