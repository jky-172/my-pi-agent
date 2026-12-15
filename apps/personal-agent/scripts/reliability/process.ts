// Start and reap one private child, including timeout and missed-boundary diagnostics.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnExperiment } from "../experiment-child.ts";
import { type Attempt, now, type Run, type Sample } from "./protocol.ts";

export async function attempt(run: Run, directory: string, role: string, point?: string) {
	const output = join(directory, `observation-${run.attempts.length}.json`);
	const args = [
		directory,
		output,
		role,
		JSON.stringify({ scenario: run.scenario, faultPoint: run.faultPoint, fixtureId: run.fixtureId }),
	];
	const log: Attempt = { role, start: now(), startedAt: new Date().toISOString(), timeout: false, hit: false };
	run.attempts.push(log);
	const worker = spawnExperiment("reliability/child.ts", args, () => {
		log.timeout = true;
	});
	const { child } = worker;
	log.pid = child.pid;
	let killed = false,
		done = false;
	child.on("message", (message: { pid: number; kind: "hit" | "done"; point?: string }) => {
		if (message.pid !== child.pid || !child.pid) return;
		if (message.kind === "done") done = true;
		if (message.kind === "hit" && point && message.point === point && !log.timeout) killed = child.kill("SIGKILL");
	});
	child.once("exit", (code, signal) => {
		log.exit = now();
		log.code = code;
		log.signal = signal;
	});
	try {
		await worker.closed;
	} finally {
		await worker.cleanup();
	}
	if (worker.stderr()) log.stderr = worker.stderr();
	const sample: Sample | undefined = existsSync(output) ? JSON.parse(readFileSync(output, "utf8")) : undefined;
	log.sample = sample;
	if (log.timeout) run.status = "timeout";
	else if (!log.pid || /EPERM|EACCES|ENOENT/.test(log.stderr ?? "")) run.status = "blocked";
	else if (
		point &&
		(!killed || done || log.signal !== "SIGKILL" || log.code !== null || sample?.boundary?.point !== point)
	)
		run.status = "not_triggered";
	assert(!log.timeout, "process deadline");
	assert(sample && sample.pid === child.pid, log.stderr ?? "missing observation");
	if (point) {
		assert(killed && !done && log.signal === "SIGKILL" && log.code === null, "not_triggered");
		assert.equal(sample.boundary?.point, point);
		log.hit = true;
	} else {
		assert(done && !killed && log.code === 0 && log.signal === null, log.stderr ?? "missing completion");
	}
	const opened = ["guard_acquiring", "guard_acquired", "storage_opened", "harness_ready"];
	assert.deepEqual(
		sample.lifecycle.map((e) => e.kind),
		point ? opened : [...opened, "harness_closed", "guard_released"],
	);
	assert(sample.before && sample.before.scheduling === "paused");
	return sample;
}

export function recoveryTimes(old: Attempt, next: Attempt) {
	const { sample } = next;
	assert(sample);
	const t0 = old.exit,
		t1 = next.start,
		t2 = sample.lifecycle.find((e) => e.kind === "guard_acquired")?.ms,
		t3 = sample.lifecycle.find((e) => e.kind === "storage_opened")?.ms,
		t4 = sample.resume,
		t5 = sample.readable;
	assert(t0 && t2 && t3 && t4 && t5 && t0 <= t1 && t1 <= t2 && t2 <= t3 && t3 <= t4 && t4 <= t5);
	return {
		t0,
		t1,
		t2,
		t3,
		t4,
		t5,
		takeover: t2 - t1,
		storage: t3 - t2,
		scheduling: t5 - t4,
		total: t5 - t1,
		downtime: t5 - t0,
	};
}
