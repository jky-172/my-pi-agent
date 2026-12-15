// Committed business results own the conclusion. Trace details come from optional observations.
import type { Project, Report, TaskSummary, TaskTrace } from "../../src/web/contracts.ts";
import { button, data, date, duration, el, empty, icon, projectName, ruleText, show } from "./ui.ts";

export const impacts = { affected: "确认受影响", not_found: "未发现影响", uncertain: "待核实" };
const statuses = {
	pending: "已入队",
	running: "分析中",
	waiting: "等待中",
	sleeping: "已挂起",
	completing: "正在提交",
	completed: "已完成",
	failed: "执行失败",
	aborted: "已中止",
	orphaned: "无法恢复",
	faulted: "执行故障",
};
const phases: Record<string, string> = {
	read_dependency: "读取锁定版本",
	load_releases: "获取发布区间",
	agent_analysis: "分析变更与项目用法",
	extract_changes: "提取上游变更",
	find_usage: "查询静态导入",
	assess_impact: "核验影响范围",
	finalize: "提交分析结果",
};
const reasons: Record<string, string> = {
	exact_match: "已核实的变更与项目导入路径、导出名完全匹配。",
	no_matching_import: "在已扫描的静态命名导入中，未发现路径与导出名都匹配的用法。",
	rule_matched: "本次发布命中已确认的提醒规则",
	rule_not_matched: "变更类型未命中本次任务的提醒规则",
	historical_change: "仅较早发布中的变更命中项目导入",
	missing_import_path: "上游未说明完整导入路径，只能列出同名候选。",
	missing_export_name: "无法确定发生变更的导出名。",
	ambiguous_scope: "无法确认变更适用的范围。",
	missing_change: "发布记录中缺少可核验的变更说明。",
	missing_trigger_release: "未找到触发本次检查的发布。",
	unsupported_change: "尚不支持核实这种变更。",
	missing_target: "未找到目标版本的发布。",
	no_release_evidence: "没有发布证据。",
	unverified_version_history: "版本历史未经核实。",
	unverified_collection: "无法核实发布采集是否完整。",
	unrecognized_tag: "无法识别版本标签。",
	empty_release_body: "发布原文为空。",
	incomplete_scan: "静态扫描未覆盖所有导入语法。",
	syntax_error: "源码存在语法错误",
	require: "不支持 require 调用",
	dynamic_import: "不支持动态导入",
	type_import: "不支持类型导入",
	default_import: "不支持默认导入",
	namespace_import: "不支持命名空间导入",
	reexport: "不支持转导出（reexport）",
	parser_limit: "超过解析器限制",
	no_typescript_sources: "没有可扫描的 TypeScript 文件",
	unclassified_release: "区间内有尚未核实的发布。",
	missing_release_review: "模型未声明读完所有发布。",
	output_truncated: "模型输出被截断。",
	model_budget_exhausted: "模型尝试次数已用尽。",
	snapshot_missing: "原始快照缺失。",
	snapshot_invalid: "原始快照校验失败。",
	evidence_missing: "原始证据不完整。",
	task_failed: "任务失败，未记录具体原因。",
	scope_denied: "项目权限已失效。",
};
export function reason(code: string) {
	return Object.hasOwn(reasons, code) ? reasons[code] : code;
}

export function taskRow(task: TaskSummary, projects: Project[]) {
	const { taskId, packageName, targetVersion, status, projectId, impact } = task;
	const tone = impact ?? (task.terminal ? "failed" : "running");
	const link = el(
		"a",
		"taskRow",
		icon("package"),
		el(
			"div",
			"flex",
			el("code", "strong", `${packageName} → ${targetVersion}`),
			el(
				"small",
				"",
				`${projectName(projects, projectId)} · ${task.subscriptionId ? "订阅检查" : "即时分析"} · #${taskId}`,
			),
		),
		el("span", `badge ${tone}`, impact ? impacts[impact] : statuses[status]),
		el("time", "", date(task.createdAt)),
		icon("chevron"),
	);
	link.href = `#task/${taskId}`;
	return link;
}

export function taskView(task: TaskSummary, trace: () => void) {
	const { taskId, checkpoint, packageName, installedVersion, targetVersion, reason: error, terminal } = task;
	return el(
		"section",
		"progress panel",
		!terminal && el("span", "spinner"),
		el("small", "", `任务 #${taskId} · ${statuses[task.status]}`),
		el("h1", "", terminal ? "分析未能完成" : checkpoint ? (phases[checkpoint] ?? checkpoint) : "等待任务执行"),
		el("code", "", `${packageName} ${installedVersion ?? "当前版本"} → ${targetVersion}`),
		el(
			"p",
			"muted",
			terminal
				? error
					? reason(error)
					: "未记录失败原因"
				: "服务会在后台继续分析。可关闭页面，稍后从最近任务查看。",
		),
		button("运行详情", trace, "", "trace", "trace"),
	);
}

