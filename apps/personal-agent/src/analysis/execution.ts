// The task fixes its maximum scope and deadline. Current grants can only narrow that scope.
import { randomUUID } from "node:crypto";
import type { ModelSettings } from "../agent/model.ts";
import {
	AnalysisError,
	checkAccess,
	checkTaskAccess,
	type ToolContext,
	type ToolName,
	toolNames,
} from "../tools/protocol.ts";
import { type AnalysisInput, demoAccess } from "./snapshots.ts";
import type { Phase, ToolPolicy } from "./task.ts";

export type ExecutionState = {
	traceId: string;
	createdAt: number;
	deadline?: number;
	allowedTools: ToolName[];
	runs: { id: string; phase: Phase; startedAt: string; restarts: number }[];
};

export function taskContext(
	directory: string,
	input: AnalysisInput,
	policy: ToolPolicy,
	execution?: ExecutionState,
	signal?: AbortSignal,
): ToolContext {
	return {
		directory,
		input,
		signal,
		deadline: execution?.deadline,
		timeoutMs: input.agent?.toolTimeoutMs,
		authorize: policy.authorize ?? demoAccess,
		allowRepository: policy.allowRepository,
		allowTool(scope, name) {
			return (
				(!execution || execution.allowedTools.includes(name)) &&
				(policy.allowedTools?.includes(name) ?? true) &&
				(policy.allowTool?.(scope, name) ?? true)
			);
		},
	};
}

// Both reads are mandatory: snapshot verification and the final report also access these sources.
export function requireAccess(ctx: ToolContext, hasQueries = false) {
	const name = ctx.input.packageName;
	const denied =
		checkTaskAccess(ctx) ??
		checkAccess(ctx, name, "read_dependency") ??
		checkAccess(ctx, name, "fetch_release_range") ??
		(hasQueries ? checkAccess(ctx, name, "find_symbol_usage") : undefined);
	if (denied?.reason === "task_timeout") throw new AnalysisError("timeout", "task_timeout");
	if (denied) throw new AnalysisError(denied.kind === "cancelled" ? "cancelled" : "scope_denied", denied.reason);
}

export function createExecution(ctx: ToolContext, settings?: ModelSettings): ExecutionState {
	const createdAt = Date.now();
	return {
		createdAt,
		...(settings && { deadline: createdAt + settings.taskTimeoutMs }),
		traceId: randomUUID(),
		runs: [],
		allowedTools: toolNames.filter((name) => !checkAccess(ctx, ctx.input.packageName, name)),
	};
}

export function phaseDeadline(signal: AbortSignal, execution?: ExecutionState) {
	const timer = new AbortController();
	const deadline = execution?.deadline;
	const remaining = deadline === undefined ? undefined : deadline - Date.now();
	const expire = () => timer.abort(new AnalysisError("timeout", "task_timeout"));
	const handle = remaining === undefined ? undefined : setTimeout(expire, Math.max(0, remaining));
	return {
		signal: AbortSignal.any([signal, timer.signal]),
		check() {
			signal.throwIfAborted();
			if (deadline !== undefined && Date.now() >= deadline) expire();
			timer.signal.throwIfAborted();
		},
		close() {
			clearTimeout(handle);
		},
	};
}
