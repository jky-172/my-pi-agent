// Persists per-scope consent, structured signals, and one settlement per development batch.
import { defineDoc, defineDocFamily, type TaskId } from "@earendil-works/pi-durable";
import type { FeedbackRequest } from "../feedback/contracts.ts";
import type { Exclusion, Observation, Reason } from "./contracts.ts";

export type Scope = { ownerId: string; projectId: string; packageName: string };
export type Signal = {
	id: string;
	reportId: string;
	snapshot: string;
	releaseId: number;
	skillVersion: string;
	extractorVersion: string;
	ruleVersion: number | null;
	feedbackType: FeedbackRequest["feedbackType"];
	gap: "require" | "none";
	replayMissingAtCapture: boolean;
	createdAt: number;
	expiresAt: number;
	generation: number;
	revoked: boolean;
	batch: number | null;
};
export type Decision =
	| { kind: "skipped"; reason: Exclude<Reason, "no_independent_labels"> }
	| { kind: "blocked"; trials: Observation[]; reason: "no_independent_labels" };
export type Batch = {
	taskId: TaskId<Decision>;
	signalIds: string[];
	createdAt: number;
	state:
		| { kind: "queued" }
		| { kind: "sealed"; decision: Decision; inputPin: string }
		| { kind: "settled"; decision: Decision; settledAt: number };
};

export const batchSize = 2;
export const lifetimeMs = 30 * 24 * 60 * 60 * 1000;
export const Evolution = defineDocFamily<
	{
		enabled: boolean;
		generation: number;
		revision: number;
		signals: Signal[];
		batches: Batch[];
	},
	null
>({
	kind: "personal.evolution",
	scope: "session",
	version: 1,
	family: true,
	initial: () => ({ enabled: false, generation: 0, revision: 0, signals: [], batches: [] }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
});

export const PendingEvolution = defineDoc<{ scopes: Scope[] }>({
	kind: "personal.evolution-pending",
	scope: "session",
	version: 1,
	initial: () => ({ scopes: [] }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
});

export function scopeKey({ ownerId, projectId, packageName }: Scope) {
	return `${ownerId.length}:${ownerId}${projectId.length}:${projectId}${packageName}`;
}

export function exclusion(
	state: { enabled: boolean; generation: number },
	signal: Signal,
	now: number,
): Exclusion | undefined {
	if (!state.enabled) return "disabled";
	if (signal.revoked || signal.generation !== state.generation) return "revoked";
	if (now >= signal.expiresAt) return "expired";
	if (signal.replayMissingAtCapture) return "replay_missing";
}