const levels = { path_verified: "路径已核验", symbol_only: "仅符号", insufficient: "证据不足" };
const types: Record<string, string> = {
	removal: "API 移除",
	breaking: "破坏性变更",
	rename: "重命名",
	behavior: "行为变化",
	deprecation: "弃用",
	planned_removal: "计划移除",
	other: "其他变更",
};

function releaseView(item: Report["releases"][number]) {
	const { releaseUrl, tagName, version, changes, excerpt } = item;
	const root = el("article", "evidence", el("strong", "mono", `${tagName} · Release #${item.releaseId}`));
	if (tagName !== version && tagName !== `v${version}`) root.append(el("code", "", `版本 ${version}`));
	for (const change of changes) {
		root.append(
			el(
				"div",
				"tags",
				el("span", "badge", levels[change.evidenceLevel]),
				el("span", "", types[change.changeType] ?? change.changeType),
				change.exportName && el("code", "", change.exportName),
				change.importPath && el("code", "", change.importPath),
			),
			el("blockquote", "", el("small", "", `L${change.line}`), change.evidenceSnippet),
		);
	}
	if (excerpt && !changes.some((c) => c.evidenceSnippet === excerpt))
		root.append(el("details", "", el("summary", "", "发布原文节选"), el("pre", "", excerpt)));
	if (!changes.length && !excerpt) root.append(el("p", "muted", "没有可用的原文片段。"));
	if (releaseUrl) {
		// Fixture URLs are identifiers. Never follow them or arbitrary links embedded in prose.
		if (/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/tag\/[\w.@%-]+$/.test(releaseUrl)) {
			const link = el("a", "textLink", "在 GitHub 查看原文");
			link.href = releaseUrl;
			link.target = "_blank";
			link.rel = "noopener noreferrer";
			root.append(link);
		} else root.append(el("small", "url", releaseUrl));
	}
	return root;
}

function importView(item: Report["locations"][number]) {
	const labels = { match: "精确命中", candidate: "候选位置", different_path: "同名，导入路径不同" };
	return el(
		"article",
		"evidence",
		el(
			"div",
			"tags",
			el("strong", "mono", `${item.file}:${item.line}:${item.column}`),
			el("span", "badge", labels[item.kind]),
		),
		item.snippet && el("pre", "source", item.snippet),
		data(
			["导入入口", el("code", "", item.importPath)],
			["上游导出", el("code", "", item.exportName)],
			["本地名称", el("code", "", item.localName)],
		),
	);
}

const coverageText = { complete: "完整", incomplete: "有缺口" };
const decisions = { notify: "已发送站内提醒", review: "已列入待核实", skip: "未发送提醒" };

export function reportView(report: Report, project: string, trace: () => void, feedback: () => void) {
	const { taskId, packageName, installedVersion, targetVersion, impact, endedAt, coverage, decision, rule } = report;
	const first = report.locations.find((l) => l.kind === "match") ?? report.locations[0];
	const c = coverage.candidates;
	const outcomes: Record<string, string> = {
		uncovered: "未覆盖全部发布",
		omitted: "有遗漏",
		empty: "无候选",
		candidates: "已提出候选",
		unverified: "核验有缺口",
	};
	const severity = { high: "高影响", none: "未命中", unknown: "等级未知" };
	return el(
		"section",
		"report",
		el(
			"div",
			"heading",
			el(
				"div",
				"flex",
				el("small", "", `${project} · 任务 #${taskId} 已完成 · ${date(endedAt)}`),
				el("h1", "mono", `${packageName} ${installedVersion} → ${targetVersion}`),
			),
			button("运行详情", trace, "", "trace", "trace"),
			button("反馈纠正", feedback, "primary", "feedback", "feedback"),
		),
		el(
			"div",
			`verdict ${impact}`,
			el("h2", "", impacts[impact], el("span", "badge", severity[report.impactLevel])),
			el("p", "", reason(report.reason)),
			first &&
				el(
					"code",
					"strong",
					`${first.kind === "different_path" ? "同名但路径不同 · " : first.kind === "candidate" ? "候选 · " : ""}${first.file}:${first.line} · ${first.importPath} · ${first.exportName}`,
				),
			report.advice && el("p", "", report.advice),
		),
		decision &&
			el(
				"div",
				"decision",
				el("strong", "", decisions[decision.kind]),
				el("span", "", reason(decision.reason)),
				rule && el("small", "", `触发发布 #${report.releaseId} · 规则 V${report.ruleVersion} · ${ruleText(rule)}`),
			),
		el(
			"div",
			"split",
			el(
				"section",
				"panel",
				el("h2", "", icon("package"), "上游发布"),
				...report.releases.map(releaseView),
				!report.releases.length && empty("没有可用的发布证据"),
			),
			el(
				"section",
				"panel",
				el("h2", "", icon("code"), "项目导入"),
				...report.locations.map(importView),
				!report.locations.length && empty("没有记录可展示的导入位置", "inspect"),
			),
		),
		el(
			"section",
			"panel",
			el("h2", "", "覆盖范围"),
			data(
				["升级区间", el("code", "", `(${installedVersion}, ${targetVersion}]`)],
				["发布采集", coverage.releases ? coverageText[coverage.releases] : "未记录"],
				["静态导入扫描", coverage.scan ? coverageText[coverage.scan] : "未记录"],
				[
					"模型候选",
					c &&
						`${outcomes[c.outcome] ?? c.outcome} · 声明已读 ${c.reviewed}，缺少 ${c.missing}，有遗漏 ${c.omitted}`,
				],
				["覆盖缺口", coverage.gaps.map(reason).join(" · ")],
				["报告编号", report.reportId],
			),
		),
	);
}

