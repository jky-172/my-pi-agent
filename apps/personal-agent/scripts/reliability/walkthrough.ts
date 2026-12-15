// Open the recovered F03 result in the shipped UI after the timed experiment has finished.
import assert from "node:assert/strict";
import { join } from "node:path";
import type { Feedback, TaskTrace } from "../../src/web/contracts.ts";
import { offlineHost } from "../../src/web/offline.ts";
import { browser } from "../../test/workbench-browser.ts";
import { start } from "../../test/workbench-host.ts";
import { published } from "../proactive-fixtures.ts";
import { plan, type Run } from "./protocol.ts";

export async function walkthrough(run: Run, directory: string, output: string) {
	const [first, recovery] = run.attempts;
	const original = recovery.sample?.before?.tasks[0];
	const result = recovery.sample?.after?.tasks[0];
	assert(result?.report && original && first.hit);
	console.log("1. 订阅", original.trigger?.subscriptionId, "发布", original.trigger?.releaseId);
	console.log("2. 强杀", first.pid, first.sample?.boundary?.point, first.signal);
	console.log(
		"3. 重开",
		recovery.pid,
		"任务",
		original.taskId,
		"检查点",
		original.checkpoint,
		"已保存",
		original.evidence,
	);
	console.log(
		"4. 恢复执行",
		recovery.sample?.phases.filter((p) => p.kind === "phase_started").map((p) => p.phase),
	);
	const host = offlineHost(["demo"]);
	host.feed.push(published(plan.epoch));
	const web = await start(directory, host);
	try {
		const page = await browser();
		try {
			await page.size(1440, 960);
			await page.open(`${web.origin}/#inbox`);
			await page.visible(".markRead");
			assert.equal(await page.evaluate("document.querySelectorAll('.openReport').length"), 1);
			await page.screenshot(join(output, "inbox.png"));
			await page.click(".openReport");
			await page.visible(".report .affected");
			assert.equal(await page.evaluate("location.hash"), `#task/${original.taskId}`);
			assert(
				(await page.evaluate<string>("document.querySelector('.report').innerText")).includes(
					result.report.reportId,
				),
			);
			await page.screenshot(join(output, "report.png"));
			const trace = await web.request<TaskTrace>(`tasks/${original.taskId}/trace`);
			assert.equal(trace.traceId, original.execution?.traceId);
			assert.equal(trace.budget?.attempts, 2);
			await page.click("#trace");
			await page.visible(".timeline li");
			assert.equal(await page.evaluate("document.querySelectorAll('.timeline li').length"), trace.phases.length);
			await page.screenshot(join(output, "trace.png"));
			await page.click("dialog .close");
			console.log("5. 唯一提醒与报告", result.decision, result.report.reportId, "模型预算", trace.budget);
			await page.click("#feedback");
			await page.fill("#feedbackType", "correct");
			await page.fill("#userComment", "已核对 parseLegacy 的导入路径");
			await page.click("#saveFeedback");
			await page.visible(".comment");
			const saved = await web.request<Feedback[]>(`reports/${result.report.reportId}/feedback`);
			assert.equal(saved.length, 1);
			assert.equal(saved[0].taskId, original.taskId);
			assert.equal(saved[0].feedbackType, "correct");
			assert.equal(web.commits.size, 0);
			assert.deepEqual(page.errors, []);
			run.details = {
				...run.details,
				feedbackId: saved[0].feedbackId,
				budget: trace.budget,
				requests: page.requests,
			};
			console.log("6. 反馈已保存", saved[0].feedbackId, "截图目录", output);
		} finally {
			await page.close();
		}
	} finally {
		await web.close();
	}
}
