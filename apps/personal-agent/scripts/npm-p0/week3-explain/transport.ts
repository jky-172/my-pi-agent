// One model per request. Compare the original bytes after removing only Pi's leading model field.
import assert from "node:assert/strict";
import { contentText, normalizeContext } from "@earendil-works/pi-ai";
import { compile, int, nullable, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { reportedUsage } from "../../../src/agent/analysis-agent.ts";
import { flashModel, requestDeadline, settings, siliconFlow } from "../../../src/agent/model.ts";
import { glm, glmMicroCny, glmReserve } from "../../evaluation/budget.ts";
import { hash } from "../projects.ts";
import { type Receipt as LiveReceipt, type Request, reserveMicroCny } from "../week3-live/transport.ts";

export type { Request };
export type Variant = "flash" | "glm";
export type Receipt = LiveReceipt & { strippedHash: string | null };
type Usage = NonNullable<Receipt["usage"]>;

const variants = {
	flash: { model: flashModel, hold: reserveMicroCny },
	glm: { model: glm, hold: glmReserve },
};

export function config(variant: Variant) {
	return settings("siliconflow", "prepared", {
		PA_MODEL_ID: variants[variant].model,
		PA_GLM_POLICY: "optimized",
		PA_PROMPT_VERSION: "upgrade-4",
		PA_FLASH_SCHEMA: "original",
		PA_MAX_ATTEMPTS: "1",
	});
}

export function reserve(variant: Variant) {
	return variants[variant].hold;
}

export async function send(
	variant: Variant,
	input: Request,
	timeoutMs: number,
	onReserve: (bodyHash: string, bytes: number) => void,
	transport?: { key: string; request: typeof fetch },
): Promise<Receipt> {
	const policy = config(variant);
	const started = performance.now();
	const r: Receipt = {
		status: "not_sent",
		text: null,
		httpStatus: null,
		usage: null,
		microCny: 0,
		bodyHash: null,
		strippedHash: null,
		bytes: 0,
		ms: 0,
	};
	if (!Number.isFinite(timeoutMs) || timeoutMs < 1) return r;
	policy.requestTimeoutMs = Math.min(policy.requestTimeoutMs, Math.floor(timeoutMs));
	const control = new AbortController();
	const timer = requestDeadline(policy, () => control.abort());
	let audit: Promise<Usage | null> | undefined;
	try {
		const runtime = siliconFlow(policy, transport?.key, async (url, init) => {
			assert(typeof init?.body === "string" && !r.bodyHash);
			const { bodyHash, strippedHash, bytes } = inspect(init.body, policy.modelId, input);
			init.signal?.throwIfAborted();
			onReserve(bodyHash, bytes);
			r.bodyHash = bodyHash;
			r.strippedHash = strippedHash;
			r.bytes = bytes;
			r.microCny = reserve(variant);
			r.status = "unknown";
			const response = await (transport?.request ?? fetch)(url, init);
			r.httpStatus = response.status;
			if (response.status === 200) audit = readUsage(response.clone(), variant).catch(() => null);
			else r.status = "http_error";
			return response;
		});
		const transcript = normalizeContext({
			messages: [
				{ role: "system", content: input.system, timestamp: 1 },
				{ role: "user", content: input.prompt, timestamp: 2 },
			],
		});
		const stream = await runtime.stream(runtime.model, transcript, {
			signal: control.signal,
			onPayload(raw) {
				assert(raw && typeof raw === "object");
				return { ...raw, response_format: input.schema };
			},
			onProviderStreamEvent(raw) {
				const usage = reportedUsage(raw);
				if (usage) timer.progress(usage.output);
			},
		});
		const message = await stream.result();
		const usage = await audit;
		if (usage && !control.signal.aborted) {
			r.microCny = price(variant, usage);
			r.usage = usage;
			r.status = message.stopReason === "length" ? "length" : "model_error";
			if (message.stopReason === "stop" && !message.content.some((c) => c.type === "toolCall")) {
				r.status = "invalid_json";
				const text = contentText(message.content.filter((c) => c.type === "text"));
				if (safeAnswer(text)) {
					r.status = "stop";
					r.text = text;
				}
			}
		}
	} catch {
		// SDK errors can contain request metadata. Record only the confirmed boundary.
	} finally {
		timer.close();
		r.ms = Math.round(performance.now() - started);
	}
	if (control.signal.aborted && r.status === "unknown") r.status = "timeout";
	verifyReceipt(variant, r);
	return r;
}

function inspect(payload: string, model: string, input: Request) {
	const bytes = Buffer.byteLength(payload);
	assert(
		bytes <= 32768 &&
			!/image_url|input_audio|video_url|SILICONFLOW_API_KEY|Bearer sk-|ground_truth|expectedOutcome|annotationReason|[A-Za-z]:\\\\/.test(
				payload,
			),
	);
	const body = JSON.parse(payload);
	assert(
		body.model === model &&
			body.temperature === 0 &&
			body.max_tokens === 2048 &&
			body.enable_thinking === false &&
			body.thinking_budget === 1024 &&
			body.stream === true &&
			body.stream_options?.include_usage === true &&
			(body.n ?? 1) === 1 &&
			!body.tools &&
			body.promptVersion === undefined,
	);
	assert.deepEqual(body.response_format, input.schema);
	// Pin the SDK's wire layout instead of reserializing content or replacing model names in the prompt.
	const prefix = `{"model":"${model}",`;
	assert(payload.startsWith(prefix), "unexpected_model_field");
	return { bytes, bodyHash: hash(payload), strippedHash: hash(`{${payload.slice(prefix.length)}`) };
}

function safeAnswer(text: string) {
	if (/Bearer sk-|SILICONFLOW_API_KEY|<think>|"reasoning_content"\s*:/.test(text)) return false;
	try {
		const value: unknown = JSON.parse(text);
		return !!value && typeof value === "object" && !Array.isArray(value);
	} catch {
		return false;
	}
}

// Pi hides [DONE]. Inspect a second view of the same SSE stream, never the reasoning trace.
async function readUsage(response: Response, variant: Variant): Promise<Usage> {
	let done = false,
		seen = false;
	let usage: Usage | undefined;
	for (const line of (await response.text()).split(/\r?\n/)) {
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
			assert.equal(chunk.model, variants[variant].model);
			seen = true;
		}
		// Intermediate usage is only a progress signal. A later data frame invalidates an
		// earlier subtotal unless the provider includes a final cumulative usage.
		usage = reportedUsage(chunk);
		if (usage) {
			assert(usage.cachedInput === chunk.usage.prompt_tokens_details?.cached_tokens);
			assert(usage.reasoning === chunk.usage.completion_tokens_details?.reasoning_tokens);
		}
	}
	assert(done && seen && usage);
	price(variant, usage);
	return usage;
}

