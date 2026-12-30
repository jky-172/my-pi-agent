// Keep both Flash treatments within the remaining GLM budget, even across interrupted streams.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compile, int, obj, opt } from "@earendil-works/pi-schema";
import { reportedUsage } from "../../src/agent/analysis-agent.ts";
import { glmReserve } from "./budget.ts";

const tariff = {
	model: "zai-org/GLM-5.3-Flash",
	source: "https://www.siliconflow.cn/pricing",
	inputPerMillionCny: 0.8,
	cachedInputPerMillionCny: 0.23,
	outputPerMillionCny: 2.8,
};

export function verifyFlashTariff(page: string) {
	const rows = [
		...page
			.replaceAll('\\"', '"')
			.matchAll(
				/\{"playgroundName":"zai-org\/GLM-5\.3-Flash","componentCode":"(cached-input|input|output)-tokens",[^{}]*?"realTimePriceCnyUnit":"([\d.]+)","unitZhCnName":"K tokens"\}/g,
			),
	];
	for (const [side, rate] of [
		["input", tariff.inputPerMillionCny],
		["cached-input", tariff.cachedInputPerMillionCny],
		["output", tariff.outputPerMillionCny],
	] as const) {
		const matches = rows.filter((row) => row[1] === side);
		assert(matches.length && matches.every((row) => Number(row[2]) * 1000 === rate), "unconfirmed_flash_tariff");
	}
	return { ...tariff, pricingHash: createHash("sha256").update(page).digest("hex") };
}

type Batch = "agent" | "extraction" | "diagnostic";
type Usage = NonNullable<ReturnType<typeof reportedUsage>>;
type Result =
	| { kind: "settled"; status: 200; usage: Usage }
	| { kind: "timeout" | "failed" | "unknown"; status: number | null; usage: null };
type Receipt = Result & {
	id: string;
	attempt: number;
	sequence: number;
	bodySha256: string;
	thinkingBudget: number | null;
	microCny: number;
};

const endpoint = "https://api.siliconflow.cn/v1/chat/completions";
// Include all earlier uncertain GLM charges and the owner's settlement buffer exactly once.
const initialMicroCny = 7_906_536;
const capMicroCny = 10_000_000;
const limits = { agent: 96, extraction: 20, diagnostic: 9 };
const campaignRequests = 116;
const reserve = Math.ceil(glmReserve / 10);
const token = int({ minimum: 0 });
const validUsage = compile(
	obj({ input: token, output: token, total: token, cachedInput: opt(token), reasoning: opt(token) }),
);

// Use hundredths of a micro-yuan, then round up each settlement. Output already includes reasoning.
function price(u: Usage) {
	const cached = u.cachedInput ?? 0;
	const reasoning = u.reasoning ?? 0;
	assert(u.total > 0 && u.total === u.input + u.output && cached <= u.input && u.input <= 65_536);
	assert(reasoning <= u.output && reasoning <= 32_768 && u.output - reasoning <= 2048);
	return Math.ceil(((u.input - cached) * 80 + cached * 23 + u.output * 280) / 100);
}

function plan(batch: Batch, order: number, previousMicroCny: number) {
	return {
		...tariff,
		batch,
		order,
		initialMicroCny,
		previousMicroCny,
		capMicroCny,
		reservePerRequestMicroCny: reserve,
		requests: limits[batch],
		outputCap: 2048,
	};
}

function ledger(batch: Batch, previousMicroCny: number) {
	const counts = new Map<string, number>();
	const interrupted = new Set<string>();
	const receipts: Receipt[] = [];
	let used = previousMicroCny;
	let stopped = false;
	function start(id: string, bodySha256: string) {
		const attempt = (counts.get(id) ?? 0) + 1;
		assert(!stopped && !interrupted.has(id), "batch_or_run_stopped");
		assert.match(
			id,
			batch === "agent" ? /^(baseline|optimized)-T[1-6]-M[01]$/ : /^(baseline|optimized)-[A-Za-z0-9_-]{1,64}$/,
		);
		assert.match(bodySha256, /^[0-9a-f]{64}$/);
		if (batch === "diagnostic") assert.match(id, /^optimized-/);
		assert(receipts.length < limits[batch] && attempt <= (batch === "agent" ? 4 : 1), "request_limit");
		assert(used + reserve <= capMicroCny, "insufficient_headroom");
		counts.set(id, attempt);
		const slot = {
			id,
			attempt,
			sequence: receipts.length + 1,
			bodySha256,
			thinkingBudget: id.startsWith("optimized-") ? 1024 : null,
		};
		const entry = { ...slot, kind: "reserved", reserveMicroCny: reserve, spentBeforeMicroCny: used };
		used += reserve;
		return {
			entry,
			settle(result: Result) {
				const microCny = result.kind === "settled" ? price(result.usage) : reserve;
				if (result.kind !== "settled") interrupted.add(id);
				if (result.kind === "failed" || result.kind === "unknown") stopped = true;
				used += microCny - reserve;
				const receipt = { ...slot, ...result, microCny };
				receipts.push(receipt);
				return receipt;
			},
		};
	}
	function summary() {
		return {
			batch,
			count: receipts.length,
			stopped: stopped || used + reserve > capMicroCny,
			microCny: used - previousMicroCny,
			budgetUsedMicroCny: used,
		};
	}
	return { start, summary, receipts };
}

