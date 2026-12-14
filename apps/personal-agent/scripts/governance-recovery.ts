// Kill only workers owned by this probe. Compare parent-side Faux receipts with newly opened Durable state.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { AgentJournal } from "../src/agent/analysis-agent.ts";
import type { ExecutionState } from "../src/analysis/execution.ts";
import type { AnalysisTimeline } from "../src/analysis/trace.ts";
import { withAgent } from "../src/runtime/startup.ts";
import { spawnExperiment } from "./experiment-child.ts";
import type { Observation, Receipt } from "./governance-attempt.ts";

const cases = ["D", "E", "F", "F2", "H"] as const;
type Case = (typeof cases)[number];
const probes: Record<Case, { point: string; requests: number[]; statuses: string[] }> = {
	D: { point: "agent_start", requests: [0, 0], statuses: [] },
	E: { point: "reserved", requests: [0, 2], statuses: ["unknown", "toolUse", "stop"] },
	F: { point: "third_request", requests: [3, 1], statuses: ["toolUse", "toolUse", "unknown", "stop"] },
	F2: { point: "response_received", requests: [2, 1], statuses: ["toolUse", "unknown", "stop"] },
	H: { point: "provider_received", requests: [1, 1, 1, 1, 0], statuses: ["unknown", "unknown", "unknown", "unknown"] },
};

async function workerRun(directory: string, analysisId: string, point: string, snapshot?: string) {
	const args = [directory, analysisId, point];
	if (snapshot) args.push(snapshot);
	let timedOut = false;
	const worker = spawnExperiment("governance-attempt.ts", args, () => {
		timedOut = true;
	});
	const { child } = worker;
	const receipts: Receipt[] = [];
	let observed: Observation | undefined;
	child.on("message", (message: Observation | Receipt) => {
		if (message.kind === "receipt") {
			receipts.push(message);
			return;
		}
		observed = message;
		if (message.kind === "boundary") child.kill("SIGKILL");
	});
	try {
		await worker.closed;
	} finally {
		await worker.cleanup();
	}
	assert(!timedOut, "Child timeout");
	assert(observed, worker.stderr() || "Missing observation");
	const killed = point !== "resume" && point !== "revoked";
	assert.equal(observed.kind, killed ? "boundary" : "finished", worker.stderr());
	assert.equal(observed.point, point);
	assert.equal(child.signalCode, killed ? "SIGKILL" : null, worker.stderr());
	assert.equal(child.exitCode, killed ? null : 0, worker.stderr());
	const opened = ["guard_acquiring", "guard_acquired", "storage_opened", "harness_ready"];
	assert.deepEqual(observed.lifecycle, killed ? opened : [...opened, "harness_closed", "guard_released"]);
	assert.equal(observed.httpRequests, 0);
	const { before, phases, snapshotReads, httpRequests, denials } = observed;
	return {
		pid: child.pid,
		signal: child.signalCode,
		point,
		...before,
		phases,
		snapshotReads,
		httpRequests,
		denials,
		providerRequests: receipts.length,
		receipts,
	};
}

type WorkerRun = Awaited<ReturnType<typeof workerRun>>;

