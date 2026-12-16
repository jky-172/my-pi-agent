// Cross-check persisted reservations against Faux receipts and current permissions on scheduled analyses.
import assert from "node:assert/strict";
import { checkFrozen, checkSingle, evidence, tools } from "./assertions.ts";
import { attempt, recoveryTimes } from "./process.ts";
import { plan, type Run, type Sample } from "./protocol.ts";
import type { State } from "./state.ts";

export { revocation } from "./governance-revocation.ts";

export async function governance(run: Run, directory: string) {
	if (run.scenario === "F10") return checkRevocation(run, directory);
	const { faultPoint } = run;
	const expected = budgets.find((b) => b.point === faultPoint);
	assert(expected);
	const interrupted: Sample[] = [];
	for (let i = 0; i < expected.receipts.length - 1; i++) {
		interrupted.push(await attempt(run, directory, i === 0 ? "start" : "interrupt", faultPoint));
	}
	const recovered = await attempt(run, directory, "recover");
	const samples = [...interrupted, recovered];
	const { after } = recovered;
	assert(after);
	const task = after.tasks[0];
	assert(task?.input.agent);
	const attempts = task.attempts;
	const receipts = samples.map((s) => s.requests);
	const reservations = samples.flatMap((s) => s.phases).filter((p) => p.point === "reserved").length;
	const remainingAtRestart = samples.slice(1).map((s) => {
		assert(s.before && s.before.tasks.length === 1);
		return 4 - s.before.tasks[0].attempts.length;
	});
	const budget = {
		limit: task.input.agent.maxModelAttempts,
		reservations,
		receipts,
		received: receipts.reduce((sum, n) => sum + n, 0),
		afterRestart: receipts.slice(1).reduce((sum, n) => sum + n, 0),
		settled: attempts.filter((a) => a.settlement === "settled").length,
		unknown: attempts.filter((a) => a.settlement === "unknown").length,
		remainingAtRestart,
		remaining: task.input.agent.maxModelAttempts - attempts.length,
		released: reservations - attempts.length,
	};
	run.details = {
		timing: recoveryTimes(run.attempts[interrupted.length - 1], run.attempts[interrupted.length]),
		budget,
	};
	assert.deepEqual(receipts, expected.receipts);
	assert.equal(budget.limit, 4);
	assert.equal(budget.released, 0);
	assert(budget.received <= 4 && budget.remaining >= 0);
	assert.equal(budget.received + Number(faultPoint === "reserved"), budget.reservations);
	assert.deepEqual(
		attempts.map((a) => a.status),
		expected.statuses,
	);
	assert.equal(new Set(attempts.map((a) => a.attemptId)).size, attempts.length);
	for (const [i, entry] of attempts.entries()) {
		const unknown = entry.status === "unknown";
		assert.equal(entry.number, i + 1);
		assert.equal(entry.settlement, unknown ? "unknown" : "settled");
		assert.equal(entry.delivery, unknown ? "unknown" : "sent");
		assert.equal(entry.retryOf, attempts[i - 1]?.status === "unknown" ? attempts[i - 1].attemptId : undefined);
	}
	for (const [i, old] of interrupted.entries()) {
		const next = samples[i + 1];
		assert(next.before);
		checkOpening(run, old, next.before, after);
		const prior = next.before.tasks[0];
		assert.equal(prior.restarts, i + 1);
		assert.equal(next.phases.find((p) => p.kind === "phase_started")?.phase, prior.checkpoint);
		assert.deepEqual(next.tools, []);
		const settled = faultPoint === "agent_analysis";
		const count = faultPoint === "response_received" || settled ? 2 : i + 1;
		assert.equal(prior.attempts.length, count);
		for (const [j, entry] of prior.attempts.entries()) {
			if (j < count - 1 || settled) assert.deepEqual(entry, attempts[j]);
			else {
				assert.equal(entry.attemptId, attempts[j].attemptId);
				assert.equal(entry.status, "reserved");
				assert.equal(entry.settlement, "reserved");
				assert.equal(entry.delivery, "unknown");
			}
		}
		assert.equal(prior.queries, Number(faultPoint === "response_received" || settled));
	}
	assert.deepEqual(interrupted[0].tools, tools.slice(0, 2));
	assert.equal(task.execution?.runs.length, samples.length);
	if (faultPoint === "exhaust") {
		assert.deepEqual(remainingAtRestart, [3, 2, 1, 0]);
		assert.equal(task.status, "failed");
		assert.equal(task.stop, "model_budget_exhausted");
		assert.equal(task.error?.message, task.stop);
		assert.deepEqual(task.evidence, evidence.slice(0, 2));
		assert.deepEqual(task.calls, []);
		assertUnpublished(after);
	} else {
		checkSingle(run, after);
		assert.deepEqual(task.calls, [{ tool: "find_symbol_usage", status: "ok", source: "executed" }]);
	}
}

