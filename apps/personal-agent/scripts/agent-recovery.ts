// Kill at observable boundaries, reopen the same SQLite state, then inspect it after both children exit.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { withAgent } from "../src/runtime/startup.ts";
import { readRelease } from "../src/tools/fetch-release-range.ts";
import type { AgentAttempt } from "./agent-attempt.ts";
import { spawnExperiment } from "./experiment-child.ts";

export const probes = [
	{ id: "A", point: "agent_start", limit: 4, requests: [0, 2] },
	{ id: "B", point: "provider_received", limit: 4, requests: [1, 2] },
	{ id: "B1", point: "provider_received", limit: 1, requests: [1, 0] },
	{ id: "C1", point: "load_releases", limit: 4, requests: [0, 1] },
	{ id: "C2", point: "tool_execution_end", limit: 4, requests: [1, 1] },
	{ id: "D", point: "agent_analysis", limit: 4, requests: [2, 0] },
	{ id: "E", point: "finalize", limit: 4, requests: [2, 0] },
] as const;
type Probe = (typeof probes)[number];

async function attempt(directory: string, probe?: Probe) {
	let timedOut = false;
	const args = probe ? [directory, probe.point, String(probe.limit)] : [directory, "resume"];
	const worker = spawnExperiment("agent-attempt.ts", args, () => {
		timedOut = true;
	});
	const { child } = worker;
	let observed: AgentAttempt | undefined;
	child.on("message", (data: AgentAttempt) => {
		observed = data;
		if (data.point) child.kill("SIGKILL");
	});
	try {
		await worker.closed;
	} finally {
		await worker.cleanup();
	}
	assert(!timedOut, "Child timeout");
	assert(observed?.before, worker.stderr() || "Missing IPC observation");
	assert.equal(observed.point, probe?.point);
	assert.equal(child.signalCode, probe ? "SIGKILL" : null, worker.stderr());
	assert.equal(child.exitCode, probe ? null : 0, worker.stderr());
	const opened = ["guard_acquiring", "guard_acquired", "storage_opened", "harness_ready"];
	assert.deepEqual(observed.lifecycle, probe ? opened : [...opened, "harness_closed", "guard_released"]);
	const { before, providerRequests, githubRequests, phases, programTools } = observed;
	return {
		before,
		run: { pid: child.pid, signal: child.signalCode, providerRequests, githubRequests, phases, programTools },
	};
}

const evidence = ["read_dependency", "load_releases", "extract_changes", "find_usage", "assess_impact"];