function validateRequest(id: string, url: Parameters<typeof fetch>[0], init?: RequestInit) {
	assert(
		String(url) === endpoint && init?.method === "POST" && init.redirect === "error" && typeof init.body === "string",
		"provider_scope",
	);
	assert(Buffer.byteLength(init.body) <= 32768, "body_limit");
	assert(
		!/image_url|input_audio|video_url|expectedOutcome|annotationReason|ground_truth|SILICONFLOW_API_KEY|Bearer sk-/.test(
			init.body,
		),
		"unexpected_input",
	);
	const body = JSON.parse(init.body);
	assert(
		body.model === tariff.model &&
			body.temperature === 0 &&
			body.enable_thinking === false &&
			body.thinking_budget === (id.startsWith("optimized-") ? 1024 : undefined) &&
			body.max_tokens === 2048 &&
			body.stream === true &&
			body.stream_options?.include_usage === true &&
			(body.n === undefined || body.n === 1),
		"invalid_wire_settings",
	);
	return createHash("sha256").update(init.body).digest("hex");
}

async function readStream(response: Response, signal: AbortSignal | null | undefined): Promise<Result> {
	let usage: Usage | undefined;
	let seen = false;
	let done = false;
	try {
		const raw = await response.clone().text();
		for (const line of raw.split(/\r?\n/)) {
			if (!line.startsWith("data:")) continue;
			const value = line.slice(5).trim();
			if (!value) continue;
			assert(!done);
			if (value === "[DONE]") {
				done = true;
				continue;
			}
			const chunk = JSON.parse(value);
			if (chunk.model !== undefined) {
				assert.equal(chunk.model, tariff.model);
				seen = true;
			}
			if (chunk.usage != null) usage = reportedUsage(chunk);
		}
		assert(done && seen && usage);
		price(usage);
		return { kind: "settled", status: 200, usage };
	} catch {
		return { kind: signal?.aborted ? "timeout" : "unknown", status: response.status, usage: null };
	}
}

/** Claim each batch once, retaining the full reservation for interrupted requests. */
export async function openFlashBudget(root: string, batch: Batch, request: typeof fetch = fetch) {
	const response = await request(tariff.source, { redirect: "error", signal: AbortSignal.timeout(30_000) });
	if (!response.ok) throw new Error("tariff_unavailable");
	const { pricingHash } = verifyFlashTariff(await response.text());
	const base = join(root, "ledger");
	const dir = join(base, batch);
	const lock = join(root, ".opening");
	mkdirSync(base, { recursive: true });
	mkdirSync(lock);
	const log = join(dir, "wire.jsonl");
	let state: ReturnType<typeof ledger>;
	try {
		const prior = replayFlashBudget(root);
		assert(!prior.batches.some((b) => b.stopped), "unfinished_batch");
		// Only use unused request slots for the post-hoc quote diagnostic. Never enlarge the campaign.
		if (batch === "diagnostic") {
			assert.deepEqual(
				prior.batches.map((b) => b.batch),
				["agent", "extraction"],
			);
			assert.equal(prior.batches[1].requests, limits.extraction);
			assert(prior.requests + limits.diagnostic <= campaignRequests, "campaign_limit");
		}
		const previous = prior.budgetUsedMicroCny;
		assert(previous + reserve <= capMicroCny, "insufficient_headroom");
		mkdirSync(dir);
		const reservation = {
			...plan(batch, prior.batches.length, previous),
			pricingHash,
			checkedAt: new Date().toISOString(),
		};
		writeFileSync(join(dir, "reservation.json"), `${JSON.stringify(reservation, null, 2)}\n`, {
			flag: "wx",
			flush: true,
		});
		writeFileSync(log, "", { flag: "wx" });
		state = ledger(batch, previous);
	} finally {
		rmdirSync(lock);
	}
	const record = (data: object) => appendFileSync(log, `${JSON.stringify(data)}\n`, { flush: true });
	let busy = false;
	let closed = false;
	let pending = Promise.resolve();
	function requestForRun(id: string): typeof fetch {
		return async (url, init) => {
			await pending;
			assert(!busy && !closed, "batch_in_flight_or_closed");
			const hash = validateRequest(id, url, init);
			init?.signal?.throwIfAborted();
			const slot = state.start(id, hash);
			record({ ...slot.entry, time: new Date().toISOString() });
			busy = true;
			let answer: Response;
			try {
				answer = await request(url, init);
			} catch {
				record(slot.settle({ kind: init?.signal?.aborted ? "timeout" : "unknown", status: null, usage: null }));
				throw new Error("provider_unavailable");
			} finally {
				busy = false;
			}
			if (answer.status !== 200) record(slot.settle({ kind: "failed", status: answer.status, usage: null }));
			else pending = readStream(answer, init?.signal).then((result) => record(slot.settle(result)));
			return answer;
		};
	}
	return {
		requestForRun,
		async finish() {
			assert(!closed && !busy, "batch_in_flight_or_closed");
			closed = true;
			await pending;
			const result = state.summary();
			writeFileSync(join(dir, "closed.json"), `${JSON.stringify(result)}\n`, { flag: "wx", flush: true });
			return result;
		},
	};
}

