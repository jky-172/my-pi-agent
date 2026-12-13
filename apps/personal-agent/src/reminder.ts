// Fixed-input reminder experiment. Only the child process decides whether to exit at a step.
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
	createRegistry,
	defineDoc,
	defineExtension,
	defineTask,
	Harness,
	type TaskId,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

type Event = { subscriptionId: string; releaseId: string };
type Experiment = { harness: Harness; enqueue(input: Event): Promise<TaskId> };
type Analysis = { evidence: string; impact: "high" };
type Checkpoint = { phase: "read" } | { phase: "analyze"; release: string } | { phase: "publish"; analysis: Analysis };

export type Step = Checkpoint["phase"] | "before-commit" | "after-commit";

export const event: Event = { subscriptionId: "demo", releaseId: "example-sdk@2.0.0" };

const document = { scope: "session", version: 1, checkpointWhen: () => false } as const;
export const Events = defineDoc<{ items: (Event & { taskId: TaskId })[] }>({
	...document,
	kind: "personal.events",
	initial: () => ({ items: [] }),
});
export const Reports = defineDoc<{ items: (Analysis & { taskId: TaskId })[] }>({
	...document,
	kind: "personal.reports",
	initial: () => ({ items: [] }),
});
export const Notifications = defineDoc<{ items: { taskId: TaskId; message: string }[] }>({
	...document,
	kind: "personal.notifications",
	initial: () => ({ items: [] }),
});

export async function openExperiment(path: string, onStep: (step: Step) => void): Promise<Experiment> {
	const reminder = defineTask<Event, Checkpoint, null>({
		name: "personal.reminder",
		version: 1,
		initial: () => ({ phase: "read" }),
		phases: {
			read: async (_task, runtime, ctx) => {
				onStep("read");
				const release = "Removed parse from example-sdk/legacy.";
				await runtime.commit(() => ({ status: "running", checkpoint: { phase: "analyze", release } }), ctx);
			},
			analyze: async (task, runtime, ctx) => {
				onStep("analyze");
				// The fixture assumes a matching import. This experiment only tests recovery.
				const analysis: Analysis = { evidence: task.state.checkpoint.release, impact: "high" };
				await runtime.commit(() => ({ status: "running", checkpoint: { phase: "publish", analysis } }), ctx);
			},
			publish: async (task, runtime, ctx) => {
				onStep("publish");
				const { analysis } = task.state.checkpoint;
				await runtime.commit(async (tx) => {
					(await tx.doc(Reports)).items.push({ taskId: task.id, ...analysis });
					(await tx.doc(Notifications)).items.push({
						taskId: task.id,
						message: `${task.input.releaseId}: ${analysis.evidence}`,
					});
					onStep("before-commit");
					return { status: "terminal", outcome: { status: "completed", result: null } };
				}, ctx);
				onStep("after-commit");
			},
		},
		abort: (_task, runtime, ctx) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
	});

	const registry = createRegistry();
	registry.install(defineExtension({ name: "personal", tasks: [reminder] }));
	const harness = await Harness.open(await openNodeSqliteStorage(path), { models: createModels(), registry }, context);

	async function enqueue(input: Event) {
		const root = await harness.root(context);
		return root.commit(async (tx) => {
			const { items } = await tx.doc(Events);
			const existing = items.find(
				(item) => item.subscriptionId === input.subscriptionId && item.releaseId === input.releaseId,
			);
			if (existing) return existing.taskId;
			const taskId = await tx.createTask(reminder, input, { ownership: { kind: "conversation" } });
			items.push({ ...input, taskId });
			return taskId;
		}, context);
	}

	return { harness, enqueue };
}
