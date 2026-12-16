// Join safe observations to authoritative task facts. Missing telemetry never changes an outcome or balance.
import { createHash } from "node:crypto";
import type { TaskId, TaskRecord } from "@earendil-works/pi-durable";
import { tokenTotals } from "../agent/budget.ts";
import type { Observation } from "../runtime/telemetry.ts";
import type { AnalysisInput } from "./snapshots.ts";
import type { AnalysisRecord, AnalysisResult, Checkpoint } from "./task.ts";

type RecordView = AnalysisRecord & {
	taskId: TaskId;
	input: AnalysisInput;
	state: TaskRecord<AnalysisInput, Checkpoint, AnalysisResult>["state"];
	endedAt?: number;
};

const stops = new Set([
	"model_error",
	"output_truncated",
	"premature_end",
	"empty_response",
	"missing_dependency_evidence",
	"missing_release_evidence",
	"context_limit",
	"model_budget_exhausted",
	"tool_budget_exhausted",
	"timeout",
	"task_timeout",
	"scope_denied",
	"cancelled",
	"invalid_json",
	"invalid_schema",
	"output_too_long",
	"invalid_input",
	"snapshot_missing",
	"snapshot_invalid",
	"evidence_missing",
	"model_mismatch",
	"model_not_authorized",
	"missing_siliconflow_key",
	"invalid_model_settings",
	"isolated_provider_environment_required",
	"project_access_denied",
	"repository_access_denied",
	"tool_access_denied",
	"authorization_failed",
	"network_error",
	"http_error",
	"rate_limited",
	"dependency_not_declared",
	"invalid_response",
	"missing_execution_policy",
	"missing_subscription_trigger",
	"upstream_denied",
	"tool_failure",
	"invalid_lockfile",
	"release_snapshot_mismatch",
	"evidence_scope_mismatch",
	"release_reference_mismatch",
	"snapshot_write_failed",
	"invalid_upgrade",
	"reservation_conflict",
	"settlement_conflict",
	"stale_journal",
	"unavailable",
	"request_conflict",
	"dependency_not_found",
]);

export function safeStop(message: string, fallback: string) {
	return stops.has(message) ? message : fallback;
}

