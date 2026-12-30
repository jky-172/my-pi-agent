// Projects feedback into bounded observations and reopens their original reports under current grants.
import type { Harness } from "@earendil-works/pi-durable";
import { canReadEvidence, taskContext } from "../analysis/execution.ts";
import { authorizedReport } from "../analysis/report.ts";
import type { ToolPolicy } from "../analysis/task.ts";
import type { RecordSignal } from "../feedback/feedback.ts";
import { replayStatus } from "../feedback/feedback.ts";
import { type Ledger, sourceAvailable } from "./holdouts.ts";
import {
	batchSize,
	Evolution,
	exclusion,
	lifetimeMs,
	PendingEvolution,
	type Scope,
	type Signal,
	scopeKey,
} from "./registry.ts";
import { hash } from "./validation.ts";

export function collectSignal(directory: string, now: () => number): RecordSignal {
	return async (tx, original, entry) => {
		const { feedbackId: id, feedbackType } = entry;
		if (feedbackType !== "false_negative" && feedbackType !== "false_positive" && feedbackType !== "evidence") return;
		const { report, record } = original;
		const { ownerId, projectId, packageName, reportId, projectSnapshotRef: snapshot } = report;
		const scope = { ownerId, projectId, packageName };
		const key = scopeKey(scope);
		const state = await tx.doc(Evolution, key, null);
		if (!state.enabled || !original.allowed()) return;
		const range = record.evidence.find((item) => item.kind === "load_releases")?.value;
		const releaseId =
			record.trigger?.releaseId ?? range?.releases.find((item) => item.version === report.targetVersion)?.releaseId;
		if (
			releaseId === undefined ||
			state.signals.some((signal) => signal.reportId === reportId || signal.releaseId === releaseId)
		)
			return;
		const usage = record.evidence.find((item) => item.kind === "find_usage")?.value;
		const gap = usage?.queries.some((query) => query.coverage.gaps.includes("require")) ? "require" : "none";
		const createdAt = now();
		const replay = replayStatus(directory, original);
		const signal: Signal = {
			id,
			reportId,
			snapshot,
			releaseId,
			feedbackType,
			gap,
			replayMissingAtCapture: replay !== "complete",
			createdAt,
			expiresAt: createdAt + lifetimeMs,
			skillVersion: report.skillVersion,
			extractorVersion: report.extractorVersion,
			ruleVersion: record.trigger?.ruleVersion ?? null,
			generation: state.generation,
			revoked: false,
			batch: null,
		};
		// Missing originals remain visible as skipped and cannot count toward the batch.
		state.signals.push(signal);
		if (replay !== "complete") return;
		const waiting = state.signals.filter((row) => row.batch === null && !exclusion(state, row, createdAt));
		if (waiting.length < batchSize) return;
		const pending = await tx.doc(PendingEvolution);
		if (!pending.scopes.some((scope) => scopeKey(scope) === key)) pending.scopes.push(scope);
	};
}

export async function reopenSignal(
	harness: Harness,
	directory: string,
	policy: ToolPolicy,
	scope: Scope,
	signal: Signal,
	ledger?: Ledger,
) {
	if (ledger && !sourceAvailable(ledger, directory, hash(signal.id))) return { kind: "source_unavailable" } as const;
	const original = await authorizedReport(harness, directory, policy, scope.ownerId, signal.reportId);
	if (
		!original?.allowed() ||
		original.report.projectId !== scope.projectId ||
		original.report.packageName !== scope.packageName ||
		original.report.projectSnapshotRef !== signal.snapshot
	)
		return { kind: "source_unavailable" } as const;
	// A new static scan needs usage permission even when the report never queried a symbol.
	const ctx = taskContext(directory, original.input, policy, original.record.execution);
	ctx.deadline = undefined;
	const allowed = () => original.allowed() && canReadEvidence(ctx, true);
	if (!allowed()) return { kind: "source_unavailable" } as const;
	if (replayStatus(directory, original) !== "complete") return { kind: "replay_missing", allowed } as const;
	return {
		kind: "available",
		allowed,
		original,
		verify: () => replayStatus(directory, original) === "complete",
	} as const;
}
