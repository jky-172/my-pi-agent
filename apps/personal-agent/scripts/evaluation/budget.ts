// Verify the tariff and durably reserve each request before crossing the provider boundary.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { reportedUsage } from "../../src/agent/analysis-agent.ts";

const model = "Qwen/Qwen3-8B";
export const glm = "zai-org/GLM-5.3";
const capMicroCny = 10_000_000;
// Only frozen text requests up to 32 KiB. Allow twice the byte count for input tokens and
// templates, the published 32K reasoning budget and a separate 2048-token visible reply.
export const glmReserve = 65_536 * 8 + (32_768 + 2048) * 28;
const endpoint = "https://api.siliconflow.cn/v1/chat/completions";
const pricing = "https://www.siliconflow.cn/pricing";
export const ceilings = { agent: 72, extraction: 10, bfcl: 20, diagnostic: 9 } as const; // Four sealed texts are not sent.
export const campaignLimit = 82;
export type Batch = keyof typeof ceilings;

export function verifyTariff(page: string) {
	const decoded = page.replaceAll('\\"', '"');
	const rows = [
		...decoded.matchAll(
			/\{"playgroundName":"Qwen\/Qwen3-8B","componentCode":"(input|output)-tokens",[^{}]*?"realTimePriceCnyUnit":"([\d.]+)","unitZhCnName":"K tokens"\}/g,
		),
	];
	for (const side of ["input", "output"]) {
		const matches = rows.filter((m) => m[1] === side);
		if (!matches.length || matches.some((m) => Number(m[2]) !== 0)) throw new Error("unconfirmed_free_tariff");
	}
	return {
		source: pricing,
		pricingHash: createHash("sha256").update(page).digest("hex"),
		inputPerMillionCny: 0,
		outputPerMillionCny: 0,
		model,
	};
}

export function verifyGlmTariff(page: string) {
	const decoded = page.replaceAll('\\"', '"');
	const rows = [
		...decoded.matchAll(
			/\{"playgroundName":"zai-org\/GLM-5\.3","componentCode":"(cached-input|input|output)-tokens",[^{}]*?"realTimePriceCnyUnit":"([\d.]+)","unitZhCnName":"K tokens"\}/g,
		),
	];
	for (const [side, rate] of [
		["input", 8],
		["cached-input", 2],
		["output", 28],
	] as const) {
		const matches = rows.filter((r) => r[1] === side);
		assert(matches.length && matches.every((m) => Number(m[2]) * 1000 === rate), "unconfirmed_glm_tariff");
	}
	return {
		model: glm,
		source: pricing,
		pricingHash: createHash("sha256").update(page).digest("hex"),
		inputPerMillionCny: 8,
		cachedInputPerMillionCny: 2,
		outputPerMillionCny: 28,
	};
}

export function glmMicroCny(usage: { input: number; output: number; cachedInput?: number; reasoning?: number }) {
	const cached = usage.cachedInput ?? 0;
	const reasoning = usage.reasoning ?? 0;
	assert(cached >= 0 && cached <= usage.input && usage.input <= 65_536);
	assert(reasoning >= 0 && reasoning <= 32_768 && reasoning <= usage.output && usage.output - reasoning <= 2048);
	return (usage.input - cached) * 8 + cached * 2 + usage.output * 28;
}

// These three immutable receipts timed out while generating reasoning. Their prompts had already
// been processed. Retain over twice each reported input at the uncached price and ALL output headroom.
function unusedAgentInput(root: string) {
	const pinned = (file: string, digest: string) => {
		const raw = readFileSync(join(root, file), "utf8");
		assert.equal(createHash("sha256").update(raw).digest("hex"), digest);
		return raw;
	};
	pinned("agent/closed.json", "c6c339f8103273b6831fcdd2ea2144a810d459d8e9bf7679e5bc630f3ff6e46f");
	const wire = pinned("agent/wire.jsonl", "0d185d29bde1d6cc54fb781a099ab403d5611901097686e2c66141dcb7cdb569")
		.trimEnd()
		.split("\n");
	const rows = pinned(
		"../agent-live/attempts.jsonl",
		"0a229b6b7e37dc9d45efbf6763af2f326ea2363151ab65c0a4b3e3b67c4fd006",
	)
		.trimEnd()
		.split("\n");
	const inputs: number[] = [];
	for (const [i, line] of rows.entries()) {
		const end = JSON.parse(wire[i * 2 + 1]);
		if (end.kind !== "timeout") continue;
		const row = JSON.parse(line);
		assert.deepEqual(
			[row.runId, row.number, row.status, row.httpStatus, end.microCny],
			[end.id, end.attempt, "timeout", 200, glmReserve],
		);
		assert(row.usage.reasoning > 0 && row.usage.input * 2 <= 4096);
		inputs.push(row.usage.input);
	}
	assert.deepEqual(inputs, [1623, 1542, 1624]);
	return inputs.length * (65_536 - 4096) * 8;
}

