// Admits one personal development batch at a quiet scheduler boundary and exposes authorized audit views.
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { compile, int, lit, obj, str, union } from "@earendil-works/pi-schema";
import { canReadEvidence, taskContext } from "../analysis/execution.ts";
import type { ToolPolicy } from "../analysis/task.ts";
import { AnalysisError, type ProjectScope } from "../tools/protocol.ts";
import { checklist } from "./checklist.ts";
import type { ImprovementRecords } from "./contracts.ts";
import { governance, Policies, sourcePin } from "./governance.ts";
import { enable, p0, policyId } from "./policy.ts";
import { batchSize, Evolution, exclusion, PendingEvolution, scopeKey } from "./registry.ts";
import { collectSignal, reopenSignal } from "./signals.ts";
import type { createEvolutionTask } from "./task.ts";
import type { ValidationAuthority } from "./validation.ts";

const revision = int({ minimum: 0 });
const command = compile(
	union([
		obj({ kind: lit("enable"), revision }),
		obj({ kind: lit("disable"), revision }),
		obj({ kind: lit("revoke"), revision, signalId: str({ pattern: "^[a-f0-9-]{36}$" }) }),
	]),
);

export function evolution(
	harness: Harness,
	directory: string,
	policy: ToolPolicy,
	task: ReturnType<typeof createEvolutionTask>,
	now: () => number,
	authority?: ValidationAuthority,
) {
	const allowed = (scope: ProjectScope) =>
		!!policy.authorize && canReadEvidence(taskContext(directory, scope, policy), false);
	const { govern, view, revokeVersions, reconcileRevocations } = governance(
		harness,
		directory,
		policy,
		now,
		allowed,
		authority,
	);

	async function settings(scope: ProjectScope, raw: unknown) {
		if (!command.check(raw)) throw new AnalysisError("invalid_input", "invalid_evolution_command");
		const input = { ...raw };
		if (!allowed(scope)) return;
		const key = scopeKey(scope);
		return harness.commit(async (tx) => {
			const state = await tx.doc(Evolution, key, null);
			if (!allowed(scope)) throw new AnalysisError("scope_denied", "evolution_denied");
			if (state.revision !== input.revision) throw new AnalysisError("request_conflict", "evolution_revision");
			if (input.kind === "revoke") {
				const signal = state.signals.find((item) => item.id === input.signalId);
				if (!signal) throw new AnalysisError("scope_denied", "evolution_signal_denied");
				if (!signal.revoked) {
					signal.revoked = true;
					state.revision++;
					await revokeVersions(tx, key, signal.id, now());
				}
			} else if (state.enabled !== (input.kind === "enable")) {
				state.enabled = input.kind === "enable";
				state.generation++;
				state.revision++;
				if (!state.enabled) await revokeVersions(tx, key, undefined, now());
			}
			if (!allowed(scope)) throw new AnalysisError("scope_denied", "evolution_denied");
			return { enabled: state.enabled, revision: state.revision };
		}, context);
	}

	async function records(scope: ProjectScope): Promise<ImprovementRecords | undefined> {
		if (!allowed(scope)) return;
		const key = scopeKey(scope);
		const state = await harness.snapshot(Evolution, key, context);
		const sources = await Promise.all(
			(state?.signals ?? []).map(async (signal) => ({
				signal,
				source:
					state && !exclusion(state, signal, now())
						? await reopenSignal(harness, directory, policy, scope, signal, authority?.ledger)
						: undefined,
			})),
		);
		const book = await harness.snapshot(Policies, key, context);
		const latest = await harness.snapshot(Evolution, key, context);
		if (!allowed(scope) || latest?.revision !== state?.revision) return;
		const signals = sources.map<ImprovementRecords["signals"][number]>(({ signal, source }) => {
			const status =
				(state && exclusion(state, signal, now())) ??
				(!source || source.kind === "source_unavailable" || !source.allowed()
					? "source_unavailable"
					: source.kind === "available" && source.verify()
						? "available"
						: "replay_missing");
			return {
				id: signal.id,
				status,
				createdAt: signal.createdAt,
				expiresAt: signal.expiresAt,
				...(status === "available" && {
					reportId: signal.reportId,
					feedbackType: signal.feedbackType,
					gap: signal.gap,
					skillVersion: signal.skillVersion,
					extractorVersion: signal.extractorVersion,
					ruleVersion: signal.ruleVersion,
				}),
			};
		});
		const batches = (state?.batches ?? []).map<ImprovementRecords["batches"][number]>(
			({ taskId, state, createdAt, signalIds }) => {
				const statuses = signalIds.map(
					(id) => signals.find((signal) => signal.id === id)?.status ?? "source_unavailable",
				);
				const invalid = statuses.find((status) => status !== "available");
				const decision = state.kind === "settled" ? state.decision : undefined;
				return {
					taskId,
					createdAt,
					settledAt: state.kind === "settled" ? state.settledAt : undefined,
					status: state.kind,
					optimizer: "M0",
					parent: "P0",
					signalCount: signalIds.length,
					signalIds,
					modelRequests: 0,
					externalRuns: 0,
					microCny: 0,
					reason: invalid ?? decision?.reason,
					trials:
						!invalid && decision?.kind === "blocked"
							? decision.trials.map((trial) => ({
									...trial,
									candidate: policyId(enable(p0, trial.action)),
								}))
							: [],
				};
			},
		);
		const valid = new Map<string, string>();
		for (const [i, { signal, source }] of sources.entries()) {
			if (signals[i].status === "available" && source?.kind === "available")
				valid.set(signal.id, sourcePin(signal, source.original.report.releaseSnapshotRefs));
		}
		return {
			enabled: state?.enabled ?? false,
			revision: state?.revision ?? 0,
			batchSize,
			signals,
			batches,
			policies: view(scope, book, (id) => valid.get(id)),
		};
	}

	async function admit(signal?: AbortSignal) {
		const pending = await harness.snapshot(PendingEvolution, context);
		if (!pending?.scopes.length || signal?.aborted) return;
		const root = await harness.root(context);
		for (const scope of pending.scopes) {
			const key = scopeKey(scope);
			const snapshot = await harness.snapshot(Evolution, key, context);
			if (!snapshot) continue;
			// Report lookup uses the harness. Keep it outside the write transaction and
			// recheck the selected grants and frozen files when claiming the batch.
			const checks = new Map<string, () => boolean>();
			for (const item of snapshot.signals) {
				if (signal?.aborted) return;
				if (item.batch !== null || exclusion(snapshot, item, now())) continue;
				const source = await reopenSignal(harness, directory, policy, scope, item, authority?.ledger);
				if (source.kind !== "available") continue;
				checks.set(item.id, () => source.allowed() && source.verify());
				if (checks.size === batchSize) break;
			}
			const claimed = await root.commit(async (tx) => {
				if (
					signal?.aborted ||
					(await tx.scanTasks({ status: "running" }, 1)).items.length ||
					(await tx.scanTasks({ status: "pending" }, 1)).items.length
				)
					return;
				const queue = await tx.doc(PendingEvolution);
				const index = queue.scopes.findIndex((item) => scopeKey(item) === key);
				if (index < 0) return;
				const state = await tx.doc(Evolution, key, null);
				if (
					state.revision !== snapshot.revision ||
					state.signals.length !== snapshot.signals.length ||
					state.batches.length !== snapshot.batches.length
				)
					return;
				const createdAt = now();
				const waiting = state.signals.filter((item) => item.batch === null && !exclusion(state, item, createdAt));
				const selected = waiting.filter((item) => checks.get(item.id)?.());
				if (signal?.aborted || (checks.size === batchSize && selected.length < batchSize)) return;
				if (selected.length < batchSize || waiting.length < batchSize * 2) queue.scopes.splice(index, 1);
				if (selected.length < batchSize) return;
				const batch = state.batches.length;
				const taskId = await tx.createTask(
					task,
					{
						scope: { ...scope },
						batch,
						generation: state.generation,
					},
					{ ownership: { kind: "conversation" } },
				);
				for (const item of selected) item.batch = batch;
				state.batches.push({
					taskId,
					signalIds: selected.map((item) => item.id),
					createdAt,
					state: { kind: "queued" },
				});
				return taskId;
			}, context);
			if (claimed !== undefined) return claimed;
		}
	}

	function preflight(scope: ProjectScope, holdout: string, action: "commonJsCalls" | "releaseOrder") {
		if (!allowed(scope)) return;
		return checklist(authority, { scope, holdout, action }, directory, now());
	}

	return {
		settings,
		records,
		govern,
		preflight,
		reconcileRevocations,
		admit,
		recordSignal: collectSignal(directory, now),
	};
}
