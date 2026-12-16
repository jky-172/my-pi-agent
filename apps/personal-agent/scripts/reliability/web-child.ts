// One offline workbench. Only the private IPC channel controls the experiment.
import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { respond } from "../../src/agent/faux.ts";
import { scriptedModel } from "../../src/agent/model.ts";
import { ownedTask } from "../../src/analysis/report.ts";
import { feedback } from "../../src/feedback/feedback.ts";
import { InstanceBusyError } from "../../src/runtime/instance-guard.ts";
import { type Agent, runService } from "../../src/runtime/startup.ts";
import { offlineHost } from "../../src/web/offline.ts";
import { listenWorkbench } from "../../src/web/server.ts";
import { published } from "../proactive-fixtures.ts";
import { now, plan, type Sample } from "./protocol.ts";
import { inspectState } from "./state.ts";

export type Message = { pid: number } & ({ kind: "ready" | "waiting" | "hit" } | { kind: "listening"; origin: string });

const [directory, output, role, point, port] = process.argv.slice(2);
assert(process.send && directory && output && role && point && port);
const active = role === "start";
const host = offlineHost(["demo", "second"]);
const fixture = plan.fixtures.B;
const sample: Sample = {
	pid: process.pid,
	lifecycle: [],
	scans: [],
	admissions: [],
	phases: [],
	tools: [],
	requests: 0,
	pages: 0,
};
const extra: Record<string, unknown> = {};
sample.extra = extra;
const stop = Promise.withResolvers<void>();
const polled = Promise.withResolvers<void>();
let current: { taskId: number; analysisId: string } | undefined;
let clock = plan.epoch + (active ? 0 : 60000);
if (!active && point === "takeover") host.feed.push(published(plan.epoch, fixture.release));

function pause(stage: string, seq?: number) {
	const at = new Date().toISOString(),
		ms = now();
	extra.hit = { point, stage, seq, at, ms };
	if (current) sample.boundary = { point, ...current, releaseId: fixture.id, at, ms };
	writeFileSync(output, JSON.stringify(sample), { flag: "wx" });
	process.send?.({ kind: "hit", pid: process.pid });
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 45000);
	process.exit(3);
}

host.tools.resolveModel = (config, input) => {
	assert(config.provider === "faux" && host.tools.authorize(input));
	const answer = respond(input);
	return scriptedModel(
		Array.from({ length: config.maxModelAttempts }, () => async (...args: Parameters<typeof answer>) => {
			sample.requests++;
			if (active && point === "poll") {
				// Stall only the provider. HTTP keeps serving the actual task status while Chrome polls.
				process.send?.({ kind: "waiting", pid: process.pid });
				await polled.promise;
				pause("provider_received");
			}
			return answer(...args);
		}),
	);
};

async function beforeResume(agent: Agent) {
	await host.beforeResume(agent);
	const before = await inspectState(agent);
	sample.before = before;
	assert.equal(before.scheduling, "paused");
	const report = before.tasks[0]?.terminalReport;
	if (report) {
		const rows = await feedback(agent.harness, directory, host.tools).list("demo", report);
		extra.feedbackBefore = rows?.map((row) => row.feedbackId);
	}
	const [sub] = await agent.subscriptions.list("demo");
	if (sub) extra.subscriptionBefore = { revision: sub.revision, operationId: sub.ruleOperationId };
	if (active) observeWrites(agent);
	sample.resume = now();
}

function observeWrites({ harness }: Agent) {
	harness.observeCommits({
		advance({ changes, seq }) {
			// A commit observer must return synchronously. Pause in the following microtask, before HTTP can reply.
			for (const change of changes) {
				if (change.type === "task" && change.value.state.status === "pending") {
					const task = ownedTask(change.value, "demo");
					if (!task || task.input.projectId !== fixture.project) continue;
					current = { taskId: task.id, analysisId: task.input.analysisId };
					if (point === "analysis" && current.analysisId === "web-request")
						queueMicrotask(() => pause("task_stored", seq));
				}
				if (change.type !== "document" || change.kind !== "change") continue;
				const { kind, key } = change.record;
				if (point === "confirmation" && kind === "personal.subscription-operation" && change.value.decision) {
					extra.operationId = key;
					queueMicrotask(() => pause("confirmation_stored", seq));
				}
				if ((point === "feedback" || point === "isolation") && kind === "personal.feedback" && key === "demo")
					queueMicrotask(() => pause("feedback_stored", seq));
			}
		},
		end() {},
	});
}

async function serve(agent: Agent) {
	const web = await listenWorkbench(agent, host, role === "other-owner" ? "second" : "demo", Number(port));
	try {
		process.send?.({ kind: "listening", pid: process.pid, origin: web.origin });
		const end = await Promise.race([stop.promise, agent.harness.closed]);
		if (end?.kind === "failed") throw end.error;
	} finally {
		await web.close();
	}
	sample.after = await inspectState(agent);
}

const disconnect = () => process.exit(3);
process.on("disconnect", disconnect);
process.send({ kind: "ready", pid: process.pid });
assert.equal((await once(process, "message"))[0], "go");
process.on("message", (command) => {
	if (command === "stop") stop.resolve();
	if (command === "polled") polled.resolve();
	if (command === "release" && point === "takeover") {
		host.feed.push(published(plan.epoch, fixture.release));
		clock += 5000;
	}
});
try {
	await runService(directory, serve, {
		tools: host.tools,
		beforeResume,
		observe(kind) {
			sample.lifecycle.push({ kind, ms: now() });
		},
		onTrace({ taskId, analysisId, kind, phase, point: checkpoint, next, error, tool }) {
			sample.phases.push({ taskId, kind, phase, point: checkpoint, next, error });
			if (tool) sample.tools.push(tool.toolName);
			if (kind === "committed" && phase === "finalize") extra.finalized = now();
			if (
				active &&
				point === "takeover" &&
				phase === "finalize" &&
				kind === "report_drafted" &&
				sample.admissions.some(
					(a) =>
						a.kind === "admission_committed" &&
						a.releaseId === fixture.id &&
						a.taskId === taskId &&
						a.analysisId === analysisId,
				)
			)
				pause("report_drafted");
		},
		scheduler: {
			...host.scheduler,
			now: () => clock,
			offlineRequest: async () => {
				sample.pages++;
				return host.scheduler.offlineRequest();
			},
			onCheck: (check) => sample.scans.push(check),
			onAdmission: (event) => sample.admissions.push(event),
		},
	});
} catch (error) {
	if (!(error instanceof InstanceBusyError)) throw error;
	extra.rejected = "SQLITE_BUSY";
	process.exitCode = 2;
} finally {
	writeFileSync(output, JSON.stringify(sample), { flag: "wx" });
	process.off("disconnect", disconnect);
	if (process.connected) process.disconnect();
}
