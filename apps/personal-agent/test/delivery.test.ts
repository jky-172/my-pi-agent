// Exercise the public workbench CLI with its real timer, terminal feed and independent browser profiles.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { isolated } from "../scripts/proactive-fixtures.ts";
import type {
	Feedback,
	Notification,
	Pending,
	Report,
	Subscription,
	TaskSummary,
	TaskTrace,
} from "../src/web/contracts.ts";
import { browser } from "./workbench-browser.ts";
import { until } from "./workbench-host.ts";

const analysis = "帮我分析 example-sdk 升级到 2.0.0 的影响。";
const delegation = "以后帮我持续关注 example-sdk，只有新版移除了我正在使用的 API 时才提醒我。";
const correction = "这条提醒误报了，我们使用的是另一个入口。";
const comment = `演示反馈，待人工核实。\n${correction}`;
type Page = Awaited<ReturnType<typeof browser>>;

test("delivery · terminal releases without a browser, read-back after stop and fresh directory", async () => {
	mkdirSync(".artifacts", { recursive: true });
	const output = mkdtempSync(join(".artifacts", "delivery-"));
	console.log(output);
	await isolated(async (root) => {
		const directory = join(root, "演示 数据");
		const initial = await withWorkbench(directory, async (host) => {
			assert.deepEqual(await host.read("tasks"), []);
			const immediate = await withPage(host.origin, async (page) => {
				const version = (await page.call("Browser.getVersion")) as { product: string };
				await page.visible("#message");
				assert.equal(await page.evaluate("document.querySelector('#projectId').value"), "project-b");
				await page.fill("#message", analysis);
				await capture(page, output, "request");
				await page.click("#send");
				await page.visible(".report .affected");
				await capture(page, output, "report");
				const [task] = await host.read<TaskSummary[]>("tasks");
				const b = await host.read<Report>(`reports/${task.reportId}`);
				assert.equal(b.projectId, "project-b");
				assert.equal(b.installedVersion, "1.0.0");
				assert.equal(b.targetVersion, "2.0.0");
				assert.equal(b.locations[0].localName, "parseLegacy");
				assert.equal(b.locations[0].kind, "match");
				assert.equal(b.locations[0].file, "src/index.ts");
				assert.equal(b.locations[0].line, 1);
				assert.equal(b.locations[0].importPath, "example-sdk/legacy");
				assert.equal(b.releases[0].changes[0].exportName, "parse");
				assert.equal(b.releases[0].changes[0].evidenceLevel, "path_verified");
				const rendered = await page.evaluate<string>("document.querySelector('.report').innerText");
				for (const text of [b.locations[0].snippet, b.releases[0].excerpt, "src/index.ts:1"])
					assert(text && rendered.includes(text), text);
				await page.click("#trace");
				await page.wait("document.querySelector('dialog').innerText.includes('find_symbol_usage')");
				await capture(page, output, "trace");
				await page.click("dialog .close");
				const trace = await host.read<TaskTrace>(`tasks/${task.taskId}/trace`);
				assert.equal(trace.provider, "faux");
				assert.equal(trace.budget?.executed, 3);
				await page.fill("#projectId", "project-a");
				await send(page, analysis);
				await page.visible(".report .not_found");
				await capture(page, output, "different-path");
				const [other] = await host.read<TaskSummary[]>("tasks");
				const a = await host.read<Report>(`reports/${other.reportId}`);
				assert.equal(a.projectId, "project-a");
				assert.equal(a.locations[0].kind, "different_path");
				assert.equal(a.locations[0].importPath, "example-sdk");
				assert.deepEqual(a.releases, b.releases);
				assert.deepEqual(await host.read("inbox"), []);
				await page.fill("#projectId", "project-b");
				await send(page, delegation);
				await page.visible("#confirm");
				assert.deepEqual(await host.read("subscriptions"), []);
				await capture(page, output, "confirm");
				await page.click("#confirm");
				await page.visible(".editRule");
				return { browser: version.product, trace };
			});
			const [sub] = await host.read<Subscription[]>("subscriptions");
			assert.equal(sub.projectId, "project-b");
			assert.equal(sub.status, "active");
			assert.deepEqual(sub.rule, { minimumImpact: "high", changeTypes: ["removal"] });

			// No HTTP reads from publication through finalize. The CLI only prints after runtime.commit returns.
			const offline = await host.publish("release");
			const inbox = await host.read<Notification[]>("inbox");
			assert.equal(inbox.length, 1);
			assert.equal(inbox[0].taskId, offline.taskId);
			assert.equal(inbox[0].reason, "rule_matched");
			const notification = await host.read<Report>(`reports/${inbox[0].reportId}`);
			assert.equal(notification.releaseId, 200);
			assert.equal(notification.subscriptionId, sub.subscriptionId);
			assert.equal(notification.ruleVersion, sub.ruleVersion);
			assert.equal(notification.decision?.kind, "notify");

			const filtered = await host.publish("breaking");
			const weak = await host.publish("review");
			const saved = await withPage(`${host.origin}/#inbox`, async (page) => {
				await page.visible(".openReport");
				await capture(page, output, "inbox");
				await page.click(".openReport");
				await page.visible(".decision");
				assert.equal(await page.evaluate("location.hash"), `#task/${offline.taskId}`);
				await capture(page, output, "notification");
				await send(page, correction);
				await page.visible("#saveFeedback");
				assert.equal(await page.evaluate("document.querySelector('#feedbackType').value"), "false_positive");
				await page.fill("#expectedImpact", "not_found");
				await page.fill("#expectedNotification", "skip");
				await page.fill("#userComment", comment);
				await capture(page, output, "correction");
				await page.click("#saveFeedback");
				await page.visible(".comment");
				await capture(page, output, "saved");
				await page.click("nav .pending");
				await page.visible(".openReport");
				await capture(page, output, "pending");
				await page.click(".openReport");
				await page.visible(".verdict.uncertain");
				assert.equal(await page.evaluate("location.hash"), `#task/${weak.taskId}`);
				await page.click("nav .tasks");
				await page.click(`a[href='#task/${filtered.taskId}']`);
				await page.wait("document.querySelector('.decision')?.innerText.includes('未发送提醒')");
				await capture(page, output, "filtered");
				return snapshot(host.read);
			});
			assert.equal(saved.tasks.length, 5);
			assert.equal(saved.reports.length, 5);
			assert.deepEqual(saved.inbox, inbox);
			assert.equal(saved.pending.length, 1);
			assert.equal(saved.pending[0].taskId, weak.taskId);
			assert.deepEqual(
				saved.reports.find((r) => r.taskId === offline.taskId),
				notification,
			);
			assert.deepEqual(saved.reports.find((r) => r.taskId === filtered.taskId)?.decision, {
				kind: "skip",
				reason: "rule_not_matched",
			});
			assert.deepEqual(saved.reports.find((r) => r.taskId === weak.taskId)?.decision, {
				kind: "review",
				reason: "missing_import_path",
			});
			assert.equal(saved.tasks.find((t) => t.releaseId === 210)?.impact, "affected");
			assert.equal(saved.tasks.find((t) => t.releaseId === 110)?.impact, "uncertain");
			assert.equal(saved.feedback.length, 1);
			const [feedback] = saved.feedback;
			assert.equal(feedback.replay, "complete");
			assert.equal(feedback.feedbackType, "false_positive");
			assert.equal(feedback.userComment, comment);
			assert.equal(feedback.originalImpact, "affected");
			assert.equal(feedback.subscriptionId, sub.subscriptionId);
			assert.equal(feedback.releaseId, notification.releaseId);
			assert.equal(feedback.extractorVersion, notification.extractorVersion);
			assert.equal(feedback.expectedNotification, "skip");
			assert.equal(feedback.expectedImpact, "not_found");
			assert.equal(feedback.taskId, notification.taskId);
			assert.equal(feedback.reportId, notification.reportId);
			assert.equal(feedback.skillVersion, notification.skillVersion);
			assert.equal(feedback.ruleVersion, sub.ruleVersion);
			assert.deepEqual(saved.subscriptions, [preference(sub)]);
			return { immediate, events: [offline, filtered, weak], saved };
		});

		const reopened = await withWorkbench(directory, async ({ read }) => snapshot(read));
		assert.deepEqual(reopened, initial.saved);
		const fresh = await withWorkbench(join(root, "第二个空目录"), async ({ read }) => snapshot(read));
		for (const rows of Object.values(fresh)) assert.equal(rows.length, 0);
		const results = {
			at: new Date().toISOString(),
			node: process.version,
			browser: initial.immediate.browser,
			analysis,
			delegation,
			correction,
			trace: initial.immediate.trace,
			events: initial.events,
			beforeStop: initial.saved,
			afterRestart: reopened,
			fresh,
		};
		writeFileSync(join(output, "product.json"), `${JSON.stringify(results, null, 2)}\n`, { flag: "wx" });
		console.log("通过 A–F。原库全部记录一致，第二个目录为空。", output);
	});
});

