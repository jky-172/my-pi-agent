// A checkpoint selects the next handler. The task ID addresses the durable evidence prefix it consumes.
import { defineDocFamily, defineTask, type PhaseHandler, type TaskId } from "@earendil-works/pi-durable";
import { assessImpact, findUsage } from "./impact.ts";
import {
	AnalysisError,
	type AnalysisInput,
	extractChangesFromReleases,
	loadReleases,
	readDependency,
	validateInput,
	verifySnapshots,
} from "./snapshots.ts";

export type Evidence =
	| { kind: "read_dependency"; value: ReturnType<typeof readDependency> }
	| { kind: "load_releases"; value: ReturnType<typeof loadReleases> }
	| { kind: "extract_changes"; value: ReturnType<typeof extractChangesFromReleases> }
	| { kind: "find_usage"; value: ReturnType<typeof findUsage> }
	| { kind: "assess_impact"; value: ReturnType<typeof assessImpact> };

export type Phase = Evidence["kind"] | "finalize";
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
};

export type AnalysisTrace = {
	kind: "phase_started" | "computed" | "report_drafted" | "committed" | "failed";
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
};

export type AnalysisRecord = { evidence: Evidence[]; report?: AnalysisReport };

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

type Computation = Evidence | { kind: "finish"; result: AnalysisResult; report: AnalysisReport };
type Compute = (input: AnalysisInput, evidence: Evidence[], taskId: TaskId, refs: string[]) => Computation;
type Handler = PhaseHandler<AnalysisInput, Checkpoint, Checkpoint, AnalysisResult, object>;

export function createDependencyAnalysisTask(directory: string, onTrace?: (event: AnalysisTrace) => void) {
	return defineTask<AnalysisInput, Checkpoint, AnalysisResult>({
		name: "personal.dependency-analysis",
		version: 1,
		initial: () => ({ phase: "read_dependency" }),
		phases: {
			read_dependency: stage((input) => ({
				kind: "read_dependency",
				value: readDependency(directory, input),
			})),
			load_releases: stage((input, evidence) => ({
				kind: "load_releases",
				value: loadReleases(directory, input, requireEvidence(evidence, "read_dependency").value),
			})),
			extract_changes: stage((input, evidence) => ({
				kind: "extract_changes",
				value: extractChangesFromReleases(directory, input, requireEvidence(evidence, "load_releases").value),
			})),
			find_usage: stage((input, evidence) => ({
				kind: "find_usage",
				value: findUsage(directory, input, requireEvidence(evidence, "extract_changes").value),
			})),
			assess_impact: stage((_input, evidence) => ({
				kind: "assess_impact",
				value: assessImpact(
					requireEvidence(evidence, "extract_changes").value,
					requireEvidence(evidence, "find_usage").value,
				),
			})),
			finalize: stage((input, evidence, taskId, evidenceRefs) => {
				// Do not publish a report with broken citations, even after a restart at finalize.
				verifySnapshots(directory, input);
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
				const releases = requireEvidence(evidence, "load_releases").value;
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
				const report = {
					...result,
					projectId,
					packageName,
					installedVersion,
					targetVersion,
					projectSnapshotRef,
					releaseSnapshotRefs: releases.map((r) => r.snapshotRef),
					extractorVersion,
				};
				return { kind: "finish", result, report };
			}),
		},
		abort: (_task, runtime, ctx) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
	});

	function stage(compute: Compute): Handler {
		return async (task, runtime, ctx) => {
			const start = performance.now();
			const { id: taskId, input } = task;
			const { ownerId, analysisId } = input;
			const { phase } = task.state.checkpoint;
			const key = String(taskId);
			const previous = (await runtime.snapshot(AnalysisRecords, key, ctx))?.evidence ?? [];
			const evidenceRefs = previous.map((e) => `${key}/${e.kind}`);
			function trace(kind: AnalysisTrace["kind"], extra: Pick<AnalysisTrace, "next" | "impact" | "error"> = {}) {
				try {
					onTrace?.({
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
				} catch (error) {
					console.error("Analysis trace listener failed", error);
				}
			}
			trace("phase_started");
			let decision: Computation;
			try {
				// Revalidate the pinned strategy and input version on persisted records, too.
				validateInput(input);
				checkEvidence(previous, phase);
				decision = compute(input, previous, taskId, evidenceRefs);
			} catch (error) {
				if (!(error instanceof AnalysisError)) throw error;
				const detail = { ownerId, analysisId, taskId, phase, code: error.code, evidenceRefs, retryable: false };
				await runtime.commit(
					() => ({ status: "terminal", outcome: { status: "failed", error: { message: error.message, detail } } }),
					ctx,
				);
				trace("failed", { error: error.code });
				return;
			}
			trace("computed");
			await runtime.commit(async (tx) => {
				const record = await tx.doc(AnalysisRecords, key, null);
				if (decision.kind !== "finish") {
					record.evidence.push(decision);
					return { status: "running", checkpoint: { phase: nextPhase[decision.kind] } };
				}
				record.report = decision.report;
				trace("report_drafted");
				return { status: "terminal", outcome: { status: "completed", result: decision.result } };
			}, ctx);
			if (decision.kind === "finish") trace("committed", { impact: decision.result.impact.kind });
			else {
				evidenceRefs.push(`${key}/${decision.kind}`);
				trace("committed", { next: nextPhase[decision.kind] });
			}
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
