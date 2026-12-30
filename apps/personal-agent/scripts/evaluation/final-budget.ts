// Sequential Flash journals share the cumulative cap, with an immutable opening balance per campaign.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compile, int, obj, opt } from "@earendil-works/pi-schema";
import { reportedUsage } from "../../src/agent/analysis-agent.ts";
import { requireLines } from "../../src/agent/line-evidence.ts";
import { flashModel } from "../../src/agent/model.ts";
import { glmMicroCny, glmReserve } from "./budget.ts";
import { verifyFlashTariff } from "./flash-budget.ts";

type ReviewBatch = "synthetic" | "public";
type Batch = "agent" | ReviewBatch;
type Campaign = keyof typeof openingBalances;
type Usage = NonNullable<ReturnType<typeof reportedUsage>>;
type Result =
	| { kind: "settled"; status: 200; usage: Usage }
	| { kind: "timeout" | "failed" | "unknown"; status: number | null; usage: null; halt?: true };
type Receipt = Result & {
	id: string;
	attempt: number;
	sequence: number;
	bodySha256: string;
	time: string;
	structured: boolean;
	thinkingBudget: number;
	microCny: number;
};

const endpoint = "https://api.siliconflow.cn/v1/chat/completions";
const tariff = {
	model: flashModel,
	source: "https://www.siliconflow.cn/pricing",
	inputPerMillionCny: 0.8,
	cachedInputPerMillionCny: 0.23,
	outputPerMillionCny: 2.8,
};
const openingBalances = {
	final: 8_610_702,
	review: 8_770_917,
	validation: 8_865_429,
	grounded: 9_094_772,
	lines: 9_480_355,
};
const capMicroCny = 20_000_000;
const limits = { agent: 48, synthetic: 32, public: 8 };
const identifiers = { agent: /^T[1-6]-M[01]$/, synthetic: /^S[1-4]-M[01]$/, public: /^P0[1-8]$/ };
const reserve = Math.ceil(glmReserve / 10);
const token = int({ minimum: 0 });
const validUsage = compile(
	obj({ input: token, output: token, total: token, cachedInput: opt(token), reasoning: opt(token) }),
);

// Flash costs one tenth of the original GLM rates except cache hits (0.23 instead of 0.20).
// The original bounds also apply here. Use hundredths of a micro-yuan and round each request up.
function price(u: Usage) {
	assert(u.total > 0 && u.total === u.input + u.output);
	return Math.ceil((glmMicroCny(u) * 10 + 3 * (u.cachedInput ?? 0)) / 100);
}

function plan(campaign: Campaign, batch: Batch, order: number, previousMicroCny: number) {
	if (campaign === "final") assert((order === 0) === (batch === "agent"), "agent_first");
	else assert((order === 0 && batch === "synthetic") || (order === 1 && batch === "public"), "review_batch_order");
	return {
		...tariff,
		batch,
		order,
		initialMicroCny: openingBalances[campaign],
		previousMicroCny,
		capMicroCny,
		reservePerRequestMicroCny: reserve,
		requests: limits[batch],
		outputCap: 2048,
	};
}

