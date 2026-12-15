// F07 compares two restarts of one interrupted task. Only the disposable copy repeats committed reads.
import assert from "node:assert/strict";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { releaseSource } from "../../src/analysis/agent-phase.ts";
import { requireAccess, taskContext } from "../../src/analysis/execution.ts";
import { findUsage } from "../../src/analysis/impact.ts";
import { extractChangesFromReleases } from "../../src/analysis/snapshots.ts";
import { AnalysisRecords, type Evidence } from "../../src/analysis/task.ts";
import type { Agent } from "../../src/runtime/startup.ts";
import { fetchReleaseRange } from "../../src/tools/fetch-release-range.ts";
import { readDependency } from "../../src/tools/read-dependency.ts";
import { observeTool, type ToolTrace } from "../../src/tools/trace.ts";
import type { WorkbenchHost } from "../../src/web/offline.ts";
import { isolated } from "../proactive-fixtures.ts";
import { checkFrozen, checkSingle, evidence, tools } from "./assertions.ts";
import { attempt, recoveryTimes } from "./process.ts";
import type { Run, Sample } from "./protocol.ts";

export async function checkpoint(run: Run, directory: string): Promise<void> {
	const { faultPoint } = run;
	const agent = faultPoint === "prepared" || faultPoint === "agent_analysis";
	const path = agent
		? ["read_dependency", "load_releases", "agent_analysis", "assess_impact", "finalize"]
		: [...evidence, "finalize"];
	const cut = path.indexOf(faultPoint === "prepared" ? "load_releases" : faultPoint) + 1;
	assert(cut > 0 && cut < path.length);
	const start = await attempt(run, directory, "start", faultPoint);
	const hit = start.boundary;
	assert(hit && start.before && !start.before.tasks.length);
	assert.deepEqual(phases(start, hit.taskId), path.slice(0, cut));
	assert.equal(start.phases.at(-1)?.next, path[cut]);

	await isolated(async (root) => {
		// All handles were torn down by the OS. Include the WAL before either writer opens the session.
		const copy = join(root, "control");
		await cp(directory, copy, { recursive: true, force: false, errorOnExist: true });
		const b = await attempt(run, directory, "recover");
		const timing = recoveryTimes(run.attempts[0], run.attempts[1]);
		run.details = { timing };
		const a = await attempt(run, copy, "replay");
		assert(a.before && b.before && a.after && b.after);
		assert.deepEqual(a.before, b.before);
		const [prior] = b.before.tasks;
		checkSingle(run, b.before, path[cut]);
		assert.equal(b.before.subscriptionId, start.before?.subscriptionId);
		assert.equal(prior.taskId, hit.taskId);
		assert.equal(prior.input.analysisId, hit.analysisId);
		assert.equal(prior.trigger?.releaseId, hit.releaseId);
		assert.equal(prior.restarts, 1);
		assert.equal(prior.input.agent?.provider, agent ? "faux" : undefined);
		assert.equal(start.requests, faultPoint === "agent_analysis" ? 2 : 0);
		assert.equal(prior.attempts.length, start.requests);
		// Model-selected tools are journaled separately from the host's AnalysisTrace.tool events.
		const prefix = [...start.tools, ...(prior.calls ?? []).filter((c) => c.source === "executed").map((c) => c.tool)];
		const count = prior.evidence?.includes("find_usage") ? 3 : Math.min(cut, 2);
		assert.deepEqual(prefix, tools.slice(0, count));

		function measure(sample: Sample, index: number) {
			const { before, after, extra } = sample;
			assert(before && after && extra?.report);
			checkFrozen(before, after);
			checkSingle(run, after);
			assert.deepEqual(phases(sample, prior.taskId), path.slice(cut));
			assert.deepEqual(
				sample.scans.map((s) => [s.kind, s.duplicates, s.created.length]),
				[["checked", 1, 0]],
			);
			const [task] = after.tasks;
			assert.deepEqual(
				task.execution?.runs.map((r) => r.phase),
				["read_dependency", path[cut]],
			);
			assert.equal(task.attempts.length, agent ? 2 : 0);
			assert(task.attempts.every((a) => a.settlement === "settled" && a.delivery === "sent"));
			assert.equal(start.requests + sample.requests, task.attempts.length);
			assert.deepEqual(
				task.calls ?? [],
				agent ? [{ tool: "find_symbol_usage", status: "ok", source: "executed" }] : [],
			);
			assert.deepEqual(task.calls?.slice(0, prior.calls?.length), prior.calls);
			// The child transports raw facts from the fixed synthetic fixture through its JSON observation.
			assert(Array.isArray(extra.evidence) && Array.isArray(extra.prefix));
			assert.deepEqual(
				extra.prefix.map((e: Evidence) => e.kind),
				prior.evidence,
			);
			assert.deepEqual(extra.evidence.slice(0, extra.prefix.length), extra.prefix);
			const newCalls = (task.calls ?? []).slice(prior.calls?.length ?? 0);
			const reads = [...sample.tools, ...newCalls.filter((c) => c.source === "executed").map((c) => c.tool)];
			assert.deepEqual(reads, sample === a ? tools : tools.slice(prefix.length));
			return {
				facts: facts(extra.evidence),
				metrics: {
					...counts(reads, sample.requests),
					repeated: reads.filter((tool) => prefix.includes(tool)).length,
					timing: recoveryTimes(run.attempts[0], run.attempts[index]),
				},
			};
		}

		const { metrics: B, facts: resumed } = measure(b, 1);
		const { metrics: A, facts: reread } = measure(a, 2);
		assert.deepEqual(a.after.inbox, b.after.inbox);
		assert.deepEqual(a.extra?.report, b.extra?.report);
		assert.deepEqual(a.extra?.prefix, b.extra?.prefix);
		assert.deepEqual(reread, resumed);
		const reduction = A.repeated ? (A.repeated - B.repeated) / A.repeated : null;
		run.details = {
			timing,
			checkpoint: prior.checkpoint,
			reused: prior.evidence,
			phases: phases(b, prior.taskId),
			before: counts(prefix, start.requests),
			pair: { A, B, sameResult: true, reduction },
		};
	});
}

