// One bounded Flash stream. The caller owns authorization, durable reservations and the shared task budget.
import assert from "node:assert/strict";
import { contentText, normalizeContext } from "@earendil-works/pi-ai";
import { compile, int, nullable, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { reportedUsage } from "../../../src/agent/analysis-agent.ts";
import { flashModel, requestDeadline, siliconFlow } from "../../../src/agent/model.ts";
import { glmReserve } from "../../evaluation/budget.ts";
import { configuration, hash } from "../projects.ts";

export type Request = { system: string; prompt: string; schema: Record<string, unknown> };
type Usage = NonNullable<ReturnType<typeof reportedUsage>>;
export type Receipt = {
	text: string | null;
	status: string;
	httpStatus: number | null;
	usage: Usage | null;
	microCny: number;
	ms: number;
	bodyHash: string | null;
	bytes: number;
};
export const reserveMicroCny = Math.ceil(glmReserve / 10);

export async function send(
	input: Request,
	timeoutMs: number,
	reserve: (bodyHash: string, bytes: number) => void,
	transport?: { key: string; request: typeof fetch },
): Promise<Receipt> {
	const config = configuration("live");
	const started = performance.now();
	const r: Receipt = {
		status: "not_sent",
		text: null,
		httpStatus: null,
		usage: null,
		microCny: 0,
		bodyHash: null,
		bytes: 0,
		ms: 0,
	};
	if (!Number.isFinite(timeoutMs) || timeoutMs < 1) return r;
	config.requestTimeoutMs = Math.min(config.requestTimeoutMs, Math.floor(timeoutMs));
	const control = new AbortController();
	const timer = requestDeadline(config, () => control.abort());
	let audit: Promise<Usage | null> | undefined;
	try {
		const runtime = siliconFlow(config, transport?.key, async (url, init) => {
			assert(typeof init?.body === "string" && !r.bodyHash);
			const payload = init.body;
			const bytes = Buffer.byteLength(payload);
			assert(
				bytes <= 32768 &&
					!/image_url|input_audio|video_url|SILICONFLOW_API_KEY|Bearer sk-|ground_truth|expectedOutcome|annotationReason|[A-Za-z]:\\\\/.test(
						payload,
					),
			);
			const body = JSON.parse(payload);
			assert(
				body.model === flashModel &&
					body.temperature === 0 &&
					body.max_tokens === 2048 &&
					body.enable_thinking === false &&
					body.thinking_budget === 1024 &&
					body.stream === true &&
					body.stream_options?.include_usage === true &&
					(body.n ?? 1) === 1 &&
					!body.tools,
			);
			assert.deepEqual(body.response_format, input.schema);
			init.signal?.throwIfAborted();
			const digest = hash(payload);
			reserve(digest, bytes);
			r.bodyHash = digest;
			r.bytes = bytes;
			r.microCny = reserveMicroCny;
			r.status = "unknown";
			const response = await (transport?.request ?? fetch)(url, init);
			r.httpStatus = response.status;
			if (response.status === 200) audit = readUsage(response.clone()).catch(() => null);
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
			r.microCny = price(usage);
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
		// Provider or SDK failures may contain credentials. Keep only the last confirmed boundary.
	} finally {
		timer.close();
		r.ms = Math.round(performance.now() - started);
	}
	if (control.signal.aborted && r.status === "unknown") r.status = "timeout";
	verifyReceipt(r);
	return r;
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

// The SDK hides [DONE]. Check the original stream and account only for the final cumulative usage.
async function readUsage(response: Response) {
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
			assert.equal(chunk.model, flashModel);
			seen = true;
		}
		if (chunk.usage != null) {
			usage = reportedUsage(chunk);
			assert(usage?.cachedInput === chunk.usage.prompt_tokens_details?.cached_tokens);
			assert(usage?.reasoning === chunk.usage.completion_tokens_details?.reasoning_tokens);
		}
	}
	assert(done && seen && usage);
	price(usage);
	return usage;
}

function price(u: Usage) {
	const cached = u.cachedInput ?? 0,
		reasoning = u.reasoning ?? 0;
	assert(u.total > 0 && u.input + u.output === u.total && cached <= u.input && u.input <= 65536);
	assert(reasoning <= u.output && reasoning <= 32768 && u.output - reasoning <= 2048);
	return Math.ceil(((u.input - cached) * 80 + cached * 23 + u.output * 280) / 100);
}

const count = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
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
		bodyHash: nullable(str({ pattern: "^[0-9a-f]{64}$" })),
		bytes: int({ minimum: 0, maximum: 32768 }),
	}),
);

/** Validate a stored receipt including the held amount for an unconfirmed send. */
export function verifyReceipt(r: Receipt): void {
	assert(valid.check(r), "receipt_shape");
	if (r.status === "not_sent") {
		assert(
			r.bytes === 0 &&
				r.bodyHash === null &&
				r.httpStatus === null &&
				r.usage === null &&
				r.text === null &&
				r.microCny === 0,
		);
		return;
	}
	assert(r.bytes > 0 && r.bodyHash);
	if (r.status === "http_error") assert(r.httpStatus !== null && r.httpStatus !== 200);
	else assert(r.httpStatus === null || r.httpStatus === 200);
	if (r.status === "stop") assert(r.text && safeAnswer(r.text));
	else assert.equal(r.text, null);
	if (r.status === "unknown" || r.status === "timeout" || r.status === "http_error") {
		assert(r.usage === null && r.microCny === reserveMicroCny);
		return;
	}
	assert(r.usage && r.httpStatus === 200);
	assert.equal(r.microCny, price(r.usage), "receipt_price");
}
