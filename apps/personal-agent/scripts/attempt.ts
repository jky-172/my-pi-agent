// The first process owns the database until it closes normally or exits at an exact commit boundary.
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { event } from "../src/reminder.ts";
import { requireManualSession, withAgent } from "../src/runtime/startup.ts";

const [, , directory, scenario] = process.argv;
assert(directory && (scenario === "normal" || scenario === "before-commit" || scenario === "after-commit"));

await withAgent(
	directory,
	async ({ harness, enqueue }) => {
		await requireManualSession(harness);
		const id = await enqueue(event);
		harness.resume();
		const task = await harness.waitForTask(id, context);
		assert.equal(task.state.outcome.status, "completed");
	},
	{
		onStep(step) {
			if (step !== scenario) return;
			if (step === "before-commit") process.exit(71);
			if (step === "after-commit") process.exit(72);
		},
	},
);
