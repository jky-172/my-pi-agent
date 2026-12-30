// Run one isolated service lifetime and sample resource counters at the first committed result.
import assert from "node:assert/strict";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { respond } from "../../src/agent/faux.ts";
import { scriptedModel, settings } from "../../src/agent/model.ts";
import { runService } from "../../src/runtime/startup.ts";
import { offlineHost } from "../../src/web/offline.ts";
import { published, subscribe } from "../proactive-fixtures.ts";
import { replay } from "./checkpoint.ts";
import type { Measurement, Spec } from "./metrics.ts";
import { now, plan } from "./protocol.ts";
import { inspectState } from "./state.ts";

const [directory, output, role, encoded] = process.argv.slice(2);
assert(process.send && directory && output && encoded);
const spec: Spec = JSON.parse(encoded);
const { point } = spec;
const initial = role === "start";
const host = offlineHost(["demo"]);
const release = published(plan.epoch);
host.feed.push(release);
const model =
	spec.kind === "R2" || point === "prepared" || point === "agent_analysis"
		? settings("faux", "prepared", {})
		: undefined;
const sample: Measurement = {
	pid: process.pid,
	lifecycle: [],
	scans: [],
	admissions: [],
	phases: [],
	tools: [],
	requests: 0,
	pages: 0,
};
let id: number | undefined;

host.tools.resolveModel = (config, input) => {
	assert(config.provider === "faux" && host.tools.authorize(input));
	const answer = respond(input);
	return scriptedModel(
		Array.from({ length: config.maxModelAttempts + 1 }, () => (...args: Parameters<typeof answer>) => {
			sample.requests++;
			return answer(...args);
		}),
	);
};

function disk() {
	const size = (file: string) => statSync(join(directory, file), { throwIfNoEntry: false })?.size ?? 0;
	return {
		database: size("session.sqlite"),
		wal: size("session.sqlite-wal"),
		snapshots: readdirSync(join(directory, "snapshots")).reduce(
			(sum, file) => sum + size(join("snapshots", file)),
			0,
		),
		telemetry: size("trace.sqlite") + size("trace.sqlite-wal"),
	};
}

const beforeDisk = initial ? undefined : disk();

await runService(
	directory,
	async (agent) => {
		while (!(await agent.inbox.history("demo")).length) {
			assert(!sample.phases.some((p) => p.kind === "failed") && !sample.scans.some((s) => s.kind === "failed"));
			await delay(5);
		}
		sample.readable = now();
		const { userCPUTime, systemCPUTime, maxRSS } = process.resourceUsage();
		assert(beforeDisk);
		sample.resources = { beforeDisk, afterDisk: disk(), userCPUTime, systemCPUTime, maxRSS };
		sample.after = await inspectState(agent);
		const task = await agent.lookupAnalysis("demo", sample.after.events[0].analysisId);
		assert(task?.report);
		sample.report = task.report;
		sample.evidence = task.evidence;
		sample.retries = task.journal?.attempts.map(({ attemptId, retryOf, retryReason }) => ({
			attemptId,
			retryOf,
			retryReason,
		}));
	},
	{
		tools: host.tools,
		observe(kind) {
			sample.lifecycle.push({ kind, ms: now() });
		},
		async beforeResume(agent) {
			await host.beforeResume(agent);
			if (initial) await subscribe(agent);
			sample.before = await inspectState(agent);
			assert.equal(sample.before.scheduling, "paused");
			if (!initial && spec.kind === "R1") {
				// Both branches load and check the prefix. Only A reissues the actual reads.
				sample.replayStarted = now();
				await replay(agent, host, sample, role === "A" ? "replay" : "recover");
				sample.replayEnded = now();
			}
			sample.resume = now();
		},
		onTrace(event) {
			const { kind, phase, point: signal, taskId, analysisId, next, error } = event;
			if (event.tool) sample.tools.push(event.tool.toolName);
			if (signal || kind === "committed" || kind === "phase_started" || kind === "failed")
				sample.phases.push({ kind, phase, taskId, point: signal, next, error });
			if (!initial || id !== taskId || analysisId !== `event_${sample.before?.subscriptionId}_${release.id}`) return;
			const committed = point === "prepared" ? "load_releases" : point;
			if (point === "response_received" || point === "settled") {
				if (phase !== "agent_analysis" || signal !== point || sample.requests !== 2) return;
			} else if (kind !== "committed" || !next || phase !== committed) return;
			sample.boundary = {
				point,
				taskId,
				analysisId,
				releaseId: release.id,
				at: new Date().toISOString(),
				ms: now(),
			};
			writeFileSync(output, JSON.stringify(sample), { flag: "wx" });
			process.send?.({ kind: "hit", pid: process.pid, point });
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 45000);
			process.exit(3);
		},
		scheduler: {
			model,
			now: () => plan.epoch + (initial ? 0 : 60000),
			async offlineRequest() {
				sample.pages++;
				return host.scheduler.offlineRequest();
			},
			onCheck(scan) {
				sample.scans.push(scan);
			},
			onAdmission(event) {
				sample.admissions.push(event);
				if (event.releaseId === release.id && event.kind === "admission_committed") id = event.taskId;
			},
		},
	},
);
writeFileSync(output, JSON.stringify(sample), { flag: "wx" });
process.send({ kind: "done", pid: process.pid });
