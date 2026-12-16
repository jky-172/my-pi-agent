// Exercise real HTTP receipts, Chromium's polling loop and single-writer recovery on new offline workbenches.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync } from "node:fs";
import { join } from "node:path";
import type {
	ChatReply,
	Feedback,
	Notification,
	Proposal,
	Report,
	Subscription,
	TaskSummary,
	TaskTrace,
} from "../../src/web/contracts.ts";
import { browser } from "../../test/workbench-browser.ts";
import { until, workbenchSession } from "../../test/workbench-host.ts";
import { checkFrozen, checkSingle } from "./assertions.ts";
import { recoveryTimes } from "./process.ts";
import { now, plan, type Run } from "./protocol.ts";
import { workbenches } from "./web-process.ts";

type Launch = ReturnType<typeof workbenches>["launch"];
type Server = ReturnType<Launch>;
type Client = Awaited<ReturnType<typeof connect>>;
type Page = Awaited<ReturnType<typeof browser>>;

const analysis = { requestId: "web-request", projectId: "project-b", message: "分析 example-sdk 升级到 2.0.0 的影响" };
const correction = { requestId: "web-feedback", feedbackType: "correct", userComment: "核对了导入位置" };

export async function web(run: Run, directory: string): Promise<void> {
	const fleet = workbenches(run, directory);
	const details: Record<string, unknown> = {};
	run.details = details;
	let page: Page | undefined;
	try {
		if (run.faultPoint === "poll") {
			page = await browser();
			const version = (await page.call("Browser.getVersion")) as { product: string };
			details.browser = version.product;
		}
		const owner = fleet.launch("start");
		const client = await connect(await owner.go());
		details.sessionHash = client.hash;
		const next =
			run.scenario === "F15"
				? await takeover(run, directory, fleet.launch, owner, client)
				: await reconnect(run, fleet.launch, owner, client, page);
		details.timing = recoveryTimes(owner.log, next.log);
		if (run.faultPoint === "isolation") await isolate(directory, fleet.launch, client, details);
	} catch (error) {
		if (run.status === "not_run") {
			if (/EPERM|EACCES|CHROMIUM_BIN|Chromium exited/.test(String(error))) run.status = "blocked";
			else if (/Timeout|deadline/.test(String(error))) run.status = "timeout";
		}
		throw error;
	} finally {
		await Promise.all([fleet.close(), page?.close()]);
	}
}

async function connect(address: string | undefined, prior?: { origin: string; hash: string }) {
	assert(address, "workbench closed before listening");
	const origin = address;
	const session = await workbenchSession(origin);
	const hash = createHash("sha256").update(session).digest("hex");
	if (prior) {
		assert.equal(origin, prior.origin);
		assert.equal(hash, prior.hash);
	}
	const port = Number(new URL(origin).port);
	function send(path: string, body?: object) {
		return fetch(`${origin}/api/${path}`, {
			headers: { Origin: origin, "X-Workbench-Session": session, "Content-Type": "application/json" },
			signal: AbortSignal.timeout(12000),
			...(body && { method: "POST", body: JSON.stringify(body) }),
		});
	}
	async function request<T>(path: string, body?: object, expected = 200) {
		const response = await send(path, body);
		assert.equal(response.status, expected, path);
		return response.json() as Promise<T>;
	}
	return { origin, port, hash, send, request };
}

async function proposal(client: Client) {
	const operation = await client.request<Proposal>("subscriptions/proposals", {
		kind: "create",
		projectId: "project-b",
		packageName: "example-sdk",
		rule: { minimumImpact: "high", changeTypes: ["removal"] },
	});
	assert.equal(operation.kind, "create");
	return operation.operationId;
}

async function completed(client: Client, id: number) {
	await until(async () => (await client.request<TaskSummary>(`tasks/${id}`)).terminal, "workbench result");
	const list = await client.request<TaskSummary[]>("tasks");
	assert.equal(list.length, 1);
	const [task] = list;
	assert.equal(task.taskId, id);
	assert.equal(task.status, "completed");
	assert(task.reportId);
	const report = await client.request<Report>(`reports/${task.reportId}`);
	assert.equal(report.taskId, id);
	assert.equal(report.impact, plan.fixtures.B.impact);
	assert.equal(report.locations[0].localName, "parseLegacy");
	return report;
}

async function lost(run: Run, owner: Server, client: Client, path: string, payload: object) {
	// fetch resolves on headers. Even an empty HTTP reply would disqualify this injection.
	const pending = client.send(path, payload).then(
		(reply) => reply.status,
		(error: unknown) => error,
	);
	if (!(await Promise.race([owner.hit, pending.then(() => false)]))) {
		if (run.status === "not_run") run.status = "not_triggered";
		assert.fail(`no pause before HTTP response for ${path}: ${String(await pending)}`);
	}
	const sample = await owner.kill();
	const error = await pending;
	assert(error instanceof TypeError, `expected a disconnected socket, received ${String(error)}`);
	assert(run.details);
	Object.assign(run.details, { lost: path, clientError: error.message, headersReceived: false });
	return sample;
}

