// Run from apps/personal-agent with npm run demo:recovery.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { Events, event, Notifications, openExperiment, Reports, type Step } from "../src/reminder.ts";

const exitCodes = { normal: 0, "before-commit": 71, "after-commit": 72 };

export async function runScenario(scenario: keyof typeof exitCodes) {
	const directory = await mkdtemp(join(tmpdir(), "personal-recovery-"));
	const path = join(directory, "session.sqlite");
	try {
		const child = spawnSync(
			process.execPath,
			["--conditions=source", join(import.meta.dirname, "attempt.ts"), path, scenario],
			{ encoding: "utf8", timeout: 30_000, windowsHide: true },
		);
		if (child.error) throw child.error;
		assert.equal(child.status, exitCodes[scenario], `Unexpected exit for ${scenario}: ${child.stderr}`);

		// Opening reconciles interrupted tasks. Waiting would start scheduling and hide this state.
		const steps: Step[] = [];
		const { harness, enqueue } = await openExperiment(path, (step) => steps.push(step));
		let before: Awaited<ReturnType<typeof readState>>;
		try {
			before = await readState(harness);
			const id = await enqueue(event);
			assert.equal(id, before.task.id, "Duplicate event created another task");
			harness.resume();
			const task = await harness.waitForTask(id, context);
			assert.equal(task.state.outcome.status, "completed");
		} finally {
			await harness.close(context);
		}

		// Reopen again to exclude cached documents from the final result.
		const reader = await openExperiment(path, () => {});
		try {
			const after = await readState(reader.harness);
			return { scenario, exitCode: child.status, before, steps, after };
		} finally {
			await reader.harness.close(context);
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

async function readState(harness: Harness) {
	// Two rows suffice to detect a duplicate in this one-event database.
	const tasks = await harness.commit((tx) => tx.scanTasks({}, 2), context);
	assert.equal(tasks.items.length, 1);
	return {
		task: tasks.items[0],
		events: (await harness.snapshot(Events, context))?.items ?? [],
		reports: (await harness.snapshot(Reports, context))?.items ?? [],
		notifications: (await harness.snapshot(Notifications, context))?.items ?? [],
	};
}

if (import.meta.main) {
	for (const scenario of ["normal", "before-commit", "after-commit"] as const) {
		const { exitCode, before, steps, after } = await runScenario(scenario);
		console.dir(
			{
				scenario,
				exitCode,
				taskId: before.task.id,
				before: before.task.state,
				countsBefore: { reports: before.reports.length, notifications: before.notifications.length },
				steps,
				after: after.task.state,
				reports: after.reports,
				notifications: after.notifications,
			},
			{ depth: null },
		);
	}
}