function phases(sample: Sample, id: number) {
	assert(sample.phases.every((p) => p.taskId === id));
	const started = sample.phases.filter((p) => p.kind === "phase_started").map((p) => p.phase);
	assert.deepEqual(
		sample.phases.filter((p) => p.kind === "committed").map((p) => p.phase),
		started,
	);
	return started;
}

function counts(reads: string[], requests: number) {
	return {
		read_dependency: reads.filter((tool) => tool === "read_dependency").length,
		fetch_release_range: reads.filter((tool) => tool === "fetch_release_range").length,
		find_symbol_usage: reads.filter((tool) => tool === "find_symbol_usage").length,
		requests,
	};
}

// Compare all facts except the two clocks that a new physical read necessarily samples again.
function facts(entries: Evidence[]) {
	return entries.map(({ kind, value }) => {
		if (kind === "read_dependency") {
			const { collectedAt: _time, ...evidence } = value.evidence;
			return { kind, value: { ...value, evidence } };
		}
		if (kind === "find_usage")
			return { kind, value: { ...value, queries: value.queries.map(({ collectedAt: _time, ...query }) => query) } };
		return { kind, value };
	});
}

// Called with scheduling paused. Neither branch writes evidence, changes a checkpoint or refunds an attempt.
export async function replay(agent: Agent, host: WorkbenchHost, sample: Sample, role: string) {
	assert(sample.before?.tasks.length === 1 && sample.before.scheduling === "paused");
	const [{ taskId, input, execution }] = sample.before.tasks;
	assert(execution && input.source === "offline");
	const ctx = taskContext(agent.directory, input, host.tools, execution);
	requireAccess(ctx, true);
	const saved = await agent.harness.snapshot(AnalysisRecords, String(taskId), context);
	assert(saved);
	sample.extra = { prefix: saved.evidence };
	if (role === "recover") return;
	assert.equal(role, "replay");
	const trace: ToolTrace[] = [];
	sample.extra.reads = trace;
	function observe(event: ToolTrace) {
		trace.push(event);
		sample.tools.push(event.toolName);
	}
	const { packageName, targetVersion } = input;
	const dependency = await observeTool("read_dependency", () => readDependency({ packageName }, ctx), observe);
	assert.equal(dependency.kind, "ok");
	const fresh: Evidence[] = [{ kind: "read_dependency", value: dependency }];
	const [, release, extracted, usage] = saved.evidence;
	if (release) {
		const source = releaseSource(input, host.tools);
		const range = await observeTool(
			"fetch_release_range",
			() => fetchReleaseRange({ packageName, targetVersion }, ctx, dependency, source),
			observe,
		);
		assert.equal(range.kind, "ok");
		fresh.push({ kind: "load_releases", value: range });
		if (extracted) {
			assert.equal(extracted.kind, "extract_changes");
			// Hold the verified model proposal fixed. Only the rules path recomputes extraction.
			const changes = input.agent ? extracted.value : extractChangesFromReleases(agent.directory, input, range);
			fresh.push({ kind: "extract_changes", value: changes });
			if (usage) fresh.push({ kind: "find_usage", value: await findUsage(ctx, changes, observe) });
		}
	}
	assert.deepEqual(facts(fresh), facts(saved.evidence));
	assert.deepEqual(await agent.harness.snapshot(AnalysisRecords, String(taskId), context), saved);
}
