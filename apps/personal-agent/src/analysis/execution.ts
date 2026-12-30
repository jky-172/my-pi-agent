// The task fixes its maximum scope and deadline. Current grants can only narrow that scope.
import { randomUUID } from "node:crypto";
import { verifierFor } from "../agent/candidate-payload.ts";
import type { ModelSettings } from "../agent/model.ts";
import type { VerificationVersion } from "../agent/verification.ts";
import {
	AnalysisError,
	checkAccess,
	checkTaskAccess,
	type ProjectScope,
	type ToolContext,
	type ToolName,
	toolNames,
} from "../tools/protocol.ts";
import { demoAccess } from "./snapshots.ts";
import type { Phase, ToolPolicy } from "./task.ts";

export type ExecutionState = {
	verificationVersion?: VerificationVersion;
	traceId: string;
	createdAt: number;
	deadline?: number;
	allowedTools: ToolName[];
	runs: { id: string; phase: Phase; startedAt: string; restarts: number }[];
};

export function taskContext(
	directory: string,
	input: ProjectScope & { agent?: ModelSettings },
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
		// A copied context must still see callbacks replaced while a request or commit was pending.
		authorize: (scope) => (policy.authorize ?? demoAccess)(scope),
		allowRepository: (scope, repository) => policy.allowRepository?.(scope, repository) ?? true,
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

// Historical reads recheck the same grants without imposing a completed task's execution deadline.
export function canReadEvidence(ctx: ToolContext, usesQueries: boolean) {
	try {
		requireAccess(ctx, usesQueries);
		return true;
	} catch (error) {
		if (error instanceof AnalysisError && error.code === "scope_denied") return false;
		throw error;
	}
}

export function createExecution(ctx: ToolContext, settings?: ModelSettings): ExecutionState {
	const createdAt = Date.now();
	return {
		createdAt,
		...(settings && { verificationVersion: verifierFor(settings), deadline: createdAt + settings.taskTimeoutMs }),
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
