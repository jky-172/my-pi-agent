// One service lifetime. Only the runner can choose a boundary, through its private fork arguments.
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { respond } from "../../src/agent/faux.ts";
import { scriptedModel, settings } from "../../src/agent/model.ts";
import type { AnalysisTrace } from "../../src/analysis/task.ts";
import { type Agent, runService } from "../../src/runtime/startup.ts";
import { offlineHost } from "../../src/web/offline.ts";
import { breaking, published, subscribe } from "../proactive-fixtures.ts";
import { changePreference, mixedBatch, waitForBatch } from "./batches.ts";
import { replay } from "./checkpoint.ts";
import { poll } from "./client.ts";
import { duplicateScans } from "./duplicates.ts";
import { newRelease, verifyReuse } from "./files.ts";
import { revocation } from "./governance.ts";
import { now, plan, type Sample, type Scenario } from "./protocol.ts";
import { inspectState } from "./state.ts";

const [directory, output, role, encoded] = process.argv.slice(2);
assert(process.send && directory && output && encoded);
const spec: Scenario = JSON.parse(encoded);
const { scenario, fixtureId, faultPoint } = spec;
const fixture = plan.fixtures[fixtureId];
const initial = role === "start";
const target = initial || role === "interrupt" ? faultPoint : undefined;
const host = offlineHost(["demo"]);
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
let clock = plan.epoch + (initial ? 0 : 60000);
let subscriptionId = "";
let taskId: number | undefined;
let current: Agent;
let originals: string[] = [];
let faultInScan = false;
let throwOnClock = false;
const feed = published(plan.epoch + (scenario === "F12" ? 100 : 0), fixture.release);
if (scenario === "F12" && !initial) host.feed.push(...mixedBatch());
else host.feed.push(feed);
const rules =
	scenario === "F11" ||
	scenario === "F12" ||
	(scenario === "F07" && !["prepared", "agent_analysis"].includes(faultPoint));
const model = rules ? undefined : settings("faux", "prepared", {});
const repeatScan =
	scenario === "F06"
		? duplicateScans(sample, () => {
				clock += 100;
			})
		: undefined;
host.tools.resolveModel = (config, input) => {
	assert(config.provider === "faux" && host.tools.authorize(input));
	const answer = respond(input);
	return scriptedModel(
		Array.from({ length: config.maxModelAttempts + 1 }, () => async (...args: Parameters<typeof answer>) => {
			sample.requests++;
			if (taskId && (scenario === "F08" || scenario === "F09"))
				pause(scenario === "F09" ? "exhaust" : "provider_received", taskId, input.analysisId, feed.id);
			if (repeatScan) await repeatScan(current, sample.requests === 1 ? "running" : "usage");
			return answer(...args);
		}),
	);
};
const probe = scenario === "F10" ? revocation(faultPoint, role, directory, host, sample) : undefined;

