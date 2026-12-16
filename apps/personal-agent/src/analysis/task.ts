// A checkpoint selects the next handler. The task ID addresses the durable evidence prefix it consumes.
import { randomUUID } from "node:crypto";
import { defineDocFamily, defineTask, type PhaseHandler, type TaskId } from "@earendil-works/pi-durable";
import semver from "semver";
import { type AgentCheckpoint, type AgentJournal, markInterrupted, newJournal } from "../agent/analysis-agent.ts";
import { publishJournal } from "../agent/budget.ts";
import type { ResolveModel } from "../agent/model.ts";
import { type Decision, decide, Inbox } from "../inbox/decision.ts";
import type { Trigger } from "../subscriptions/subscription.ts";
import { fetchReleaseRange, type ReleaseRange } from "../tools/fetch-release-range.ts";
import type { ToolContext, ToolName } from "../tools/protocol.ts";
import { type Dependency, readDependency } from "../tools/read-dependency.ts";
import { observeTool, type ToolTrace } from "../tools/trace.ts";
import { analyzePhase, releaseSource } from "./agent-phase.ts";
import { type ExecutionState, phaseDeadline, requireAccess, taskContext } from "./execution.ts";
import { assessImpact, findUsage, toolError, type Usage } from "./impact.ts";
import {
	AnalysisError,
	type AnalysisInput,
	extractChangesFromReleases,
	subscriptionAnalysisId,
	validateInput,
	verifySnapshots,
} from "./snapshots.ts";
import { safeStop } from "./trace.ts";

export type Evidence =
	| { kind: "read_dependency"; value: Dependency }
	| { kind: "load_releases"; value: ReleaseRange }
	| { kind: "extract_changes"; value: ReturnType<typeof extractChangesFromReleases> }
	| { kind: "find_usage"; value: Usage }
	| { kind: "assess_impact"; value: ReturnType<typeof assessImpact> };

export type Phase = Evidence["kind"] | "agent_analysis" | "finalize";
export type Checkpoint = { [P in Phase]: { phase: P } }[Phase];

export type AnalysisResult = {
	ownerId: string;
	analysisId: string;
	taskId: TaskId;
	reportId: string;
	impact: ReturnType<typeof assessImpact>;
	skillVersion: string;
	evidenceRefs: string[];
};
export type AnalysisReport = AnalysisResult & {
	projectId: string;
	packageName: string;
	installedVersion: string;
	targetVersion: string;
	projectSnapshotRef: string;
	releaseSnapshotRefs: string[];
	extractorVersion: string;
	analysis?: {
		provider: string;
		modelId: string;
		promptVersion: string;
		range: string;
		issues: string[];
		attempts: number;
		toolCalls: number;
		programToolCalls: number;
		modelToolCalls: number;
		advice: string;
		releases: ReleaseRange["releases"];
		releaseCoverage: ReleaseRange["coverage"];
		candidateCoverage?: AgentJournal["coverage"];
		changeSource: "verified_candidate" | "independent_symbols" | "none";
		changes: ReturnType<typeof extractChangesFromReleases>;
		locations: Usage["imports"];
		scans: Usage["queries"][number]["coverage"][];
	};
};

export type AnalysisTrace = {
	kind:
		| "tool"
		| "phase_started"
		| "authorized"
		| "computed"
		| "report_drafted"
		| "inbox_drafted"
		| "committed"
		| "failed"
		| "agent"
		| "interrupted";
	traceId?: string;
	executionId?: string;
	point?: AgentCheckpoint;
	ownerId: string;
	analysisId: string;
	taskId: TaskId;
	phase: Phase;
	at: string;
	elapsedMs: number;
	restarts: number;
	evidenceRefs: string[];
	next?: Phase;
	impact?: AnalysisResult["impact"]["kind"];
	error?: string;
	tool?: ToolTrace;
	reused?: boolean;
};

export type AnalysisRecord = {
	evidence: Evidence[];
	trigger?: Trigger;
	decision?: Decision;
	report?: AnalysisReport;
	journal?: AgentJournal;
	execution?: ExecutionState;
};

// Session scope keeps both the report and partial evidence readable after terminalization.
export const AnalysisRecords = defineDocFamily<AnalysisRecord, null>({
	kind: "personal.analysis-record",
	scope: "session",
	version: 1,
	family: true,
	initial: () => ({ evidence: [] }),
	checkpointWhen: () => false,
});