async function withPage<T>(url: string, run: (page: Page) => Promise<T>) {
	const page = await browser();
	try {
		await page.size(1440, 1080);
		await page.open(url);
		const result = await run(page);
		assert.deepEqual(page.errors, []);
		return result;
	} finally {
		await page.close();
	}
}

async function send(page: Page, message: string) {
	await page.fill("#message", message);
	await page.click("#send");
}

async function capture(page: Page, output: string, name: string) {
	// Fit the complete report or drawer in the viewport without modifying the document.
	const height = await page.evaluate<number>(
		"Math.max(document.documentElement.scrollHeight, document.querySelector('dialog[open]')?.scrollHeight ?? 0)",
	);
	await page.size(1440, height);
	assert(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"));
	await page.screenshot(join(output, `${name}.png`));
	await page.size(1440, 1080);
}

type Read = <T>(path: string) => Promise<T>;
type Terminal = {
	origin: string;
	read: Read;
	publish(command: string): Promise<{ command: string; taskId: number; line: string }>;
};

async function withWorkbench<T>(directory: string, use: (terminal: Terminal) => Promise<T>) {
	const child = spawn(process.execPath, ["--conditions=source", "scripts/workbench.ts", directory, "0"], {
		windowsHide: true,
		timeout: 120000,
		killSignal: "SIGKILL",
	});
	const closed = once(child, "close");
	let error = "";
	child.stderr.on("data", (data) => {
		error += data;
	});
	let origin = "";
	const reports: { taskId: number; line: string }[] = [];
	createInterface({ input: child.stdout }).on("line", (line) => {
		const url = /http:\/\/127\.0\.0\.1:\d+/.exec(line);
		if (url) origin = url[0];
		const report = /^任务 #(\d+) 已提交报告/.exec(line);
		if (report) reports.push({ taskId: Number(report[1]), line });
	});
	try {
		await until(() => !!origin || child.exitCode !== null, "CLI ready", 30000);
		assert(origin, error);
		const result = await use({
			origin,
			async read<R>(path: string) {
				const response = await fetch(`${origin}/api/${path}`, { signal: AbortSignal.timeout(5000) });
				assert.equal(response.status, 200, path);
				return response.json() as Promise<R>;
			},
			async publish(command) {
				const before = reports.length;
				child.stdin.write(`${command}\n`);
				await until(() => reports.length > before, command, 20000);
				return { command, ...reports[before] };
			},
		});
		child.stdin.end("stop\n");
		await closed;
		assert.equal(child.exitCode, 0, error);
		return result;
	} finally {
		if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
		await closed;
	}
}

// Compare the confirmed configuration independently of the next scheduler tick.
function preference({
	subscriptionId,
	revision,
	projectId,
	packageName,
	installedVersion,
	status,
	rule,
	ruleVersion,
	intervalMs,
}: Subscription) {
	return { subscriptionId, revision, projectId, packageName, installedVersion, status, rule, ruleVersion, intervalMs };
}

async function snapshot(read: Read) {
	const tasks = await read<TaskSummary[]>("tasks");
	const reports: Report[] = [];
	const feedback: Feedback[] = [];
	for (const task of tasks) {
		assert(task.reportId);
		reports.push(await read<Report>(`reports/${task.reportId}`));
		feedback.push(...(await read<Feedback[]>(`reports/${task.reportId}/feedback`)));
	}
	return {
		tasks,
		reports,
		feedback,
		subscriptions: (await read<Subscription[]>("subscriptions")).map(preference),
		inbox: await read<Notification[]>("inbox"),
		pending: await read<Pending[]>("inbox/pending"),
	};
}
