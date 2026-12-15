// Real loopback requests, local scheduler and SQLite. No remote requests or model credentials.
import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { request as send } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { isolated, published } from "../scripts/proactive-fixtures.ts";
import type {
	ChatReply,
	Feedback,
	Notification,
	Proposal,
	Report,
	Subscription,
	TaskSummary,
	TaskTrace,
} from "../src/web/contracts.ts";
import { offlineHost } from "../src/web/offline.ts";
import { start, until } from "./workbench-host.ts";

const message = "帮我看看 example-sdk 升级到 2.0.0 会不会影响当前项目。";
const input = { projectId: "project-b", requestId: "first", message };
const preference = "以后帮我关注 example-sdk，只有新版移除了我使用的 API 时才提醒我。";
const repeat = <T>(turn: () => Promise<T>) => Promise.all(Array.from({ length: 10 }, turn));

test("B · clarification, unsupported scope and temporary turns never start a model request", async () => {
	await isolated(async (dir) => {
		const web = await start(dir, offlineHost(["demo"]));
		try {
			const chat = (message: string) => web.request<ChatReply>("chat", { ...input, message });
			assert.equal((await chat("帮我看看这个依赖有没有升级风险。")).kind, "clarify");
			assert.equal((await chat("这次详细解释一下")).kind, "temporary");
			assert.equal((await chat("分析所有依赖")).kind, "unsupported");
			assert.equal((await chat("分析其他项目")).kind, "unsupported");
			assert.equal((await chat("分析 axios@2.0.0")).kind, "unsupported");
			assert.deepEqual(await chat("这条提醒误报了"), { kind: "feedback", feedbackType: "false_positive" });
			assert.deepEqual(await web.request("tasks"), []);
			const submitted = await chat(message);
			assert(submitted.kind === "task");
			await until(() => web.commits.has(submitted.taskId), "analysis commit");
			const reportId = `report-${submitted.taskId}`;
			const context = { ...input, packageName: "example-sdk", targetVersion: "2.0.0", reportId };
			const next = await web.request<ChatReply>("chat", { ...context, message: "那下一个版本呢" });
			assert(next.kind === "clarify" && next.packageName === "example-sdk" && !next.targetVersion);
			for (const text of [
				"这次分析遗漏了某个入口",
				"这条误报了，以后只提醒高影响移除",
				"以后只提醒高影响移除，这条误报了",
				"以后只提醒高影响移除， 这条误报了",
			]) {
				const response = await web.request<ChatReply>("chat", { ...context, message: text });
				assert(response.kind === "feedback" && response.reportId === reportId);
				if (text.includes("以后")) assert.equal(response.preference, "以后只提醒高影响移除");
			}
			const twice = await web.request<ChatReply>("chat", { ...context, message: "以后只提醒高影响移除这条误报了" });
			assert(twice.kind === "feedback" && !twice.preference);
			await web.request("chat", { ...context, projectId: "project-a" }, 404);
			assert.deepEqual(await web.request("subscriptions"), []);
			assert.deepEqual(await web.request(`reports/${reportId}/feedback`), []);
			assert.equal((await web.request<TaskSummary[]>("tasks")).length, 1);
		} finally {
			await web.close();
		}
	});
});

