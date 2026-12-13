// IPC only orders the experiment. All opens, commits and closes use the application runtime.
import assert from "node:assert/strict";
import { once } from "node:events";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { TaskId } from "@earendil-works/pi-durable";
import { Events, event } from "../src/reminder.ts";
import { InstanceBusyError } from "../src/runtime/instance-guard.ts";
import { type Lifecycle, runService } from "../src/runtime/startup.ts";

export type Mode = "write" | "block" | "before-storage" | "during-open" | "before-service";
export type Message =
	| { kind: Lifecycle; elapsedMs?: number }
	| { kind: "process_started" | "blocked" }
	| { kind: "business_committed"; previous: string[]; taskId: TaskId }
	| { kind: "startup_failed"; reason: string };

const [, , directory, releaseId, mode] = process.argv;
const controller = new AbortController();
function send(message: Message) {
	process.send?.(message);
}

assert(process.send && directory && releaseId);
const disconnected = () => process.exit(3);
process.on("disconnect", disconnected);
try {
	send({ kind: "process_started" });
	assert.equal((await once(process, "message"))[0], "go");
	await runService(
		directory,
		async ({ harness, enqueue }) => {
			if (mode === "before-service") throw new Error(mode);
			const previous = (await harness.snapshot(Events, context))?.items.map((item) => item.releaseId) ?? [];
			const id = await enqueue({ ...event, releaseId });
			const task = await harness.waitForTask(id, context);
			assert.equal(task.state.outcome.status, "completed");
			send({ kind: "business_committed", previous, taskId: id });
			if (mode === "block") {
				send({ kind: "blocked" });
				// No JS callbacks can run. Only the parent kills this process; the timeout bounds an orphan.
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 45_000);
				throw new Error("Blocked child outlived the experiment");
			}
			assert.equal((await once(process, "message"))[0], "stop");
		},
		{
			signal: controller.signal,
			observe(kind, elapsedMs) {
				send({ kind, elapsedMs });
				if (mode === "before-storage" && kind === "guard_acquired") throw new Error(mode);
				// Exercise Harness.open's actual cancelled-context rejection before it takes ownership.
				if (mode === "during-open" && kind === "storage_opened") controller.abort(new Error(mode));
			},
		},
	);
} catch (error) {
	send({ kind: "startup_failed", reason: error instanceof Error ? error.message : String(error) });
	process.exitCode = error instanceof InstanceBusyError ? 2 : 1;
} finally {
	process.off("disconnect", disconnected);
	if (process.connected) process.disconnect();
}