function ledger(campaign: Campaign, batch: Batch, previousMicroCny: number) {
	const counts = new Map<string, number>();
	const closedRuns = new Set<string>();
	const receipts: Receipt[] = [];
	let used = previousMicroCny;
	let stopped = false;
	function start(id: string, bodySha256: string, structured: boolean, time: string) {
		const attempt = (counts.get(id) ?? 0) + 1;
		assert(!stopped && !closedRuns.has(id), "batch_or_run_stopped");
		assert.match(id, identifiers[batch]);
		assert.equal(new Date(time).toISOString(), time);
		assert.match(bodySha256, /^[0-9a-f]{64}$/);
		assert(receipts.length < limits[batch] && attempt <= (batch === "public" ? 1 : 4), "request_limit");
		// From C4 onward a synthetic task may end early after obtaining query results.
		const early = campaign !== "final" && batch === "synthetic" && (attempt === 2 || attempt === 3);
		assert(
			structured === (batch === "public" || attempt === 4) || (early && structured === true),
			"wrong_schema_round",
		);
		assert(used + reserve <= capMicroCny, "insufficient_headroom");
		counts.set(id, attempt);
		const slot = {
			id,
			attempt,
			sequence: receipts.length + 1,
			bodySha256,
			thinkingBudget: 1024,
			structured,
			time,
		};
		const entry = { ...slot, kind: "reserved", reserveMicroCny: reserve, spentBeforeMicroCny: used };
		used += reserve;
		return {
			entry,
			settle(result: Result) {
				const microCny = result.kind === "settled" ? price(result.usage) : reserve;
				if (result.kind !== "settled" || (campaign !== "final" && structured)) closedRuns.add(id);
				if (result.kind !== "settled" && result.halt) stopped = true;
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

function validateRequest(campaign: Campaign, url: Parameters<typeof fetch>[0], init?: RequestInit) {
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
			body.thinking_budget === 1024 &&
			body.max_tokens === 2048 &&
			body.stream === true &&
			body.stream_options?.include_usage === true &&
			(body.n === undefined || body.n === 1),
		"invalid_wire_settings",
	);
	const structured = body.response_format !== undefined;
	if (structured && campaign === "lines") {
		assert.deepEqual(body.response_format, requireLines({}).response_format, "wrong_line_schema");
		assert(body.tools === undefined && body.tool_choice === undefined, "tools_on_line_submission");
	} else if (structured) {
		const format = body.response_format;
		const field = format?.json_schema?.schema?.properties?.changes?.items?.properties?.evidenceSnippet;
		assert(
			format?.type === "json_schema" &&
				format.json_schema?.name === "release_candidate" &&
				format.json_schema.strict === true &&
				field?.type === "string" &&
				field.maxLength === 1200 &&
				!Object.hasOwn(field, "pattern") &&
				body.tools === undefined,
			"wrong_flash_schema",
		);
	}
	return { bodySha256: createHash("sha256").update(init.body).digest("hex"), structured };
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
				if (chunk.model !== tariff.model) return { kind: "unknown", status: 200, usage: null, halt: true };
				seen = true;
			}
			if (chunk.usage != null) usage = reportedUsage(chunk);
		}
		assert(done);
		if (!seen || !usage) return { kind: "unknown", status: 200, usage: null, halt: true };
		try {
			price(usage);
		} catch {
			return { kind: "unknown", status: 200, usage: null, halt: true };
		}
		return { kind: "settled", status: 200, usage };
	} catch {
		return { kind: signal?.aborted ? "timeout" : "unknown", status: response.status, usage: null };
	}
}

/** Keep the original three-batch protocol and opening balance. */
export function openFinalBudget(root: string, batch: Batch, request: typeof fetch = fetch) {
	return openBudget("final", root, batch, request);
}

/** Start the two-batch review in its own directory, carrying forward the full previous balance. */
export function openReviewBudget(root: string, batch: ReviewBatch, request: typeof fetch = fetch) {
	return openBudget("review", root, batch, request);
}

/** Carry all prior charges and reservations into the last independent batch. */
export function openValidationBudget(root: string, batch: ReviewBatch, request: typeof fetch = fetch) {
	return openBudget("validation", root, batch, request);
}

/** Carry the full C5 balance, including unknown usage, into the C6 ledgers. */
export function openGroundedBudget(root: string, batch: ReviewBatch, request: typeof fetch = fetch) {
	return openBudget("grounded", root, batch, request);
}

/** Keep the C6 estimates and unresolved requests reserved during the same-input comparison. */
export function openLinesBudget(root: string, batch: ReviewBatch, request: typeof fetch = fetch) {
	return openBudget("lines", root, batch, request);
}

