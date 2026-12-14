// One session index entry per owner and client request. Durable retains the original task input.
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { copyJson } from "@earendil-works/chord/json";
import { defineDocFamily, type Harness, type TaskId, type TaskRecord, type Tx } from "@earendil-works/pi-durable";
import type { Observation } from "../runtime/telemetry.ts";
import { checkTaskAccess } from "../tools/protocol.ts";
import { createExecution, requireAccess, taskContext } from "./execution.ts";
import { AnalysisError, type AnalysisInput, sameInput, validateInput } from "./snapshots.ts";
import {
	type AnalysisRecord,
	AnalysisRecords,
	type AnalysisResult,
	type Checkpoint,
	type createDependencyAnalysisTask,
	type ToolPolicy,
} from "./task.ts";
import { analysisTrace } from "./trace.ts";

type Id = TaskId<AnalysisResult>;

const Requests = defineDocFamily<{ taskId?: Id }, null>({
	kind: "personal.analysis-request",
	scope: "session",
	version: 1,
	family: true,
	initial: () => ({}),
	checkpointWhen: () => false,
});

export function analysisRequests(
	harness: Harness,
	definition: ReturnType<typeof createDependencyAnalysisTask>,
	directory: string,
	policy: ToolPolicy = {},
	observation?: Observation,
) {
	async function submitAnalysis(raw: unknown): Promise<{ taskId: Id; reportId?: string }> {
		// Detach before the first await so the caller cannot change the request mid-commit.
		let detached: unknown;
		try {
			detached = copyJson(raw);
		} catch (error) {
			if (!(error instanceof TypeError)) throw error;
			throw new AnalysisError("invalid_input", "Analysis input must be JSON");
		}
		const input = validateInput(detached);
		const root = await harness.root(context);
		return root.commit(async (tx) => {
			const tools = taskContext(directory, input, policy);
			requireAccess(tools);
			const request = await tx.doc(Requests, requestKey(input.ownerId, input.analysisId), null);
			if (request.taskId !== undefined) {
				const existing = await readTask(tx, request.taskId);
				if (!sameInput(existing.input, input)) {
					throw new AnalysisError(
						"request_conflict",
						"This request ID already refers to different analysis input",
					);
				}
				const { outcome } = existing.state;
				return outcome?.status === "completed"
					? { taskId: existing.id, reportId: outcome.result.reportId }
					: { taskId: existing.id };
			}
			const taskId = await tx.createTask(definition, input, { ownership: { kind: "conversation" } });
			request.taskId = taskId;
			const record = await tx.doc(AnalysisRecords, String(taskId), null);
			record.execution = createExecution(tools, input.agent);
			return { taskId };
		}, context);
	}

	// Trusted scheduler/recovery inspection only. Never expose raw evidence through a user-facing trace.
	async function lookupAnalysis(ownerId: string, analysisId: string) {
		const taskId = (await harness.snapshot(Requests, requestKey(ownerId, analysisId), context))?.taskId;
		if (taskId === undefined) return undefined;
		// Read state and evidence at one queue position. A tx draft must not escape its callback.
		return harness.commit(async (tx) => {
			const { input, state, restarts, startedAt, endedAt } = await readTask(tx, taskId);
			const record = copyJson(await tx.doc(AnalysisRecords, String(taskId), null)) as AnalysisRecord;
			return { taskId, input, state, startedAt, endedAt, restarts: restarts ?? 0, ...record };
		}, context);
	}

	async function traceTask(ownerId: string, taskId: Id) {
		const task = await harness.commit((tx) => tx.task(taskId), context);
		if (!task || task.kind !== "personal.dependency-analysis") return;
		const input = validateInput(task.input);
		const ctx = taskContext(directory, input, policy);
		if (input.ownerId !== ownerId || checkTaskAccess(ctx)) return;
		const record = await lookupAnalysis(ownerId, input.analysisId);
		if (!record || record.taskId !== taskId) return;
		const result = await analysisTrace(record, observation);
		if (!checkTaskAccess(ctx)) return result;
	}
	async function traceAnalysis(ownerId: string, analysisId: string) {
		const taskId = (await harness.snapshot(Requests, requestKey(ownerId, analysisId), context))?.taskId;
		if (taskId !== undefined) return traceTask(ownerId, taskId);
	}
	return { submitAnalysis, lookupAnalysis, traceAnalysis, traceTask };
}

function requestKey(ownerId: string, analysisId: string) {
	return `${ownerId.length}:${ownerId}${analysisId}`;
}

async function readTask(tx: Tx, id: Id) {
	const task = await tx.task(id);
	if (!task || task.kind !== "personal.dependency-analysis") {
		throw new AnalysisError("evidence_missing", `Invalid analysis task mapping for ${id}`);
	}
	// tx.task erases the types. Only the definition above creates tasks in this index.
	return task as TaskRecord<AnalysisInput, Checkpoint, AnalysisResult>;
}