function totals(receipts: Receipt[]) {
	let input = 0,
		output = 0,
		cachedInput = 0,
		reasoning = 0,
		estimatedMicroCny = 0,
		heldMicroCny = 0,
		knownRequests = 0;
	for (const r of receipts) {
		if (r.kind !== "settled") {
			heldMicroCny += r.microCny;
			continue;
		}
		knownRequests++;
		input += r.usage.input;
		output += r.usage.output;
		cachedInput += r.usage.cachedInput ?? 0;
		reasoning += r.usage.reasoning ?? 0;
		estimatedMicroCny += r.microCny;
	}
	return {
		requests: receipts.length,
		knownRequests,
		input,
		output,
		cachedInput,
		reasoning,
		knownTokens: input + output,
		estimatedMicroCny,
		heldMicroCny,
	};
}

/** Replay every wire entry and opening balance in batch order without a model key. */
export function replayFlashBudget(root: string) {
	const base = join(root, "ledger");
	const plans = readdirSync(base)
		.map((batch) => {
			assert(batch === "agent" || batch === "extraction" || batch === "diagnostic", "unexpected_batch");
			const dir = join(base, batch);
			const raw = JSON.parse(readFileSync(join(dir, "reservation.json"), "utf8"));
			return { dir, batch, raw } as const;
		})
		.sort((a, b) => a.raw.order - b.raw.order);
	let budgetUsedMicroCny = initialMicroCny;
	let stopped = false;
	const batches = plans.map(({ dir, batch, raw }, order) => {
		assert(!stopped, "unfinished_batch");
		const { pricingHash, checkedAt, ...terms } = raw;
		assert.match(pricingHash, /^[0-9a-f]{64}$/);
		assert.equal(new Date(checkedAt).toISOString(), checkedAt);
		assert.deepEqual(terms, plan(batch, order, budgetUsedMicroCny));
		const state = ledger(batch, budgetUsedMicroCny);
		const lines = readFileSync(join(dir, "wire.jsonl"), "utf8").split("\n");
		assert.equal(lines.pop(), "");
		assert.equal(lines.length % 2, 0, "missing_receipt");
		for (let i = 0; i < lines.length; i += 2) {
			const { time, ...start } = JSON.parse(lines[i]);
			assert.equal(new Date(time).toISOString(), time);
			const slot = state.start(start.id, start.bodySha256);
			assert.deepEqual(start, slot.entry);
			const end = JSON.parse(lines[i + 1]);
			const { kind, status, usage } = end;
			if (kind === "settled") {
				assert(status === 200 && validUsage.check(usage));
			} else {
				assert(kind === "failed" || kind === "timeout" || kind === "unknown");
				assert(usage === null && (status === null || Number.isSafeInteger(status)));
				assert(kind === "failed" ? status !== null && status !== 200 : status === null || status === 200);
			}
			assert.deepEqual(end, slot.settle({ kind, status, usage }));
		}
		const summary = state.summary();
		assert.deepEqual(JSON.parse(readFileSync(join(dir, "closed.json"), "utf8")), summary);
		budgetUsedMicroCny = summary.budgetUsedMicroCny;
		stopped = summary.stopped;
		return { ...summary, ...totals(state.receipts), receipts: state.receipts };
	});
	const aggregate = totals(batches.flatMap((b) => b.receipts));
	assert.equal(budgetUsedMicroCny, initialMicroCny + aggregate.estimatedMicroCny + aggregate.heldMicroCny);
	assert(aggregate.requests <= campaignRequests && budgetUsedMicroCny <= capMicroCny);
	return { ...aggregate, initialMicroCny, budgetUsedMicroCny, capMicroCny, billedCny: null, batches };
}