export async function runRecoveryCase(id: Case) {
	const directory = await mkdtemp(join(tmpdir(), "governance-recovery-"));
	try {
		const analysisId = `recovery-${id}`;
		const { point, requests, statuses } = probes[id];
		const runs: WorkerRun[] = [];
		for (let i = 0; i < requests.length; i++) {
			const target = i < requests.length - 1 ? point : id === "D" ? "revoked" : "resume";
			const run = await workerRun(directory, analysisId, target, runs[0]?.snapshot);
			runs.push(run);
			assert.equal(run.taskId, runs[0].taskId);
			assert.equal(run.snapshot, runs[0].snapshot);
			assert.equal(run.traceId, runs[0].traceId);
			assert.equal(run.deadline, runs[0].deadline);
			assert.equal(run.restarts, i);
			assert.equal(run.providerRequests, requests[i]);
			assert.equal(run.denials > 0, target === "revoked");
			if (i === 0) continue;

			assert.equal(run.checkpoint, "agent_analysis");
			assert.equal(run.phases[0], run.checkpoint);
			assert.deepEqual(run.evidence, id === "F" ? [] : ["read_dependency", "load_releases"]);
			const interrupted = id === "H" ? i : statuses.indexOf("unknown") + 1;
			const prior = statuses.slice(0, interrupted);
			if (interrupted > 0) prior[interrupted - 1] = "reserved";
			assert.deepEqual(run.statuses, prior);
		}
		const [first] = runs;
		const resumed = runs[runs.length - 1];
		// Positive control for the same real readFileSync probe used in the revoked worker.
		assert(first.snapshotReads > 0);
		if (id === "D") assert.equal(resumed.snapshotReads, 0);
		if (id === "F" || id === "F2") {
			assert.equal(resumed.queries, 1);
			assert.partialDeepStrictEqual(resumed.receipts[0], { lock: true, release: true, query: true });
		}

		return await withAgent(
			directory,
			async (host) => {
				const tasks = await host.harness.commit((tx) => tx.scanTasks({}, 2), context);
				assert.equal(tasks.items.length, 1);
				const saved = await host.lookupAnalysis("demo", analysisId);
				assert(saved?.input.agent && saved.journal && saved.execution);
				assert.equal(saved.taskId, tasks.items[0].id);
				assert.equal(String(saved.taskId), first.taskId);
				assert.equal(saved.input.projectSnapshotRef, first.snapshot);
				assert.equal(saved.state.status, "terminal");
				const { outcome } = saved.state;
				const limit = saved.input.agent.maxModelAttempts;
				assert.equal(limit, 4);
				const providerRequests = runs.reduce((n, r) => n + r.providerRequests, 0);
				const { journal, report, execution } = saved;
				assert.equal(execution.traceId, first.traceId);
				assert.equal(execution.deadline, first.deadline);
				assert(execution.deadline !== undefined);
				assert.equal(execution.deadline - execution.createdAt, saved.input.agent.taskTimeoutMs);
				const { attempts, executions, modelTools, preparation } = reconcile(id, runs, execution, journal);
				assert.equal(attempts.length, providerRequests + (id === "E" ? 1 : 0));
				assert(attempts.length <= limit);

				if (id === "D" || id === "H") {
					assert.equal(outcome.status, "failed");
					assert.equal(journal.stop, id === "D" ? "scope_denied" : "model_budget_exhausted");
					if (id === "D") assert.partialDeepStrictEqual(outcome.error.detail, { code: journal.stop });
					assert.equal(report, undefined);
					assert.deepEqual(
						saved.evidence.map((e) => e.kind),
						resumed.evidence,
					);
				} else {
					assert.equal(outcome.status, "completed");
					assert.equal(report?.taskId, saved.taskId);
					assert.equal(report?.reportId, outcome.result.reportId);
					assert.equal(report?.impact.kind, "affected");
					assert.equal(report?.analysis?.attempts, attempts.length);
					assert.equal(journal.facts.queries.length, 1);
					assert.equal(journal.preparation.length + journal.calls.length, 3);
				}
				const revoked = runs.filter((r) => r.point === "revoked");
				const timeline = await host.traceAnalysis("demo", analysisId);
				assert.equal(!!timeline, id !== "D");
				return {
					case: id,
					point,
					taskId: first.taskId,
					traceId: execution.traceId,
					trace: timeline ? verifyTrace(timeline, runs, execution, journal) : undefined,
					analysisId,
					limit,
					providerRequests,
					restarts: resumed.restarts,
					remainingAtRestart: runs.slice(1).map((r) => limit - r.statuses.length),
					attempts,
					modelTools,
					preparation,
					statuses: attempts.map((a) => a.status),
					unknown: attempts.filter((a) => a.settlement === "unknown").length,
					unauthorizedReads: revoked.reduce((n, r) => n + r.snapshotReads, 0),
					unauthorizedHttp: revoked.reduce((n, r) => n + r.httpRequests, 0),
					runs: runs.map((run, i) => ({ ...run, executionId: executions[i] })),
					outcome: outcome.status,
					reason: journal.stop,
					reports: report ? 1 : 0,
				};
			},
			id === "D" ? { tools: { authorize: () => false } } : {},
		);
	} finally {
		await rm(directory, { recursive: true, force: true, maxRetries: 3 });
	}
}

