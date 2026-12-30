// One short-lived Pi Agent per context. Only evidence and an attempt log survive a restart.
import { createHash, randomUUID } from "node:crypto";
import { Agent, type AgentEvent } from "@earendil-works/pi-agent-core";
import { contentText, lazyStream } from "@earendil-works/pi-ai";
import { compile, int, obj, opt } from "@earendil-works/pi-schema";
import { requireAccess } from "../analysis/execution.ts";
import { overridesScope, registeredAgentTools, type ToolFacts, verifyScope } from "../tools/agent-tools.ts";
import type { ReleaseSource } from "../tools/fetch-release-range.ts";
import {
	AnalysisError,
	checkAccess,
	checkTaskAccess,
	type ToolContext,
	type ToolName,
	toolNames,
} from "../tools/protocol.ts";
import type { ToolTrace } from "../tools/trace.ts";
import type { Attempt } from "./budget.ts";
import { candidatePayload, usesLines, verifierFor } from "./candidate-payload.ts";
import { analysisPrompt, buildContext, readNotes } from "./context.ts";
import { parseLines } from "./line-evidence.ts";
import { flashModel, type ModelRuntime, type ModelSettings, requestDeadline } from "./model.ts";
import { type ReviewBatch, reviewBatches } from "./release-review.ts";
import type { CandidateCoverage } from "./verification.ts";

type Call = {
	attempt: number;
	tool: ToolName | "unregistered";
	id: string;
	argumentId: string;
	factRef?: string;
	startedAt: string;
	permission: "allowed" | "denied" | "unchecked";
	repeatOf?: string;
	status: string;
	source: "requested" | "executed" | "reused" | "rejected";
	reason?: string;
	durationMs?: number;
	requests?: number;
	evidenceCount?: number;
	returned?: boolean;
};
export type AgentJournal = {
	revision: number;
	facts: ToolFacts;
	preparation: {
		tool: "read_dependency" | "fetch_release_range";
		status: string;
		trace?: ToolTrace;
		executionId: string;
		startedAt: string;
	}[];
	runs: number;
	attempts: Attempt[];
	calls: Call[];
	denied: Call[];
	issues: string[];
	coverage?: CandidateCoverage;
	startedAt: string;
	endedAt?: string;
	stop?: string;
};
export type AgentCheckpoint =
	| "preparing"
	| "response_received"
	| "agent_start"
	| "reserved"
	| "settled"
	| "tool_execution_start"
	| "tool_execution_end"
	| "validation_failed"
	| "agent_end";
export type Execution = {
	executionId?: string;
	context: ToolContext;
	source: ReleaseSource;
	config: ModelSettings;
	runtime: ModelRuntime;
	journal: AgentJournal;
	persist: (point: AgentCheckpoint) => Promise<void>;
};

export function newJournal(ctx: ToolContext): AgentJournal {
	const { ownerId, projectId, projectSnapshotRef, packageName, targetVersion, source } = ctx.input;
	return {
		revision: 0,
		denied: [],
		facts: {
			scope: { ownerId, projectId, projectSnapshotRef, packageName, targetVersion, ...(source && { source }) },
			queries: [],
		},
		runs: 0,
		preparation: [],
		attempts: [],
		calls: [],
		issues: [],
		startedAt: new Date().toISOString(),
	};
}

const count = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const chunkUsage = compile(
	obj(
		{
			usage: obj(
				{
					prompt_tokens: count,
					completion_tokens: count,
					total_tokens: count,
					prompt_tokens_details: opt(obj({ cached_tokens: opt(count) }, { open: true })),
					completion_tokens_details: opt(obj({ reasoning_tokens: opt(count) }, { open: true })),
				},
				{ open: true },
			),
		},
		{ open: true },
	),
);