function pause(point: string, id: number, analysisId: string, releaseId: number) {
	if (
		point !== target ||
		releaseId !== (scenario === "F12" ? 150 : feed.id) ||
		analysisId !== `event_${subscriptionId}_${releaseId}` ||
		taskId !== id
	)
		return;
	sample.boundary = { point, taskId: id, analysisId, releaseId, at: new Date().toISOString(), ms: now() };
	if (scenario === "F13") sample.extra = { ref: newRelease(directory, originals) };
	// Keep the IPC acknowledgement small enough to reach the parent during a synchronous wait.
	writeFileSync(output, JSON.stringify(sample), { flag: "wx" });
	process.send?.({ kind: "hit", pid: process.pid, point });
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 45000);
	process.exit(3);
}
function trace(event: AnalysisTrace) {
	const { kind, phase, point, next, error, analysisId, taskId: id } = event;
	if (kind === "phase_started" || kind === "committed" || kind === "failed" || point || kind.endsWith("drafted"))
		sample.phases.push({ kind, phase, taskId: id, point, next, error });
	if (event.tool) sample.tools.push(event.tool.toolName);
	probe?.trace(event);
	if (
		scenario === "F08" &&
		phase === "agent_analysis" &&
		kind === "agent" &&
		(point === "reserved" || (point === "response_received" && sample.requests === 2))
	)
		pause(point, id, analysisId, feed.id);
	if (kind === "committed" && next) {
		if (scenario === "F07") pause(phase === "load_releases" && model ? "prepared" : phase, id, analysisId, feed.id);
		if (scenario === "F08" && phase === "agent_analysis") pause(phase, id, analysisId, feed.id);
		if (phase === "load_releases") {
			if (scenario === "F10") pause("before_restart", id, analysisId, feed.id);
			if (scenario === "F11") pause("preferences", id, analysisId, feed.id);
			if (scenario === "F13") pause(faultPoint, id, analysisId, feed.id);
		}
	}
	if (phase === "finalize") {
		if (kind === "committed" && !next && event.impact) pause("finalize_committed", id, analysisId, feed.id);
		if (kind === "report_drafted" || kind === "inbox_drafted") pause(kind, id, analysisId, feed.id);
	}
}
async function beforeResume(agent: Agent) {
	current = agent;
	await host.beforeResume(agent);
	if (initial)
		await subscribe(
			agent,
			fixture.project,
			"demo",
			fixtureId === "filtered" ? "持续关注 example-sdk，只提醒破坏性变更" : undefined,
		);
	const before = await inspectState(agent);
	assert.equal(before.scheduling, "paused");
	sample.before = before;
	assert(before.subscriptionId);
	subscriptionId = before.subscriptionId;
	taskId = before.events.find((e) => e.releaseId === feed.id)?.taskId;
	if (scenario === "F13" && initial) originals = readdirSync(join(agent.directory, "snapshots"));
	if (scenario === "F12" && initial) clock += 100;
	if (scenario === "F11" && !initial) {
		await changePreference(agent, subscriptionId);
		host.feed.push(breaking(plan.epoch + 200));
	}
	if (scenario === "F07" && !initial) await replay(agent, host, sample, role);
	await probe?.before(agent);
	if (repeatScan && initial) {
		await agent.scheduler.tick();
		await repeatScan(agent, "queued");
	}
	if (initial && scenario === "F05") await poll(agent, host, sample);
	// Run the real first scan with dispatch paused for an unambiguous pre-execution measurement.
	if (initial && (scenario === "F01" || scenario === "F02")) await agent.scheduler.tick();
	sample.resume = now();
}
async function serve(agent: Agent) {
	if (probe) return probe.serve(agent);
	const history = agent.inbox;
	if (!initial && (scenario === "F11" || scenario === "F12")) {
		while (!(await waitForBatch(agent, scenario === "F11" ? 2 : 4))) await delay(5);
	} else
		for (;;) {
			const rows = await history.history("demo");
			if (
				rows.length ||
				sample.phases.some((p) => p.kind === "failed") ||
				sample.scans.some((s) => s.kind === "failed")
			)
				break;
			await delay(5);
		}
	if (scenario === "F12" && initial) {
		sample.after = await inspectState(agent);
		host.feed.splice(0, host.feed.length, ...mixedBatch());
		clock += 100;
		faultInScan = true;
		await agent.scheduler.tick();
		return;
	}
	if (!initial && scenario === "F05") await poll(agent, host, sample);
	if (sample.phases.some((p) => p.kind === "failed")) {
		const event = sample.before?.events[0];
		assert(event && (await agent.traceTask("demo", event.taskId))?.status === "failed");
	}
	sample.readable ??= now();
	sample.readAt ??= new Date().toISOString();
	if (repeatScan) await repeatScan(agent, initial ? "completed" : "restart");
	sample.after = await inspectState(agent);
	if (repeatScan && initial) {
		const event = sample.after.events[0];
		pause("duplicates", event.taskId, event.analysisId, event.releaseId);
	}
	if (!initial && scenario === "F13" && faultPoint === "unreferenced") verifyReuse(directory, sample);
	for (const mapped of sample.after.events) {
		const result = await agent.lookupAnalysis("demo", mapped.analysisId);
		assert.equal(result?.taskId, mapped.taskId);
		if (scenario === "F07") sample.extra = { ...sample.extra, evidence: result.evidence, report: result.report };
	}
}
try {
	await runService(directory, serve, {
		tools: host.tools,
		beforeResume,
		onTrace: trace,
		observe(kind) {
			sample.lifecycle.push({ kind, ms: now() });
		},
		scheduler: {
			now: () => {
				if (throwOnClock) {
					throwOnClock = false;
					throw new Error("ordinary scheduler exception");
				}
				return clock;
			},
			model,
			offlineRequest: async (url) => {
				sample.pages++;
				if (faultInScan && faultPoint === "network_error") throw new Error("offline transport failure");
				if (faultInScan && faultPoint === "page_failure")
					return String(url).endsWith("page=2")
						? new Response(null, { status: 503 })
						: Response.json(host.feed.slice(0, 2), {
								headers: { Link: '<https://example.invalid>; rel="next"' },
							});
				return host.scheduler.offlineRequest();
			},
			onCheck(check) {
				sample.scans.push(check);
			},
			onAdmission(event) {
				sample.admissions.push(event);
				probe?.admission(event);
				if (event.subscriptionId !== subscriptionId) return;
				if (faultInScan && event.kind === "event_drafted") {
					if (faultPoint === "exception") throwOnClock = true;
					taskId = event.taskId;
					pause("batch", event.taskId, event.analysisId, event.releaseId);
				}
				if (event.releaseId !== feed.id) return;
				taskId = event.taskId;
				if (scenario === "F13" && event.kind === "event_drafted")
					pause("unreferenced", event.taskId, event.analysisId, event.releaseId);
				pause(event.kind, event.taskId, event.analysisId, event.releaseId);
			},
		},
	});
} finally {
	writeFileSync(output, JSON.stringify(sample), { flag: "wx" });
}
process.send({ kind: "done", pid: process.pid });