test("negative preference refers only to the selected confirmed notification and previews the remaining types", async () => {
	await isolated(async (dir) => {
		const host = offlineHost(["demo"]);
		host.scheduler.pollMs = 30;
		const web = await start(dir, host);
		try {
			const chat = (message: string, reportId?: string) =>
				web.request<ChatReply>("chat", { ...input, message, reportId });
			const negative = "以后不要提醒这种变更";
			assert.equal((await chat(negative)).kind, "unsupported");
			const create = await chat("以后帮我关注 example-sdk");
			assert(create.kind === "proposal");
			await web.request(`operations/${create.proposal.operationId}/confirm`, {});
			host.feed.push(published(Date.now()));
			await until(() => web.commits.size === 1, "notification", 15000);
			const [notice] = await web.request<Notification[]>("inbox");
			const update = await chat(negative, notice.reportId);
			assert(update.kind === "proposal" && update.proposal.kind === "update");
			assert.deepEqual(update.proposal.after.rule.changeTypes, ["breaking"]);
			assert.equal((await web.request<Subscription[]>("subscriptions"))[0].ruleVersion, 1);
			await web.request(`operations/${update.proposal.operationId}/reject`, {});
			const only = await chat("以后只提醒高影响移除", notice.reportId);
			assert(only.kind === "proposal");
			await web.request(`operations/${only.proposal.operationId}/confirm`, {});
			const last = await chat(negative, notice.reportId);
			assert(last.kind === "unsupported" && last.message.includes("最后一种"));
			assert.equal((await web.request<Subscription[]>("subscriptions"))[0].status, "active");
		} finally {
			await web.close();
		}
	});
});

test("H · ten concurrent submissions, confirmations, reads and corrections preserve one logical effect each", async (t) => {
	await isolated(async (dir) => {
		const host = offlineHost(["demo"], 60);
		host.scheduler.pollMs = 20;
		let web = await start(dir, host);
		try {
			const replies = await repeat(() => web.request<ChatReply>("chat", input));
			const [first] = replies;
			assert(first.kind === "task");
			assert(replies.every((reply) => reply.kind === "task" && reply.taskId === first.taskId));
			await until(() => web.commits.has(first.taskId), "analysis commit");
			const tasks = await web.request<TaskSummary[]>("tasks");
			assert.equal(tasks.length, 1);
			const trace = await web.request<TaskTrace>(`tasks/${first.taskId}/trace`);
			assert.equal(trace.budget?.attempts, 2);
			assert.equal(trace.budget.remaining, 2);
			assert.equal(trace.budget.tokens.total, null);
			await web.request("chat", { ...input, projectId: "project-a" }, 409);
			const turn = await web.request<ChatReply>("chat", { ...input, requestId: "subscribe", message: preference });
			assert(turn.kind === "proposal" && turn.proposal.kind === "create");
			const confirm = `operations/${turn.proposal.operationId}/confirm`;
			const receipts = await repeat(() => web.request<{ subscriptionId: string; revision: number }>(confirm, {}));
			assert(receipts.every((item) => item.subscriptionId === receipts[0].subscriptionId && item.revision === 1));
			const subscriptions = await web.request<Subscription[]>("subscriptions");
			assert.equal(subscriptions.length, 1);
			host.feed.push(published(Date.now()));
			await until(() => web.commits.size === 2, "scheduled task", 15000);
			const [notice] = await web.request<Notification[]>("inbox");
			assert.equal(notice.read, false);
			const reads = await repeat(() => web.request<{ read: boolean }>(`inbox/${notice.notificationId}/read`, {}));
			assert(reads.every((r) => r.read));
			const inbox = await web.request<Notification[]>("inbox");
			assert.equal(inbox.length, 1);
			assert(inbox[0].read);
			const path = `reports/${notice.reportId}`;
			const report = await web.request<Report>(path);
			const data = {
				requestId: "lost",
				feedbackType: "false_positive",
				expectedImpact: "not_found",
				userComment: "待复核",
			};
			const corrections = await repeat(() => web.request<Feedback>(`${path}/feedback`, data));
			const id = corrections[0].feedbackId;
			assert(corrections.every((row) => row.feedbackId === id && row.replay === "complete"));
			const saved = await web.request<Feedback[]>(`${path}/feedback`);
			assert.equal(saved.length, 1);
			t.diagnostic(
				JSON.stringify({
					analysis: [replies.length, tasks.length],
					confirmation: [receipts.length, subscriptions[0].revision],
					markRead: [reads.length, inbox.filter((n) => n.read).length],
					feedback: [corrections.length, saved.length],
				}),
			);
			await web.close();
			web = await start(dir, offlineHost(["demo"]));
			assert.deepEqual(await web.request(`${path}/feedback`, data), saved[0]);
			assert.deepEqual(await web.request(`feedback/${id}`), saved[0]);
			assert.deepEqual(await web.request(path), report);
			assert.deepEqual(await web.request("inbox"), inbox);
			assert.deepEqual(await web.request("chat", input), first);
			assert.deepEqual(await web.request(`tasks/${first.taskId}/trace`), trace);
			assert.deepEqual(await web.request(confirm, {}), receipts[0]);
			await web.request(`${path}/feedback`, { ...data, userComment: "不同" }, 409);
			await web.request(`${path}/feedback`, { ...data, requestId: "new" });
			assert.equal((await web.request<Feedback[]>(`${path}/feedback`)).length, 2);
			const exported = await web.request<object>(`feedback/${id}/export`);
			assert(!Object.hasOwn(exported, "userComment") && !Object.hasOwn(exported, "projectId"));
			const fresh = await web.request<ChatReply>("chat", { ...input, requestId: "new" });
			assert(fresh.kind === "task" && fresh.taskId !== first.taskId);
		} finally {
			await web.close();
		}
	});
});

