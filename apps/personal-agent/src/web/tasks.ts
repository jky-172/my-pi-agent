// Project task state separately from evidence and telemetry. None of these reads schedule work.
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Cursor, TaskId } from "@earendil-works/pi-durable";
import { taskContext } from "../analysis/execution.ts";
import type { NamedImport } from "../analysis/import-index.ts";
import { authorizedReport, canReadAnalysis, ownedTask } from "../analysis/report.ts";
import { type AnalysisRecord, AnalysisRecords, type AnalysisResult, type ToolPolicy } from "../analysis/task.ts";
import { type AnalysisTimeline, safeStop } from "../analysis/trace.ts";
import { type Change, evidenceText } from "../extraction.ts";
import type { Agent } from "../runtime/startup.ts";
import { type ReleaseRange, readRelease, verifyReleaseOrigin } from "../tools/fetch-release-range.ts";
import { createUsageSearch } from "../tools/find-symbol-usage.ts";
import { readProject, validSourcePath } from "../tools/project.ts";
import { AnalysisError, upstreams } from "../tools/protocol.ts";
import type { ImportEvidence, ReleaseEvidence, Report, TaskSummary, TaskTrace } from "./task-contracts.ts";

type Saved = NonNullable<Awaited<ReturnType<typeof authorizedReport>>>;
type Task = NonNullable<ReturnType<typeof ownedTask>>;

export function tasks(agent: Agent, policy: ToolPolicy, ownerId: string) {
	const { directory, harness } = agent;

	function summary(task: Task, record: AnalysisRecord): TaskSummary | undefined {
		const { input, state, endedAt } = task;
		if (!record.execution || !canReadAnalysis(directory, policy, input, record)) return;
		const { trigger, report, decision } = record;
		const { outcome } = state;
		return {
			taskId: task.id,
			projectId: input.projectId,
			packageName: input.packageName,
			targetVersion: input.targetVersion,
			installedVersion: record.evidence.find((e) => e.kind === "read_dependency")?.value.installedVersion,
			status: state.status === "terminal" ? state.outcome.status : state.status,
			terminal: state.status === "terminal",
			createdAt: record.execution.createdAt,
			endedAt,
			checkpoint: state.checkpoint?.phase,
			provider: input.agent?.provider ?? "rules",
			reportId: report?.reportId,
			impact: report?.impact.kind,
			reason: outcome?.status === "failed" ? safeStop(outcome.error.message, "task_failed") : report?.impact.reason,
			subscriptionId: trigger?.subscriptionId,
			releaseId: trigger?.releaseId,
			ruleVersion: trigger?.ruleVersion,
			decision: projectedDecision(decision),
		};
	}

	async function list() {
		return harness.commit(async (tx) => {
			const rows: { task: Task; record: AnalysisRecord }[] = [];
			let cursor: Cursor | undefined;
			do {
				const page = await tx.scanTasks({ kind: "personal.dependency-analysis", order: "descending" }, 64, cursor);
				for (const row of page.items) {
					const task = ownedTask(row, ownerId);
					if (task) rows.push({ task, record: await tx.doc(AnalysisRecords, String(task.id), null) });
				}
				cursor = page.next;
			} while (cursor);
			// Reading later pages can yield to a revocation. Check every row after the last document read.
			return rows.map(({ task, record }) => summary(task, record)).filter((item) => item !== undefined);
		}, context);
	}

	async function get(taskId: number) {
		if (!Number.isSafeInteger(taskId) || taskId < 1) return;
		return harness.commit(async (tx) => {
			// HTTP IDs are unbranded. The registered kind and owner are checked before projecting the row.
			const task = ownedTask(await tx.task(taskId as TaskId), ownerId);
			if (task) return summary(task, await tx.doc(AnalysisRecords, String(task.id), null));
		}, context);
	}

	async function trace(taskId: number) {
		if (!Number.isSafeInteger(taskId) || taskId < 1) return;
		// traceTask checks the task kind. Recheck even immediate tasks' tool grants after asynchronous telemetry I/O.
		const result = await agent.traceTask(ownerId, taskId as TaskId<AnalysisResult>);
		if (result && (await get(taskId))) return projectTrace(result);
	}

	async function report(reportId: string): Promise<Report | undefined> {
		const saved = await authorizedReport(harness, directory, policy, ownerId, reportId);
		if (!saved?.allowed()) return;
		const { record, report: original, endedAt } = saved;
		const { trigger, decision, evidence } = record;
		const range = evidence.find((e) => e.kind === "load_releases")?.value;
		const changes = evidence.find((e) => e.kind === "extract_changes")?.value;
		const usage = evidence.find((e) => e.kind === "find_usage")?.value;
		const candidates = original.analysis?.candidateCoverage;
		const gaps = new Set([...(record.journal?.issues ?? []), ...(range?.coverage.gaps ?? [])]);
		if (!range || !changes || !usage) gaps.add("evidence_missing");
		for (const query of usage?.queries ?? []) for (const gap of query.coverage.gaps) gaps.add(gap);
		const releases = range?.releases.map((r) => upstreamEvidence(directory, saved, r, changes ?? [], gaps)) ?? [];
		const locations = await imports(directory, policy, saved, changes ?? [], gaps);
		if (!saved.allowed()) return;
		return {
			taskId: original.taskId,
			reportId,
			projectId: original.projectId,
			packageName: original.packageName,
			installedVersion: original.installedVersion,
			targetVersion: original.targetVersion,
			endedAt,
			impact: original.impact.kind,
			impactLevel: original.impact.impactLevel,
			reason: original.impact.reason,
			advice: original.analysis?.advice,
			skillVersion: original.skillVersion,
			extractorVersion: original.extractorVersion,
			subscriptionId: trigger?.subscriptionId,
			releaseId: trigger?.releaseId,
			ruleVersion: trigger?.ruleVersion,
			rule: trigger && { minimumImpact: trigger.rule.minimumImpact, changeTypes: trigger.rule.changeTypes },
			decision: projectedDecision(decision),
			releases,
			locations,
			coverage: {
				releases: range?.coverage.status,
				scan: usage?.queries.length ? (usage.complete ? "complete" : "incomplete") : undefined,
				candidates: candidates && {
					outcome: candidates.outcome,
					reviewed: candidates.reviewed.length,
					missing: candidates.missing.length,
					omitted: candidates.omitted.length,
				},
				gaps: [...gaps],
			},
		};
	}

	return { list, get, trace, report };
}

