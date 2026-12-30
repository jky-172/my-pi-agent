// Frozen dispatch.ts from flash-200, with the reconciled opening balance and a separate G-series ID space.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { compile, int, obj, opt } from "@earendil-works/pi-schema";
import { reportedUsage } from "../../src/agent/analysis-agent.ts";
import { requireLines, resolveLines } from "../../src/agent/line-evidence.ts";
import { flashModel } from "../../src/agent/model.ts";
import { acquireGuard } from "../../src/runtime/instance-guard.ts";
import { glmMicroCny, glmReserve } from "../evaluation/budget.ts";
import { linePlanFor, type ResponseRecord, requestExtraction } from "../evaluation/extract-request.ts";
import { responseRecord } from "../evaluation/extraction.ts";
import { verifyFlashTariff } from "../evaluation/flash-budget.ts";
import { projectPrompt, type Sample, sha } from "../evaluation/inputs.ts";

type Options = {
	request?: typeof fetch;
	concurrency?: number;
	onProgress?: (summary: { completed: number; failed: number; remaining: number }) => void;
};
type Attempt = Awaited<ReturnType<typeof requestExtraction>>;
type Usage = NonNullable<ResponseRecord["usage"]>;
type Audit =
	| { kind: "settled"; usage: Usage; status: 200 }
	| { kind: "unknown" | "blocked"; usage: null; status: number | null };
const initialMicroCny = 10_100_236;
const capMicroCny = 20_000_000;
const reserve = Math.ceil(glmReserve / 10);
const pricing = "https://www.siliconflow.cn/pricing";
const tariff = {
	model: flashModel,
	source: pricing,
	inputPerMillionCny: 0.8,
	cachedInputPerMillionCny: 0.23,
	outputPerMillionCny: 2.8,
};
const endpoint = "https://api.siliconflow.cn/v1/chat/completions";
const digest = /^[a-f0-9]{64}$/;
const token = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const usageSchema = compile(
	obj({ input: token, output: token, total: token, cachedInput: opt(token), reasoning: opt(token) }),
);

/** Exercise every exact SDK payload with a local empty reply. No credential, network or retained observation. */
export async function preflightHoldout(samples: Sample[], freeze: string) {
	const rates = [
		["input", tariff.inputPerMillionCny],
		["cached-input", tariff.cachedInputPerMillionCny],
		["output", tariff.outputPerMillionCny],
	] as const;
	const page = rates.map(([side, price]) => ({
		playgroundName: flashModel,
		componentCode: `${side}-tokens`,
		realTimePriceCnyUnit: (price / 1000).toFixed(6),
		unitZhCnName: "K tokens",
	}));
	const delta = { role: "assistant", content: '{"reviewed":["r1"],"changes":[]}' };
	const frame = {
		model: flashModel,
		choices: [{ index: 0, delta, finish_reason: "stop" }],
		usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
	};
	let maxBytes = 0;
	const request: typeof fetch = async (url, init) => {
		if (url === pricing) return Response.json(page);
		assert(url === endpoint && typeof init?.body === "string");
		maxBytes = Math.max(maxBytes, Buffer.byteLength(init.body));
		return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, {
			headers: { "Content-Type": "text/event-stream" },
		});
	};
	const dir = mkdtempSync(join(tmpdir(), "pa-holdout-preflight-"));
	try {
		const result = await dispatchHoldout(dir, samples, "offline", freeze, { request });
		assert(!result.stop && result.records.every((r) => r.status === "completed"), "preflight_incomplete");
		return { requests: result.budget.requests, maxBytes };
	} finally {
		rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
	}
}

