// Exercise revision changes, partial pages and a mixed batch with the actual scheduler.
import assert from "node:assert/strict";
import type { Agent } from "../../src/runtime/startup.ts";
import { breaking, onlyBreaking, published } from "../proactive-fixtures.ts";
import { checkFrozen } from "./assertions.ts";
import { attempt, recoveryTimes } from "./process.ts";
import { plan, type Run } from "./protocol.ts";
import { inspectState } from "./state.ts";

export async function changePreference(agent: Agent, subscriptionId: string) {
	const proposal = await agent.subscriptions.propose("demo", { kind: "update", subscriptionId, rule: onlyBreaking });
	const receipt = await agent.subscriptions.confirm("demo", proposal.operationId);
	assert.equal(receipt.ruleVersion, 2);
}

export function mixedBatch() {
	const first = published(plan.epoch + 100);
	const next = breaking(plan.epoch + 200);
	function removal(id: number, version: string, offset: number) {
		return {
			...published(plan.epoch + offset),
			id,
			tag_name: `v${version}`,
			html_url: first.html_url.replace("v2.0.0", `v${version}`),
		};
	}
	return [next, first, removal(220, "2.2.0", 200), next, removal(150, "1.5.0", 50)];
}

export async function batch(run: Run, directory: string) {
	const control = run.category === "control";
	const first = await attempt(run, directory, "start", control ? undefined : run.faultPoint);
	const second = await attempt(run, directory, "recover");
	const { before, after } = second;
	assert(before && after && first.before);
	const preference = run.scenario === "F11";
	assert.equal(first.before.subscriptionId, before.subscriptionId);
	assert.equal(before.ruleVersion, 1);
	assert.deepEqual(
		before.events.map((e) => e.releaseId),
		[200],
	);
	assert.equal(before.tasks.length, 1);
	const old = before.tasks[0];
	assert.equal(old.taskId, before.events[0].taskId);
	assert.equal(old.trigger?.ruleVersion, 1);
	assert.deepEqual(old.trigger?.rule.changeTypes, ["removal"]);
	assert.equal(old.status, preference ? "pending" : "completed");
	if (preference) {
		assert.equal(old.checkpoint, "extract_changes");
		assert.equal(first.boundary?.taskId, old.taskId);
		assert.equal(after.ruleVersion, 2);
	} else {
		assert(first.after);
		assert.deepEqual(first.after.tasks, before.tasks);
		assert.deepEqual(first.after.inbox, before.inbox);
		assert.deepEqual(first.after.events, before.events);
		assert.deepEqual(before.schedule?.cursor, { publishedAt: plan.epoch + 100, releaseId: 200 });
		if (control) {
			const code =
				run.faultPoint === "exception"
					? "check_failed"
					: run.faultPoint === "page_failure"
						? "http_error"
						: "network_error";
			const failed = first.scans.at(-1);
			assert.equal(failed?.kind, "failed");
			assert.equal(failed.error, code);
			assert.equal(failed.pages, run.faultPoint === "network_error" ? 0 : 1);
			assert.equal(before.schedule?.lastError, code);
			assert.equal(before.schedule?.failures, 1);
		} else {
			assert.deepEqual(first.after.schedule, before.schedule);
			assert.equal(first.boundary?.releaseId, 150);
			assert.deepEqual(
				first.admissions.filter((e) => e.kind === "event_drafted").map((e) => e.releaseId),
				[200, 150],
			);
		}
	}
	checkFrozen(before, after);
	const expected = preference ? [200, 210] : [200, 150, 210, 220];
	assert.deepEqual(
		after.events.map((e) => e.releaseId),
		expected,
	);
	assert.equal(after.tasks.length, expected.length);
	assert.equal(after.inbox.length, expected.length);
	assert.deepEqual(after.schedule?.cursor, { publishedAt: plan.epoch + 200, releaseId: preference ? 210 : 220 });
	assert.equal(after.schedule.failures, 0);
	assert.equal(second.scans.length, 1);
	assert.equal(second.scans[0].duplicates, preference ? 1 : 2);
	assert.deepEqual(
		second.scans[0].created.map((e) => e.releaseId),
		expected.slice(1),
	);
	if (!preference) assert.deepEqual(after.tasks[0], old);
	for (const [i, event] of after.events.entries()) {
		const task: (typeof after.tasks)[number] = after.tasks[i];
		const decided: typeof after.inbox = after.inbox.filter((item) => item.taskId === event.taskId);
		assert.equal(task.taskId, event.taskId);
		assert.equal(task.trigger?.releaseId, event.releaseId);
		assert.equal(task.status, "completed");
		assert.equal(task.report?.reportId, task.terminalReport);
		assert.equal(task.report?.impact.kind, "affected");
		assert.equal(task.input.skillVersion, "static-imports-2");
		assert.equal(task.input.projectSnapshotRef, old.input.projectSnapshotRef);
		assert.equal(task.trigger.ruleVersion, preference && i === 1 ? 2 : 1);
		assert.deepEqual(task.trigger.rule.changeTypes, [preference && i === 1 ? "breaking" : "removal"]);
		const skip = !preference && event.releaseId === 210;
		assert.equal(task.decision?.kind, skip ? "skip" : "notify");
		assert.equal(task.decision.reason, skip ? "rule_not_matched" : "rule_matched");
		assert.equal(decided.length, 1);
		assert.equal(decided[0].reportId, task.report.reportId);
		assert.equal(decided[0].releaseId, event.releaseId);
		assert.equal(decided[0].kind, task.decision.kind);
	}
	run.details = { timing: recoveryTimes(run.attempts[0], run.attempts[1]) };
}

export async function waitForBatch(agent: Agent, count: number) {
	const state = await inspectState(agent);
	assert.equal(state.tasks.length, count);
	assert(!state.tasks.some((t) => t.status === "failed"));
	return (await agent.inbox.history("demo")).length === count;
}
