// Exercise cancellation through Durable without opening personal reports or using a provider.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineExtension, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { Evolution, scopeKey } from "../src/evolution/registry.ts";
import { createEvolutionTask } from "../src/evolution/task.ts";

test("cancelling a queued batch leaves one terminal record in the owner's project", async () => {
	const scope = { ownerId: "a", projectId: "p", packageName: "demo-sdk" };
	const task = createEvolutionTask(
		"",
		{},
		() => assert.fail("unexpected evidence read"),
		() => 1234,
	);
	const registry = createRegistry();
	registry.install(defineExtension({ name: "review", tasks: [task] }));
	const harness = await Harness.open(new MemoryStorage(), { models: createModels(), registry }, context);
	try {
		const root = await harness.root(context);
		const id = await root.commit(async (tx) => {
			const taskId = await tx.createTask(
				task,
				{ scope, batch: 0, generation: 1 },
				{ ownership: { kind: "conversation" } },
			);
			const doc = await tx.doc(Evolution, scopeKey(scope), null);
			doc.batches.push({ taskId, signalIds: [], createdAt: 1000, state: { kind: "queued" } });
			return taskId;
		}, context);
		await harness.abortTask(id, context);
		assert.equal((await harness.waitForTask(id, context)).state.outcome.status, "aborted");
		const state = await harness.snapshot(Evolution, scopeKey(scope), context);
		assert.deepEqual(
			state?.batches.map((row) => row.state),
			[{ kind: "settled", decision: { kind: "skipped", reason: "cancelled" }, settledAt: 1234 }],
		);
		for (const other of [
			{ ...scope, ownerId: "b" },
			{ ...scope, projectId: "q" },
		])
			assert.equal((await harness.snapshot(Evolution, scopeKey(other), context))?.batches.length ?? 0, 0);
	} finally {
		await harness.close(context);
	}
});