function digest(value: string) {
	return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

export function publicAnalysisId(value: string) {
	return /^(?:sk[-_]|gh[pousr]_|github_pat_|bearer|AKIA|FAKE[_-])/i.test(value) ? digest(value) : value;
}

function outcomeReason({ state: { outcome }, report }: RecordView) {
	switch (outcome?.status) {
		case "completed":
			return report?.impact.reason;
		case "aborted":
			return "cancelled";
		case "failed":
			return safeStop(outcome.error.message, "task_failed");
		case "faulted": {
			// Durable persists arbitrary JSON here. A thrown message alone cannot establish a restart limit.
			const detail = outcome.error.detail;
			return typeof detail === "object" &&
				detail !== null &&
				!Array.isArray(detail) &&
				detail.reason === "restart_limit"
				? "restart_limit"
				: "task_faulted";
		}
		case "orphaned":
			switch (outcome.reason) {
				case "missing_task":
				case "task_too_old":
				case "migration_failed":
					return outcome.reason;
				default:
					return "task_orphaned";
			}
	}
}

export async function analysisTrace(record: RecordView, observation?: Observation) {
	const { taskId, input, execution, journal, state, report } = record;
	if (!execution || (input.agent ? execution.deadline === undefined : !record.trigger)) return;
	const config = input.agent ?? {
		provider: "rules",
		modelId: null,
		promptVersion: null,
		maxModelAttempts: 0,
		maxToolCalls: null,
	};
	const { traceId, runs, createdAt, deadline } = execution;
	const spans = await observation?.read(
		traceId,
		runs.map((r) => r.id),
	);
	const phases = spans ?? [];
	const { outcome } = state;
	const status = outcome?.status ?? state.status;
	const reason = outcomeReason(record);
	const attempts = (journal?.attempts ?? []).map((a) => ({
		attemptId: a.attemptId,
		executionId: a.executionId,
		number: a.number,
		run: a.run,
		retryOf: a.retryOf,
		retryReason: a.retryReason,
		reservation: "committed",
		settlement: a.settlement,
		delivery: a.delivery,
		status: a.status,
		httpStatus: a.httpStatus,
		startedAt: a.startedAt,
		endedAt: a.endedAt ?? null,
		durationMs: a.durationMs ?? null,
		firstTextMs: a.firstTextMs ?? null,
		firstResponseMs: a.firstResponseMs ?? null,
		usage: a.usage ?? null,
		inputBytes: a.inputBytes,
		injected: a.injected,
	}));
	const prepared = (journal?.preparation ?? []).map((c, i) => ({
		id: `host-${i + 1}`,
		tool: c.tool,
		origin: "host",
		paired: null,
		executionId: c.executionId,
		attemptId: null,
		argumentId: digest(input.projectSnapshotRef + input.packageName + input.targetVersion),
		permission: c.status === "scope_denied" ? "denied" : "allowed",
		source: c.trace ? (c.status === "scope_denied" ? "rejected" : "executed") : "requested",
		status: c.status,
		reason: c.trace?.reason,
		startedAt: c.startedAt,
		durationMs: c.trace?.durationMs ?? null,
		requests: c.trace?.requests ?? null,
		evidenceCount: c.trace?.evidenceCount ?? null,
		evidenceRef:
			c.status === "ok" ? `${taskId}/${c.tool === "read_dependency" ? "read_dependency" : "load_releases"}` : null,
		charged: true,
		repeatOf: i && journal?.preparation[i - 1].tool === c.tool ? `host-${i}` : undefined,
	}));
	const modelCalls = [...(journal?.calls ?? []), ...(journal?.denied ?? [])].map((c) => ({
		id: c.id,
		tool: c.tool,
		origin: "model",
		executionId: attempts[c.attempt - 1]?.executionId,
		attemptId: attempts[c.attempt - 1]?.attemptId,
		argumentId: c.argumentId,
		permission: c.permission,
		source: c.source,
		status: c.status,
		reason: c.reason,
		repeatOf: c.repeatOf,
		paired: c.returned ?? false,
		startedAt: c.startedAt,
		durationMs: c.durationMs ?? null,
		requests: c.requests ?? (c.status === "unknown" ? null : 0),
		evidenceCount: c.evidenceCount ?? null,
		evidenceRef: c.factRef ? `${taskId}/facts/${c.factRef}` : null,
		charged: journal?.calls.includes(c) ?? false,
	}));
	const tools = [...prepared, ...modelCalls];
	const checked = record.evidence.some((e) => e.kind === "find_usage");
	const budget = {
		attempts: attempts.length,
		remaining: config.maxModelAttempts - attempts.length,
		sent: attempts.filter((a) => a.delivery === "sent").length,
		unknownDelivery: attempts.filter((a) => a.delivery === "unknown").length,
		reserved: attempts.filter((a) => a.settlement === "reserved").length,
		settled: attempts.filter((a) => a.settlement === "settled").length,
		unknown: attempts.filter((a) => a.settlement === "unknown").length,
		tokens: tokenTotals(journal?.attempts ?? []),
		modelToolRequests: modelCalls.length,
		prepared: prepared.length,
		charged: tools.filter((t) => t.charged).length,
		authorized: tools.filter((t) => t.permission === "allowed").length,
		executed: tools.filter((t) => t.source === "executed").length,
		reused: tools.filter((t) => t.source === "reused").length,
		rejected: tools.filter((t) => t.source === "rejected").length,
		repeated: tools.filter((t) => t.repeatOf).length,
		failed: tools.filter((t) => t.source === "executed" && t.status !== "ok").length,
		httpRequests: tools.reduce((n, t) => n + (t.requests ?? 0), 0),
		timeouts: tools.filter((t) => t.reason === "timeout").length,
	};
	return {
		traceId,
		analysisId: publicAnalysisId(input.analysisId),
		taskId,
		owner: digest(input.ownerId),
		project: digest(input.projectId),
		snapshot: input.projectSnapshotRef,
		skillVersion: input.skillVersion,
		extractorVersion: input.extractorVersion,
		subscriptionId: record.trigger?.subscriptionId,
		releaseId: record.trigger?.releaseId,
		ruleVersion: record.trigger?.ruleVersion,
		decision: record.decision,
		// Rule tasks have no model ledger. Missing spans cannot establish that zero tools ran.
		observedRuleTools:
			!input.agent && spans?.length
				? spans.reduce((n, span) => n + span.events.filter((e) => e.name === "tool").length, 0)
				: null,
		config,
		startedAt: new Date(createdAt).toISOString(),
		deadline: deadline === undefined ? null : new Date(deadline).toISOString(),
		endedAt: record.endedAt ? new Date(record.endedAt).toISOString() : null,
		durationMs: record.endedAt ? record.endedAt - createdAt : null,
		status,
		reason,
		termination:
			reason === "timeout"
				? budget.timeouts
					? "tool_timeout"
					: "model_timeout"
				: status === "completed"
					? "completed"
					: reason,
		runs,
		recoveries: Math.max(0, runs.length - 1),
		checkpoint: state.checkpoint?.phase,
		observation: !spans ? "unavailable" : !spans.length ? "no_spans" : "recorded",
		phases,
		budget,
		attempts,
		tools,
		evidenceRefs: record.evidence.map((e) => `${taskId}/${e.kind}`),
		verification: {
			issues: journal?.issues ?? [],
			checked,
			verified: checked && journal?.issues.length === 0,
			changeSource: report?.analysis?.changeSource,
			levels: report?.analysis?.changes.map((c) => c.evidenceLevel),
			coverage: report?.analysis?.releaseCoverage.status,
			candidateCoverage: journal?.coverage,
			scans: report?.analysis?.scans.map((s) => s.status),
		},
		impact: report?.impact.kind,
		reportId: report?.reportId,
	};
}

export type AnalysisTimeline = NonNullable<Awaited<ReturnType<typeof analysisTrace>>>;