async function reconnect(run: Run, launch: Launch, owner: Server, client: Client, page?: Page) {
	const details = run.details;
	assert(details);
	let operationId: string | undefined;
	let original: Report | undefined;
	if (page) await disconnect(owner, page, client, details);
	else if (run.faultPoint === "analysis") {
		details.requestId = analysis.requestId;
		await lost(run, owner, client, "chat", analysis);
	} else if (run.faultPoint === "confirmation") {
		operationId = await proposal(client);
		details.operationId = operationId;
		const sample = await lost(run, owner, client, `operations/${operationId}/confirm`, {});
		assert.equal(sample.extra?.operationId, operationId);
	} else {
		assert(["feedback", "isolation"].includes(run.faultPoint));
		const reply = await client.request<ChatReply>("chat", analysis);
		assert(reply.kind === "task");
		original = await completed(client, reply.taskId);
		details.requestId = correction.requestId;
		details.reportId = original.reportId;
		await lost(run, owner, client, `reports/${original.reportId}/feedback`, correction);
	}
	const next = launch("recover", client.port);
	await connect(await next.go(), client);
	// Keep using the old client's session and IDs. A new server identity would invalidate the retry.
	let readable: { readable: number; readAt: string };
	if (operationId) {
		const [sub] = await client.request<Subscription[]>("subscriptions");
		assert(sub && sub.revision === 1 && sub.ruleVersion === 1);
		readable = { readable: now(), readAt: new Date().toISOString() };
		const receipt = await client.request(`operations/${operationId}/confirm`, {});
		assert.deepEqual(receipt, { subscriptionId: sub.subscriptionId, revision: 1, ruleVersion: 1, status: "active" });
		const rows = await client.request<Subscription[]>("subscriptions");
		assert.deepEqual(rows, [sub]);
		details.receipt = receipt;
	} else {
		const id = owner.log.sample?.boundary?.taskId;
		assert(id);
		const report = await completed(client, id);
		if (original) {
			assert.deepEqual(report, original);
			const path = `reports/${report.reportId}/feedback`;
			const [saved] = await client.request<Feedback[]>(path);
			assert(saved && saved.replay === "complete" && saved.reportId === original.reportId);
			readable = { readable: now(), readAt: new Date().toISOString() };
			assert.deepEqual(await client.request(path, correction), saved);
			assert.deepEqual(await client.request(path), [saved]);
			assert.deepEqual(await client.request(`feedback/${saved.feedbackId}`), saved);
			details.feedbackId = saved.feedbackId;
		} else {
			readable = { readable: now(), readAt: new Date().toISOString() };
			if (page) await reconnected(page, report, details);
			else {
				const retry = await client.request<ChatReply>("chat", analysis);
				assert(retry.kind === "task" && retry.taskId === id);
			}
		}
		const trace = await client.request<TaskTrace>(`tasks/${id}/trace`);
		assert.equal(trace.budget?.attempts, page ? 3 : 2);
		assert.equal(trace.budget.remaining, page ? 1 : 2);
		assert.equal(trace.budget.unknown, page ? 1 : 0);
		details.budget = trace.budget;
	}
	const sample = await next.stop(readable);
	const { before, after } = sample;
	checkFrozen(before, after);
	assert.deepEqual(after.inbox, []);
	assert.deepEqual(after.missing, []);
	if (operationId) {
		assert.deepEqual(sample.extra?.subscriptionBefore, { revision: 1, operationId });
		assert.equal(before.ruleVersion, 1);
		assert.equal(after.ruleVersion, 1);
		assert.deepEqual(after.tasks, []);
	} else {
		const [task] = before.tasks;
		assert.equal(before.tasks.length, 1);
		assert.equal(after.tasks.length, 1);
		assert.equal(task.taskId, owner.log.sample?.boundary?.taskId);
		assert.equal(task.input.analysisId, owner.log.sample?.boundary?.analysisId);
		assert.equal(after.tasks[0].status, "completed");
		assert.equal(after.tasks[0].attempts.length, (owner.log.sample?.requests ?? 0) + sample.requests);
		if (original) {
			assert.deepEqual(before.tasks, after.tasks);
			assert.deepEqual(sample.extra?.feedbackBefore, [details.feedbackId]);
			assert.deepEqual(sample.phases, []);
			assert.equal(sample.requests, 0);
		} else {
			assert.equal(task.status, "pending");
			assert.equal(task.checkpoint, page ? "agent_analysis" : "read_dependency");
			assert.equal(task.attempts.length, page ? 1 : 0);
			if (page) {
				assert.equal(task.attempts[0].settlement, "reserved");
				assert.equal(after.tasks[0].attempts[0].settlement, "unknown");
			}
		}
	}
	return next;
}

