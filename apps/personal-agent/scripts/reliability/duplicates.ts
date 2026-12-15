// Duplicate scans run while the original phase is blocked on a real Faux request, outside the commit line.
import assert from "node:assert/strict";
import type { Agent } from "../../src/runtime/startup.ts";
import { checkFrozen, checkSingle } from "./assertions.ts";
import { attempt, recoveryTimes } from "./process.ts";
import type { Run, Sample } from "./protocol.ts";
import { inspectState } from "./state.ts";

export function duplicateScans(sample: Sample, advance: () => void) {
	const observations: {
		stage: string;
		status: string;
		taskId: number;
		evidence: number;
		queries: number;
		spent: number;
	}[] = [];
	sample.extra = { observations };
	return async (agent: Agent, stage: string) => {
		const before = await inspectState(agent);
		const [original] = before.tasks;
		assert(original.execution);
		for (let i = 0; i < 2; i++) {
			advance();
			const [scan] = await agent.scheduler.tick();
			assert.partialDeepStrictEqual(scan, { kind: "checked", duplicates: 1, created: [] });
			const after = await inspectState(agent);
			assert.deepEqual(after.events, before.events);
			assert.deepEqual(after.tasks, before.tasks);
			assert.deepEqual(after.inbox, before.inbox);
			observations.push({
				stage,
				status: original.status,
				taskId: original.taskId,
				evidence: original.evidence?.length ?? 0,
				queries: original.queries ?? 0,
				spent: original.attempts.length,
			});
		}
	};
}
export async function duplicates(run: Run, directory: string) {
	const first = await attempt(run, directory, "start", "duplicates");
	const second = await attempt(run, directory, "recover");
	assert(first.after && second.before && second.after);
	checkFrozen(first.after, second.before);
	checkSingle(run, second.after);
	assert.deepEqual(first.after.tasks, second.after.tasks);
	assert.equal(first.requests, 2);
	assert.equal(second.requests, 0);
	assert.deepEqual(second.phases, []);
	const taskId = first.after.tasks[0].taskId;
	const expected = [
		{ stage: "queued", status: "pending", taskId, evidence: 0, queries: 0, spent: 0 },
		{ stage: "running", status: "running", taskId, evidence: 2, queries: 0, spent: 1 },
		{ stage: "usage", status: "running", taskId, evidence: 2, queries: 1, spent: 2 },
		{ stage: "completed", status: "completed", taskId, evidence: 5, queries: 1, spent: 2 },
		{ stage: "restart", status: "completed", taskId, evidence: 5, queries: 1, spent: 2 },
	];
	assert.deepEqual(
		first.extra?.observations,
		expected.slice(0, 4).flatMap((row) => [row, row]),
	);
	assert.deepEqual(
		second.extra?.observations,
		expected.slice(4).flatMap((row) => [row, row]),
	);
	const scans = [...first.scans, ...second.scans];
	const repeats = scans.reduce((n, s) => n + s.duplicates, 0);
	assert.equal(repeats, 11);
	assert.equal(scans.flatMap((s) => s.created).length, 1);
	run.details = { timing: recoveryTimes(run.attempts[0], run.attempts[1]), repeats };
}
