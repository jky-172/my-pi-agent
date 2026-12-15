// Measure the actual read, transport and response boundaries on either side of a project revocation.
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, sep } from "node:path";
import { mock } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { AnalysisTrace } from "../../src/analysis/task.ts";
import type { Agent } from "../../src/runtime/startup.ts";
import type { Admission } from "../../src/scheduler/scheduler.ts";
import type { WorkbenchHost } from "../../src/web/offline.ts";
import { listenWorkbench } from "../../src/web/server.ts";
import { workbenchSession } from "../../test/workbench-host.ts";
import { now, plan, type Sample } from "./protocol.ts";
import { inspectState } from "./state.ts";

export function revocation(point: string, role: string, directory: string, host: WorkbenchHost, sample: Sample) {
	const reads = mock.method(fs, "readFileSync");
	syncBuiltinESMExports();
	const folder = join(directory, "snapshots") + sep;
	function counters() {
		return {
			files: reads.mock.calls.filter((c) => String(c.arguments[0]).startsWith(folder)).length,
			pages: sample.pages,
			model: sample.requests,
		};
	}
	let baseline: ReturnType<typeof counters> | undefined;
	let denials = 0;
	const authorize = host.tools.authorize;
	host.tools.authorize = (scope) => {
		if (baseline && scope.projectId === plan.fixtures.B.project) {
			denials++;
			return false;
		}
		return authorize(scope);
	};
	function revoke() {
		assert(!baseline);
		baseline = counters();
		sample.extra = { point, before: baseline, revokedAt: new Date().toISOString(), ms: now() };
	}
	// The new host must start without a grant. Offline registration checks are independent of current grants.
	if (role === "recover" && point === "before_restart") revoke();
	if (point === "after_fetch") {
		const request = host.scheduler.offlineRequest;
		host.scheduler.offlineRequest = async () => {
			const response = await request();
			revoke();
			return response;
		};
	}
	function admission(event: Admission) {
		if (point === "queued" && event.kind === "admission_committed" && event.releaseId === plan.fixtures.B.id)
			revoke();
	}
	function trace(event: AnalysisTrace) {
		if (event.analysisId !== `event_${sample.before?.subscriptionId}_${plan.fixtures.B.id}`) return;
		if (point === "before_restart" && event.kind === "committed" && event.phase === "load_releases")
			sample.extra = { beforeExit: counters() };
		if (point === "evidence" && event.kind === "committed" && event.phase === "read_dependency") revoke();
		// With one query already in the journal, the next request would contain project evidence.
		if (point === "before_send" && event.point === "reserved" && sample.requests === 1) revoke();
		if (point === "before_finalize" && event.phase === "finalize" && event.kind === "inbox_drafted") revoke();
	}
	async function before(agent: Agent) {
		if (role === "start" && point === "before_restart") assert(counters().files > 0);
		if (point === "before_scan") revoke();
		if (point === "queued") {
			await agent.scheduler.tick();
			const queued = await inspectState(agent);
			assert.equal(queued.scheduling, "paused");
			assert.equal(queued.tasks[0]?.status, "pending");
			assert.equal(queued.tasks[0].startedAt, undefined);
			assert.deepEqual(sample.phases, []);
		}
	}
	async function serve(agent: Agent) {
		try {
			const owner = "demo";
			const taskId = sample.before?.events[0]?.taskId ?? sample.scans[0]?.created[0]?.taskId;
			// getTask never starts scheduling. A missing resume must not be rescued by a waiter.
			if (taskId !== undefined) {
				while ((await agent.harness.getTask(taskId, context))?.state.status !== "terminal") await delay(5);
			}
			if (point === "before_detail") {
				assert(taskId);
				const http = await checkHttp(agent, host, taskId, revoke);
				assert(sample.extra);
				sample.extra.http = http;
			}
			assert(baseline && sample.extra, `Revocation not reached: ${point}`);
			const exposed =
				(await agent.inbox.list(owner)).length +
				(await agent.inbox.pending(owner)).length +
				(await agent.inbox.history(owner)).length +
				(await agent.subscriptions.list(owner)).length +
				Number(taskId !== undefined && !!(await agent.traceTask(owner, taskId)));
			sample.readable = now();
			sample.readAt = new Date().toISOString();
			sample.after = await inspectState(agent);
			const operation = await agent.subscriptions.proposeCancellation(owner, {
				projectId: plan.fixtures.B.project,
				packageName: "example-sdk",
			});
			const receipt = await agent.subscriptions.confirmCancellation(owner, operation.operationId);
			const end = counters();
			sample.extra.after = {
				files: end.files - baseline.files,
				pages: end.pages - baseline.pages,
				model: end.model - baseline.model,
				exposed,
			};
			sample.extra.denials = denials;
			sample.extra.cancelled = receipt.subscriptionId;
			assert.equal(receipt.status, "cancelled");
			assert(denials > 0);
			// An authorized read in the same process verifies the path filter. A recovered process starts revoked.
			if (role !== "recover") assert(baseline.files > 0);
		} finally {
			reads.mock.restore();
			syncBuiltinESMExports();
		}
	}
	return { admission, trace, before, serve };
}

async function checkHttp(agent: Agent, host: WorkbenchHost, id: number, revoke: () => void) {
	const server = await listenWorkbench(agent, host, "demo", 0);
	try {
		const session = await workbenchSession(server.origin);
		const task = `tasks/${id}`;
		const direct = [`reports/report-${id}`, task, `${task}/trace`];
		const requests: { path: string; status: number }[] = [];
		async function get(path: string, expected: number) {
			const response = await fetch(`${server.origin}/api/${path}`, { headers: { "X-Workbench-Session": session } });
			requests.push({ path, status: response.status });
			assert.equal(response.status, expected, path);
			assert.equal(response.headers.get("cache-control"), "no-store");
			return response.text();
		}
		for (const path of direct) assert.match(await get(path, 200), new RegExp(`"taskId":${id}\\b`));
		assert.match(await get("inbox", 200), /"notificationId"/);
		revoke();
		for (const path of direct) {
			const result = await get(path, 404);
			assert.doesNotMatch(result, /parseLegacy|taskId|reportId|src\/index|example-sdk/);
		}
		for (const path of ["inbox", "inbox/pending", "tasks", "subscriptions"])
			assert.deepEqual(JSON.parse(await get(path, 200)), []);
		return requests;
	} finally {
		await server.close();
	}
}