test("a feedback retry survives restart but cannot target a different report on the same port", async () => {
	await isolated(async (root) => {
		const dir = join(root, "first");
		let web = await start(dir, offlineHost(["demo"]));
		const port = Number(new URL(web.origin).port);
		const original = web.request;
		const claim = { requestId: "lost", feedbackType: "false_positive", userComment: "项目 B 的反馈" };
		try {
			const first = await original<ChatReply>("chat", input);
			assert(first.kind === "task");
			await until(() => web.commits.has(first.taskId), "first report");
			const path = `reports/report-${first.taskId}/feedback`;
			const saved = await original<Feedback>(path, claim);
			assert.equal(saved.projectId, "project-b");
			await web.close();

			// Keep the original client, including its session and request ID, across both restarts.
			web = await start(dir, offlineHost(["demo"]), port);
			assert.deepEqual(await original(path, claim), saved);
			assert.deepEqual(await web.request(path), [saved]);
			await web.close();

			web = await start(join(root, "second"), offlineHost(["demo"]), port);
			const second = await web.request<ChatReply>("chat", { ...input, projectId: "project-a" });
			assert(second.kind === "task");
			assert.equal(second.taskId, first.taskId);
			await until(() => web.commits.has(second.taskId), "second report");
			const rejected = await original<{ error: string }>(path, claim, 409);
			assert.equal(rejected.error, "workbench_session_mismatch");
			await original("projects", undefined, 409);
			assert.deepEqual(await web.request(path), []);
			await original("chat", { ...input, requestId: "new" }, 409);
			assert.equal((await web.request<TaskSummary[]>("tasks")).length, 1);
			const current = await web.request<Feedback>(path, { ...claim, userComment: "项目 A 的反馈" });
			assert.equal(current.projectId, "project-a");
			assert.deepEqual(await web.request(path), [current]);
		} finally {
			await web.close();
		}
	});
});

test("a copied workbench cannot accept the original directory's mark-read command", async () => {
	await isolated(async (root) => {
		const dir = join(root, "original");
		const copy = join(root, "copy");
		const host = offlineHost(["demo"]);
		host.scheduler.pollMs = 30;
		let web = await start(dir, host);
		try {
			const original = web.request;
			const proposal = await original<ChatReply>("chat", { ...input, message: preference });
			assert(proposal.kind === "proposal");
			await original(`operations/${proposal.proposal.operationId}/confirm`, {});
			host.feed.push(published(Date.now()));
			await until(() => web.commits.size === 1, "unread notification", 15000);
			const [notice] = await original<Notification[]>("inbox");
			assert.equal(notice.read, false);
			const path = `inbox/${notice.notificationId}/read`;
			const port = Number(new URL(web.origin).port);
			await web.close();
			cpSync(dir, copy, { recursive: true });
			web = await start(copy, offlineHost(["demo"]), port);
			await original(path, {}, 409);
			assert.deepEqual(await web.request("inbox"), [notice]);
			assert.deepEqual(await web.request(path, {}), { read: true });
		} finally {
			await web.close();
		}
	});
});

