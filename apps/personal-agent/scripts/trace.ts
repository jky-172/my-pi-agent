// Operate only on existing CLI demo sessions. Never resume pending work while inspecting it.
import { lstatSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AnalysisError, subscriptionAnalysisId } from "../src/analysis/snapshots.ts";
import type { AnalysisTimeline } from "../src/analysis/trace.ts";
import { withAgent } from "../src/runtime/startup.ts";

export async function inspectSessions(root: string, taskId?: string) {
	const matches: AnalysisTimeline[] = [];
	let unavailable = 0;
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		if (!entry.isDirectory() || entry.isSymbolicLink() || !/^analysis-[A-Za-z0-9_-]{1,128}$/.test(entry.name))
			continue;
		const directory = join(root, entry.name);
		if (!lstatSync(join(directory, "session.sqlite"), { throwIfNoEntry: false })?.isFile()) continue;
		const analysisId = entry.name.slice("analysis-".length);
		if (subscriptionAnalysisId.test(analysisId)) continue;
		try {
			const trace = await withAgent(directory, (host) => host.traceAnalysis("demo", analysisId));
			if (trace && (!taskId || String(trace.taskId) === taskId)) matches.push(trace);
		} catch {
			unavailable++;
		}
	}
	if (taskId) {
		if (matches.length !== 1)
			throw new AnalysisError("invalid_input", matches.length ? "ambiguous_task_use_analysis_id" : "task_not_found");
		return matches[0];
	}
	matches.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
	return {
		unavailable,
		recent: matches.slice(0, 20).map(({ analysisId, taskId, startedAt, status, reason, impact, budget }) => ({
			analysisId,
			taskId,
			startedAt,
			status,
			reason,
			impact,
			budget,
		})),
	};
}

export function exportTrace(t: AnalysisTimeline, path: string) {
	const markdown = path.endsWith(".md");
	if (!markdown && !path.endsWith(".json")) throw new AnalysisError("invalid_input", "expected_json_or_markdown");
	try {
		writeFileSync(path, markdown ? renderTrace(t) : `${JSON.stringify(t, null, 2)}\n`, { flag: "wx", mode: 0o600 });
	} catch {
		throw new AnalysisError("unavailable", "trace_export_failed");
	}
	return { analysisId: t.analysisId, traceId: t.traceId, exported: markdown ? "markdown" : "json" };
}

function renderTrace(t: AnalysisTimeline) {
	const { budget: b, config: c } = t;
	const lines = [
		`# 分析 ${t.analysisId}`,
		`任务 ${t.taskId} · Trace ${t.traceId} · ${t.status} · ${t.reason ?? "无终态原因"}`,
		`策略 ${t.skillVersion} · 提取器 ${t.extractorVersion}`,
		...(t.subscriptionId
			? [
					`订阅 ${t.subscriptionId} · Release ${t.releaseId} · 偏好 V${t.ruleVersion} · ${t.decision?.reason ?? "未决策"}`,
				]
			: []),
		...(c.provider === "rules"
			? [`确定性分析，观测到的工具调用次数为 ${t.observedRuleTools ?? "未知"}。`]
			: [
					`${c.provider}/${c.modelId} · ${c.promptVersion}`,
					`模型尝试 ${b.attempts}/${c.maxModelAttempts}，确认发送 ${b.sent}，发送未知 ${b.unknownDelivery}，工具扣额 ${b.charged}/${c.maxToolCalls}，复用 ${b.reused}，拒绝 ${b.rejected}。`,
				]),
		`已知输入 / 输出 Token 为 ${b.tokens.input ?? "未知"} / ${b.tokens.output ?? "未知"}，${b.tokens.missing} 次缺少可信用量。恢复 ${t.recoveries} 次。`,
		`观测状态为 ${t.observation}。校验问题为 ${t.verification.issues.join("、") || "无记录"}。报告为 ${t.reportId ?? "未提交"}。`,
		"## 执行时间线",
	];
	const timeline = [
		...t.runs.map((r, i) => [r.startedAt, `${i ? "接管" : "首次运行"} ${r.id} · ${r.phase}`]),
		...t.phases.map((p) => [p.startedAt, `${p.phase} · ${p.outcome} · ${p.durationMs.toFixed(2)} ms`]),
		...t.attempts.map((a) => [a.startedAt, `模型 #${a.number} · ${a.attemptId} · ${a.status} · ${a.settlement}`]),
		...t.tools.map((c) => [
			c.startedAt,
			`${c.id} · ${c.tool} · ${c.permission} · ${c.source} · ${c.reason ?? c.status}`,
		]),
	];
	timeline.sort(([a], [b]) => a.localeCompare(b));
	return `${[...lines, ...timeline.map(([at, text]) => `- ${at}　${text}`)].join("\n\n")}\n`;
}
