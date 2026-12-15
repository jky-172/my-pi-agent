// Synchronize the two live contenders before either asks the actual workbench to open the database.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnExperiment } from "../experiment-child.ts";
import { type Attempt, now, type Run, type Sample } from "./protocol.ts";
import type { Message } from "./web-child.ts";

const opened = ["guard_acquiring", "guard_acquired", "storage_opened", "harness_ready"];

export function workbenches(run: Run, root: string) {
	const children: Promise<void>[] = [];
	const cleanup: (() => Promise<void>)[] = [];

	function launch(role: string, port = 0, directory = join(root, "workbench")) {
		const output = join(root, `process-${run.attempts.length}.json`);
		const args = [directory, output, role, run.faultPoint, String(port)];
		const log: Attempt = { role, start: now(), startedAt: new Date().toISOString(), timeout: false, hit: false };
		run.attempts.push(log);
		const worker = spawnExperiment("reliability/web-child.ts", args, () => {
			log.timeout = true;
			run.status = "timeout";
		});
		cleanup.push(worker.cleanup);
		const { child } = worker;
		log.pid = child.pid;
		const ready = Promise.withResolvers<boolean>();
		const listening = Promise.withResolvers<string | undefined>();
		const waiting = Promise.withResolvers<boolean>();
		const hit = Promise.withResolvers<boolean>();
		child.on("message", (message: Message) => {
			if (!child.pid || message.pid !== log.pid) return;
			switch (message.kind) {
				case "ready":
					ready.resolve(true);
					break;
				case "listening":
					listening.resolve(message.origin);
					break;
				case "waiting":
					waiting.resolve(true);
					break;
				case "hit":
					hit.resolve(true);
					break;
			}
		});
		child.once("exit", (code, signal) => {
			log.exit = now();
			log.code = code;
			log.signal = signal;
		});
		const closed = worker.closed.then(() => {
			if (worker.stderr()) log.stderr = worker.stderr();
			if (!log.pid || /EACCES|ENOENT|EPERM/.test(log.stderr ?? "")) run.status = "blocked";
			ready.resolve(false);
			listening.resolve(undefined);
			waiting.resolve(false);
			hit.resolve(false);
			if (existsSync(output)) log.sample = JSON.parse(readFileSync(output, "utf8"));
		});
		children.push(closed);

		async function finish(code: number | null, events: string[]) {
			await closed;
			const sample = log.sample;
			assert(!log.timeout && sample && sample.pid === log.pid, log.stderr ?? "Missing child observation");
			assert.equal(log.code, code, log.stderr);
			assert.equal(log.signal, code === null ? "SIGKILL" : null);
			assert.deepEqual(
				sample.lifecycle.map((e) => e.kind),
				events,
			);
			if (code !== 2) assert.equal(sample.before?.scheduling, "paused");
			return sample;
		}

		return {
			log,
			ready: ready.promise,
			waiting: waiting.promise,
			hit: hit.promise,
			send(command: "polled" | "release") {
				child.send(command);
			},
			async go() {
				assert(await ready.promise, log.stderr);
				child.send("go");
				return listening.promise;
			},
			async kill() {
				if (!(await hit.promise) || log.timeout) {
					if (run.status === "not_run") run.status = "not_triggered";
					assert.fail(log.stderr ?? "Web boundary not triggered");
				}
				assert.equal(log.role, "start");
				assert(child.kill("SIGKILL"));
				const sample = await finish(null, opened);
				assert.partialDeepStrictEqual(sample.extra, { hit: { point: run.faultPoint } });
				if (run.faultPoint !== "confirmation") assert.equal(sample.boundary?.point, run.faultPoint);
				log.hit = true;
				return sample;
			},
			async rejected() {
				const sample = await finish(2, ["guard_acquiring", "guard_rejected"]);
				assert.equal(sample.extra?.rejected, "SQLITE_BUSY");
				assert.equal(sample.resume, undefined);
				assert.equal(sample.before, undefined);
				assert.deepEqual(sample.phases, []);
				assert.deepEqual(sample.scans, []);
			},
			async stop(readable?: Pick<Sample, "readable" | "readAt">) {
				child.send("stop");
				const sample = await finish(0, [...opened, "harness_closed", "guard_released"]);
				assert(sample.before && sample.after);
				return Object.assign(sample, readable, { before: sample.before, after: sample.after });
			},
		};
	}

	return {
		launch,
		async close() {
			await Promise.all(cleanup.map((stop) => stop()));
			await Promise.all(children);
		},
	};
}
