// All mutating operations here run on the current Durable transaction draft, before external I/O.
import type { AnalysisRecord } from "../analysis/task.ts";
import { AnalysisError } from "../tools/protocol.ts";
import type { AgentCheckpoint, AgentJournal } from "./analysis-agent.ts";
import type { buildContext } from "./context.ts";
import type { ModelSettings } from "./model.ts";

export type Attempt = {
	attemptId: string;
	executionId: string;
	run: number;
	number: number;
	startedAt: string;
	endedAt?: string;
	inputBytes: number;
	injected: ReturnType<typeof buildContext>["summary"];
	status: "reserved" | "unknown" | "stop" | "toolUse" | "error" | "aborted" | "length" | "timeout" | "not_sent";
	settlement: "reserved" | "settled" | "unknown";
	delivery: "sent" | "not_sent" | "unknown";
	retryOf?: string;
	retryReason?: "interrupted_request" | "interrupted_phase";
	durationMs?: number;
	firstResponseMs?: number;
	firstTextMs?: number;
	httpStatus?: number;
	usage?: { input: number; output: number; total: number; cachedInput?: number; reasoning?: number };
};

export function reserveAttempt(journal: AgentJournal, config: ModelSettings, entry: Attempt) {
	const { attempts } = journal;
	if (attempts.length >= config.maxModelAttempts) throw new AnalysisError("unavailable", "model_budget_exhausted");
	if (
		entry.number !== attempts.length + 1 ||
		entry.settlement !== "reserved" ||
		entry.status !== "reserved" ||
		attempts.some((a) => a.attemptId === entry.attemptId || a.settlement === "reserved")
	)
		throw new AnalysisError("request_conflict", "reservation_conflict");
	attempts.push(entry);
}

export function settleAttempt(journal: AgentJournal, entry: Attempt) {
	const i = entry.number - 1;
	const prior = journal.attempts[i];
	if (!prior || prior.attemptId !== entry.attemptId || entry.settlement === "reserved" || entry.status === "reserved")
		throw new AnalysisError("request_conflict", "invalid_settlement");
	// Only the outcome can change. The reservation owns the identity, provenance and input summary.
	const { settlement, status, delivery, usage, durationMs, firstResponseMs, firstTextMs, httpStatus, endedAt } = entry;
	if (prior.settlement !== "reserved") {
		if (
			prior.settlement !== settlement ||
			prior.status !== status ||
			prior.delivery !== delivery ||
			prior.usage?.input !== usage?.input ||
			prior.usage?.output !== usage?.output ||
			prior.usage?.total !== usage?.total ||
			prior.usage?.cachedInput !== usage?.cachedInput ||
			prior.usage?.reasoning !== usage?.reasoning ||
			prior.durationMs !== durationMs ||
			prior.firstResponseMs !== firstResponseMs ||
			prior.firstTextMs !== firstTextMs ||
			prior.httpStatus !== httpStatus ||
			prior.endedAt !== endedAt
		)
			throw new AnalysisError("request_conflict", "settlement_conflict");
		return;
	}
	journal.attempts[i] = {
		...prior,
		settlement,
		status,
		delivery,
		...(usage && { usage }),
		...(durationMs !== undefined && { durationMs }),
		...(firstResponseMs !== undefined && { firstResponseMs }),
		...(firstTextMs !== undefined && { firstTextMs }),
		...(httpStatus !== undefined && { httpStatus }),
		...(endedAt && { endedAt }),
	};
}

// Compare the revision for every write, including tool evidence and phase transitions. A stale loop may
// neither spend the last slot twice nor overwrite an already settled attempt with an older snapshot.
export function publishJournal(
	record: AnalysisRecord,
	config: ModelSettings,
	proposal: AgentJournal,
	point?: AgentCheckpoint,
) {
	const current = record.journal;
	const before = current?.attempts.length ?? 0;
	const used = (current?.calls.length ?? 0) + (current?.preparation.length ?? 0);
	const addingTool = point === "tool_execution_start" || point === "preparing";
	const reserving = point === "reserved";
	if (addingTool && used >= config.maxToolCalls) throw new AnalysisError("unavailable", "tool_budget_exhausted");
	if (reserving && before >= config.maxModelAttempts) throw new AnalysisError("unavailable", "model_budget_exhausted");
	if (
		(addingTool || reserving) &&
		(record.execution?.deadline === undefined || record.execution.deadline <= Date.now())
	)
		throw new AnalysisError("timeout", "task_timeout");
	if (
		(current?.revision ?? 0) !== proposal.revision ||
		proposal.calls.length + proposal.preparation.length !== used + Number(addingTool) ||
		proposal.attempts.length !== before + Number(reserving)
	)
		throw new AnalysisError("request_conflict", "stale_journal");
	const entry = proposal.attempts.at(-1);
	if (reserving || point === "settled") {
		if (!current || !entry) throw new AnalysisError("request_conflict", "missing_reservation");
		if (reserving) reserveAttempt(current, config, entry);
		else settleAttempt(current, entry);
	}
	record.journal = { ...proposal, revision: proposal.revision + 1, attempts: current?.attempts ?? [] };
}

export function tokenTotals(attempts: Attempt[]) {
	let input = 0,
		output = 0,
		known = 0;
	for (const { usage } of attempts)
		if (usage) {
			input += usage.input;
			output += usage.output;
			known++;
		}
	return {
		known,
		missing: attempts.length - known,
		input: known ? input : null,
		output: known ? output : null,
		total: known ? input + output : null,
	};
}