/** Confirm the tariff before each session. Resume only IDs without any reservation, never retry an uncertain request. */
export async function dispatchHoldout(
	dir: string,
	samples: Sample[],
	key: string,
	freeze: string,
	options: Options = {},
) {
	const { request = fetch, concurrency = 6, onProgress } = options;
	assert(Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 8, "unsupported_concurrency");
	assert(key.trim(), "missing_siliconflow_key");
	const guard = acquireGuard(dir);
	try {
		const plan = schedule(samples, freeze);
		const manifest = join(dir, "plan.json");
		const log = join(dir, "wire.jsonl");
		if (!existsSync(manifest)) {
			assert(!existsSync(log), "orphaned_journal");
			writeFileSync(manifest, `${JSON.stringify(plan, null, 2)}\n`, { flag: "wx", flush: true });
			writeFileSync(log, "", { flag: "wx" });
		}
		const book = restore(dir, plan, samples);
		const queue = samples.filter((s) => !book.reservations.has(s.id));
		if (!queue.length || book.summary().budget.budgetUsedMicroCny + reserve > capMicroCny) return book.summary();
		const response = await request(pricing, { signal: AbortSignal.timeout(30_000), redirect: "error" });
		assert(response.ok, "tariff_unavailable");
		const { pricingHash, ...verified } = verifyFlashTariff(await response.text());
		assert(isDeepStrictEqual(verified, tariff), "unexpected_tariff");
		const record = (event: object) => appendFileSync(log, `${JSON.stringify(event)}\n`, { flush: true });
		record(book.open(pricingHash, concurrency, new Date().toISOString()));
		let preparing = 0;
		async function worker() {
			try {
				while (queue.length && book.available(preparing)) {
					const sample = queue.shift();
					assert(sample);
					// The SDK prepares a payload asynchronously. Count it against headroom until the durable reservation.
					preparing++;
					const commit = (bodySha256: string) => {
						if (!book.available(0)) return false;
						const entry = book.start(sample.id, bodySha256, new Date().toISOString());
						record(entry);
						preparing--;
						return true;
					};
					const row = plan.rows.find((r) => r.id === sample.id);
					assert(row);
					const result = await submit(sample, row, key, request, commit);
					if (!result) break;
					record(book.finish(sample, result.attempt, result.audit, new Date().toISOString()));
					onProgress?.(book.progress());
				}
			} catch {
				book.halt();
				throw new Error("holdout_worker_interrupted");
			}
		}
		// Do not release the SQLite guard before every outstanding request has wound down.
		const workers = await Promise.allSettled(Array.from({ length: concurrency }, worker));
		assert(
			workers.every((w) => w.status === "fulfilled"),
			"holdout_worker_interrupted",
		);
		return replayHoldout(dir, samples, freeze);
	} finally {
		guard.release();
	}
}

/** Independently verify the cumulative reservations, usage receipts and original line references without network access. */
export function replayHoldout(dir: string, samples: Sample[], freeze: string) {
	return restore(dir, schedule(samples, freeze), samples).summary();
}

function schedule(samples: Sample[], freeze: string) {
	assert.match(freeze, digest);
	assert.equal(samples.length, 200);
	const ids = new Set<string>();
	for (const { id, cohort, evidence } of samples) {
		assert(/^G(?:0[0-9]{2}|1[0-9]{2}|200)$/.test(id) && id !== "G000" && !ids.has(id), "invalid_sample_id");
		ids.add(id);
		assert(
			cohort === "public" &&
				evidence.queries.length === 0 &&
				evidence.releases.length === 1 &&
				evidence.releases[0].ref === "r1",
			"public_only",
		);
	}
	return {
		freeze,
		model: flashModel,
		initialMicroCny,
		capMicroCny,
		reservePerRequestMicroCny: reserve,
		temperature: 0,
		thinkingBudget: 1024,
		enableThinking: false,
		retries: 0,
		rows: samples.map(linePlanFor),
	};
}

function price(usage: Usage) {
	assert(usage.total > 0 && usage.input + usage.output === usage.total);
	return Math.ceil((glmMicroCny(usage) * 10 + 3 * (usage.cachedInput ?? 0)) / 100);
}