export async function openBudget(
	batch: Batch,
	root: string,
	request: typeof fetch = fetch,
	selected: typeof model | typeof glm = model,
	initial?: {
		ids: readonly string[];
		microCny: number;
		settled?: { bfclIds: readonly string[]; priorRequests: number; userReportedMicroCny: number };
	},
) {
	const response = await request(pricing, { redirect: "error", signal: AbortSignal.timeout(30_000) });
	if (!response.ok) throw new Error("tariff_unavailable");
	const page = await response.text();
	const paid = selected === glm;
	const tariff = paid ? verifyGlmTariff(page) : verifyTariff(page);
	if (initial)
		assert(
			paid &&
				initial.ids.length <= ceilings.extraction &&
				Number.isSafeInteger(initial.microCny) &&
				initial.microCny > 0,
		);
	const settled = initial?.settled;
	if (settled) {
		assert(batch !== "agent" && initial?.microCny === 1_500_000 && settled.userReportedMicroCny === 1_430_000);
		assert(initial.ids.length === 6 && settled.bfclIds.length === 13 && settled.priorRequests === 53);
	}
	const skip = batch === "bfcl" ? settled?.bfclIds : batch === "extraction" ? initial?.ids : undefined;
	const limit = paid && batch === "agent" ? 48 : ceilings[batch] - (skip?.length ?? 0);
	const dir = join(root, batch);
	mkdirSync(root, { recursive: true });
	// Publish our slot first. Concurrent openings cannot both observe a closed predecessor.
	mkdirSync(dir);
	let previous = settled?.priorRequests ?? initial?.ids.length ?? 0;
	let previousMicroCny = initial?.microCny ?? 0;
	let releasedAgentInputMicroCny = 0;
	for (const sibling of readdirSync(root)) {
		if (sibling === batch) continue;
		assert(Object.hasOwn(ceilings, sibling), "unexpected_ledger");
		const summary = JSON.parse(readFileSync(join(root, sibling, "closed.json"), "utf8"));
		assert(
			summary.stopped === false && Number.isSafeInteger(summary.count) && summary.count >= 0,
			"unfinished_batch",
		);
		previous += summary.count;
		assert.equal(summary.model, selected, "mixed_campaign");
		assert.equal(summary.initialMicroCny, initial?.microCny, "missing_prior_cost");
		assert(Number.isSafeInteger(summary.microCny) && summary.microCny >= 0 && summary.microCny <= capMicroCny);
		previousMicroCny += summary.microCny;
		if (sibling === "agent" && initial?.ids.length === 6) {
			assert(!settled);
			releasedAgentInputMicroCny = unusedAgentInput(root);
		}
	}
	previousMicroCny -= releasedAgentInputMicroCny;
	assert(previousMicroCny >= 0);
	assert(previous + limit <= (paid ? 87 : campaignLimit), "campaign_limit");
	const reserve = paid ? glmReserve : 0;
	assert(previousMicroCny + reserve <= capMicroCny, "insufficient_headroom");
	writeFileSync(
		join(dir, "reservation.json"),
		`${JSON.stringify(
			{
				...tariff,
				checkedAt: new Date().toISOString(),
				batch,
				capCny: 10,
				requests: limit,
				outputCap: 2048,
				...(settled && {
					userReportedMicroCny: settled.userReportedMicroCny,
					priorRequests: settled.priorRequests,
				}),
				...(releasedAgentInputMicroCny > 0 && { releasedAgentInputMicroCny }),
				...(paid ? { previousMicroCny, reservePerRequestMicroCny: reserve } : { maximumCny: 0 }),
			},
			null,
			2,
		)}\n`,
		{ flag: "wx", flush: true },
	);
	const log = join(dir, "wire.jsonl");
	const record = (entry: object) => appendFileSync(log, `${JSON.stringify(entry)}\n`, { flush: true });
	let stopped = false;
	let closed = false;
	let sending = false;
	let count = 0;
	let microCny = 0;
	const counts = new Map<string, number>();
	let pending: Promise<void> = Promise.resolve();
	function requestForRun(id: string): typeof fetch {
		return async (url, init) => {
			await pending;
			if (stopped || closed || sending) throw new Error("batch_stopped");
			assert(!skip?.includes(id), "already_sent");
			const n = (counts.get(id) ?? 0) + 1;
			assert(/^[A-Za-z0-9_-]{1,80}$/.test(id));
			assert(count < limit && n <= (batch === "agent" ? 4 : 1), "request_limit");
			if (previousMicroCny + microCny + reserve > capMicroCny) {
				stopped = true;
				throw new Error("insufficient_headroom");
			}
			assert(
				String(url) === endpoint &&
					init?.method === "POST" &&
					init.redirect === "error" &&
					typeof init.body === "string",
				"provider_scope",
			);
			const body = JSON.parse(init.body);
			if (paid) {
				assert(Buffer.byteLength(init.body) <= 32768, "body_limit");
				assert(!/image_url|input_audio|video_url/.test(init.body), "text_only");
			}
			assert(
				body.model === selected &&
					body.temperature === 0 &&
					body.enable_thinking === false &&
					body.max_tokens === 2048 &&
					body.stream === true &&
					body.stream_options?.include_usage === true &&
					(body.n ?? 1) === 1,
				"invalid_wire_settings",
			);
			assert(
				!/expectedOutcome|annotationReason|ground_truth|SILICONFLOW_API_KEY|Bearer sk-/.test(init.body),
				"unexpected_input",
			);
			counts.set(id, n);
			const slot = { id, attempt: n, sequence: ++count };
			record({
				...slot,
				kind: "reserved",
				...(paid && { reserveMicroCny: reserve, spentBeforeMicroCny: previousMicroCny + microCny }),
				time: new Date().toISOString(),
				bodySha256: createHash("sha256").update(init.body).digest("hex"),
			});
			microCny += reserve;
			let answer: Response;
			sending = true;
			try {
				answer = await request(url, init);
			} catch {
				stopped = true;
				record({ ...slot, kind: "unknown", usage: null });
				throw new Error("provider_unavailable");
			} finally {
				sending = false;
			}
			if (!answer.ok) {
				stopped = true;
				record({ ...slot, kind: "failed", status: answer.status, usage: null });
				return answer;
			}
			// A second reader records provider totals independently of the application. Never log response text or headers.
			pending = answer
				.clone()
				.text()
				.then((text) => {
					let usage: ReturnType<typeof reportedUsage>;
					let mismatch = false;
					let done = false;
					let modelSeen = false;
					for (const line of text.split(/\r?\n/)) {
						if (!line.startsWith("data:")) continue;
						const chunk = line.slice(5).trim();
						if (!chunk) continue;
						assert(!done, "data_after_done");
						if (chunk === "[DONE]") {
							done = true;
							continue;
						}
						const parsed = JSON.parse(chunk);
						if (parsed.model && parsed.model !== selected) mismatch = true;
						if (parsed.model === selected) modelSeen = true;
						usage = reportedUsage(parsed) ?? usage;
					}
					if (
						!done ||
						mismatch ||
						(paid && !modelSeen) ||
						!usage ||
						usage.output - (paid ? (usage.reasoning ?? 0) : 0) > 2048 ||
						usage.input + usage.output !== usage.total
					)
						stopped = true;
					const price = paid && !stopped && usage ? glmMicroCny(usage) : reserve;
					record({
						...slot,
						kind: stopped ? "unconfirmed" : "settled",
						status: answer.status,
						usage: usage ?? null,
						mismatch,
						...(paid && { microCny: price, modelSeen }),
					});
					microCny += price - reserve;
				})
				.catch(() => {
					if (paid && init.signal?.aborted && !stopped) {
						// A timed-out application still consumes a whole reservation. Never retry its request.
						record({ ...slot, kind: "timeout", usage: null, microCny: reserve });
						return;
					}
					stopped = true;
					record({ ...slot, kind: "unknown", usage: null });
				});
			return answer;
		};
	}
	return {
		requestForRun,
		async finish() {
			assert(!closed && !sending, "batch_in_flight_or_closed");
			closed = true;
			await pending;
			writeFileSync(
				join(dir, "closed.json"),
				JSON.stringify({ stopped, count, model: selected, microCny, initialMicroCny: initial?.microCny }),
				{
					flag: "wx",
					flush: true,
				},
			);
			return { stopped, count };
		},
	};
}