export async function runAgentRecovery(probe: Probe) {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-recovery-"));
	try {
		const { before: created, run: killed } = await attempt(directory, probe);
		const { before: recovered, run: resumed } = await attempt(directory);
		assert.equal(created.input.agent?.maxModelAttempts, probe.limit);
		assert.equal(recovered.taskId, created.taskId);
		assert.deepEqual(recovered.input, created.input);
		assert.deepEqual([killed.providerRequests, resumed.providerRequests], probe.requests);
		assert.deepEqual([killed.githubRequests, resumed.githubRequests], [probe.id === "C1" ? 1 : 0, 0]);
		assert.deepEqual(killed.programTools, ["read_dependency", "fetch_release_range"]);
		assert.deepEqual(resumed.programTools, []);
		assert(recovered.state.status === "terminal" || recovered.state.status === "pending");
		const checkpoint = recovered.state.status === "terminal" ? "terminal" : recovered.state.checkpoint.phase;
		assert.equal(checkpoint, probe.id === "E" ? "terminal" : probe.id === "D" ? "assess_impact" : "agent_analysis");
		const reused = recovered.evidence.map((e) => e.kind);
		assert.deepEqual(reused, evidence.slice(0, probe.id === "E" ? 5 : probe.id === "D" ? 4 : 2));
		const prior = recovered.journal;
		const attemptsAtRestart = prior?.attempts.map((a) => a.status) ?? [];
		assert.equal(attemptsAtRestart.length, killed.providerRequests);
		if (probe.point === "provider_received") assert.deepEqual(attemptsAtRestart, ["reserved"]);
		const queriesAtRestart = prior?.facts.queries.length ?? 0;
		if (probe.id === "C2") assert.equal(prior?.facts.queries[0].matches[0].localName, "parseLegacy");
		if (probe.id === "E") assert(recovered.report);
		else assert.equal(recovered.report, undefined);

		return await withAgent(directory, async (agent) => {
			const { ownerId, analysisId } = created.input;
			const saved = await agent.lookupAnalysis(ownerId, analysisId);
			assert(saved?.journal);
			assert.equal(saved.taskId, created.taskId);
			assert.deepEqual(saved.input, created.input);
			assert.deepEqual(saved.evidence.slice(0, reused.length), recovered.evidence);
			assert.equal(saved.state.status, "terminal");
			const {
				journal,
				report,
				state: { outcome },
			} = saved;
			const statuses = journal.attempts.map((a) => a.status);
			assert.equal(statuses.length, killed.providerRequests + resumed.providerRequests);
			assert(statuses.length <= probe.limit);
			if (resumed.providerRequests > 0) {
				const first = journal.attempts[killed.providerRequests];
				assert.equal(first.number, killed.providerRequests + 1);
				assert.partialDeepStrictEqual(first.injected, { locks: 1, releases: 1, queries: queriesAtRestart });
			}
			if (probe.point === "provider_received") {
				assert.deepEqual(journal.attempts[0], { ...prior?.attempts[0], status: "unknown", settlement: "unknown" });
			}
			if (probe.id === "B1") {
				assert.equal(outcome.status, "failed");
				assert.equal(outcome.error.message, "model_budget_exhausted");
				assert.partialDeepStrictEqual(outcome.error.detail, { code: "unavailable", retryable: false });
				assert.equal(journal.stop, outcome.error.message);
				assert.equal(report, undefined);
			} else {
				assert.equal(outcome.status, "completed");
				assert(report?.analysis);
				assert.equal(report.taskId, created.taskId);
				assert.equal(report.reportId, outcome.result.reportId);
				assert.equal(report.analysis.attempts, statuses.length);
				assert.equal(report.impact.kind, probe.id === "C1" ? "uncertain" : "affected");
				assert.deepEqual(
					saved.evidence.map((e) => e.kind),
					evidence,
				);
				if (probe.id === "C1") {
					const range = recovered.evidence.find((e) => e.kind === "load_releases");
					assert(range);
					const refs = range.value.releases.map((r) => r.snapshotRef);
					assert.deepEqual(report.releaseSnapshotRefs, refs);
					assert.equal(readRelease(agent.directory, refs[0]).release.releaseId, 387316667);
				}
				if (probe.id === "C2") assert.deepEqual(journal.facts.queries, prior?.facts.queries);
				if (probe.id === "D" || probe.id === "E") assert.deepEqual(journal, prior);
				if (probe.id === "E") {
					assert.deepEqual(report, recovered.report);
					assert.deepEqual(await agent.submitAnalysis(created.input), {
						taskId: saved.taskId,
						reportId: report.reportId,
					});
				}
			}
			const tasks = await agent.harness.commit((tx) => tx.scanTasks({}, 2), context);
			assert.equal(tasks.items.length, 1);
			assert.equal(tasks.items[0].id, saved.taskId);
			const calls = journal.calls.map(({ tool, source, attempt }) => ({ tool, source, attempt }));
			assert.equal(calls.length, probe.id === "B1" || probe.id === "C1" ? 0 : 1);
			if (calls.length) assert.partialDeepStrictEqual(calls[0], { tool: "find_symbol_usage", source: "executed" });
			return {
				id: probe.id,
				point: probe.point,
				taskId: String(saved.taskId),
				projectId: saved.input.projectId,
				packageName: saved.input.packageName,
				checkpoint,
				reused,
				provider: saved.input.agent?.provider,
				limit: probe.limit,
				killed,
				resumed,
				attemptsAtRestart,
				remainingAtRestart: probe.limit - attemptsAtRestart.length,
				queriesAtRestart,
				queriesAfterRecovery: journal.facts.queries.length,
				statuses,
				calls,
				outcome: outcome.status,
				stop: journal.stop,
				impact: report?.impact.kind,
				tasks: tasks.items.length,
				reports: report ? 1 : 0,
				reportId: report?.reportId,
				releaseSnapshotRefs: report?.releaseSnapshotRefs,
			};
		});
	} finally {
		await rm(directory, { recursive: true, force: true, maxRetries: 3 });
	}
}

if (import.meta.main) {
	const results = [];
	for (const probe of probes) results.push(await runAgentRecovery(probe));
	console.log(JSON.stringify({ transport: "scripted", results }, null, 2));
}