function price(variant: Variant, u: Usage) {
	assert(u.total > 0 && u.input + u.output === u.total);
	if (variant === "glm") return glmMicroCny(u);
	const cached = u.cachedInput ?? 0,
		reasoning = u.reasoning ?? 0;
	assert(cached <= u.input && u.input <= 65536);
	assert(reasoning <= u.output && reasoning <= 32768 && u.output - reasoning <= 2048);
	return Math.ceil(((u.input - cached) * 80 + cached * 23 + u.output * 280) / 100);
}

const count = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const digest = nullable(str({ pattern: "^[0-9a-f]{64}$" }));
const valid = compile(
	obj({
		text: nullable(str()),
		status: oneOf(["not_sent", "unknown", "timeout", "http_error", "model_error", "length", "invalid_json", "stop"]),
		httpStatus: nullable(int({ minimum: 100, maximum: 599 })),
		usage: nullable(
			obj({ input: count, output: count, total: count, cachedInput: opt(count), reasoning: opt(count) }),
		),
		microCny: count,
		ms: count,
		bodyHash: digest,
		strippedHash: digest,
		bytes: int({ minimum: 0, maximum: 32768 }),
	}),
);

export function verifyReceipt(variant: Variant, r: Receipt): void {
	assert(valid.check(r), "receipt_shape");
	if (r.status === "not_sent") {
		assert(
			r.bytes === 0 &&
				r.bodyHash === null &&
				r.strippedHash === null &&
				r.httpStatus === null &&
				r.usage === null &&
				r.text === null &&
				r.microCny === 0,
		);
		return;
	}
	assert(r.bytes > 0 && r.bodyHash && r.strippedHash && r.bodyHash !== r.strippedHash);
	if (r.status === "http_error") assert(r.httpStatus !== null && r.httpStatus !== 200);
	else assert(r.httpStatus === null || r.httpStatus === 200);
	if (r.status === "stop") assert(r.text && safeAnswer(r.text));
	else assert.equal(r.text, null);
	if (r.status === "unknown" || r.status === "timeout" || r.status === "http_error") {
		assert(r.usage === null && r.microCny === reserve(variant));
		return;
	}
	assert(r.usage && r.httpStatus === 200);
	assert.equal(r.microCny, price(variant, r.usage), "receipt_price");
}