function projectedDecision(decision: AnalysisRecord["decision"]) {
	if (!decision) return;
	return {
		kind: decision.kind,
		reason: decision.reason,
		notificationId: decision.kind === "notify" ? decision.notificationId : undefined,
	};
}

function upstreamEvidence(
	directory: string,
	saved: Saved,
	item: ReleaseRange["releases"][number],
	changes: Change[],
	gaps: Set<string>,
): ReleaseEvidence {
	const { releaseId, version, tagName, repository, snapshotRef } = item;
	const { input, report } = saved;
	const result: ReleaseEvidence = {
		releaseId,
		version,
		tagName,
		changes: changes
			.filter((c) => c.releaseId === releaseId)
			.map((c) => ({
				evidenceLevel: c.evidenceLevel,
				changeType: c.changeType,
				evidenceSnippet: evidenceText(c),
				line: c.sourceLocation.line,
				exportName: c.evidenceLevel === "insufficient" ? undefined : c.exportName,
				importPath: c.evidenceLevel === "path_verified" ? c.importPath : undefined,
			})),
	};
	if (
		!saved.allowed() ||
		!report.releaseSnapshotRefs.includes(snapshotRef) ||
		(!input.maxPages && !input.releaseSnapshotRefs.includes(snapshotRef)) ||
		!upstreams.some((u) => u.repository === repository && u.packageName === input.packageName)
	)
		throw new AnalysisError("scope_denied", "release_reference_mismatch");
	try {
		const snapshot = readRelease(directory, snapshotRef);
		verifyReleaseOrigin(snapshot);
		const { release } = snapshot;
		if (
			snapshot.packageName !== input.packageName ||
			release.releaseId !== releaseId ||
			release.repository !== repository ||
			release.tagName !== tagName
		)
			throw new AnalysisError("snapshot_invalid", "release_snapshot_mismatch");
		result.releaseUrl = release.releaseUrl;
		const body = release.rawBody;
		if (body) result.excerpt = body.length > 1200 ? `${body.slice(0, 1200)}…` : body;
	} catch (error) {
		if (!(error instanceof AnalysisError) || error.code === "scope_denied") throw error;
		gaps.add(error.code);
	}
	return result;
}

