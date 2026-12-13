// The first process owns the database until it closes normally or exits at an exact commit boundary.
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { event, openExperiment } from "../src/reminder.ts";

const [, , path, scenario] = process.argv;
assert(path && (scenario === "normal" || scenario === "before-commit" || scenario === "after-commit"));

const { harness, enqueue } = await openExperiment(path, (step) => {
	if (step !== scenario) return;
	if (step === "before-commit") process.exit(71);
	if (step === "after-commit") process.exit(72);
});
try {
	const id = await enqueue(event);
	harness.resume();
	const task = await harness.waitForTask(id, context);
	assert.equal(task.state.outcome.status, "completed");
} finally {
	await harness.close(context);
}
