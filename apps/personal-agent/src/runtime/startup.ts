// The only writable Durable entry point, including the recovery experiments.
import { writeSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { defineExtension, Harness, type Storage, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { analysisRequests } from "../analysis/requests.ts";
import { AnalysisError, demoAccess } from "../analysis/snapshots.ts";
import { type AnalysisTrace, createDependencyAnalysisTask, type ToolPolicy } from "../analysis/task.ts";
import { PendingEvolution } from "../evolution/registry.ts";
import { evolution } from "../evolution/service.ts";
import { createEvolutionTask } from "../evolution/task.ts";
import type { ValidationAuthority } from "../evolution/validation.ts";
import { feedback } from "../feedback/feedback.ts";
import { inbox } from "../inbox/notifications.ts";
import { createReminder, type Event, type Step } from "../reminder.ts";
import { type SchedulerOptions, scheduler } from "../scheduler/scheduler.ts";
import { Subscriptions, subscriptions } from "../subscriptions/subscription.ts";
import { acquireGuard, InstanceBusyError } from "./instance-guard.ts";
import { openAnalysisTelemetry } from "./telemetry.ts";
import { Workbench } from "./workbench.ts";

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
	validationAuthority?: ValidationAuthority;
	tools?: ToolPolicy;
	scheduler?: Omit<SchedulerOptions, "signal">;
	signal?: AbortSignal;
	onStep?: (step: Step) => void;
	onTrace?: (event: AnalysisTrace) => void;
	observe?: (event: Lifecycle, elapsedMs?: number) => void;
};
export type Agent = Omit<ReturnType<typeof analysisRequests>, "admit"> & {
	evolution: Omit<ReturnType<typeof evolution>, "recordSignal" | "admit">;
	feedback: ReturnType<typeof feedback>;
	subscriptions: ReturnType<typeof subscriptions>;
	scheduler: ReturnType<typeof scheduler>;
	inbox: ReturnType<typeof inbox>;
	authorize: NonNullable<ToolPolicy["authorize"]>;
	directory: string;
	harness: Harness;
	enqueue(input: Event): Promise<TaskId>;
};

// Both resume and waitForTask wake the entire session. Even a cancelled subscription can own pending work.
export async function requireManualSession(harness: Harness) {
	if ((await harness.snapshot(Subscriptions, context))?.items.length)
		throw new AnalysisError("scope_denied", "subscription_host_required");
	if (await harness.snapshot(Workbench, context)) throw new AnalysisError("scope_denied", "workbench_host_required");
	if (await harness.snapshot(PendingEvolution, context))
		throw new AnalysisError("scope_denied", "learning_host_required");
}

export function runService(
	directory: string,
	serve: (agent: Agent) => Promise<void>,
	options?: Options & { beforeResume?: (agent: Agent) => Promise<void> },
) {
	return withAgent(
		directory,
		async (agent) => {
			if (!options?.tools?.authorize) await requireManualSession(agent.harness);
			// A specialized host must reject an incompatible session before any background work starts.
			await options?.beforeResume?.(agent);
			options?.signal?.throwIfAborted();
			agent.harness.resume();
			await agent.scheduler.start();
			options?.signal?.throwIfAborted();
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
	let observation: Awaited<ReturnType<typeof openAnalysisTelemetry>>;
	try {
		observe?.("guard_acquired", performance.now() - start);
		const reminder = createReminder(options.onStep ?? (() => {}));
		observation = await openAnalysisTelemetry(guard.directory);
		const policy = options.tools ?? {};
		const analysis = createDependencyAnalysisTask(
			guard.directory,
			(event) => {
				observation?.record(event);
				options.onTrace?.(event);
			},
			policy,
		);
		const now = options.scheduler?.now ?? Date.now;
		const review = createEvolutionTask(
			guard.directory,
			policy,
			() => opened,
			now,
			options.validationAuthority?.ledger,
		);
		reminder.registry.install(defineExtension({ name: "dependency-analysis", tasks: [analysis, review] }));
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
		const { admit, ...requests } = analysisRequests(opened, analysis, guard.directory, policy, observation);
		const {
			recordSignal,
			admit: admitLearning,
			...learning
		} = evolution(opened, guard.directory, policy, review, now, options.validationAuthority);
		const checks = scheduler(
			opened,
			guard.directory,
			policy,
			admit,
			{
				...options.scheduler,
				signal,
			},
			admitLearning,
		);
		try {
			return await use({
				authorize: (scope) => (policy.authorize ?? demoAccess)(scope),
				directory: guard.directory,
				harness,
				enqueue: (input) => reminder.enqueue(opened, input),
				...requests,
				subscriptions: subscriptions(opened, guard.directory, policy, now),
				evolution: learning,
				feedback: feedback(opened, guard.directory, policy, recordSignal),
				scheduler: checks,
				inbox: inbox(opened, guard.directory, policy),
			});
		} finally {
			await checks.stop();
		}
	} finally {
		try {
			// Once open succeeds the Harness owns Storage, including the final writes at close.
			observation?.closing();
			await (harness ?? storage)?.close(context);
		} catch {
			// No safe handoff. Keep the guard reachable until the OS tears down this process.
			try {
				writeSync(2, "Personal Agent shutdown failed\n");
			} finally {
				process.exit(1);
			}
		}
		try {
			await observation?.close();
			if (harness) observe?.("harness_closed");
			else if (storage) observe?.("storage_closed");
		} finally {
			guard.release();
			observe?.("guard_released");
		}
	}
}
