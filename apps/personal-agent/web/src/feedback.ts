// Corrections preserve the selected report. Preference changes have a separate confirmation.
import type { Feedback, FeedbackRequest, Report } from "../../src/web/contracts.ts";
import { impacts, reason } from "./tasks.ts";
import { data, date, el, field, select, show, submit } from "./ui.ts";

const types = {
	false_positive: "误报",
	false_negative: "漏报",
	correct: "判断正确",
	severity: "影响等级不准确",
	evidence: "证据不足",
	explanation: "解释不准确",
	other: "其他纠正",
};
const notifications = { notify: "发送提醒", skip: "跳过提醒", review: "待核实" };

export function feedbackView(
	report: Report,
	save: (request: FeedbackRequest) => void,
	initial?: FeedbackRequest["feedbackType"],
	comment = "",
	preference?: string,
) {
	const type = select("feedbackType", { "": "请选择", ...types }, initial);
	type.required = true;
	const impact = select("expectedImpact", { "": "不指定", ...impacts });
	const notification = select("expectedNotification", { "": "不指定", ...notifications });
	const text = el("textarea");
	text.id = "userComment";
	text.maxLength = 2000;
	text.rows = 3;
	text.value = comment;
	text.placeholder = "例如，我们使用的是另一个导入入口。";
	const location = report.locations[0];
	const quote =
		report.releases.find((r) => r.releaseId === report.releaseId)?.changes[0] ?? report.releases[0]?.changes[0];
	const form = el(
		"form",
		"stack",
		el(
			"div",
			"before",
			el("strong", "", `${report.projectId} · ${report.packageName}@${report.targetVersion}`),
			el("small", "", `${report.reportId} · ${report.skillVersion} · 原判断为${impacts[report.impact]}`),
			el("p", "", reason(report.reason)),
			quote && el("code", "", quote.evidenceSnippet),
			location &&
				el("small", "mono", `${location.file}:${location.line} · ${location.importPath} · ${location.exportName}`),
		),
		field("反馈类型", type),
		el("div", "pair", field("期望结论", impact), report.subscriptionId && field("期望提醒", notification)),
		field("补充说明（选填）", text),
		el("small", "", "反馈作为待核实线索保存，不修改报告、策略或订阅。"),
		preference && el("p", "after", `保存后可单独确认长期要求「${preference}」。`),
		submit("确认保存反馈", "saveFeedback", "done"),
	);
	form.onsubmit = (event) => {
		event.preventDefault();
		const request: FeedbackRequest = {
			requestId: crypto.randomUUID(),
			feedbackType: type.value as FeedbackRequest["feedbackType"],
			userComment: text.value.trim(),
		};
		if (impact.value) request.expectedImpact = impact.value as FeedbackRequest["expectedImpact"];
		if (report.subscriptionId && notification.value)
			request.expectedNotification = notification.value as FeedbackRequest["expectedNotification"];
		save(request);
	};
	show("反馈纠正", form);
}

export function historyView(items: Feedback[]) {
	const view = el("section", "panel", el("h2", "", `反馈记录 · ${items.length}`));
	if (!items.length) view.append(el("p", "muted", "暂无反馈。可通过「反馈纠正」补充判断或证据。"));
	for (const item of items) {
		const link = el("a", "textLink", "下载脱敏记录");
		link.href = `/api/feedback/${encodeURIComponent(item.feedbackId)}/export`;
		link.download = "";
		view.append(
			el(
				"article",
				"evidence",
				el("strong", "", `${types[item.feedbackType]} · 已记录`),
				el("small", "", date(item.createdAt)),
				el("p", "comment", item.userComment),
				data(
					["期望结论", item.expectedImpact && impacts[item.expectedImpact]],
					["期望提醒", item.expectedNotification && notifications[item.expectedNotification]],
					["反馈编号", item.feedbackId],
					["原始证据", item.replay === "complete" ? "引用完整" : "缺失，无法完整复现"],
				),
				link,
			),
		);
	}
	return view;
}
