// Render only the current project's authorized observations. Consent lives in the local terminal.
import type { ImprovementRecords, Reason } from "../../src/evolution/contracts.ts";
import type { Project } from "../../src/web/contracts.ts";
import { data, date, el, empty, heading, icon } from "./ui.ts";

const reasons: Record<Reason, string> = {
	disabled: "学习已关闭",
	revoked: "已撤销",
	expired: "信号已过期",
	source_unavailable: "原报告或读取权限已失效",
	replay_missing: "快照缺失或校验失败",
	incomplete_snapshot: "源码快照不完整，已跳过",
	no_applicable_action: "没有适用的静态动作",
	no_independent_labels: "缺少独立标签，仅记录观察，保留 P0",
	seal_drift: "封存摘要不符，已阻断",
	cancelled: "任务已取消",
};

export function improvementsView(project: Project, records: ImprovementRecords) {
	const { enabled, signals, batches, batchSize, policies } = records;
	const latest = policies.versions.findLast((row) => row.mode === "independent");
	const validation = {
		locked: "未运行",
		confirmed_drill: "未运行",
		validated: "已通过",
		observed: "已通过",
		approved: "已通过",
		rejected: "已拒绝",
		isolated: "已隔离",
		rolled_back: "已回滚",
	};
	const valid = signals.filter((item) => item.status === "available");
	const used = new Set(batches.flatMap((row) => row.signalIds));
	const waiting = valid.filter((item) => !used.has(item.id)).length;
	const view = el(
		"div",
		"stack",
		heading("改进记录", el("span", "badge", "只读")),
		el(
			"section",
			"decision",
			el(
				"div",
				"heading",
				el("h2", "", icon("evolution"), project.name, " · ", project.packageName),
				el("span", enabled ? "badge active" : "badge", enabled ? "本地学习已开启" : "本地学习已关闭"),
			),
			el(
				"p",
				"",
				enabled
					? `待处理 ${waiting} 条，每 ${batchSize} 条有效反馈在空闲时回放。信号有效期 30 天。`
					: "关闭时不采集新信号。开启后仅使用新提交的漏报、误报和证据反馈。",
			),
			el("p", "muted", "固定顺序 M0 · 基线 P0 · 只做静态比较，不更改报告、订阅或提醒。"),
			el("small", "", `在服务终端输入 learn status ${project.projectId} 查看授权与撤销命令。`),
		),
		el(
			"section",
			"panel",
			el("h2", "", `策略版本 · 修订 ${policies.revision}`),
			data(
				["真实任务", "P0 · 发布已关闭"],
				[
					"撤权对账",
					policies.versions.some((row) => row.pendingReconciliation) ? "待对账 · 相关版本已隔离" : "无待对账记录",
				],
				["最近一次独立验证", latest ? validation[latest.status] : "未运行"],
				["离线参照", el("code", "", policies.offline)],
				["当前影子", el("code", "", policies.shadow ?? "无")],
				["独立验证后批准", el("code", "", policies.approved ?? "无")],
				["回滚演练", el("code", "", policies.rehearsal)],
			),
			el("small", "", `演练不能获得正式批准。在服务终端输入 policy status ${project.projectId} 查看操作。`),
		),
	);
	const states = {
		locked: "已锁定",
		validated: "独立验证通过",
		observed: "已完成影子对照",
		approved: "已批准 · 未发布",
		confirmed_drill: "演练已确认",
		rejected: "已拒绝",
		rolled_back: "已回滚",
		isolated: "已隔离",
	};
	for (const row of [...policies.versions].reverse()) {
		const card = el(
			"section",
			"panel",
			el("h2", "", `批次 #${row.taskId} · ${row.mode === "drill" ? "仅演练" : "独立验证"} · ${states[row.status]}`),
			el("code", "", row.version),
		);
		if (row.status !== "isolated") card.append(el("p", "", `M0 · P0 → ${row.action}`));
		if (row.comparison) {
			const pair = row.comparison;
			card.append(
				el(
					"p",
					"",
					`静态调用 ${pair.baselineCalls} → ${pair.candidateCalls} · 前三位置${pair.top3Changed ? "有变化" : "不变"} · 模型 ${pair.modelRequests} 次 · 外部执行 ${pair.externalRuns} 次 · ¥0`,
				),
			);
		}
		for (const event of policies.events.filter((event) => event.version === row.version))
			card.append(el("small", "", `V${event.revision} · ${date(event.at)} · ${event.reason}`));
		view.append(card);
	}
	view.append(el("h2", "", `回放批次（${batches.length}）`));
	if (!batches.length) view.append(empty("暂无回放。达到批量后刷新查看。", "trace"));
	for (const batch of [...batches].reverse()) {
		const status = { queued: "排队中", sealed: "已封存", settled: "已结算" }[batch.status];
		const card = el(
			"section",
			"panel",
			el(
				"div",
				"heading",
				el("h2", "", `批次 #${batch.taskId}`),
				el("span", "badge", status),
				el("small", "", date(batch.settledAt ?? batch.createdAt)),
			),
			data(
				["来源", batch.signalIds.map((id) => `信号 ${signals.findIndex((item) => item.id === id) + 1}`).join("、")],
				[
					"本批成本",
					`模型 ${batch.modelRequests} 次 · 外部执行 ${batch.externalRuns} 次 · ¥${batch.microCny / 1000000}`,
				],
			),
		);
		for (const trial of batch.trials) {
			const calls = trial.action === "commonJsCalls";
			card.append(
				el(
					"article",
					"evidence",
					el("strong", "", calls ? "补查 require 静态绑定" : "按发布说明重排已有位置"),
					el("code", "", `${batch.optimizer} · ${batch.parent} → ${trial.candidate}`),
					el(
						"p",
						"",
						`适用报告 ${trial.replayed} 份 · 漏报或证据反馈 ${trial.supporting} 条 · 误报反馈 ${trial.opposing} 条`,
					),
					el(
						"p",
						"",
						calls
							? `新增静态调用候选 ${trial.addedCalls} 个`
							: `前三行顺序或位置发生变化的报告 ${trial.reordered} 份`,
					),
				),
			);
		}
		if (batch.reason) card.append(el("p", "muted", reasons[batch.reason]));
		view.append(card);
	}
	view.append(el("h2", "", `反馈信号（${valid.length} 条有效）`));
	if (!signals.length) view.append(empty("此项目尚无学习信号。", "feedback"));
	for (const [i, item] of [...signals.entries()].reverse()) {
		const type =
			item.feedbackType === "false_negative" ? "漏报" : item.feedbackType === "false_positive" ? "误报" : "证据";
		const card = el(
			"section",
			"panel",
			el(
				"div",
				"heading",
				el("h2", "", `信号 ${i + 1}`),
				el("span", "badge", item.status === "available" ? type : reasons[item.status]),
			),
			el("small", "", `记录于 ${date(item.createdAt)} · 到期时间 ${date(item.expiresAt)}`),
		);
		if (item.status === "available" && item.reportId) {
			const link = el("a", "textLink", `查看原报告 ${item.reportId}`);
			link.href = `#task/${item.reportId.slice("report-".length)}`;
			card.append(
				data(
					["调用索引", item.gap === "require" ? "存在 require 缺口" : "未记录 require 缺口"],
					["分析版本", `${item.skillVersion} · ${item.extractorVersion}`],
					["订阅规则", item.ruleVersion === null ? "即时分析" : `V${item.ruleVersion}`],
					["撤销编号", el("code", "", item.id)],
				),
				link,
			);
		}
		view.append(card);
	}
	return view;
}