const nextPhase = {
	read_dependency: "load_releases",
	load_releases: "extract_changes",
	extract_changes: "find_usage",
	find_usage: "assess_impact",
	assess_impact: "finalize",
} as const satisfies Record<Evidence["kind"], Phase>;

type Computation =
	| Evidence
	| Awaited<ReturnType<typeof analyzePhase>>
	| { kind: "finish"; result: AnalysisResult; report: AnalysisReport };
export type ToolPolicy = {
	authorize?: ToolContext["authorize"];
	allowTool?: ToolContext["allowTool"];
	allowRepository?: ToolContext["allowRepository"];
	allowedTools?: readonly ToolName[];
	githubRequest?: typeof fetch;
	resolveModel?: ResolveModel;
	observeCandidate?: (text: string) => void;
};
type Compute = (phase: {
	input: AnalysisInput;
	trigger?: Trigger;
	evidence: Evidence[];
	ctx: ToolContext;
	trace: (event: ToolTrace) => void;
	taskId: TaskId;
	evidenceRefs: string[];
	journal?: AgentJournal;
}) => Computation | Promise<Computation>;
type Handler = PhaseHandler<AnalysisInput, Checkpoint, Checkpoint, AnalysisResult, object>;

export function createDependencyAnalysisTask(
	directory: string,
	onTrace?: (event: AnalysisTrace) => void,
	policy: ToolPolicy = {},
) {
	const executionId = randomUUID();
	return defineTask<AnalysisInput, Checkpoint, AnalysisResult>({
		name: "personal.dependency-analysis",
		version: 1,
		initial: (input) => ({ phase: input.agent?.start === "discover" ? "agent_analysis" : "read_dependency" }),
		phases: {
			agent_analysis: stage("agent"),
			read_dependency: stage(async ({ input, ctx, trace }) => {
				const dependency = await observeTool(
					"read_dependency",
					() => readDependency({ packageName: input.packageName }, ctx),
					trace,
				);
				if (dependency.kind !== "ok") throw toolError(dependency);
				if (!semver.gt(input.targetVersion, dependency.installedVersion))
					throw new AnalysisError("invalid_input", "Target must exceed lock");
				return { kind: "read_dependency", value: dependency };
			}),
			load_releases: stage(async ({ input, evidence, ctx, trace }) => {
				const dependency = requireEvidence(evidence, "read_dependency").value;
				const source = releaseSource(input, policy);
				if (source.kind === "github") verifySnapshots(directory, input);
				const { packageName, targetVersion } = input;
				const range = await observeTool(
					"fetch_release_range",
					() => fetchReleaseRange({ packageName, targetVersion }, ctx, dependency, source),
					trace,
				);
				if (range.kind !== "ok") throw toolError(range);
				return { kind: "load_releases", value: range };
			}),
			extract_changes: stage(({ input, evidence }) => ({
				kind: "extract_changes",
				value: extractChangesFromReleases(directory, input, requireEvidence(evidence, "load_releases").value),
			})),
			find_usage: stage(async ({ evidence, ctx, trace }) => ({
				kind: "find_usage",
				value: await findUsage(ctx, requireEvidence(evidence, "extract_changes").value, trace),
			})),
			assess_impact: stage(({ input, trigger, evidence, journal }) => {
				const range = requireEvidence(evidence, "load_releases").value;
				const value = assessImpact(
					requireEvidence(evidence, "extract_changes").value,
					requireEvidence(evidence, "find_usage").value,
					range,
				);
				let reason = journal?.issues[0];
				// Live collection and extraction have not passed unattended verification (3.4).
				if (trigger && value.kind !== "uncertain") {
					if (
						input.source !== "offline" ||
						range.coverage.versionHistory !== "fixture" ||
						!range.repository.startsWith("synthetic/")
					)
						reason = "unverified_upstream";
					else if (
						!range.releases.some((r) => r.releaseId === trigger.releaseId && r.version === input.targetVersion)
					)
						reason = "missing_trigger_release";
				}
				if (reason && (value.kind !== "uncertain" || value.evidenceLevel !== "symbol_only"))
					return {
						kind: "assess_impact",
						value: {
							kind: "uncertain",
							impactLevel: "unknown",
							evidenceLevel: "insufficient",
							reason,
						},
					};
				return { kind: "assess_impact", value };
			}),
			finalize: stage(({ input, evidence, taskId, evidenceRefs, journal }) => {
				const range = requireEvidence(evidence, "load_releases").value;
				verifySnapshots(directory, input, range);
				const {
					ownerId,
					analysisId,
					skillVersion,
					projectId,
					packageName,
					targetVersion,
					projectSnapshotRef,
					extractorVersion,
				} = input;
				const { installedVersion } = requireEvidence(evidence, "read_dependency").value;
				const releases = range.releases;
				const impact = requireEvidence(evidence, "assess_impact").value;
				const result = {
					ownerId,
					analysisId,
					taskId,
					reportId: `report-${taskId}`,
					impact,
					evidenceRefs,
					skillVersion,
				};
				const report: AnalysisReport = {
					...result,
					projectId,
					packageName,
					installedVersion,
					targetVersion,
					projectSnapshotRef,
					releaseSnapshotRefs: releases.map((r) => r.snapshotRef),
					extractorVersion,
				};
				if (input.agent && journal) {
					const { provider, modelId, promptVersion } = input.agent;
					const usage = requireEvidence(evidence, "find_usage").value;
					const changes = requireEvidence(evidence, "extract_changes").value;
					report.analysis = {
						provider,
						modelId,
						promptVersion,
						range: `(${installedVersion}, ${targetVersion}]`,
						issues: journal.issues,
						attempts: journal.attempts.length,
						toolCalls: journal.calls.length + journal.preparation.length,
						programToolCalls: journal.preparation.length,
						modelToolCalls: journal.calls.length,
						releases,
						releaseCoverage: range.coverage,
						...(journal.coverage && { candidateCoverage: journal.coverage }),
						changes,
						changeSource: !changes.length
							? "none"
							: journal.issues.includes("independent_symbol_evidence")
								? "independent_symbols"
								: "verified_candidate",
						locations: usage.imports,
						scans: journal.facts.queries.map((q) => q.coverage),
						advice:
							impact.kind === "affected"
								? "升级前核对上游迁移说明，确认替代入口，再修改列出的导入。"
								: impact.kind === "not_found"
									? "已扫描的静态命名导入未命中，升级前仍需运行项目测试。"
									: "证据不足，请核对上游变更、发布覆盖和项目导入后再决定。",
					};
				}
				return { kind: "finish", result, report };
			}),
		},
		abort: (task, runtime, ctx) =>
			runtime.commit(async (tx) => {
				if (task.input.agent) {
					const { journal } = await tx.doc(AnalysisRecords, String(task.id), null);
					if (journal) {
						markInterrupted(journal);
						journal.stop = "cancelled";
						journal.endedAt = new Date().toISOString();
					}
				}
				return { status: "terminal", outcome: { status: "aborted" } };
			}, ctx),
	});

	function stage(compute: Compute | "agent"): Handler {
		return async (task, runtime, ctx) => {
			const start = performance.now();
			const { id: taskId, input } = task;
			const { ownerId, analysisId } = input;
			const { phase } = task.state.checkpoint;
			const key = String(taskId);
			const saved = (await runtime.snapshot(AnalysisRecords, key, ctx)) ?? { evidence: [] };
			const execution = saved.execution;
			const previous = saved.evidence;
			const evidenceRefs = previous.map((e) => `${key}/${e.kind}`);
			function trace(
				kind: AnalysisTrace["kind"],
				extra: Pick<AnalysisTrace, "next" | "impact" | "error" | "tool" | "reused" | "point"> = {},
			) {
				try {
					onTrace?.({
						traceId: execution?.traceId,
						executionId,
						kind,
						phase,
						ownerId,
						analysisId,
						taskId,
						at: new Date().toISOString(),
						elapsedMs: performance.now() - start,
						restarts: task.restarts ?? 0,
						evidenceRefs: [...evidenceRefs],
						...extra,
					});
				} catch {
					console.error("Analysis trace listener failed");
				}
			}
			// Document-only commits keep this phase runnable and make reservations durable before I/O.
			async function persist(journal: AgentJournal, point?: AgentCheckpoint) {
				if (point === "response_received") {
					trace("agent", { point });
					return;
				}
				const snapshot = structuredClone(journal);
				await runtime.commit(
					async (tx, current) => {
						const config = current.input.agent;
						if (!config) throw new AnalysisError("invalid_input", "missing_model_settings");
						publishJournal(await tx.doc(AnalysisRecords, key, null), config, snapshot, point);
					},
					ctx,
					{ persistence: { kind: "immediate" } },
				);
				journal.revision++;
				if (point) trace("agent", { point });
			}
			if ((input.agent || saved.trigger) && execution && execution.runs.at(-1)?.id !== executionId) {
				await runtime.commit(
					async (tx) => {
						const record = await tx.doc(AnalysisRecords, key, null);
						record.execution?.runs.push({
							id: executionId,
							phase,
							startedAt: new Date().toISOString(),
							restarts: task.restarts ?? 0,
						});
						if (record.journal) markInterrupted(record.journal);
					},
					ctx,
					{ persistence: { kind: "immediate" } },
				);
			}
			trace("phase_started", { reused: !!task.restarts && previous.length > 0 });
			const deadline = phaseDeadline(runtime.signal, execution);
			let decision: Computation;
			let preparation: AgentJournal | undefined;
			try {
				// Revalidate the pinned strategy and input version on persisted records, too.
				validateInput(input);
				// A missing or mismatched stored binding must never downgrade a subscription to a manual report.
				const { trigger } = saved;
				if (
					trigger
						? analysisId !== `event_${trigger.subscriptionId}_${trigger.releaseId}`
						: subscriptionAnalysisId.test(analysisId)
				)
					throw new AnalysisError("invalid_input", "missing_subscription_trigger");
				// A legacy document cannot prove which tools were granted when the request was accepted.
				if (!execution?.allowedTools || (input.agent && execution.deadline === undefined))
					throw new AnalysisError("invalid_input", "missing_execution_policy");
				deadline.check();
				const tools = taskContext(directory, input, policy, execution, deadline.signal);
				const usesQueries =
					!!saved.journal?.facts.queries.length ||
					previous.some((e) => e.kind === "find_usage" && e.value.queries.length > 0) ||
					(phase === "find_usage" &&
						previous.some(
							(e) => e.kind === "extract_changes" && e.value.some((c) => c.evidenceLevel !== "insufficient"),
						));
				requireAccess(tools, usesQueries);
				trace("authorized");
				checkEvidence(
					previous,
					phase === "agent_analysis"
						? input.agent?.start === "discover"
							? "read_dependency"
							: "extract_changes"
						: phase,
				);
				if (input.agent && (phase === "assess_impact" || phase === "finalize") && !saved.journal)
					throw new AnalysisError("evidence_missing", "missing_agent_journal");
				// The two deterministic reads share the tool ceiling, including a crash during GitHub I/O.
				if (input.agent && (phase === "read_dependency" || phase === "load_releases")) {
					preparation = saved.journal ? structuredClone(saved.journal) : newJournal(tools);
					markInterrupted(preparation);
					if (preparation.preparation.length + preparation.calls.length >= input.agent.maxToolCalls) {
						preparation.stop = "tool_budget_exhausted";
						throw new AnalysisError("unavailable", preparation.stop);
					}
					preparation.preparation.push({
						executionId,
						startedAt: new Date().toISOString(),
						tool: phase === "read_dependency" ? phase : "fetch_release_range",
						status: "reserved",
					});
					await persist(preparation, "preparing");
					deadline.check();
				}
				// Both the authorization observer and the preparation commit can change grants before snapshot I/O.
				requireAccess(tools, usesQueries);
				if (compute === "agent") {
					decision = await analyzePhase(input, tools, saved, policy, persist, executionId);
				} else
					decision = await compute({
						input,
						trigger,
						evidence: previous,
						ctx: tools,
						trace(tool) {
							const call = preparation?.preparation.at(-1);
							if (call) {
								call.trace = tool;
								call.status = tool.kind;
							}
							trace("tool", { tool });
						},
						taskId,
						evidenceRefs,
						journal: saved.journal,
					});
				trace("computed");
				deadline.check();
				requireAccess(
					tools,
					usesQueries || (decision.kind === "verified" && decision.journal.facts.queries.length > 0),
				);
				if (decision.kind === "finish") {
					const { report, result } = decision;
					const item =
						trigger &&
						decide(
							trigger,
							report,
							requireEvidence(previous, "load_releases").value,
							requireEvidence(previous, "extract_changes").value,
							requireEvidence(previous, "find_usage").value,
						);
					await runtime.commit(async (tx) => {
						const record = await tx.doc(AnalysisRecords, key, null);
						record.report = report;
						trace("report_drafted");
						if (item) {
							const { projectId, packageName, targetVersion, projectSnapshotRef, source } = input;
							const scope = { ownerId, projectId, packageName, targetVersion, projectSnapshotRef, source };
							(await tx.doc(Inbox, ownerId, null)).items.push({ scope, usesQueries, item });
							record.decision =
								item.kind === "notify"
									? { kind: item.kind, reason: item.reason, notificationId: item.notificationId }
									: item.kind === "review"
										? { kind: "review", reason: item.reason }
										: { kind: "skip", reason: item.reason };
							trace("inbox_drafted");
						}
						// Queuing and reading documents both yield. A revocation invalidates every draft in this commit.
						requireAccess(tools, usesQueries);
						return { status: "terminal", outcome: { status: "completed", result } };
					}, ctx);
					trace("committed", { impact: result.impact.kind });
					return;
				}
			} catch (cause) {
				if (runtime.signal.aborted) trace("interrupted");
				runtime.signal.throwIfAborted();
				const error: unknown = deadline.signal.aborted
					? deadline.signal.reason
					: execution?.deadline !== undefined && Date.now() >= execution.deadline
						? new AnalysisError("timeout", "task_timeout")
						: cause;
				if (!(error instanceof AnalysisError)) throw error;
				const message = input.agent ? safeStop(error.message, error.code) : error.message;
				const detail = {
					ownerId,
					analysisId,
					taskId,
					phase,
					code: error.code,
					evidenceRefs,
					retryable:
						(error.code === "timeout" && error.message !== "task_timeout") ||
						(error.code === "unavailable" && ["network_error", "rate_limited"].includes(error.message)),
				};
				await runtime.commit(async (tx) => {
					const record = await tx.doc(AnalysisRecords, key, null);
					if (
						preparation &&
						input.agent &&
						preparation.preparation.length === record.journal?.preparation.length &&
						preparation.revision === record.journal.revision
					)
						publishJournal(record, input.agent, preparation);
					if (record.journal) {
						record.journal.stop ??= error.code === "scope_denied" ? "scope_denied" : message;
						markInterrupted(record.journal);
						record.journal.endedAt ??= new Date().toISOString();
					}
					return { status: "terminal", outcome: { status: "failed", error: { message, detail } } };
				}, ctx);
				trace("failed", { error: error.code });
				return;
			} finally {
				deadline.close();
			}
			const next: Phase =
				decision.kind === "verified"
					? "assess_impact"
					: input.agent && decision.kind === "load_releases"
						? "agent_analysis"
						: nextPhase[decision.kind];
			await runtime.commit(async (tx) => {
				const record = await tx.doc(AnalysisRecords, key, null);
				if (decision.kind === "verified") {
					if (input.agent) publishJournal(record, input.agent, decision.journal);
					record.evidence = decision.evidence;
					return { status: "running", checkpoint: { phase: next } };
				}
				if (preparation && input.agent) publishJournal(record, input.agent, preparation);
				record.evidence.push(decision);
				return { status: "running", checkpoint: { phase: next } };
			}, ctx);
			if (decision.kind === "verified")
				evidenceRefs.splice(0, evidenceRefs.length, ...decision.evidence.map((e) => `${key}/${e.kind}`));
			else evidenceRefs.push(`${key}/${decision.kind}`);
			trace("committed", { next });
		};
	}
}

// Validate the stored prefix, including evidence only referenced indirectly by the report.
function checkEvidence(evidence: Evidence[], phase: Phase) {
	let expected: Phase = "read_dependency";
	for (const item of evidence) {
		if (item.kind !== expected) throw new AnalysisError("evidence_missing", `Expected evidence for ${expected}`);
		expected = nextPhase[item.kind];
	}
	if (expected !== phase) throw new AnalysisError("evidence_missing", `Evidence does not match checkpoint ${phase}`);
}

function requireEvidence<K extends Evidence["kind"]>(evidence: Evidence[], kind: K) {
	const entry = evidence.find((item): item is Extract<Evidence, { kind: K }> => item.kind === kind);
	if (!entry) throw new AnalysisError("evidence_missing", `Missing committed evidence for ${kind}`);
	return entry;
}
