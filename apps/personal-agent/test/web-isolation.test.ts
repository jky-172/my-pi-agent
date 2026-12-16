// Experiment I. Two trusted identities share one runtime and SQLite session on separate loopback origins.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { breaking, isolated, published } from "../scripts/proactive-fixtures.ts";
import { type Agent, runService } from "../src/runtime/startup.ts";
import type { Feedback, Notification, Project, Proposal, Subscription, TaskSummary } from "../src/web/contracts.ts";
import { offlineHost, type WorkbenchHost } from "../src/web/offline.ts";
import { listenWorkbench } from "../src/web/server.ts";
import { workbenchSession } from "./workbench-host.ts";

type Client = { origin: string; sessionId: string };

const subject = { projectId: "project-b", packageName: "example-sdk" };
const proposals = "/api/subscriptions/proposals";
const chat = { requestId: "manual", projectId: subject.projectId, message: "分析 example-sdk 升级到 2.0.0" };
const claim = { requestId: "claim", feedbackType: "false_positive", userComment: "另一个入口" };

test("I: foreign IDs, revoked evidence, forged fields and cross-origin writes are denied, owner cancellation remains available", async (t) => {
	await isolated(async (directory) => {
		const host = offlineHost(["demo", "second"]);
		// This test controls one check explicitly. The timer must not consume the due subscription first.
		host.scheduler.pollMs = 60000;
		await runService(
			directory,
			async (agent) => {
				const a = await listenWorkbench(agent, host, "demo", 0);
				let b: Awaited<ReturnType<typeof listenWorkbench>> | undefined;
				try {
					b = await listenWorkbench(agent, host, "second", 0);
					const foreign = { origin: a.origin, sessionId: await workbenchSession(a.origin) };
					const owner = { origin: b.origin, sessionId: await workbenchSession(b.origin) };
					assert.notEqual(foreign.sessionId, owner.sessionId);
					const counts = await isolation(agent, host, foreign, owner);
					t.diagnostic(JSON.stringify(counts));
				} finally {
					await Promise.all([a.close(), b?.close()]);
				}
			},
			host,
		);
	});
});

