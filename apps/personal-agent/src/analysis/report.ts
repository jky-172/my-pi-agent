// Both immediate and scheduled reports are read under the original owner's current evidence grants.
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Harness, TaskId, TaskRecord, Tx } from "@earendil-works/pi-durable";
import { canReadEvidence, taskContext } from "./execution.ts";
import { type AnalysisInput, validateInput } from "./snapshots.ts";
import { type AnalysisRecord, AnalysisRecords, type AnalysisResult, type Checkpoint, type ToolPolicy } from "./task.ts";

export async function authorizedReport(
	harness: Harness,
	directory: string,
	policy: ToolPolicy,
	ownerId: string,
	reportId: string,
) {
	const id = Number(/^report-([1-9]\d*)$/.exec(reportId)?.[1]);
	if (!Number.isSafeInteger(id)) return;
	// The numeric route identifies a task only after checking its registered kind and owner below.
	const task = ownedTask(await harness.commit((tx) => tx.task(id as TaskId), context), ownerId);
	if (task?.state.status !== "terminal" || task.state.outcome.status !== "completed") return;
	// The terminal transition commits the immutable report. Reading it after terminalization never requires a draft.
	const record = await harness.snapshot(AnalysisRecords, String(id), context);
	const report = record?.report;
	const { input, endedAt } = task;
	if (
		!record ||
		!report ||
		report.reportId !== reportId ||
		report.taskId !== task.id ||
		report.ownerId !== ownerId ||
		report.analysisId !== input.analysisId ||
		report.projectId !== input.projectId ||
		report.projectSnapshotRef !== input.projectSnapshotRef ||
		report.packageName !== input.packageName ||
		report.targetVersion !== input.targetVersion ||
		task.state.outcome.result.reportId !== reportId
	)
		return;
	const allowed = () => canReadAnalysis(directory, policy, input, record);
	if (allowed()) return { input, report, record, endedAt, allowed };
}

export function ownedTask(task: Awaited<ReturnType<Tx["task"]>>, ownerId: string) {
	if (task?.kind !== "personal.dependency-analysis" || validateInput(task.input).ownerId !== ownerId) return;
	// Durable's generic table reader erases the input, checkpoint and result types of this registered kind.
	return task as TaskRecord<AnalysisInput, Checkpoint, AnalysisResult>;
}

export function canReadAnalysis(directory: string, policy: ToolPolicy, input: AnalysisInput, record: AnalysisRecord) {
	const usage = record.evidence.find((e) => e.kind === "find_usage")?.value;
	// A missing usage record cannot prove that a completed report never consulted protected source.
	const usesQueries = !!record.journal?.facts.queries.length || !!usage?.queries.length || (!!record.report && !usage);
	const execution = record.execution;
	if (!policy.authorize || !execution?.allowedTools) return false;
	const ctx = taskContext(directory, input, policy, execution);
	// The original tool ceiling still applies. Only the time limit on running the task has expired.
	ctx.deadline = undefined;
	return canReadEvidence(ctx, usesQueries);
}
