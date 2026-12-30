// Bind a single chat endpoint to the frozen task. Credentials never enter the serializable settings.
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createFauxCore, type FauxResponseStep, type Model } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { compile, int, lit, obj, oneOf, opt, type Static, union } from "@earendil-works/pi-schema";
import type { AnalysisInput } from "../analysis/snapshots.ts";
import { AnalysisError } from "../tools/protocol.ts";

export const promptVersion = "upgrade-4";
const limits = {
	promptVersion: oneOf(["upgrade-1", "upgrade-2", "upgrade-3", promptVersion]),
	maxModelAttempts: int({ minimum: 1, maximum: 4 }),
	maxToolCalls: int({ minimum: 1, maximum: 12 }),
	maxOutputTokens: int({ minimum: 1, maximum: 2048 }),
	requestTimeoutMs: int({ minimum: 1, maximum: 120000 }),
	toolTimeoutMs: int({ minimum: 1, maximum: 120000 }),
	taskTimeoutMs: int({ minimum: 1, maximum: 1800000 }),
	start: oneOf(["discover", "prepared"]),
};
export const flashModel = "zai-org/GLM-5.3-Flash";
const qwenModels = ["Qwen/Qwen3-8B", "Qwen/Qwen3.5-4B"] as const;
const glmModel = "zai-org/GLM-5.3";
export const modelSettings = union([
	obj({ provider: lit("faux"), modelId: lit("faux-1"), ...limits }),
	obj({ provider: lit("siliconflow"), modelId: oneOf(qwenModels), ...limits }),
	obj({ provider: lit("siliconflow"), modelId: lit(glmModel), glmPolicy: opt(lit("optimized")), ...limits }),
	obj({
		provider: lit("siliconflow"),
		modelId: lit(flashModel),
		glmPolicy: opt(lit("optimized")),
		flashSchema: opt(oneOf(["host", "early", "facts", "grounded"])),
		...limits,
	}),
	obj({
		provider: lit("siliconflow"),
		modelId: lit(flashModel),
		glmPolicy: lit("optimized"),
		flashSchema: oneOf(["lines", "upstream", "semantic"]),
		...limits,
		promptVersion: lit("upgrade-4"),
	}),
	// Whole-release batches require both facts before the first model turn.
	obj({
		...limits,
		provider: lit("siliconflow"),
		modelId: lit(flashModel),
		glmPolicy: lit("optimized"),
		flashSchema: oneOf(["semantic", "semantic-9", "semantic-10", "semantic-11", "semantic-12", "semantic-13"]),
		start: lit("prepared"),
		promptVersion: lit("upgrade-5"),
	}),
]);
const validator = compile(modelSettings);
export type ModelSettings = Static<typeof modelSettings>;
export type ModelRuntime = {
	model: Model<string>;
	stream: (
		model: Parameters<StreamFn>[0],
		transcript: Parameters<StreamFn>[1],
		options?: NonNullable<Parameters<StreamFn>[2]> & { onSend?: () => void },
	) => ReturnType<StreamFn>;
};
export type ResolveModel = (settings: ModelSettings, input: AnalysisInput) => ModelRuntime;

export function settings(provider: string, start = "prepared", env: NodeJS.ProcessEnv = process.env): ModelSettings {
	const modelId = provider === "faux" ? "faux-1" : (env.PA_MODEL_ID ?? qwenModels[0]);
	const glm = modelId === glmModel || modelId === flashModel;
	const optimized = glm && env.PA_GLM_POLICY !== "baseline";
	const prompt = env.PA_PROMPT_VERSION ?? promptVersion;
	const value = {
		provider,
		start,
		promptVersion: prompt,
		modelId,
		...(optimized && { glmPolicy: env.PA_GLM_POLICY ?? "optimized" }),
		...(optimized &&
			modelId === flashModel &&
			env.PA_FLASH_SCHEMA !== "original" && {
				flashSchema:
					env.PA_FLASH_SCHEMA ??
					(prompt === "upgrade-5" ? "semantic-9" : prompt === "upgrade-4" ? "semantic" : "grounded"),
			}),
		maxModelAttempts: Number(env.PA_MAX_ATTEMPTS ?? 4),
		maxToolCalls: Number(env.PA_MAX_TOOLS ?? 8),
		maxOutputTokens: Number(env.PA_MAX_OUTPUT ?? 2048),
		requestTimeoutMs: Number(env.PA_TIMEOUT_MS ?? (optimized ? 90000 : 45000)),
		toolTimeoutMs: Number(env.PA_TOOL_TIMEOUT_MS ?? 30000),
		taskTimeoutMs: Number(env.PA_TASK_TIMEOUT_MS ?? 300000),
	};
	if (!validator.check(value)) throw new AnalysisError("invalid_input", "invalid_model_settings");
	return value;
}