const budgets = [
	{ point: "reserved", receipts: [0, 2], statuses: ["unknown", "toolUse", "stop"] },
	{ point: "provider_received", receipts: [1, 2], statuses: ["unknown", "toolUse", "stop"] },
	{ point: "response_received", receipts: [2, 1], statuses: ["toolUse", "unknown", "stop"] },
	{ point: "agent_analysis", receipts: [2, 0], statuses: ["toolUse", "stop"] },
	{ point: "exhaust", receipts: [1, 1, 1, 1, 0], statuses: ["unknown", "unknown", "unknown", "unknown"] },
];

function checkOpening(run: Run, killed: Sample, before: State, after: State) {
	checkSingle(run, before, run.faultPoint === "agent_analysis" ? "assess_impact" : "agent_analysis");
	const [prior] = before.tasks;
	assert.equal(killed.before?.subscriptionId, before.subscriptionId);
	assert.equal(killed.boundary?.taskId, prior.taskId);
	assert.equal(killed.boundary?.analysisId, prior.input.analysisId);
	assert.equal(killed.boundary?.releaseId, prior.trigger?.releaseId);
	checkFrozen(before, after);
	assert.deepEqual(after.events, before.events);
	assert.equal(after.tasks.length, 1);
}

function assertUnpublished(state: State) {
	assert.deepEqual(state.inbox, []);
	for (const task of state.tasks) {
		assert.equal(task.report, undefined);
		assert.equal(task.decision, undefined);
		assert.equal(task.terminalReport, undefined);
	}
}

async function checkRevocation(run: Run, directory: string) {
	const point = run.faultPoint;
	const restart = point === "before_restart";
	const first = await attempt(run, directory, "start", restart ? point : undefined);
	const final = restart ? await attempt(run, directory, "recover") : first;
	const { before, after } = final;
	assert(before && after && final.extra);
	run.details = {
		...(restart && { timing: recoveryTimes(run.attempts[0], run.attempts[1]) }),
		revocation: final.extra,
	};
	assert.deepEqual(final.extra.after, { files: 0, pages: 0, model: 0, exposed: 0 });
	assert.equal(final.extra.cancelled, before.subscriptionId);
	assert.equal(after.subscriptionId, before.subscriptionId);
	assert.equal(final.scans.length, 1);
	const deniedScan = point === "before_scan" || point === "after_fetch";
	if (deniedScan || restart) {
		assert.equal(final.scans[0].kind, "failed");
		assert.equal(final.scans[0].error, "scope_denied");
		assert.deepEqual(after.schedule?.cursor, before.schedule?.cursor);
	} else assert.equal(final.scans[0].kind, "checked");
	assert.equal(final.pages, Number(!restart && point !== "before_scan"));
	if (point === "before_detail") {
		assert.equal(final.requests, 2);
		checkSingle(run, after);
		return;
	}
	assertUnpublished(after);
	assert.equal(after.tasks.length, Number(!deniedScan));
	assert.equal(after.events.length, after.tasks.length);
	if (deniedScan) {
		assert.deepEqual(final.phases, []);
		assert.equal(final.requests, 0);
		return;
	}
	const task = after.tasks[0];
	assert.equal(after.events[0].taskId, task.taskId);
	assert.equal(task.trigger?.releaseId, plan.fixtures.B.id);
	assert.equal(task.status, "failed");
	assert.partialDeepStrictEqual(task.error?.detail, { code: "scope_denied" });
	if (restart) {
		assert(first.extra?.beforeExit);
		assert.equal(first.pages, 1);
		checkOpening(run, first, before, after);
		assert.deepEqual(first.tools, tools.slice(0, 2));
		assert.equal(first.requests, 0);
		assert.deepEqual(final.tools, []);
		assert.deepEqual(task.evidence, before.tasks[0].evidence);
		assert.equal(final.phases[0].phase, "agent_analysis");
	}
	if (point === "queued") assert.deepEqual(task.evidence, []);
	if (point === "evidence") assert.deepEqual(task.evidence, evidence.slice(0, 1));
	if (point === "before_send") {
		assert.equal(task.queries, 1);
		assert.equal(task.attempts.length, 2);
		assert.equal(task.attempts[1].delivery, "not_sent");
	}
	if (point === "before_finalize") assert.deepEqual(task.evidence, evidence);
	assert.equal(final.requests, point === "before_send" ? 1 : point === "before_finalize" ? 2 : 0);
}
