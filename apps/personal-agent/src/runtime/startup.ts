// The only writable Durable entry point, including the recovery experiments.
import { writeSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { defineExtension, Harness, type Storage, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { analysisRequests } from "../analysis/requests.ts";
import { type AnalysisTrace, createDependencyAnalysisTask } from "../analysis/task.ts";
import { createReminder, type Event, type Step } from "../reminder.ts";
import { acquireGuard, InstanceBusyError } from "./instance-guard.ts";

export type Lifecycle =
	| "guard_acquiring"
	| "guard_rejected"
	| "guard_acquired"
	| "storage_opened"
	| "harness_ready"
	| "harness_closed"
	| "storage_closed"
	| "guard_released";

type Options = {
	signal?: AbortSignal;
	onStep?: (step: Step) => void;
	onTrace?: (event: AnalysisTrace) => void;
	observe?: (event: Lifecycle, elapsedMs?: number) => void;
};
export type Agent = ReturnType<typeof analysisRequests> & {
	directory: string;
	harness: Harness;
	enqueue(input: Event): Promise<TaskId>;
};

export function runService(directory: string, serve: (agent: Agent) => Promise<void>, options?: Options) {
	return withAgent(
		directory,
		async (agent) => {
			agent.harness.resume();
			await serve(agent);
		},
		options,
	);
}

// The recovery probe needs to inspect the reconciled checkpoint before enabling scheduling.
export async function withAgent<T>(
	directory: string,
	use: (agent: Agent) => Promise<T>,
	options: Options = {},
): Promise<T> {
	const { observe, signal } = options;
	observe?.("guard_acquiring");
	const start = performance.now();
	let guard: ReturnType<typeof acquireGuard>;
	try {
		guard = acquireGuard(directory);
	} catch (error) {
		if (error instanceof InstanceBusyError) observe?.("guard_rejected", performance.now() - start);
		throw error;
	}

	let storage: Storage | undefined;
	let harness: Harness | undefined;
	try {
		observe?.("guard_acquired", performance.now() - start);
		const reminder = createReminder(options.onStep ?? (() => {}));
		const analysis = createDependencyAnalysisTask(guard.directory, options.onTrace);
		reminder.registry.install(defineExtension({ name: "dependency-analysis", tasks: [analysis] }));
		storage = await openNodeSqliteStorage(join(guard.directory, "session.sqlite"));
		observe?.("storage_opened");
		const opened = await Harness.open(
			storage,
			{ models: createModels(), registry: reminder.registry },
			signal ? withAbortSignal(signal, context) : context,
		);
		harness = opened;
		observe?.("harness_ready");
		signal?.throwIfAborted();
		return await use({
			directory: guard.directory,
			harness,
			enqueue: (input) => reminder.enqueue(opened, input),
			...analysisRequests(opened, analysis),
		});
	} finally {
		try {
			// Once open succeeds the Harness owns Storage, including the final writes at close.
			await (harness ?? storage)?.close(context);
		} catch (error) {
			// No safe handoff. Keep the guard reachable until the OS tears down this process.
			try {
				writeSync(2, `Personal Agent shutdown failed: ${inspect(error)}\n`);
			} finally {
				process.exit(1);
			}
		}
		try {
			if (harness) observe?.("harness_closed");
			else if (storage) observe?.("storage_closed");
		} finally {
			guard.release();
			observe?.("guard_released");
		}
	}
}