// Previously frozen GLM tasks have no policy field and retain their original behavior.
export function glmPolicyFor(config?: ModelSettings) {
	if (config?.modelId === glmModel || config?.modelId === flashModel) return config.glmPolicy ?? "baseline";
}

// Input validation fixes the hard wall clock limit. A stalled GLM stream cannot use the extra time.
export function requestDeadline(config: ModelSettings, expire: () => void) {
	const hard = setTimeout(end, config.requestTimeoutMs);
	const idle =
		glmPolicyFor(config) === "optimized" && config.requestTimeoutMs > 45000 ? setTimeout(end, 45000) : undefined;
	let closed = false;
	function end() {
		if (closed) return;
		close();
		expire();
	}
	function close() {
		closed = true;
		clearTimeout(hard);
		clearTimeout(idle);
	}
	let output = 0;
	return {
		close,
		progress(tokens: number) {
			if (!closed && idle && tokens > output) {
				output = tokens;
				idle.refresh();
			}
		},
	};
}

export function scriptedModel(steps: FauxResponseStep[]): ModelRuntime {
	const faux = createFauxCore({});
	faux.setResponses(steps);
	return {
		model: faux.getModel(),
		stream(model, transcript, options) {
			options?.signal?.throwIfAborted();
			options?.onSend?.();
			return faux.streamSimple(model, transcript, options);
		},
	};
}

const baseUrl = "https://api.siliconflow.cn/v1";
// This SDK reads these defaults even with an explicit API key. Never load unrelated auth or enable request logs.
const ambientOptions = [
	"OPENAI_ADMIN_KEY",
	"OPENAI_WEBHOOK_SECRET",
	"OPENAI_CUSTOM_HEADERS",
	"OPENAI_LOG",
	"OPENAI_ORG_ID",
	"OPENAI_PROJECT_ID",
];

export function siliconFlow(
	config: ModelSettings,
	key = process.env.SILICONFLOW_API_KEY,
	request: typeof fetch = fetch,
): ModelRuntime {
	if (config.provider !== "siliconflow" || !validator.check(config))
		throw new AnalysisError("invalid_input", "invalid_model_settings");
	if (!key?.trim()) throw new AnalysisError("unavailable", "missing_siliconflow_key");
	if (ambientOptions.some((name) => Object.hasOwn(process.env, name)))
		throw new AnalysisError("scope_denied", "isolated_provider_environment_required");
	const model: Model<"openai-completions"> = {
		id: config.modelId,
		name: config.modelId,
		api: "openai-completions",
		provider: config.provider,
		baseUrl,
		reasoning: true,
		input: ["text"],
		contextWindow: 32768,
		maxTokens: config.maxOutputTokens,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		compat: {
			maxTokensField: "max_tokens",
			supportsStore: false,
			supportsDeveloperRole: false,
			supportsReasoningEffort: false,
			supportsStrictMode: false,
			thinkingFormat: "qwen",
		},
	};
	return {
		model,
		stream(_model, transcript, options) {
			let sent = false;
			return streamSimple(model, transcript, {
				signal: options?.signal,
				onPayload:
					glmPolicyFor(config) !== "optimized"
						? options?.onPayload
						: async (payload, current) => {
								const body = (await options?.onPayload?.(payload, current)) ?? payload;
								// Pi's payload callback is an unknown-valued boundary, including the JSON schema projection.
								if (!body || typeof body !== "object") throw new Error("invalid_chat_payload");
								return { ...body, thinking_budget: 1024 };
							},
				onProviderStreamEvent: options?.onProviderStreamEvent,
				onResponse: options?.onResponse,
				apiKey: key,
				maxTokens: config.maxOutputTokens,
				timeoutMs: config.requestTimeoutMs,
				maxRetries: 0,
				temperature: 0,
				cacheRetention: "none",
				fetch(url, init) {
					// Even a future SDK retry must not spend a second request on the same reservation.
					if (sent || String(url) !== `${baseUrl}/chat/completions` || init?.method !== "POST")
						throw new Error("unapproved_model_request");
					sent = true;
					options?.signal?.throwIfAborted();
					options?.onSend?.();
					// Only the selected provider's auth may cross the wire, including on machines with OpenAI configured.
					return request(url, {
						...init,
						redirect: "error",
						headers: {
							"Content-Type": "application/json",
							Accept: "text/event-stream",
							Authorization: `Bearer ${key}`,
						},
					});
				},
			});
		},
	};
}