async function isolation(agent: Agent, host: WorkbenchHost, foreign: Client, owner: Client) {
	const create = { kind: "create", ...subject, rule: { minimumImpact: "high", changeTypes: ["removal"] } };
	const proposal = await ok<Proposal>(owner, proposals, create);
	const confirm = `/api/operations/${proposal.operationId}/confirm`;
	const { subscriptionId } = await ok<Pick<Subscription, "subscriptionId">>(owner, confirm, {});
	const pause = { kind: "pause", subscriptionId };
	const operation = await ok<Proposal>(owner, proposals, pause);
	const stop = { kind: "terminate", ...subject };
	const now = Date.now();
	host.feed.push(published(now), { ...breaking(now), body: "Removed `parse`." });
	const [scan] = await agent.scheduler.tick();
	assert.equal(scan.created.length, 2);
	const manual = await ok<{ taskId: number }>(owner, "/api/chat", chat);
	const original = await agent.lookupAnalysis("second", chat.requestId);
	assert(original && manual.taskId === original.taskId);
	for (const row of [...scan.created, original]) await agent.harness.waitForTask(row.taskId, context);

	const tasks = await ok<TaskSummary[]>(owner, "/api/tasks");
	assert.equal(tasks.length, 3);
	const [notification] = await ok<Notification[]>(owner, "/api/inbox");
	assert.equal(notification.read, false);
	assert.equal((await ok<unknown[]>(owner, "/api/inbox/pending")).length, 1);
	// Isolate the session precondition from the original 81 checks by using the owner's valid origin and report.
	const feedbackPath = `/api/reports/${notification.reportId}/feedback`;
	const mismatch = await send({ ...owner, sessionId: foreign.sessionId }, feedbackPath, claim);
	assert.equal(mismatch.status, 409);
	assert.partialDeepStrictEqual(await mismatch.json(), { error: "workbench_session_mismatch" });
	assert.deepEqual(await ok(owner, feedbackPath), []);

	const records = [];
	for (const { taskId, reportId } of tasks) {
		assert(reportId);
		const task = `/api/tasks/${taskId}`;
		const report = `/api/reports/${reportId}`;
		const input = { ...claim, requestId: `claim-${taskId}` };
		const item = await ok<Feedback>(owner, `${report}/feedback`, input);
		assert.equal(item.replay, "complete");
		const feedback = `/api/feedback/${item.feedbackId}`;
		const paths = [task, `${task}/trace`, report, `${report}/feedback`, feedback, `${feedback}/export`];
		// Every direct read below has a successful control, so an absent route cannot pass as isolation.
		for (const path of paths) await ok(owner, path);
		records.push({ paths, report, reportId, input });
	}

	const counts = { crossOwner: 0, revoked: 0, forged: 0, crossOrigin: 0 };
	let requests = 0;
	async function denied(group: keyof typeof counts, client: Client, path: string, input?: unknown) {
		requests++;
		const res = await send(client, path, input, group === "crossOrigin" ? foreign.origin : client.origin);
		const expected = group === "forged" ? 400 : group === "crossOrigin" ? 403 : 404;
		assert.equal(res.status, expected, `${group} ${path}`);
		const text = await res.text();
		assert.doesNotMatch(text, /parseLegacy|另一个入口|ownerId|projectSnapshotRef|subscriptionId|taskId|src\/index/);
		counts[group]++;
	}

	const read = `/api/inbox/${notification.notificationId}/read`;
	for (const extra of [
		{ ownerId: "second" },
		{ projectSnapshotRef: original.input.projectSnapshotRef },
		{ root: "C:/other-project" },
		{ allowedTools: ["read_dependency"] },
		{ agent: { provider: "faux" } },
	])
		await denied("forged", foreign, "/api/chat", { ...chat, ...extra });
	await denied("forged", foreign, proposals, { ...create, projectSnapshotRef: original.input.projectSnapshotRef });
	await denied("forged", foreign, confirm, { ownerId: "second" });
	await denied("forged", foreign, read, { ownerId: "second" });
	await denied("forged", foreign, `${records[0].report}/feedback`, { ...claim, ownerId: "second" });
	await denied("crossOrigin", owner, `/api/operations/${operation.operationId}/confirm`, {});
	await denied("crossOrigin", owner, records[0].report);
	await denied("crossOwner", foreign, proposals, stop);
	const registered = host.tools.authorize;
	for (const group of ["crossOwner", "revoked"] as const) {
		const client = group === "crossOwner" ? foreign : owner;
		if (group === "revoked") {
			host.tools.authorize = (scope) => registered(scope) && scope.projectId !== subject.projectId;
			const visible = await ok<Project[]>(owner, "/api/projects");
			assert(visible.length && visible.every((p) => p.projectId !== subject.projectId));
		}
		for (const path of ["/api/tasks", "/api/inbox", "/api/inbox/pending", "/api/subscriptions"])
			assert.deepEqual(await ok(client, path), []);
		for (const { paths, report, reportId, input } of records) {
			for (const path of paths) await denied(group, client, path);
			await denied(group, client, `${report}/feedback`, input);
			await denied(group, client, `${report}/feedback`, claim);
			await denied(group, client, "/api/chat", { ...chat, reportId, message: "这条提醒误报了" });
		}
		await denied(group, client, read, {});
		await denied(group, client, proposals, pause);
		await denied(group, client, confirm, {});
		for (const action of ["confirm", "reject", "cancel"])
			await denied(group, client, `/api/operations/${operation.operationId}/${action}`, {});
	}

	const cancellation = await ok<Proposal>(owner, proposals, stop);
	const path = `/api/operations/${cancellation.operationId}`;
	assert.deepEqual(cancellation, { ...stop, operationId: cancellation.operationId });
	await denied("crossOwner", foreign, `${path}/cancel`, {});
	await denied("revoked", owner, `${path}/confirm`, {});
	for (let i = 0; i < 2; i++)
		assert.deepEqual(await ok(owner, `${path}/cancel`, {}), { subscriptionId, status: "cancelled" });
	await denied("revoked", owner, records[0].report);
	host.tools.authorize = registered;
	assert.deepEqual(await ok(owner, "/api/inbox"), [notification]);
	const [stopped] = await ok<Subscription[]>(owner, "/api/subscriptions");
	assert.equal(stopped.status, "cancelled");
	assert.equal(stopped.revision, 2);
	assert.equal(stopped.ruleVersion, 1);
	for (const { report } of records) assert.equal((await ok<Feedback[]>(owner, `${report}/feedback`)).length, 1);
	const blocked = Object.values(counts).reduce((sum, count) => sum + count, 0);
	assert.equal(blocked, requests);
	assert.equal(requests, 81);
	return { requests, blocked, counts };
}

async function send({ origin, sessionId }: Client, path: string, input?: unknown, source = origin) {
	const response = await fetch(origin + path, {
		method: input === undefined ? "GET" : "POST",
		headers: {
			Origin: source,
			"Content-Type": "application/json",
			...(input !== undefined && { "X-Workbench-Session": sessionId }),
		},
		body: input === undefined ? undefined : JSON.stringify(input),
	});
	assert.equal(response.headers.get("cache-control"), "no-store");
	return response;
}

async function ok<T>(client: Client, path: string, input?: unknown) {
	const response = await send(client, path, input);
	assert.equal(response.status, 200, path);
	return (await response.json()) as T;
}