test("subscription commands, rejection, both resume choices and cancellation are confirmed separately", async () => {
	await isolated(async (dir) => {
		const web = await start(dir, offlineHost(["demo"]));
		try {
			const propose = async (message: string) => {
				const reply = await web.request<ChatReply>("chat", { ...input, message, packageName: "example-sdk" });
				assert(reply.kind === "proposal");
				return `operations/${reply.proposal.operationId}`;
			};
			const create = await propose(preference);
			assert.deepEqual(await web.request("subscriptions"), []);
			const { subscriptionId } = await web.request<Subscription>(`${create}/confirm`, {});
			const edit = await propose("以后只提醒高影响的破坏性变更");
			await web.request(`${edit}/reject`, {});
			await web.request(`${edit}/confirm`, {}, 409);
			for (const mode of ["catchUp", "skip"]) {
				await web.request(`${await propose("暂停关注这个包")}/confirm`, {});
				const result = await web.request("chat", {
					...input,
					message: "恢复关注这个包",
					packageName: "example-sdk",
				});
				assert.deepEqual(result, { kind: "resume", subscriptionId });
				const resume = await web.request<Proposal>("subscriptions/proposals", {
					kind: "resume",
					mode,
					subscriptionId,
				});
				assert(resume.kind === "resume" && resume.mode === mode);
				await web.request(`operations/${resume.operationId}/confirm`, {});
			}
			await web.request(`${await propose("取消订阅")}/confirm`, {});
			const [sub] = await web.request<Subscription[]>("subscriptions");
			assert.equal(sub.status, "cancelled");
			assert.equal(sub.ruleVersion, 1);
			assert.equal(sub.revision, 6);
		} finally {
			await web.close();
		}
	});
});

test("loopback enforces Host, Origin, fetch metadata, content type, byte limits, closed schemas and redacted errors", async () => {
	await isolated(async (dir) => {
		const web = await start(dir, offlineHost(["demo"]));
		try {
			const origin = web.origin;
			async function check(headers: Record<string, string>, status: number, payload = JSON.stringify(input)) {
				const result = await new Promise<{ status?: number; text: string }>((resolve, reject) => {
					const req = send(`${origin}/api/chat`, { method: "POST", headers }, (res) => {
						let text = "";
						res.setEncoding("utf8");
						res.on("data", (chunk) => {
							text += chunk;
						});
						res.on("end", () => resolve({ status: res.statusCode, text }));
					});
					req.on("error", reject);
					req.write(payload);
					req.end();
				});
				assert.equal(result.status, status);
				assert.doesNotMatch(result.text, /secret|node_modules|sqlite|[A-Z]:\\/);
			}
			const bound = { origin, "X-Workbench-Session": web.sessionId };
			const headers = { ...bound, "Content-Type": "application/json" };
			await check({}, 403);
			await check({ ...headers, origin: "http://127.0.0.1:1234" }, 403);
			await check({ ...headers, "Sec-Fetch-Site": "cross-site" }, 403);
			await check({ ...headers, Host: "example.invalid" }, 403);
			await check({ origin, "Content-Type": "application/json" }, 409);
			await check(bound, 415);
			await check(headers, 413, "测".repeat(6000));
			await check(headers, 400, "{secret");
			for (const extra of [
				{ ownerId: "secret" },
				{ model: "secret" },
				{ projectSnapshotRef: "secret" },
				{ message: "x".repeat(1025) },
				{ projectId: "../secret" },
			])
				await check(headers, 400, JSON.stringify({ ...input, ...extra }));
			assert.deepEqual(await web.request("tasks"), []);
			assert.equal((await fetch(`${origin}/package.json`)).status, 404);
			const page = await fetch(origin);
			assert.match(page.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
		} finally {
			await web.close();
		}
	});
});