export function traceView(task: TaskSummary, trace: TaskTrace) {
	const { budget, observation, observedRuleTools } = trace;
	const tokens = budget?.tokens;
	const timeline = el("ol", "timeline");
	const outcomes: Record<string, string> = {
		committed: "已提交",
		failed: "失败",
		shutdown: "服务关闭",
		interrupted: "已中断",
	};
	for (const row of trace.phases) {
		timeline.append(
			el(
				"li",
				"",
				el("strong", "", phases[row.phase] ?? row.phase),
				el("span", "", `${outcomes[row.outcome] ?? row.outcome} · ${duration(row.durationMs)}`),
				el("small", "", date(row.startedAt), row.next && ` → ${row.next}`),
			),
		);
	}
	const sources: Record<string, string> = {
		executed: "已执行",
		requested: "已请求",
		reused: "已复用",
		rejected: "已拒绝",
	};
	show(
		"运行详情",
		el(
			"div",
			"stack",
			el(
				"section",
				"",
				el("h3", "", "执行时间线"),
				el("p", "muted", `#${task.taskId} · ${statuses[task.status]} · ${trace.provider}`),
				trace.phases.length
					? timeline
					: empty(observation === "unavailable" ? "阶段观测不可用" : "尚未记录阶段观测", "trace"),
			),
			el(
				"section",
				"",
				el("h3", "", "工具与预算"),
				budget
					? data(
							[
								"模型尝试",
								`${budget.attempts} 次 · 剩余 ${budget.remaining} 次 · 结果未知 ${budget.unknown} 次`,
							],
							[
								"Token",
								tokens?.total != null
									? String(tokens.total) + (tokens.missing ? `（已知小计，缺 ${tokens.missing} 次）` : "")
									: "未记录",
							],
							[
								"工具调用",
								`计入预算 ${budget.charged} 次 · 执行 ${budget.executed} 次 · 复用 ${budget.reused} 次`,
							],
							["工具 HTTP 请求", String(budget.httpRequests ?? "未记录")],
						)
					: data(["工具观测次数", String(observedRuleTools ?? "未记录")]),
				...trace.tools.map((tool) =>
					el(
						"div",
						"tool",
						el("code", "", tool.tool),
						el("span", "", sources[tool.source] ?? tool.source, " · ", duration(tool.durationMs)),
						el(
							"small",
							"",
							`${tool.origin === "host" ? "宿主" : "模型"} · ${date(tool.startedAt)} · ${tool.status}`,
							tool.reason && ` · ${reason(tool.reason)}`,
						),
					),
				),
				...trace.attempts.map((a) =>
					el(
						"div",
						"tool",
						el("strong", "", `模型请求 #${a.number}`),
						el("span", "", a.status, " · ", a.settlement, " · ", duration(a.durationMs)),
					),
				),
			),
			el(
				"section",
				"",
				el("h3", "", "执行记录"),
				data(
					["检查点", task.checkpoint ?? (task.terminal ? "终态" : "未记录")],
					["恢复次数", String(trace.recoveries ?? "未记录")],
					["策略版本", trace.skillVersion],
					["提取器版本", trace.extractorVersion],
					["提示词版本", trace.promptVersion],
					["提醒决策", task.decision && `${decisions[task.decision.kind]} · ${reason(task.decision.reason)}`],
					["规则版本", task.ruleVersion ? `V${task.ruleVersion}` : undefined],
					["taskId", String(task.taskId)],
					["analysisId", trace.analysisId],
					["traceId", trace.traceId],
					["reportId", task.reportId],
					["subscriptionId", task.subscriptionId],
					["releaseId", task.releaseId ? String(task.releaseId) : undefined],
				),
			),
		),
		"drawer",
	);
}