export function reportedUsage(raw: unknown) {
	if (!chunkUsage.check(raw)) return;
	const { prompt_tokens: input, completion_tokens: output, total_tokens: total } = raw.usage;
	const cachedInput = raw.usage.prompt_tokens_details?.cached_tokens;
	const reasoning = raw.usage.completion_tokens_details?.reasoning_tokens;
	if (total === input + output && total > 0)
		return {
			input,
			output,
			total,
			...(cachedInput !== undefined && cachedInput <= input && { cachedInput }),
			...(reasoning !== undefined && reasoning <= output && { reasoning }),
		};
}

export async function runAnalysisAgent(execution: Execution): Promise<string | undefined> {
	const { context, config, journal } = execution;
	const executionId = execution.executionId ?? randomUUID();
	if (config.promptVersion !== "upgrade-5") return runTurns(execution, executionId, config.maxModelAttempts);
	const { facts } = journal;
	verifyScope(context.input, facts);
	if (!facts.dependency || !facts.range) throw new AnalysisError("evidence_missing", "missing_release_evidence");
	requireAccess(context, !!facts.queries.length);
	const batches = reviewBatches(readNotes(context.directory, facts.range), config.maxModelAttempts);
	if (!batches.length) throw new AnalysisError("unavailable", "context_limit");
	// Never reset reservations on restart. No partial model text is trusted or persisted in the journal.
	if (config.maxModelAttempts - journal.attempts.length < batches.length)
		throw new AnalysisError("unavailable", "model_budget_exhausted");
	const replies: string[] = [];
	for (const [i, batch] of batches.entries()) {
		const remaining = config.maxModelAttempts - journal.attempts.length;
		const ceiling = journal.attempts.length + Math.floor(remaining / (batches.length - i));
		const reply = await runTurns(execution, executionId, ceiling, batch);
		if (!reply) return;
		replies.push(reply);
		// Leave the original rejection to analyzePhase. Do not pay for another batch after a bad response.
		if (parseLines(reply, batch.releases).kind === "invalid") break;
	}
	return JSON.stringify(replies);
}

