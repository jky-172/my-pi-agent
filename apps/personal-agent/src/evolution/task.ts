// Durable checkpoints separate candidate preparation from its single audit settlement.
import { createHash } from "node:crypto";
import { defineTask, type Harness, type PhaseHandler } from "@earendil-works/pi-durable";
import { compile, int, obj, type Static, str } from "@earendil-works/pi-schema";
import type { ToolPolicy } from "../analysis/task.ts";
import { AnalysisError, packageNameSchema } from "../tools/protocol.ts";
import type { Ledger } from "./holdouts.ts";
import { type Decision, Evolution, exclusion, type Signal, scopeKey } from "./registry.ts";
import { comparePersonal } from "./replay.ts";
import { reopenSignal } from "./signals.ts";

const schema = obj({
	scope: obj({ ownerId: str({ minLength: 1 }), projectId: str({ minLength: 1 }), packageName: packageNameSchema }),
	batch: int({ minimum: 0 }),
	generation: int({ minimum: 1 }),
});
const input = compile(schema);
type Input = Static<typeof schema>;
type Checkpoint = { phase: "prepare" } | { phase: "decide" };
type Handler = PhaseHandler<Input, Checkpoint, Checkpoint, Decision, object>;
export const evolutionTaskKind = "personal.evolution-review";

export function validateEvolutionInput(raw: unknown) {
	if (!input.check(raw)) throw new AnalysisError("invalid_input", "invalid_evolution_input");
	return raw;
}

export function createEvolutionTask(
	directory: string,
	policy: ToolPolicy,
	getHarness: () => Harness,
	now: () => number,
	ledger?: Ledger,
) {
	return defineTask<Input, Checkpoint, Decision>({
		name: evolutionTaskKind,
		version: 1,
		initial: () => ({ phase: "prepare" }),
		phases: {
			prepare: stage("prepare"),
			decide: stage("decide"),
		},
		abort: (task, runtime, context) =>
			runtime.commit(async (tx) => {
				const { scope, batch } = validateEvolutionInput(task.input);
				const row = (await tx.doc(Evolution, scopeKey(scope), null)).batches[batch];
				if (row?.taskId !== task.id) throw new Error("missing_evolution_batch");
				if (row.state.kind !== "settled")
					row.state = { kind: "settled", decision: { kind: "skipped", reason: "cancelled" }, settledAt: now() };
				return { status: "terminal", outcome: { status: "aborted" } };
			}, context),
	});

	function stage(phase: Checkpoint["phase"]): Handler {
		return async (task, runtime, context) => {
			const value = validateEvolutionInput(task.input);
			const key = scopeKey(value.scope);
			const state = await runtime.snapshot(Evolution, key, context);
			const batch = state?.batches[value.batch];
			if (!state || batch?.taskId !== task.id) throw new Error("missing_evolution_batch");
			const signals = batch.signalIds.map((id) => {
				const signal = state.signals.find((row) => row.id === id && row.batch === value.batch);
				if (!signal) throw new Error("missing_evolution_signal");
				return signal;
			});
			const alreadyExcluded = signals
				.map((signal) => exclusion(state, signal, now()))
				.find((reason) => reason !== undefined);
			const sources = alreadyExcluded
				? []
				: await Promise.all(
						signals.map((signal) => reopenSignal(getHarness(), directory, policy, value.scope, signal, ledger)),
					);
			const ready = sources.filter((source) => source.kind === "available");
			let decision: Decision;
			if (phase === "decide") {
				const receipt = batch.state;
				decision =
					receipt.kind === "sealed" && receipt.inputPin === pin(value, signals, receipt.decision)
						? receipt.decision
						: { kind: "skipped", reason: "seal_drift" };
			} else {
				// Never re-run a sealed comparison when Durable resumes at decide.
				runtime.signal.throwIfAborted();
				decision =
					ready.length === signals.length &&
					ready.every((source) => source.allowed()) &&
					signals.every((signal) => !exclusion(state, signal, now()))
						? comparePersonal(
								directory,
								signals,
								ready.map((source) => source.original),
							)
						: { kind: "skipped", reason: "source_unavailable" };
			}
			await runtime.commit(
				async (tx) => {
					const current = await tx.doc(Evolution, key, null);
					const row = current.batches[value.batch];
					if (row.taskId !== task.id) throw new Error("missing_evolution_batch");
					for (const [i, id] of row.signalIds.entries()) {
						const signal = current.signals.find((signal) => signal.id === id && signal.batch === value.batch);
						if (!signal) throw new Error("missing_evolution_signal");
						if (signal.generation !== value.generation || signals[i]?.id !== id) {
							decision = { kind: "skipped", reason: "seal_drift" };
							break;
						}
						const reason = exclusion(current, signal, now()) ?? alreadyExcluded;
						const source = sources[i];
						if (reason) decision = { kind: "skipped", reason };
						else if (!source || source.kind === "source_unavailable" || !source.allowed())
							decision = { kind: "skipped", reason: "source_unavailable" };
						else if (source.kind === "replay_missing" || !source.verify())
							decision = { kind: "skipped", reason: "replay_missing" };
						else continue;
						break;
					}
					runtime.signal.throwIfAborted();
					if (phase === "prepare") {
						row.state = { kind: "sealed", decision, inputPin: pin(value, signals, decision) };
						return { status: "running", checkpoint: { phase: "decide" } };
					}
					row.state = { kind: "settled", decision, settledAt: now() };
					return { status: "terminal", outcome: { status: "completed", result: decision } };
				},
				context,
				{ persistence: { kind: "immediate" } },
			);
		};
	}
}

function pin(input: Input, signals: Signal[], decision: Decision) {
	const provenance = signals.map(
		({
			id,
			reportId,
			snapshot,
			releaseId,
			generation,
			skillVersion,
			extractorVersion,
			ruleVersion,
			feedbackType,
			gap,
			createdAt,
			expiresAt,
		}) => [
			id,
			reportId,
			snapshot,
			releaseId,
			generation,
			skillVersion,
			extractorVersion,
			ruleVersion,
			feedbackType,
			gap,
			createdAt,
			expiresAt,
		],
	);
	return createHash("sha256")
		.update(JSON.stringify([input, "M0", "P0", provenance, decision]))
		.digest("hex");
}
