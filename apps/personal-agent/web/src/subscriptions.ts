// A form only proposes a change. The confirmation always references the operation returned by the server.
import type { Project, Proposal, ProposalRequest, Rule, Subscription } from "../../src/web/contracts.ts";
import { button, data, date, el, empty, field, heading, projectName, ruleText, select, show, submit } from "./ui.ts";

type Propose = (request: ProposalRequest) => void;
const status = { active: "关注中", paused: "已暂停", cancelled: "已取消" };
const titles = {
	create: "创建订阅",
	update: "修改规则",
	pause: "暂停订阅",
	resume: "恢复订阅",
	cancel: "取消订阅",
	terminate: "终止已撤权委托",
};

export function subscriptionView(
	projects: Project[],
	current: Project | undefined,
	items: Subscription[],
	propose: Propose,
) {
	const view = el(
		"div",
		"stack",
		heading(
			"长期订阅",
			current && button("创建订阅", () => edit(current, propose), "primary", "plus", "createSubscription"),
		),
		el("p", "muted", "确认后，后台会按订阅规则检查新发布。关闭网页不会中止委托。"),
	);
	if (!items.length) view.append(empty("暂无订阅。先选择项目，再创建一条长期委托。", "subscriptions"));
	for (const item of items) {
		const {
			projectId,
			packageName,
			subscriptionId,
			installedVersion,
			intervalMs,
			ruleVersion,
			rule,
			lastError,
			lastCheckAt,
			nextCheckAt,
		} = item;
		const project = projects.find((p) => p.projectId === projectId);
		const active = item.status === "active";
		const panel = el(
			"section",
			"panel",
			el(
				"div",
				"heading",
				el("h2", "mono", `${packageName}@${installedVersion}`),
				el("span", `badge ${item.status}`, status[item.status]),
				el("strong", "", projectName(projects, projectId)),
			),
			data(
				[`规则 V${ruleVersion}`, ruleText(rule)],
				["检查间隔", `${intervalMs / 1000} 秒`],
				["最近检查", lastCheckAt ? date(lastCheckAt) : item.attempts ? "时间未记录" : "等待首次检查"],
				["最近结果", lastError ? `检查失败 · ${lastError}` : lastCheckAt ? "检查成功" : "未记录"],
				["下一次检查", active ? date(nextCheckAt) : "已停止"],
			),
		);
		if (item.status !== "cancelled") {
			panel.append(
				el(
					"div",
					"actions",
					project && button("修改规则", () => edit(project, propose, item), "editRule", "settings"),
					active
						? button("暂停", () => propose({ kind: "pause", subscriptionId }), "", "pause")
						: button("恢复", () => resume(subscriptionId, propose), "", "play"),
					button("取消订阅", () => propose({ kind: "cancel", subscriptionId }), "danger"),
				),
			);
		}
		view.append(panel);
	}
	view.append(
		el(
			"details",
			"",
			el("summary", "", "项目已撤权，如何终止原委托？"),
			el("p", "muted", "输入原项目 ID 和包名，确认后只终止本人的委托。不会读取原项目证据。"),
			button("终止已撤权委托", () => terminate(propose)),
		),
	);
	return view;
}

function edit(project: Project, propose: Propose, sub?: Subscription) {
	const level = select("minimumImpact", { high: "高", medium: "中", low: "低" }, sub?.rule.minimumImpact);
	const boxes = (["breaking", "removal"] as const).map((type) => {
		const box = el("input");
		box.type = "checkbox";
		box.id = type;
		box.checked = sub?.rule.changeTypes.includes(type) ?? true;
		return { box, type };
	});
	const form = el(
		"form",
		"stack",
		el("strong", "", `${project.name} · ${project.packageName}`),
		field("最低影响等级", level),
		el(
			"fieldset",
			"",
			el("legend", "", "提醒类型"),
			...boxes.map(({ box, type }) => el("label", "check", box, type === "breaking" ? "破坏性变更" : "API 移除")),
		),
		el("small", "", "已核实且命中项目用法的移除和破坏性变更均为高影响。"),
		submit("预览变更", "propose"),
	);
	form.onsubmit = (event) => {
		event.preventDefault();
		const changeTypes = boxes.filter(({ box }) => box.checked).map(({ type }) => type);
		if (!changeTypes.length) {
			const input = boxes[0].box;
			input.setCustomValidity("至少选择一种提醒类型");
			input.reportValidity();
			input.setCustomValidity("");
			return;
		}
		const rule: Rule = { minimumImpact: level.value as Rule["minimumImpact"], changeTypes };
		propose(
			sub
				? { kind: "update", subscriptionId: sub.subscriptionId, rule }
				: { kind: "create", projectId: project.projectId, packageName: project.packageName, rule },
		);
	};
	show(sub ? "修改规则" : "创建订阅", form);
}

export function resume(subscriptionId: string, propose: Propose) {
	show(
		"恢复订阅",
		el(
			"div",
			"stack",
			el("p", "", "请选择如何处理暂停期间的更新。"),
			button("补查暂停期间的更新", () => propose({ kind: "resume", subscriptionId, mode: "catchUp" })),
			button("跳过暂停期间的更新", () => propose({ kind: "resume", subscriptionId, mode: "skip" })),
		),
	);
}

function terminate(propose: Propose) {
	const id = el("input");
	const pkg = el("input");
	id.required = pkg.required = true;
	id.maxLength = 128;
	pkg.maxLength = 214;
	const form = el("form", "stack", field("原项目 ID", id), field("npm 包名", pkg), submit("预览终止操作", "propose"));
	form.onsubmit = (event) => {
		event.preventDefault();
		propose({ kind: "terminate", projectId: id.value.trim(), packageName: pkg.value.trim() });
	};
	show(titles.terminate, form);
}

export function proposalView(
	p: Proposal,
	projects: Project[],
	decide: (action: "confirm" | "cancel" | "reject") => void,
) {
	const subject = p.kind === "terminate" ? p : p.after;
	const title = titles[p.kind];
	const body = el(
		"div",
		"stack",
		el("strong", "", `${projectName(projects, subject.projectId)} · ${subject.packageName}`),
	);
	if (p.kind === "terminate") body.append(el("p", "", "仅终止此项目与包的委托。已接收任务仍按原配置和当前权限执行。"));
	else {
		const { before, after, mode } = p;
		const summary = (config: typeof after) =>
			el("p", "", `${status[config.status]} · V${config.ruleVersion} · ${ruleText(config.rule)}`);
		body.append(
			el("p", "muted", `锁定版本 ${after.installedVersion} · 每 ${after.intervalMs / 1000} 秒检查`),
			before ? el("section", "before", el("small", "", "当前配置"), summary(before)) : "",
			el(
				"section",
				"after",
				el("small", "", "确认后"),
				summary(after),
				mode && el("strong", "", mode === "skip" ? "跳过暂停期间的更新" : "补查暂停期间的更新"),
			),
			el("small", "", "确认后仅影响后续委托，不改写已接收的任务。"),
		);
	}
	body.append(
		el("small", "mono", `操作 ID · ${p.operationId}`),
		el(
			"div",
			"actions",
			button("拒绝", () => decide("reject"), "", undefined, "reject"),
			button(
				`确认${title}`,
				() => decide(p.kind === "terminate" ? "cancel" : "confirm"),
				"primary",
				"done",
				"confirm",
			),
		),
	);
	show("确认长期委托", body);
}