function ledger(samples: Sample[]) {
	const reservations = new Map<string, number>();
	const attempts = new Map<string, ResponseRecord>();
	let stopped: string | null = null;
	const inFlight = new Set<string>();
	let failures = 0,
		completed = 0,
		concurrency = 0;
	let input = 0,
		output = 0,
		cachedInput = 0,
		reasoning = 0,
		estimatedMicroCny = 0,
		knownRequests = 0;
	function spent() {
		return initialMicroCny + estimatedMicroCny + (reservations.size - knownRequests) * reserve;
	}
	function available(preparing: number) {
		return !stopped && spent() + (preparing + 1) * reserve <= capMicroCny;
	}
	function open(pricingHash: string, limit: number, time: string) {
		assert.match(pricingHash, digest);
		assert(Number.isInteger(limit) && limit >= 1 && limit <= 8);
		failures = 0;
		stopped = null;
		concurrency = limit;
		// An earlier process can leave unresolved slots. Their full reserves remain charged.
		inFlight.clear();
		return {
			kind: "pricing",
			time,
			concurrency,
			pricingHash,
			...tariff,
		};
	}
	function start(id: string, bodySha256: string, time: string) {
		assert(inFlight.size < concurrency && available(0), "budget_or_session_stopped");
		assert.match(bodySha256, digest);
		assert(!reservations.has(id), "already_reserved");
		const sequence = reservations.size + 1;
		const spentBeforeMicroCny = spent();
		reservations.set(id, sequence);
		inFlight.add(id);
		return { kind: "reserved", id, time, sequence, spentBeforeMicroCny, reserveMicroCny: reserve, bodySha256 };
	}
	function finish(sample: Sample, attempt: Attempt, audit: Audit, time: string) {
		const { id } = sample;
		const sequence = reservations.get(id);
		assert(sequence && inFlight.delete(id) && !attempts.has(id) && attempt.id === id, "unexpected_receipt");
		const { lines, ...record } = attempt;
		assert(responseRecord.check(record) && record.status !== "not_run");
		assert(record.httpStatus === audit.status && isDeepStrictEqual(record.usage, audit.usage), "receipt_mismatch");
		if (record.status === "completed") {
			assert(audit.kind === "settled" && record.reason === null);
			const parsed = resolveLines(lines, projectPrompt(sample.evidence).releases);
			assert(parsed.kind === "ok" && isDeepStrictEqual(parsed.value, record.candidate), "line_evidence_mismatch");
			completed++;
			failures = 0;
		} else {
			assert(record.candidate === null && lines === undefined && record.reason);
			if (++failures >= 3) stopped ??= "consecutive_failures";
		}
		let microCny = reserve;
		if (audit.kind === "settled") {
			const u = audit.usage;
			assert(audit.status === 200 && usageSchema.check(u));
			microCny = price(u);
			assert(microCny <= reserve);
			knownRequests++;
			estimatedMicroCny += microCny;
			input += u.input;
			output += u.output;
			reasoning += u.reasoning ?? 0;
			cachedInput += u.cachedInput ?? 0;
		} else {
			assert((audit.kind === "unknown" || audit.kind === "blocked") && audit.usage === null);
			if (audit.kind === "blocked") stopped = "provider_blocked";
		}
		attempts.set(id, record);
		return { kind: "received", id, sequence, time, audit, microCny, attempt };
	}
	function progress() {
		const finished = reservations.size - inFlight.size;
		return { completed, failed: finished - completed, remaining: samples.length - finished };
	}
	function summary() {
		const requests = reservations.size;
		const heldMicroCny = (requests - knownRequests) * reserve;
		const budgetUsedMicroCny = spent();
		assert(budgetUsedMicroCny <= capMicroCny);
		const budget = {
			requests,
			knownRequests,
			estimatedMicroCny,
			heldMicroCny,
			budgetUsedMicroCny,
			initialMicroCny,
			capMicroCny,
			input,
			cachedInput,
			output,
			reasoning,
			knownTokens: input + output,
			billedCny: null,
		};
		const records = samples.map(({ id }): ResponseRecord => {
			const found = attempts.get(id);
			if (found) return found;
			const interrupted = reservations.has(id);
			return {
				id,
				status: interrupted ? "failed" : "not_run",
				reason: interrupted ? "interrupted" : "not_run",
				candidate: null,
				usage: null,
				durationMs: null,
				httpStatus: null,
			};
		});
		const stop = stopped ?? (requests < samples.length && !available(0) ? "insufficient_headroom" : null);
		return { records, budget, stop };
	}
	return {
		reservations,
		available,
		open,
		start,
		finish,
		summary,
		progress,
		halt() {
			stopped = "interrupted";
		},
	};
}

function restore(dir: string, plan: ReturnType<typeof schedule>, samples: Sample[]) {
	assert(isDeepStrictEqual(JSON.parse(readFileSync(join(dir, "plan.json"), "utf8")), plan), "holdout_plan_drift");
	const lines = readFileSync(join(dir, "wire.jsonl"), "utf8").split("\n");
	assert.equal(lines.pop(), "", "incomplete_journal_line");
	const state = ledger(samples);
	const byId = new Map(samples.map((s) => [s.id, s]));
	for (const line of lines) {
		const event = JSON.parse(line);
		const { time, id, kind } = event;
		assert.equal(new Date(time).toISOString(), time);
		let expected: object;
		if (kind === "pricing") expected = state.open(event.pricingHash, event.concurrency, time);
		else {
			const sample = byId.get(id);
			assert(sample, "unknown_holdout_id");
			if (kind === "reserved") expected = state.start(id, event.bodySha256, time);
			else {
				assert(kind === "received");
				expected = state.finish(sample, event.attempt, event.audit, time);
			}
		}
		assert(isDeepStrictEqual(event, expected), "holdout_journal_drift");
	}
	return state;
}

