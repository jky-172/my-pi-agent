// Independent expectations for admission, evidence prefixes and the three distinct inbox outcomes.
import assert from "node:assert/strict";
import { attempt, recoveryTimes } from "./process.ts";
import { plan, type Run, type Sample } from "./protocol.ts";
import type { State } from "./state.ts";

export const evidence = ["read_dependency", "load_releases", "extract_changes", "find_usage", "assess_impact"];
export const tools = ["read_dependency", "fetch_release_range", "find_symbol_usage"];

export function checkFrozen(before: State, after: State) {
	assert.equal(after.subscriptionId, before.subscriptionId);
	for (const prior of before.tasks) {
		const current = after.tasks.find((t) => t.taskId === prior.taskId);
		assert(current);
		assert.deepEqual(current.input, prior.input);
		assert.deepEqual(current.trigger, prior.trigger);
		assert(current.execution && prior.execution);
		const { runs, ...original } = prior.execution;
		const { runs: updated, ...final } = current.execution;
		assert.deepEqual(final, original);
		assert.deepEqual(updated.slice(0, runs.length), runs);
		assert.deepEqual(
			current.attempts.slice(0, prior.attempts.length).map((a) => a.attemptId),
			prior.attempts.map((a) => a.attemptId),
		);
	}
}

export function checkSingle(run: Run, state: State, phase = "completed") {
	const expected = plan.fixtures[run.fixtureId];
	assert.equal(state.tasks.length, 1);
	assert.equal(state.events.length, 1);
	assert.deepEqual(state.schedule?.cursor, { releaseId: expected.id, publishedAt: plan.epoch });
	const [t] = state.tasks;
	assert.deepEqual(state.events[0], { releaseId: expected.id, analysisId: t.input.analysisId, taskId: t.taskId });
	assert.equal(t.input.analysisId, `event_${state.subscriptionId}_${expected.id}`);
	assert.equal(t.input.projectId, expected.project);
	assert.equal(t.input.skillVersion, "static-imports-2");
	assert.equal(t.input.extractorVersion, "rules-2");
	assert.equal(t.input.releaseSnapshotRefs.length, 1);
	assert.deepEqual(t.trigger, {
		subscriptionId: state.subscriptionId,
		releaseId: expected.id,
		ruleVersion: 1,
		rule: { minimumImpact: "high", changeTypes: [run.fixtureId === "filtered" ? "breaking" : "removal"] },
	});
	assert(t.execution);
	assert.deepEqual(t.execution.allowedTools, tools);
	if (t.input.agent) {
		assert.equal(t.input.agent.maxModelAttempts, 4);
		assert.equal(t.input.agent.promptVersion, "upgrade-4");
		assert.equal(t.execution.deadline, t.execution.createdAt + 300000);
	}
	assert.deepEqual(state.missing, []);
	assert(t.attempts.length <= 4);
	if (phase !== "completed") {
		assert.equal(t.status, "pending");
		assert.equal(t.checkpoint, phase);
		const count = phase === "agent_analysis" ? 2 : phase === "finalize" ? 5 : evidence.indexOf(phase);
		assert(count >= 0);
		assert.deepEqual(t.evidence, evidence.slice(0, count));
		assert.equal(t.report, undefined);
		assert.equal(t.decision, undefined);
		assert.deepEqual(state.inbox, []);
		return;
	}
	assert.equal(t.status, "completed");
	assert.deepEqual(t.evidence, evidence);
	const id = `report-${t.taskId}`;
	assert.equal(t.terminalReport, id);
	assert(t.report && t.decision);
	assert.equal(t.report.taskId, t.taskId);
	assert.equal(t.report.analysisId, t.input.analysisId);
	assert.equal(t.report.reportId, id);
	assert.equal(t.report.projectSnapshotRef, t.input.projectSnapshotRef);
	assert.deepEqual(t.report.releaseSnapshotRefs, t.input.releaseSnapshotRefs);
	assert.deepEqual(
		t.report.evidenceRefs,
		evidence.map((kind) => `${t.taskId}/${kind}`),
	);
	assert.equal(t.report.impact.kind, expected.impact);
	if (t.report.impact.kind === "affected")
		assert.partialDeepStrictEqual(t.report.impact.location, {
			file: "src/index.ts",
			line: 1,
			exportName: "parse",
			localName: "parseLegacy",
			importPath: "example-sdk/legacy",
		});
	const decision = {
		kind: expected.decision,
		reason: expected.reason,
		...(expected.decision === "notify" && { notificationId: `notification-${t.taskId}` }),
	};
	assert.deepEqual(t.decision, decision);
	assert.deepEqual(state.inbox, [
		{ ...decision, reportId: id, taskId: t.taskId, releaseId: expected.id, ruleVersion: 1 },
	]);
}
export async function core(run: Run, directory: string) {
	const baseline = run.category === "normal";
	const a = await attempt(run, directory, "start", baseline ? undefined : run.faultPoint);
	const b = baseline ? a : await attempt(run, directory, "recover");
	const { before, after } = b;
	assert(before && after);
	if (!baseline) run.details = { timing: recoveryTimes(run.attempts[0], run.attempts[1]) };
	const first = a.before;
	assert(first);
	assert.equal(before.subscriptionId, first.subscriptionId);
	assert.equal(first.tasks.length, 0);
	checkFrozen(before, after);
	checkSingle(run, after);
	const [task] = after.tasks;
	assert(task.input.agent);
	assert.equal(task.attempts.length, 2);
	assert(task.attempts.every((a) => a.settlement === "settled"));
	assert.deepEqual(task.calls, [{ tool: "find_symbol_usage", status: "ok", source: "executed" }]);
	assert.equal(
		run.attempts.reduce((n, a) => n + (a.sample?.requests ?? 0), 0),
		2,
	);
	assert.deepEqual(
		run.attempts.flatMap((a) => a.sample?.tools ?? []),
		tools.slice(0, 2),
	);
	if (baseline) return;
	const hit = a.boundary;
	assert(hit);
	assert.equal(hit.analysisId, task.input.analysisId);
	assert.equal(hit.releaseId, task.trigger?.releaseId);
	assert.equal(b.scans.length, 1);
	assert.equal(b.scans[0].kind, "checked");
	assert.equal(b.scans[0].duplicates, Number(run.scenario !== "F01"));
	assert.equal(b.scans[0].created.length, Number(run.scenario === "F01"));
	if (run.scenario !== "F01") assert.equal(hit.taskId, task.taskId);
	const phases = (s: Sample) => s.phases.filter((e) => e.kind === "phase_started").map((e) => e.phase);
	switch (run.scenario) {
		case "F01":
			assert.deepEqual(before.tasks, []);
			assert.deepEqual(before.events, []);
			assert.deepEqual(before.inbox, []);
			assert.deepEqual(before.schedule, first.schedule);
			assert.equal(before.orphans.length, 1);
			assert.equal(phases(b)[0], "read_dependency");
			break;
		case "F02":
			checkSingle(run, before, "read_dependency");
			assert.equal(before.tasks[0].startedAt, undefined);
			assert.equal(before.tasks[0].restarts, 0);
			assert.deepEqual(before.tasks[0].execution?.runs, []);
			assert.deepEqual(before.tasks[0].attempts, []);
			assert.deepEqual(a.phases, []);
			assert.equal(phases(b)[0], "read_dependency");
			break;
		case "F03":
		case "F04":
			checkSingle(run, before, "finalize");
			assert.deepEqual(phases(b), ["finalize"]);
			assert.equal(b.requests, 0);
			assert.deepEqual(b.tools, []);
			assert.deepEqual(before.tasks[0].attempts, task.attempts);
			break;
		case "F05":
			checkSingle(run, before);
			assert.deepEqual(before.tasks, after.tasks);
			assert.deepEqual(before.inbox, after.inbox);
			assert.deepEqual(b.phases, []);
			assert.equal(b.requests, 0);
			assert.deepEqual(b.tools, []);
			assert(
				a.client?.pausedAt && a.client.pausedAt < hit.ms && a.client.tasks === 0 && a.client.notifications === 0,
			);
			assert.equal(a.client.sessionHash, b.client?.sessionHash);
			assert.deepEqual(b.client?.reports, [task.terminalReport]);
			assert.deepEqual(b.client?.ids, task.decision?.kind === "notify" ? [task.decision.notificationId] : []);
			break;
		default:
			assert.fail(run.scenario);
	}
}
