// Verify the records read from each reopened SQLite database, independently of the demo output.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runScenario } from "../scripts/recovery.ts";

for (const scenario of ["normal", "before-commit", "after-commit"] as const) {
	test(`SQLite recovery and duplicate delivery: ${scenario}`, { timeout: 60_000 }, async () => {
		const { before, steps, after } = await runScenario(scenario);
		const taskId = before.task.id;
		const input = { subscriptionId: "demo", releaseId: "example-sdk@2.0.0" };
		const analysis = { evidence: "Removed parse from example-sdk/legacy.", impact: "high" };
		const terminal = { status: "terminal", outcome: { status: "completed", result: null } };
		const reports = [{ taskId, ...analysis }];
		const notifications = [{ taskId, message: "example-sdk@2.0.0: Removed parse from example-sdk/legacy." }];

		for (const state of [before, after]) {
			assert.equal(state.task.id, taskId);
			assert.deepEqual(state.task.input, input);
			assert.deepEqual(state.events, [{ ...input, taskId }]);
		}

		if (scenario === "before-commit") {
			assert.deepEqual(before.task.state, { status: "pending", checkpoint: { phase: "publish", analysis } });
			assert.equal(before.task.restarts, 1);
			assert.deepEqual(before.reports, []);
			assert.deepEqual(before.notifications, []);
			assert.deepEqual(steps, ["publish", "before-commit", "after-commit"]);
		} else {
			assert.deepEqual(before.task.state, terminal);
			assert.deepEqual(before.reports, reports);
			assert.deepEqual(before.notifications, notifications);
			assert.deepEqual(steps, []);
		}

		assert.deepEqual(after.task.state, terminal);
		assert.deepEqual(after.reports, reports);
		assert.deepEqual(after.notifications, notifications);
	});
}