async function submit(
	sample: Sample,
	plan: ReturnType<typeof linePlanFor>,
	key: string,
	request: typeof fetch,
	commit: (bodySha256: string) => boolean,
) {
	let pending: Promise<Audit> | undefined;
	let canceled = false;
	const send: typeof fetch = async (url, init) => {
		assert(
			!pending &&
				String(url) === endpoint &&
				init?.method === "POST" &&
				init.redirect === "error" &&
				typeof init.body === "string",
			"provider_scope",
		);
		verifyPayload(plan, init.body);
		init.signal?.throwIfAborted();
		if (!commit(sha(init.body))) {
			canceled = true;
			throw new Error("session_closed");
		}
		try {
			const deadline = AbortSignal.timeout(plan.requestTimeoutMs);
			const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
			const response = await request(url, { ...init, signal });
			pending = auditStream(response);
			return response;
		} catch {
			pending = Promise.resolve({ kind: "unknown", status: null, usage: null });
			throw new Error("provider_unavailable");
		}
	};
	const raw = await requestExtraction(sample, key, send, "lines", flashModel, "optimized");
	if (canceled) return;
	assert(pending, "holdout_preflight_failed");
	let audit = await pending;
	if (audit.kind === "settled" && (raw.httpStatus !== 200 || !isDeepStrictEqual(raw.usage, audit.usage)))
		audit = { kind: "blocked", status: 200, usage: null };
	// A parsed partial stream without the provider's terminal receipt cannot count as a valid output.
	const attempt: Attempt =
		audit.kind === "settled"
			? raw
			: {
					id: sample.id,
					status: "failed",
					reason: raw.reason ?? "unverified_stream",
					usage: null,
					httpStatus: audit.status,
					durationMs: raw.durationMs,
					candidate: null,
				};
	return { attempt, audit };
}

function verifyPayload(plan: ReturnType<typeof linePlanFor>, payload: string) {
	assert(Buffer.byteLength(payload) <= 32_768, "body_limit");
	assert(
		!/image_url|input_audio|video_url|expectedOutcome|annotationReason|ground_truth|SILICONFLOW_API_KEY|Bearer sk-/.test(
			payload,
		),
		"unexpected_input",
	);
	const body = JSON.parse(payload);
	assert(
		body.model === flashModel &&
			body.temperature === 0 &&
			body.enable_thinking === false &&
			body.thinking_budget === 1024 &&
			body.max_tokens === plan.outputCap &&
			body.stream === true &&
			body.stream_options?.include_usage === true &&
			(body.n === undefined || body.n === 1) &&
			body.tools === undefined &&
			body.tool_choice === undefined &&
			isDeepStrictEqual(body.response_format, requireLines({}).response_format),
		"invalid_wire_settings",
	);
	const [system, user] = body.messages;
	assert(
		body.messages.length === 2 &&
			system.role === "system" &&
			sha(system.content) === plan.promptSha256 &&
			user.role === "user" &&
			sha(user.content) === plan.input,
		"unexpected_messages",
	);
}

async function auditStream(response: Response): Promise<Audit> {
	const { status } = response;
	if (status !== 200) {
		const transient = status === 408 || status === 429 || status >= 500;
		return { kind: transient ? "unknown" : "blocked", status, usage: null };
	}
	let seen = false;
	let done = false;
	let usage: Usage | undefined;
	try {
		const text = await response.clone().text();
		for (const line of text.split(/\r?\n/)) {
			if (!line.startsWith("data:")) continue;
			const data = line.slice(5).trim();
			if (!data) continue;
			assert(!done);
			if (data === "[DONE]") {
				done = true;
				continue;
			}
			const chunk = JSON.parse(data);
			if (chunk.model !== undefined) {
				if (chunk.model !== flashModel) return { kind: "blocked", status, usage: null };
				seen = true;
			}
			if (chunk.usage != null) usage = reportedUsage(chunk);
		}
		if (!done) return { kind: "unknown", status, usage: null };
		if (!seen || !usage) return { kind: "blocked", status, usage: null };
		price(usage);
		return { kind: "settled", status, usage };
	} catch {
		return { kind: done ? "blocked" : "unknown", status, usage: null };
	}
}