async function disconnect(owner: Server, page: Page, client: Client, details: Record<string, unknown>) {
	await page.open(client.origin);
	await page.fill("#message", analysis.message);
	await page.click("#send");
	await page.visible(".progress .spinner");
	assert(await owner.waiting);
	const id = await page.evaluate<number>("Number(location.hash.split('/')[1])");
	const poll = `GET /api/tasks/${id}`;
	await until(() => page.requests.filter((r) => r === poll).length >= 2, "repeated browser poll");
	details.pollsBeforeKill = page.requests.filter((r) => r === poll).length;
	owner.send("polled");
	const sample = await owner.kill();
	assert.equal(id, sample.boundary?.taskId);
	await page.wait('document.querySelector("#connection").textContent === "等待重连"');
	details.disconnected = now();
	details.document = await page.evaluate("performance.timeOrigin");
}

async function reconnected(page: Page, report: Report, details: Record<string, unknown>) {
	await page.visible(".report .affected");
	details.visible = now();
	assert.equal(await page.evaluate("performance.timeOrigin"), details.document);
	assert.equal(await page.evaluate("location.hash"), `#task/${report.taskId}`);
	assert.equal(await page.evaluate('document.querySelector("#connection").textContent'), "服务已连接");
	assert((await page.evaluate<string>('document.querySelector(".report").innerText')).includes(report.reportId));
	assert.equal(page.requests.filter((r) => r === "POST /api/chat").length, 1);
	details.requests = page.requests;
}

async function isolate(root: string, launch: Launch, client: Client, details: Record<string, unknown>) {
	const copy = join(root, "copy");
	cpSync(join(root, "workbench"), copy, { recursive: true });
	const path = `reports/${details.reportId}/feedback`;
	const rejected: string[] = [];
	details.rejected = rejected;
	for (const [role, directory] of [
		["different-database", join(root, "other")],
		["copied-directory", copy],
		["other-owner", join(root, "workbench")],
	]) {
		const control = launch(role, client.port, directory);
		const other = await connect(await control.go());
		assert.equal(other.origin, client.origin);
		assert.notEqual(other.hash, client.hash);
		if (role === "different-database") {
			const reply = await other.request<ChatReply>("chat", analysis);
			assert(reply.kind === "task");
			assert.equal((await completed(other, reply.taskId)).reportId, details.reportId);
		}
		const status = role === "other-owner" ? 404 : 200;
		const prior = await other.request(path, undefined, status);
		assert.partialDeepStrictEqual(await client.request(path, correction, 409), {
			error: "workbench_session_mismatch",
		});
		assert.deepEqual(await other.request(path, undefined, status), prior);
		await control.stop();
		rejected.push(role);
	}
}

async function takeover(run: Run, directory: string, launch: Launch, owner: Server, client: Client) {
	const busy = launch("live-contender");
	assert.equal(await busy.go(), undefined);
	await busy.rejected();
	const id = await proposal(client);
	const receipt = await client.request<Subscription>(`operations/${id}/confirm`, {});
	owner.send("release");
	const first = await owner.kill();
	assert(existsSync(join(directory, "workbench", "owner.sqlite")));
	const contenders = [launch("contender-b", client.port), launch("contender-c", client.port)];
	const ready = await Promise.all(contenders.map((c) => c.ready));
	assert(ready.every(Boolean));
	const origins = await Promise.all(contenders.map((c) => c.go()));
	assert.equal(origins.filter(Boolean).length, 1);
	const index = origins.findIndex(Boolean);
	const winner = contenders[index];
	const loser = contenders[1 - index];
	await loser.rejected();
	await connect(origins[index], client);
	const hit = first.boundary;
	assert(hit && hit.analysisId === `event_${receipt.subscriptionId}_${plan.fixtures.B.id}`);
	const report = await completed(client, hit.taskId);
	const notices = await client.request<Notification[]>("inbox");
	assert.equal(notices.length, 1);
	assert.equal(notices[0].taskId, hit.taskId);
	assert.equal(notices[0].notificationId, report.decision?.notificationId);
	const sample = await winner.stop({ readable: now(), readAt: new Date().toISOString() });
	checkSingle(run, sample.before, "finalize");
	checkSingle(run, sample.after);
	checkFrozen(sample.before, sample.after);
	assert.deepEqual(
		sample.phases.filter((e) => e.kind === "phase_started").map((e) => e.phase),
		["finalize"],
	);
	assert.equal(sample.phases.filter((e) => e.kind === "committed").length, 1);
	assert.equal(sample.scans[0]?.duplicates, 1);
	assert.deepEqual(sample.tools, []);
	assert.equal(sample.requests, 0);
	assert(run.details);
	Object.assign(run.details, {
		winner: winner.log.pid,
		rejected: [busy.log.pid, loser.log.pid],
		reportId: report.reportId,
		notificationId: notices[0].notificationId,
	});
	return winner;
}