async function runTurns(
	execution: Execution,
	executionId: string,
	ceiling: number,
	batch?: ReviewBatch,
): Promise<string | undefined> {
	const { context, source, runtime, config, journal, persist } = execution;
	const { facts, attempts, calls } = journal;
	const { model } = runtime;
	if (model.id !== config.modelId || model.provider !== config.provider)
		throw new AnalysisError("invalid_input", "model_mismatch");
	verifyScope(context.input, facts);
	let current: Attempt | undefined;
	let started = 0;
	let timer: ReturnType<typeof requestDeadline> | undefined;
	let currentCall: Call | undefined;
	let tool: ToolTrace | undefined;
	let failure: unknown;
	let projection: ReturnType<typeof buildContext>["summary"] | undefined;
	let text: string | undefined;
	const mode = usesLines(config)
		? "lines"
		: config.modelId === flashModel &&
				config.glmPolicy === "optimized" &&
				(config.flashSchema === "early" || config.flashSchema === "facts" || config.flashSchema === "grounded") &&
				config.promptVersion === "upgrade-4"
			? config.flashSchema
			: "normal";
	const submission = mode === "lines" ? "line-submit" : "submit";
	let draft = false;
	let structured = false;
	const tools = registeredAgentTools(
		context,
		source,
		(event) => {
			tool = event;
		},
		facts,
	);
	const names = new Set<string>(tools.map((t) => t.name));
	function accessFailure() {
		const pkg = context.input.packageName;
		const failure =
			checkTaskAccess(context) ??
			(facts.dependency ? checkAccess(context, pkg, "read_dependency") : undefined) ??
			(facts.range ? checkAccess(context, pkg, "fetch_release_range") : undefined) ??
			(facts.queries.length ? checkAccess(context, pkg, "find_symbol_usage") : undefined);
		return failure?.reason === "task_timeout" ? "task_timeout" : failure?.kind;
	}
	let activeId: string | undefined;
	let queryIndex = 0;
	let toolStarted = 0;
	const agent = new Agent({
		initialState: {
			model,
			systemPrompt: analysisPrompt(config.promptVersion, mode, verifierFor(config)),
			tools,
			thinkingLevel: "off",
		},
		toolExecution: "sequential",
		prepareRequest() {
			const denial = accessFailure();
			if (denial) journal.stop ??= denial;
			if (attempts.length >= ceiling) journal.stop ??= "model_budget_exhausted";
		},
		async transformContext(messages) {
			if (failure || journal.stop || context.signal?.aborted) return [];
			try {
				const transformed = buildContext(
					context.directory,
					facts,
					ceiling - attempts.length,
					// A free-text stop on a tool turn is not trusted input for the final request.
					draft ? messages.slice(0, -1) : messages,
					config.promptVersion,
					draft ? submission : mode,
					batch,
					batch &&
						config.modelId === flashModel &&
						config.glmPolicy === "optimized" &&
						(config.flashSchema === "semantic-9" ||
							config.flashSchema === "semantic-10" ||
							config.flashSchema === "semantic-11" ||
							config.flashSchema === "semantic-12" ||
							config.flashSchema === "semantic-13")
						? config.maxToolCalls - journal.preparation.length - calls.length
						: undefined,
				);
				structured =
					transformed.submit ||
					((config.promptVersion === "upgrade-3" || config.promptVersion === "upgrade-4") &&
						attempts.length + 1 === ceiling);
				projection = transformed.summary;
				return transformed.messages;
			} catch (error) {
				failure = error;
				return [];
			}
		},
		streamFn(_model, transcript, options) {
			return lazyStream(
				model,
				async () => {
					guard();
					const inputBytes = Buffer.byteLength(JSON.stringify(transcript.messages));
					if (inputBytes > 49152) stop("context_limit");
					if (!projection || attempts.length >= ceiling) stop("model_budget_exhausted");
					const last = attempts.at(-1);
					const entry: Attempt = {
						attemptId: randomUUID(),
						executionId,
						settlement: "reserved",
						delivery: "unknown",
						...(last &&
							last.executionId !== executionId && {
								retryOf: last.attemptId,
								retryReason: last.settlement === "unknown" ? "interrupted_request" : "interrupted_phase",
							}),
						run: journal.runs,
						number: attempts.length + 1,
						startedAt: new Date().toISOString(),
						inputBytes,
						injected: projection,
						status: "reserved",
					};
					attempts.push(entry);
					await save("reserved");
					current = entry;
					started = performance.now();
					guard();
					timer = requestDeadline(config, () => {
						journal.stop = "timeout";
						agent.abort();
					});
					return runtime.stream(model, transcript, {
						onSend() {
							guard();
							entry.delivery = "sent";
						},
						signal: options?.signal,
						maxRetries: 0,
						timeoutMs: config.requestTimeoutMs,
						maxTokens: config.maxOutputTokens,
						onPayload: structured ? candidatePayload(config, batch?.refs) : undefined,
						onResponse: ({ status }) => {
							entry.httpStatus = status;
						},
						onProviderStreamEvent: (raw) => {
							// Keep only provider-reported token counts. Pi uses zero placeholders and Faux estimates.
							const usage = config.provider === "siliconflow" && reportedUsage(raw);
							if (usage) {
								entry.usage = usage;
								timer?.progress(usage.output);
							}
						},
					});
				},
				undefined,
				options?.signal,
			);
		},
		async beforeToolCall({ toolCall }) {
			if (!currentCall || journal.stop || currentCall.tool === "unregistered")
				return { block: true, reason: journal.stop ?? "scope_denied" };
			const args = toolCall.arguments;
			const name = args.packageName;
			const denied = checkAccess(context, typeof name === "string" ? name : "", currentCall.tool);
			if (denied) {
				currentCall.permission = "denied";
				currentCall.reason = denied.reason;
				const failure = accessFailure();
				if (failure) journal.stop = failure;
				return { block: true, reason: denied.kind };
			}
			currentCall.permission = "allowed";
			if (currentCall.tool === "find_symbol_usage") {
				const existing = facts.queries.findIndex(
					({ query }) =>
						query.packageName === name &&
						query.exportName === args.exportName &&
						query.importPath === args.importPath,
				);
				queryIndex = existing < 0 ? facts.queries.length : existing;
			}
		},
		finishTurn() {
			if (journal.stop) return { action: "end" };
			// An early stop without a lookup (for example, a release without exports)
			// gets one schema-only submission within the original, persisted attempt limit.
			if (
				mode !== "normal" &&
				!structured &&
				text !== undefined &&
				facts.dependency &&
				facts.range &&
				attempts.length < ceiling
			) {
				draft = true;
				text = undefined;
				return { action: "continue" };
			}
		},
	});
	function stop(reason: string): never {
		journal.stop ??= reason;
		throw new AnalysisError(reason === "scope_denied" ? "scope_denied" : "unavailable", reason);
	}
	function guard() {
		context.signal?.throwIfAborted();
		if (failure) throw failure;
		if (journal.stop) stop(journal.stop);
		const denial = accessFailure();
		if (denial) stop(denial);
	}
	async function save(point: AgentCheckpoint) {
		try {
			await persist(point);
		} catch (error) {
			failure = error;
			agent.abort();
			throw error;
		}
	}
	async function observe(event: AgentEvent) {
		if (failure || context.signal?.aborted) return;
		switch (event.type) {
			case "message_update":
				if (
					current &&
					current.firstTextMs === undefined &&
					event.assistantMessageEvent.type === "text_delta" &&
					event.assistantMessageEvent.delta.length > 0
				)
					current.firstTextMs = performance.now() - started;
				if (
					current &&
					current.firstResponseMs === undefined &&
					["text_delta", "toolcall_start", "thinking_delta"].includes(event.assistantMessageEvent.type)
				)
					current.firstResponseMs = performance.now() - started;
				break;
			case "message_end": {
				const { message } = event;
				if (message.role === "toolResult" && currentCall) currentCall.returned = message.toolCallId === activeId;
				if (message.role !== "assistant" || !current) break;
				timer?.close();
				const reason = message.stopReason;
				current.durationMs = performance.now() - started;
				current.endedAt = new Date().toISOString();
				current.status =
					journal.stop === "timeout"
						? "timeout"
						: reason === "deferred" || reason === "pending"
							? "error"
							: reason;
				if (current.delivery !== "sent") {
					current.delivery = "not_sent";
					current.status = "not_sent";
					journal.stop ??= "model_error";
				}
				current.settlement =
					current.status === "timeout" ||
					current.status === "aborted" ||
					(current.status === "error" && !current.usage)
						? "unknown"
						: "settled";
				const hasCalls = message.content.some((block) => block.type === "toolCall");
				if (current.status === "error" || current.status === "aborted") journal.stop ??= "model_error";
				else if (current.status === "length") journal.stop = "output_truncated";
				else if (mode !== "normal" && structured && hasCalls) journal.stop = "unexpected_tool";
				else if (!hasCalls && !journal.stop) {
					if (current.status !== "stop") journal.stop = "premature_end";
					else text = contentText(message.content.filter((block) => block.type === "text"));
				}
				current = undefined;
				await save("response_received");
				await save("settled");
				break;
			}
			case "tool_execution_start": {
				tool = undefined;
				toolStarted = performance.now();
				activeId = event.toolCallId;
				const name = toolNames.find((t) => t === event.toolName) ?? "unregistered";
				const argumentId = argumentDigest(event.args);
				const previous = calls.find((c) => c.tool === name && c.argumentId === argumentId);
				// Model-controlled names and IDs are not free-form trace fields.
				currentCall = {
					attempt: attempts.length,
					tool: name,
					id: `call-${calls.length + journal.denied.length + 1}`,
					startedAt: new Date().toISOString(),
					argumentId,
					...(previous && { repeatOf: previous.id }),
					permission: names.has(event.toolName) && !overridesScope(event.args) ? "unchecked" : "denied",
					source: "requested",
					status: "reserved",
				};
				if (journal.preparation.length + calls.length >= config.maxToolCalls || journal.stop) {
					journal.stop ??= "tool_budget_exhausted";
					currentCall.reason = journal.stop;
					currentCall.source = "rejected";
					currentCall.status = "rejected";
					journal.denied.push(currentCall);
					break;
				}
				calls.push(currentCall);
				await save("tool_execution_start");
				break;
			}
			case "tool_execution_end": {
				if (!currentCall) break;
				const call = currentCall;
				call.durationMs = performance.now() - toolStarted;
				call.status =
					tool?.kind ?? (event.isError ? (call.permission === "denied" ? "scope_denied" : "rejected") : "ok");
				call.source = tool ? "executed" : event.isError ? "rejected" : "reused";
				if (!event.isError) {
					if (call.tool === "find_symbol_usage") {
						call.factRef = `queries/${queryIndex}`;
					} else call.factRef = call.tool === "fetch_release_range" ? "range" : "dependency";
				}
				if (!tool && event.isError && event.result?.structuredContent?.reason === "incomplete_evidence")
					call.reason = "incomplete_evidence";
				if (tool) {
					call.durationMs = tool.durationMs;
					call.requests = tool.requests;
					call.evidenceCount = tool.evidenceCount;
					if (tool.reason) call.reason = tool.reason;
					if (tool.kind === "scope_denied" || tool.kind === "invalid_input") call.source = "rejected";
					if (tool.kind === "scope_denied") call.permission = "denied";
				} else if (event.isError)
					call.reason ??=
						call.tool === "unregistered"
							? "unknown_tool"
							: call.permission === "denied"
								? "tool_access_denied"
								: "invalid_or_blocked";
				const denied = accessFailure();
				if (denied) journal.stop ??= denied;
				if (call.reason !== "tool_budget_exhausted") await save("tool_execution_end");
				break;
			}
		}
	}
	guard();
	markInterrupted(journal);
	if (!batch || journal.attempts.at(-1)?.executionId !== executionId) journal.runs++;
	delete journal.endedAt;
	const unsubscribe = agent.subscribe(observe);
	const abort = () => agent.abort();
	context.signal?.addEventListener("abort", abort, { once: true });
	try {
		await save("agent_start");
		guard();
		await agent.prompt("分析本次已确认的依赖升级。");
		if (failure) throw failure;
		context.signal?.throwIfAborted();
		const denied = accessFailure();
		if (denied) journal.stop = denied;
		if (agent.state.errorMessage) journal.stop ??= "model_error";
		if (!text?.trim()) journal.stop ??= "empty_response";
		markInterrupted(journal);
		journal.endedAt = new Date().toISOString();
		await save("agent_end");
		return journal.stop ? undefined : text;
	} finally {
		timer?.close();
		context.signal?.removeEventListener("abort", abort);
		unsubscribe();
		await agent.waitForIdle();
	}
}

export function markInterrupted(journal: AgentJournal) {
	for (const attempt of journal.attempts)
		if (attempt.status === "reserved") {
			attempt.status = "unknown";
			attempt.settlement = "unknown";
		}
	for (const call of journal.calls) if (call.status === "reserved") call.status = "unknown";
	for (const call of journal.preparation) if (call.status === "reserved") call.status = "unknown";
}

// Only the four business fields contribute to this diagnostic digest. No argument values are persisted.
function argumentDigest(raw: unknown) {
	const hash = createHash("sha256");
	if (raw && typeof raw === "object")
		for (const key of ["packageName", "targetVersion", "exportName", "importPath"]) {
			const value: unknown = Reflect.get(raw, key);
			if (typeof value === "string") hash.update(key).update(String(value.length)).update(":").update(value);
		}
	return hash.digest("hex");
}
