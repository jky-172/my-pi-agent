// Controlled HTTP client: one empty poll, then silence until the replacement host opens the same session.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Agent } from "../../src/runtime/startup.ts";
import type { Feedback, Notification, Report, TaskSummary, TaskTrace } from "../../src/web/contracts.ts";
import type { WorkbenchHost } from "../../src/web/offline.ts";
import { listenWorkbench } from "../../src/web/server.ts";
import { workbenchSession } from "../../test/workbench-host.ts";
import { now, type Sample } from "./protocol.ts";

export async function poll(agent: Agent, host: WorkbenchHost, sample: Sample) {
	const server = await listenWorkbench(agent, host, "demo", 0);
	try {
		const sessionId = await workbenchSession(server.origin);
		async function read<T>(path: string, body?: object): Promise<T> {
			const response = await fetch(`${server.origin}/api/${path}`, {
				headers: { "X-Workbench-Session": sessionId, Origin: server.origin, "Content-Type": "application/json" },
				...(body && { method: "POST", body: JSON.stringify(body) }),
			});
			assert.equal(response.status, 200, path);
			return response.json() as Promise<T>;
		}
		const tasks = await read<TaskSummary[]>("tasks");
		const notifications = await read<Notification[]>("inbox");
		const client: NonNullable<Sample["client"]> = {
			sessionHash: createHash("sha256").update(sessionId).digest("hex"),
			tasks: tasks.length,
			notifications: notifications.length,
			reports: [],
			ids: notifications.map((n) => n.notificationId),
		};
		sample.client = client;
		if (!tasks.length) client.pausedAt = now();
		for (const { taskId, reportId, decision } of tasks) {
			assert(reportId && decision);
			const detail = await read<TaskSummary>(`tasks/${taskId}`);
			assert.equal(detail.reportId, reportId);
			assert.equal(detail.status, "completed");
			const report = await read<Report>(`reports/${reportId}`);
			assert.equal(report.taskId, taskId);
			assert.deepEqual(report.decision, decision);
			client.reports.push(report.reportId);
			if (decision.kind === "notify") {
				assert(decision.notificationId);
				assert.equal(notifications.find((n) => n.notificationId === decision.notificationId)?.reportId, reportId);
				assert.equal((await agent.inbox.get("demo", decision.notificationId))?.taskId, taskId);
			}
			const trace = await read<TaskTrace>(`tasks/${taskId}/trace`);
			assert.equal(trace.traceId, sample.before?.tasks.find((t) => t.taskId === taskId)?.execution?.traceId);
			if (trace.budget) assert.equal(trace.budget.attempts, sample.before?.tasks[0].attempts.length);
			if (!sample.readable) {
				sample.readable = now();
				sample.readAt = new Date().toISOString();
			}
			if (decision.kind === "notify") {
				const feedback = await read<Feedback>(`reports/${reportId}/feedback`, {
					requestId: "observed",
					feedbackType: "correct",
					userComment: "已核对路径",
				});
				assert.equal(feedback.reportId, reportId);
				client.feedback = feedback.feedbackId;
			}
		}
	} finally {
		await server.close();
	}
}