async function imports(directory: string, policy: ToolPolicy, saved: Saved, changes: Change[], gaps: Set<string>) {
	const { record, report, input } = saved;
	const usage = record.evidence.find((e) => e.kind === "find_usage")?.value;
	const locations: ImportEvidence[] = [];
	if (!usage?.queries.length || !saved.allowed()) return locations;
	function append(item: NamedImport, kind: ImportEvidence["kind"]) {
		const { file, line, column, exportName, localName, importPath } = item;
		if (validSourcePath(file) && item.packageName === input.packageName)
			locations.push({ kind, file, line, column, exportName, localName, importPath });
	}
	for (const item of usage.imports) append(item, report.impact.kind === "affected" ? "match" : "candidate");
	if (report.impact.kind === "not_found") {
		// A path-specific miss stores no location. Show same-symbol imports from the frozen snapshot as context only.
		const index = await createUsageSearch(taskContext(directory, input, policy)).getIndex();
		if (index.kind === "ok") {
			for (const item of index.index.imports) {
				if (
					changes.some(
						(c) =>
							c.evidenceLevel === "path_verified" &&
							c.exportName === item.exportName &&
							c.importPath !== item.importPath,
					)
				)
					append(item, "different_path");
			}
		} else gaps.add(index.reason);
	}
	if (!locations.length || !saved.allowed()) return locations;
	try {
		const project = readProject(directory, input);
		const needed = new Set(locations.map((item) => item.file));
		const lines = new Map<string, string[]>();
		for (const { file, source } of project.files) if (needed.has(file)) lines.set(file, source.split(/\r\n?|\n/));
		for (const item of locations) {
			const line = lines.get(item.file)?.[item.line - 1];
			// Exclude comments, neighbouring statements and multiline declarations. Never reconstruct source from names.
			if (line && line.length <= 512 && /^\s*import\s*\{[\w$\s,]+\}\s*from\s*["'][\w@$./-]+["']\s*;?\s*$/.test(line))
				item.snippet = line;
		}
	} catch (error) {
		if (!(error instanceof AnalysisError) || error.code === "scope_denied") throw error;
		gaps.add(error.code);
	}
	return locations;
}

function projectTrace(trace: AnalysisTimeline): TaskTrace {
	const { taskId, traceId, analysisId, skillVersion, extractorVersion, config, budget, tools } = trace;
	return {
		taskId,
		traceId,
		analysisId,
		skillVersion,
		extractorVersion,
		provider: config.provider,
		promptVersion: config.promptVersion ?? undefined,
		recoveries: trace.runs.length ? trace.recoveries : null,
		observation: trace.phases.length ? "recorded" : trace.observation === "no_spans" ? "no_spans" : "unavailable",
		observedRuleTools: trace.observedRuleTools || null,
		phases: trace.phases.map(({ phase, startedAt, durationMs, outcome, next }) => ({
			phase,
			startedAt,
			durationMs,
			outcome,
			next,
		})),
		budget:
			config.provider === "rules"
				? undefined
				: {
						attempts: budget.attempts,
						remaining: budget.remaining,
						unknown: budget.unknown,
						tokens: { total: budget.tokens.total, missing: budget.tokens.missing },
						httpRequests: tools.some((t) => t.requests === null || t.source === "requested")
							? null
							: budget.httpRequests,
						charged: budget.charged,
						executed: budget.executed,
						reused: budget.reused,
					},
		attempts: trace.attempts.map(({ number, status, settlement, durationMs }) => ({
			number,
			status,
			settlement,
			durationMs,
		})),
		tools: tools.map(({ tool, origin, source, status, reason, startedAt, durationMs }) => ({
			tool,
			origin,
			source,
			status,
			reason,
			startedAt,
			durationMs,
		})),
	};
}
