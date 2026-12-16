// Open the recovered F03 result in the shipped UI after the timed experiment has finished.
import assert from "node:assert/strict";
import { join } from "node:path";
import type { Feedback, TaskTrace } from "../../src/web/contracts.ts";
import { offlineHost } from "../../src/web/offline.ts";
import { browser } from "../../test/workbench-browser.ts";
import { start } from "../../test/workbench-host.ts";
import { published } from "../proactive-fixtures.ts";
import { recoveryTimes } from "./process.ts";
import { plan, type Run } from "./protocol.ts";
import type { State } from "./state.ts";

function counts({ tasks, inbox }: State) {
	const reports = tasks.filter((t) => t.report).length;
	const notifications = inbox.filter((n) => n.kind === "notify").length;
	return `任务 ${tasks.length}，正式报告 ${reports}，确认提醒 ${notifications}`;
}

export async function walkthrough(run: Run, directory: string, output: string) {
	const [first, recovery] = run.attempts;
	const sample = recovery.sample;
	assert(first.sample?.boundary && sample?.before && sample.after);
	const { before, after } = sample;
	const [original] = before.tasks;
	const [result] = after.tasks;
	assert(result?.report && original && first.hit);
	const { boundary, phases } = first.sample;
	const committed = phases.filter((p) => p.kind === "committed").map((p) => p.phase);
	const resumed = sample.phases.filter((p) => p.kind === "phase_started").map((p) => p.phase);
	// Count host reads and only the model-selected calls added since the paused snapshot.
	const added = (result.calls ?? []).slice(original.calls?.length ?? 0);
	const tools = sample.tools.length + added.filter((c) => c.source === "executed").length;
	const elapsed = recoveryTimes(first, recovery).total;
	console.log(`F03 实测回放 · runId ${run.runId}`);
	console.log(
		`[1/6] 创建任务 #${boundary.taskId}，Release #${boundary.releaseId}，冻结规则 V${original.trigger?.ruleVersion}`,
	);
	console.log(`      订阅 ${original.trigger?.subscriptionId}，分析 ${boundary.analysisId}`);
	console.log(`[2/6] 已提交阶段 ${committed.join(" → ")}，下一阶段 ${original.checkpoint}`);
	console.log(`      持久化证据 ${original.evidence?.join("、")}`);
	console.log(
		`[3/6] 在 ${phases.at(-1)?.phase} 命中 ${boundary.point}，强杀 PID ${first.pid}，退出信号 ${first.signal}`,
	);
	console.log(`[4/6] PID ${recovery.pid} 重开原库，调度 ${before.scheduling}，${counts(before)}`);
	console.log(`      任务 #${original.taskId} 仍为 ${original.status}，检查点 ${original.checkpoint}`);
	console.log(`[5/6] 任务 #${result.taskId} 恢复执行 ${resumed.join(" → ")}，终态 ${result.status}`);
	console.log(
		`      额外业务工具调用 ${tools} 次，额外 Faux 请求 ${sample.requests} 次，调度补查 ${sample.pages} 页，重启至可查 ${elapsed.toFixed(1)} ms`,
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
			await page.size(1440, await page.evaluate<number>("document.querySelector('dialog').scrollHeight"));
			await page.screenshot(join(output, "trace.png"));
			await page.click("dialog .close");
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
			console.log(`[6/6] 工作台核验通过，${counts(after)}，恢复次数 ${trace.recoveries}`);
			console.log(`      ${result.report.reportId} · ${after.inbox[0].notificationId} · ${result.decision?.reason}`);
			console.log(
				`      模型尝试 ${trace.budget.attempts} 次，剩余 ${trace.budget.remaining} 次，未知 ${trace.budget.unknown} 次`,
			);
			console.log(`      反馈已保存 ${saved[0].feedbackId}，截图和记录目录 ${output}`);
		} finally {
			await page.close();
		}
	} finally {
		await web.close();
	}
}
