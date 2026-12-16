// Inspect the session without materializing missing documents or waking a single task.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { ownedTask } from "../../src/analysis/report.ts";
import { AnalysisRecords } from "../../src/analysis/task.ts";
import { Inbox } from "../../src/inbox/decision.ts";
import type { Agent } from "../../src/runtime/startup.ts";
import { Workbench } from "../../src/runtime/workbench.ts";
import { SubscriptionEvents } from "../../src/scheduler/scheduler.ts";
import { Subscriptions } from "../../src/subscriptions/subscription.ts";

export type State = Awaited<ReturnType<typeof inspectState>>;

export async function inspectState({ harness, directory }: Agent) {
	const { scheduling } = await harness.inspect(context);
	const subs = (await harness.snapshot(Subscriptions, context))?.items ?? [];
	assert(subs.length <= 1);
	const sub = subs.at(0);
	const events = sub && (await harness.snapshot(SubscriptionEvents, sub.subscriptionId, context));
	const index = await harness.snapshot(Inbox, "demo", context);
	const page = await harness.commit((tx) => tx.scanTasks({}, 64), context);
	assert(!page.next, "Unexpected task overflow");
	const tasks = [];
	for (const raw of page.items) {
		const task = ownedTask(raw, "demo");
		assert(task);
		const { id: taskId, input, state, startedAt, restarts } = task;
		const record = await harness.snapshot(AnalysisRecords, String(taskId), context);
		const journal = record?.journal;
		const report = record?.report;
		tasks.push({
			taskId,
			input,
			status: state.outcome?.status ?? state.status,
			checkpoint: state.checkpoint?.phase,
			error: state.outcome?.status === "failed" ? state.outcome.error : undefined,
			terminalReport: state.outcome?.status === "completed" ? state.outcome.result.reportId : undefined,
			startedAt,
			restarts: restarts ?? 0,
			execution: record?.execution,
			trigger: record?.trigger,
			evidence: record?.evidence.map((e) => e.kind),
			decision: record?.decision,
			report: report && {
				taskId: report.taskId,
				reportId: report.reportId,
				analysisId: report.analysisId,
				impact: report.impact,
				skillVersion: report.skillVersion,
				extractorVersion: report.extractorVersion,
				projectSnapshotRef: report.projectSnapshotRef,
				releaseSnapshotRefs: report.releaseSnapshotRefs,
				evidenceRefs: report.evidenceRefs,
			},
			attempts: (journal?.attempts ?? []).map(({ attemptId, number, settlement, status, delivery, retryOf }) => ({
				attemptId,
				number,
				settlement,
				status,
				delivery,
				retryOf,
			})),
			preparations: journal?.preparation.map(({ tool, status }) => ({ tool, status })),
			calls: journal?.calls.map(({ tool, status, source }) => ({ tool, status, source })),
			queries: journal?.facts.queries.length,
			stop: journal?.stop,
		});
	}
	const registered = await harness.snapshot(Workbench, context);
	const refs = new Set([...(registered?.targets ?? []), ...(registered?.projects ?? [])].map((item) => item.ref));
	if (sub) refs.add(sub.projectSnapshotRef);
	for (const t of tasks) for (const ref of [t.input.projectSnapshotRef, ...t.input.releaseSnapshotRefs]) refs.add(ref);
	const files = readdirSync(join(directory, "snapshots")).map((name) => name.replace(/\.json$/, ""));
	const missing = [...refs].filter((ref) => !files.includes(ref));
	const orphans = files.filter((name) => !refs.has(name));
	const inbox =
		index?.items.map(({ item }) => ({
			kind: item.kind,
			reason: item.reason,
			taskId: item.taskId,
			releaseId: item.releaseId,
			reportId: item.reportId,
			ruleVersion: item.ruleVersion,
			notificationId: item.kind === "notify" ? item.notificationId : undefined,
		})) ?? [];
	return {
		scheduling,
		subscriptionId: sub?.subscriptionId,
		ruleVersion: sub?.ruleVersion,
		schedule: sub?.schedule,
		events: events?.items ?? [],
		tasks,
		inbox,
		files: files.length,
		orphans,
		missing,
	};
}