// Match each prior open to the final committed IDs, including attempts whose replies never survived.
function reconcile(id: Case, runs: WorkerRun[], execution: ExecutionState, journal: AgentJournal) {
	const executions = execution.runs.map((r) => r.id);
	assert.equal(executions.length, runs.length);
	assert.equal(new Set(executions).size, runs.length);
	for (const [i, run] of runs.entries()) {
		assert.deepEqual(run.previousExecutions, executions.slice(0, i));
		assert.equal(execution.runs[i].phase, run.checkpoint);
		assert.equal(execution.runs[i].restarts, run.restarts);
	}
	const attempts = journal.attempts.map(
		({ attemptId, number, run, executionId, status, settlement, delivery, retryOf, retryReason }) => ({
			attemptId,
			number,
			run,
			executionId,
			status,
			settlement,
			delivery,
			retryOf,
			retryReason,
		}),
	);
	assert.deepEqual(
		attempts.map((a) => a.status),
		probes[id].statuses,
	);
	const ids = attempts.map((a) => a.attemptId);
	assert(ids.every((id) => id.length > 0));
	assert.equal(new Set(ids).size, ids.length);
	for (const run of runs) assert.deepEqual(run.attemptIds, ids.slice(0, run.statuses.length));
	for (const [i, attempt] of attempts.entries()) {
		assert.equal(attempt.number, i + 1);
		assert.equal(attempt.executionId, executions[attempt.run - 1]);
		assert.equal(attempt.settlement, attempt.status === "unknown" ? "unknown" : "settled");
		assert.equal(attempt.delivery, attempt.status === "unknown" ? "unknown" : "sent");
		const retry = attempts[i - 1]?.status === "unknown";
		assert.equal(attempt.retryOf, retry ? ids[i - 1] : undefined);
		assert.equal(attempt.retryReason, retry ? "interrupted_request" : undefined);
		assert.equal(journal.attempts[i].usage, undefined);
	}
	const modelTools = journal.calls.map(({ id, tool, source, attempt }) => ({
		id,
		tool,
		source,
		attemptId: ids[attempt - 1],
	}));
	assert(modelTools.every((call) => call.attemptId && call.source === "executed"));
	const preparation = journal.preparation.map(({ tool, executionId, status }) => ({ tool, executionId, status }));
	assert(preparation.every((call) => call.executionId === executions[0] && call.status === "ok"));
	return { attempts, executions, modelTools, preparation };
}

// Compare observable spans with actual phase starts. A killed invocation has no final span.
function verifyTrace(trace: AnalysisTimeline, runs: WorkerRun[], execution: ExecutionState, journal: AgentJournal) {
	assert.equal(trace.traceId, execution.traceId);
	assert.deepEqual(trace.runs, execution.runs);
	assert.equal(trace.recoveries, runs.length - 1);
	assert.deepEqual(
		trace.attempts.map((a) => a.attemptId),
		journal.attempts.map((a) => a.attemptId),
	);
	assert.equal(trace.tools.length, journal.calls.length + journal.preparation.length);
	for (const tool of trace.tools) {
		assert(tool.evidenceRef);
		if (tool.attemptId === null) assert.equal(tool.executionId, execution.runs[0].id);
		else {
			const attempt = journal.attempts.find((a) => a.attemptId === tool.attemptId);
			assert(attempt);
			assert.equal(tool.executionId, attempt.executionId);
		}
	}
	assert.equal(trace.budget.tokens.total, null);
	assert.equal(trace.budget.unknown, journal.attempts.filter((a) => a.settlement === "unknown").length);
	assert.equal(trace.observation, "recorded");
	const ended = trace.phases.filter((span) => span.phase === "agent_analysis");
	assert.equal(ended.length, 1);
	assert.equal(ended[0].executionId, execution.runs.at(-1)?.id);
	const missing = runs.flatMap((run, i) =>
		run.phases.filter(
			(phase) => !trace.phases.some((span) => span.phase === phase && span.executionId === execution.runs[i].id),
		),
	);
	return {
		phaseStarts: runs.reduce((n, run) => n + run.phases.length, 0),
		missingPhaseSpans: missing,
		recoveries: trace.recoveries,
		confirmedSent: trace.budget.sent,
		unknownDelivery: trace.budget.unknownDelivery,
	};
}

export async function runGovernanceRecovery() {
	const results = [];
	for (const id of cases) results.push(await runRecoveryCase(id));
	return results;
}

if (import.meta.main) {
	const filter = process.argv[2];
	const id = cases.find((candidate) => candidate === filter);
	if (filter && !id) throw new Error("Expected D, E, F, F2 or H");
	const results = id ? [await runRecoveryCase(id)] : await runGovernanceRecovery();
	console.log(JSON.stringify({ provider: "faux", results }, null, 2));
}