async function openBudget(campaign: Campaign, root: string, batch: Batch, request: typeof fetch) {
	const response = await request(tariff.source, { redirect: "error", signal: AbortSignal.timeout(30_000) });
	if (!response.ok) throw new Error("tariff_unavailable");
	const { pricingHash, ...verified } = verifyFlashTariff(await response.text());
	assert.deepEqual(verified, tariff);
	const base = join(root, "ledger");
	const dir = join(base, batch);
	const lock = join(root, ".opening");
	mkdirSync(base, { recursive: true });
	mkdirSync(lock);
	const log = join(dir, "wire.jsonl");
	let state: ReturnType<typeof ledger>;
	try {
		const prior = replayBudget(campaign, root);
		assert(!prior.batches.some((b) => b.stopped), "unfinished_batch");
		const previous = prior.budgetUsedMicroCny;
		assert(previous + reserve <= capMicroCny, "insufficient_headroom");
		const reservation = {
			...plan(campaign, batch, prior.batches.length, previous),
			pricingHash,
			checkedAt: new Date().toISOString(),
		};
		mkdirSync(dir);
		writeFileSync(join(dir, "reservation.json"), `${JSON.stringify(reservation, null, 2)}\n`, {
			flag: "wx",
			flush: true,
		});
		writeFileSync(log, "", { flag: "wx" });
		state = ledger(campaign, batch, previous);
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
			const { bodySha256, structured } = validateRequest(campaign, url, init);
			init?.signal?.throwIfAborted();
			const slot = state.start(id, bodySha256, structured, new Date().toISOString());
			record(slot.entry);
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
			if (answer.status !== 200) {
				// Transient upstream errors consume the run. Authentication or billing errors stop the campaign.
				const halt = answer.status !== 408 && answer.status !== 429 && answer.status < 500;
				record(
					slot.settle({
						kind: "failed",
						status: answer.status,
						usage: null,
						...(halt && { halt: true as const }),
					}),
				);
			} else pending = readStream(answer, init?.signal).then((result) => record(slot.settle(result)));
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
export function replayFinalBudget(root: string) {
	return replayBudget("final", root);
}

/** Verify the review receipts against the synthetic-then-public schedule. */
export function replayReviewBudget(root: string) {
	return replayBudget("review", root);
}

/** Reconcile the two C5 ledgers without a model key. */
export function replayValidationBudget(root: string) {
	return replayBudget("validation", root);
}

/** Reconcile the C6 receipts under the existing reserve and no-retry rules. */
export function replayGroundedBudget(root: string) {
	return replayBudget("grounded", root);
}

/** Reconcile the line-reference experiment under the original cumulative cap. */
export function replayLinesBudget(root: string) {
	return replayBudget("lines", root);
}

function replayBudget(campaign: Campaign, root: string) {
	const initialMicroCny = openingBalances[campaign];
	const base = join(root, "ledger");
	const plans = readdirSync(base)
		.map((batch) => {
			assert(batch === "agent" || batch === "synthetic" || batch === "public", "unexpected_batch");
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
		assert.deepEqual(terms, plan(campaign, batch, order, budgetUsedMicroCny));
		const state = ledger(campaign, batch, budgetUsedMicroCny);
		const lines = readFileSync(join(dir, "wire.jsonl"), "utf8").split("\n");
		assert.equal(lines.pop(), "");
		assert.equal(lines.length % 2, 0, "missing_receipt");
		for (let i = 0; i < lines.length; i += 2) {
			const start = JSON.parse(lines[i]);
			const slot = state.start(start.id, start.bodySha256, start.structured, start.time);
			assert.deepEqual(start, slot.entry);
			const end = JSON.parse(lines[i + 1]);
			const { kind, status, usage, halt } = end;
			if (kind === "settled") {
				assert(status === 200 && validUsage.check(usage));
			} else {
				assert(kind === "failed" || kind === "timeout" || kind === "unknown");
				assert(usage === null && (status === null || Number.isSafeInteger(status)));
				assert(kind === "failed" ? status !== null && status !== 200 : status === null || status === 200);
				if (kind === "failed")
					assert.equal(halt, status !== 408 && status !== 429 && status < 500 ? true : undefined);
				else if (halt !== undefined) assert(kind === "unknown" && status === 200 && halt === true);
			}
			assert.deepEqual(end, slot.settle({ kind, status, usage, ...(halt !== undefined && { halt }) }));
		}
		const summary = state.summary();
		assert.deepEqual(JSON.parse(readFileSync(join(dir, "closed.json"), "utf8")), summary);
		budgetUsedMicroCny = summary.budgetUsedMicroCny;
		stopped = summary.stopped;
		return { ...summary, ...totals(state.receipts), receipts: state.receipts };
	});
	const aggregate = totals(batches.flatMap((b) => b.receipts));
	assert.equal(budgetUsedMicroCny, initialMicroCny + aggregate.estimatedMicroCny + aggregate.heldMicroCny);
	const maximum = limits.public + limits.synthetic + (campaign === "final" ? limits.agent : 0);
	assert(aggregate.requests <= maximum && budgetUsedMicroCny <= capMicroCny);
	return { ...aggregate, initialMicroCny, budgetUsedMicroCny, capMicroCny, billedCny: null, batches };
}
