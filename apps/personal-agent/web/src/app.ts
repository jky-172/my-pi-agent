// Browser state describes the current view. The service owns all tasks, decisions and corrections.
import type {
	ChatReply,
	ChatRequest,
	Feedback,
	FeedbackRequest,
	Notification,
	Pending,
	Project,
	Proposal,
	ProposalRequest,
	Report,
	Subscription,
	TaskSummary,
	TaskTrace,
} from "../../src/web/contracts.ts";
import { workbenchSessionHeader } from "../../src/web/contracts.ts";
import { feedbackView, historyView } from "./feedback.ts";
import { improvementsView } from "./improvements.ts";
import { proposalView, resume, subscriptionView } from "./subscriptions.ts";
import { reason, reportView, taskRow, taskView, traceView } from "./tasks.ts";
import {
	button,
	date,
	dialog,
	el,
	empty,
	field,
	heading,
	icon,
	projectName,
	required,
	select,
	show,
	submit,
} from "./ui.ts";

const content = required("#content");
const notice = required("#notice");
const project = required<HTMLSelectElement>("#projectId");
const connection = required("#connection");
const nav = required("nav");
const pages = {
	new: "新建分析",
	tasks: "最近任务",
	subscriptions: "长期订阅",
	inbox: "收件箱",
	pending: "待核实",
	evolution: "改进记录",
};
let projects: Project[] = [];
let context: Pick<ChatRequest, "packageName" | "targetVersion" | "reportId"> = {};
let visit = new AbortController();
let writing = false;
let sessionId: string | undefined;

class APIError extends Error {
	code: string;
	status: number;
	constructor(status: number, body: { error: string; message: string }) {
		super(body.message);
		this.code = body.error;
		this.status = status;
	}
}

async function api<T>(path: string, body?: object): Promise<T> {
	const signal = visit.signal;
	const timeout = AbortSignal.timeout(12000);
	const headers = new Headers();
	if (sessionId) headers.set(workbenchSessionHeader, sessionId);
	if (body) headers.set("Content-Type", "application/json");
	const result = await fetch(`/api/${path}`, {
		cache: "no-store",
		headers,
		signal: AbortSignal.any([signal, timeout]),
		...(body && { method: "POST", body: JSON.stringify(body) }),
	});
	const json = await result.json();
	signal.throwIfAborted();
	if (!result.ok) throw new APIError(result.status, json);
	if (path === "projects") {
		// Pin the page once. In-page navigation and reconnects must never adopt another workbench.
		const current = result.headers.get(workbenchSessionHeader);
		if (!current || (sessionId && sessionId !== current))
			throw new APIError(409, { error: "workbench_session_mismatch", message: "无法确认原工作台会话。" });
		sessionId = current;
	}
	connection.textContent = "服务已连接";
	connection.className = "online";
	return json;
}

function message(...nodes: (Node | string)[]) {
	const target = dialog.open ? required(".alert", dialog) : notice;
	target.replaceChildren(el("div", "banner", ...nodes));
	if (dialog.open) dialog.scrollTop = 0;
	else window.scrollTo(0, 0);
}

function failure(error: unknown) {
	if (error instanceof APIError) {
		if (error.code === "workbench_session_mismatch") {
			dialog.close();
			content.replaceChildren(empty("请核对工作台目录，切回原服务后可刷新重试。"));
			message(
				error.message,
				button("打开当前工作台", () => {
					history.replaceState(null, "", "/");
					location.reload();
				}),
			);
		} else if (error.code === "reconfirm_subscription") {
			show(
				"确认已过期",
				el(
					"div",
					"stack",
					el("p", "", "另一页面已修改订阅。请读取最新规则，重新生成并确认候选。"),
					button("查看最新规则", () => go("subscriptions"), "primary"),
				),
			);
		} else {
			if (error.status === 403 || error.status === 404) {
				dialog.close();
				content.replaceChildren(empty("内容已失效或不在当前授权范围。"));
			}
			message(error.message, button("重新加载", load));
		}
		return;
	}
	connection.className = "offline";
	connection.textContent = "连接中断";
	message("无法连接本地服务。", button("重新连接", load));
}

// Only unacknowledged writes survive a reload in this tab. Retries replay the exact same business ID.
type Command =
	| { kind: "chat"; input: ChatRequest }
	| { kind: "feedback"; id: string; input: FeedbackRequest; packageName: string; preference?: string }
	| { kind: "operation"; id: string; action: "confirm" | "reject" | "cancel"; projectId: string; packageName: string }
	| { kind: "read"; id: string };

const pendingKey = "personal.pending";
function retry() {
	const pending = sessionStorage.getItem(pendingKey);
	if (!pending) return false;
	const discard = button("放弃重试", () => {
		sessionStorage.removeItem(pendingKey);
		load();
	});
	const saved: { sessionId?: string; command: Command } = JSON.parse(pending);
	if (!sessionId || saved.sessionId !== sessionId) {
		message("无法确认旧请求属于当前工作台，已禁止重试。请切回原工作台刷新或放弃重试。", discard);
		return true;
	}
	message(
		"上次提交结果未知。",
		button("用原请求重试", () => write(saved.command)),
		discard,
	);
	return true;
}

async function write(command: Command) {
	if (writing) return;
	const signal = visit.signal;
	writing = true;
	sessionStorage.setItem(pendingKey, JSON.stringify({ sessionId, command }));
	document.body.setAttribute("aria-busy", "true");
	try {
		switch (command.kind) {
			case "chat": {
				const reply = await api<ChatReply>("chat", command.input);
				sessionStorage.removeItem(pendingKey);
				dialog.close();
				notice.replaceChildren();
				await respond(reply, command.input);
				break;
			}
			case "operation":
				await api(`operations/${encodeURIComponent(command.id)}/${encodeURIComponent(command.action)}`, {});
				sessionStorage.removeItem(pendingKey);
				if (command.action === "confirm" && command.projectId === project.value)
					context = { packageName: command.packageName };
				go("subscriptions", command.action === "reject" ? "已拒绝，订阅未改变。" : "订阅操作已确认。");
				break;
			case "read":
				await api(`inbox/${encodeURIComponent(command.id)}/read`, {});
				sessionStorage.removeItem(pendingKey);
				go("inbox", "已标记为已读。");
				break;
			case "feedback": {
				const record = await api<Feedback>(`reports/${encodeURIComponent(command.id)}/feedback`, command.input);
				sessionStorage.removeItem(pendingKey);
				go(`task/${record.taskId}`, "反馈已记录。");
				if (command.preference) {
					const preference = command.preference;
					show(
						"单独处理长期要求",
						el(
							"div",
							"stack",
							el("p", "", "反馈已保存，订阅未改变。"),
							el("p", "before", preference),
							button(
								"生成偏好候选",
								() =>
									chat(preference, {
										projectId: record.projectId,
										packageName: command.packageName,
										reportId: command.id,
									}),
								"primary",
							),
						),
					);
				}
				break;
			}
		}
	} catch (error) {
		if (signal.aborted) return;
		// The old session may have committed a previous attempt. Keep its receipt key for that session only.
		if (error instanceof APIError && error.code === "workbench_session_mismatch") return failure(error);
		if (error instanceof APIError && error.status < 500) sessionStorage.removeItem(pendingKey);
		if (!retry()) failure(error);
	} finally {
		writing = false;
		document.body.removeAttribute("aria-busy");
	}
}

function go(hash: string, info = "", mode?: "detailed") {
	if (location.hash !== `#${hash}`) history.pushState(null, "", `#${hash}`);
	load(mode);
	if (info) message(info);
}

function chat(message: string, scope: Partial<ChatRequest> = context) {
	if (writing || retry()) return;
	void write({ kind: "chat", input: { projectId: project.value, ...scope, requestId: crypto.randomUUID(), message } });
}

function composer(placeholder: string) {
	const input = el("textarea");
	input.id = "message";
	input.setAttribute("aria-label", "给 Agent 发送消息");
	input.required = true;
	input.rows = 2;
	input.maxLength = 1024;
	input.placeholder = placeholder;
	const form = el(
		"form",
		"composer",
		input,
		el(
			"div",
			"heading",
			icon("package"),
			el("span", "muted", projectName(projects, project.value)),
			el("span", "spacer"),
			submit("发送", "send", "send"),
		),
	);
	form.onsubmit = (e) => {
		e.preventDefault();
		const text = input.value.trim();
		if (text) chat(text);
	};
	return form;
}

async function respond(reply: ChatReply, input: ChatRequest) {
	const { projectId, message: text } = input;
	switch (reply.kind) {
		case "task":
			context = { packageName: reply.packageName, targetVersion: reply.targetVersion };
			go(`task/${reply.taskId}`);
			break;
		case "unsupported":
			message(reply.message);
			break;
		case "clarify": {
			const pkg = el("input");
			pkg.id = pkg.name = "packageName";
			pkg.required = true;
			pkg.maxLength = 214;
			pkg.placeholder = "example-sdk";
			pkg.value = reply.packageName ?? "";
			const version = el("input");
			version.id = version.name = "targetVersion";
			version.required = true;
			version.maxLength = 64;
			version.placeholder = "2.0.0";
			version.value = reply.targetVersion ?? "";
			const analysis = reply.intent === "analysis";
			const form = el(
				"form",
				"stack",
				el("p", "before", text),
				el("p", "", reply.question),
				field("npm 包名", pkg),
				analysis && field("目标版本", version),
				submit(analysis ? "开始分析" : "继续", "complete"),
			);
			form.onsubmit = (e) => {
				e.preventDefault();
				chat(analysis ? `分析 ${pkg.value.trim()} 升级到 ${version.value.trim()}` : text, {
					projectId,
					packageName: pkg.value.trim(),
				});
			};
			show("补充参数", form);
			(pkg.value && analysis ? version : pkg).focus();
			break;
		}
		case "proposal":
			confirmProposal(reply.proposal);
			break;
		case "resume":
			resume(reply.subscriptionId, propose);
			break;
		case "temporary":
		case "feedback": {
			async function open(id: string) {
				const report = await api<Report>(`reports/${encodeURIComponent(id)}`);
				if (reply.kind === "feedback") correct(report, reply.feedbackType, text, reply.preference);
				else go(`task/${report.taskId}`, "本次展开详细依据，长期偏好保持不变。", "detailed");
			}
			if (reply.reportId) return open(reply.reportId);
			const rows = (await api<TaskSummary[]>("tasks")).filter(
				(t): t is TaskSummary & { reportId: string } => t.projectId === projectId && !!t.reportId,
			);
			show(
				"请先指定报告",
				el(
					"div",
					"stack",
					rows.length ? el("p", "", "选择本次消息针对的报告。") : empty("此项目尚无可用报告。"),
					...rows.map((t) =>
						button(`#${t.taskId} · ${t.packageName}@${t.targetVersion} · ${date(t.createdAt)}`, () =>
							run(() => open(t.reportId)),
						),
					),
				),
			);
		}
	}
}

function correct(report: Report, type?: FeedbackRequest["feedbackType"], comment?: string, preference?: string) {
	feedbackView(
		report,
		(input) => {
			if (!retry())
				void write({ kind: "feedback", id: report.reportId, input, preference, packageName: report.packageName });
		},
		type,
		comment,
		preference,
	);
}

function confirmProposal(proposal: Proposal) {
	const { projectId, packageName } = proposal.kind === "terminate" ? proposal : proposal.after;
	proposalView(proposal, projects, (action) => {
		if (!retry()) void write({ kind: "operation", id: proposal.operationId, action, projectId, packageName });
	});
}

function propose(input: ProposalRequest) {
	if (writing || retry()) return;
	writing = true;
	run(async () => {
		try {
			confirmProposal(await api<Proposal>("subscriptions/proposals", input));
		} finally {
			writing = false;
		}
	});
}

function home(tasks: TaskSummary[], current?: Project) {
	if (!current) return empty("没有可用项目，请检查本地授权。", "inspect");
	const { packageName, versions } = current;
	const form = composer("说说想检查的依赖，或告诉我以后该关注哪些变更…");
	const samples = el("div", "samples");
	const examples = [
		["inspect", "分析升级影响", `帮我分析 ${packageName} 升级到 2.0.0 的影响`],
		["subscriptions", "持续关注依赖", `以后帮我关注 ${packageName}，只有新版移除了我使用的 API 时才提醒我`],
		["pending", "核实发布证据", `帮我看看 ${packageName} 升级到 1.1.0 的风险`],
	] as const;
	for (const [glyph, title, prompt] of examples) {
		const sample = button(
			"",
			() => {
				const input = required<HTMLTextAreaElement>("textarea", form);
				input.value = prompt;
				input.focus();
			},
			"sample",
		);
		sample.append(el("strong", "", icon(glyph), title), el("span", "", prompt));
		samples.append(sample);
	}
	const recent = tasks.filter((t) => t.projectId === current.projectId).slice(0, 4);
	return el(
		"div",
		"home",
		el("h1", "", "依赖升级分析"),
		el("p", "muted", "核对上游发布与项目导入，定位可能需要修改的代码。"),
		form,
		el("small", "scope", `本地样例 · ${packageName} · 可分析版本 ${versions.join(" / ")}`),
		samples,
		el(
			"div",
			"heading",
			el("h2", "", "项目最近任务"),
			el("span", "spacer"),
			button("查看全部", () => go("tasks"), "plain", "arrow"),
		),
		recent.length
			? el("div", "rows", ...recent.map((t) => taskRow(t, projects)))
			: empty("还没有分析记录。输入请求，或选择上方示例。", "tasks"),
	);
}

function taskList(tasks: TaskSummary[]) {
	const filter = select("filter", {
		"": "全部任务",
		running: "执行中",
		affected: "确认受影响",
		not_found: "未发现影响",
		uncertain: "待核实",
		failed: "执行失败",
		subscription: "订阅检查",
	});
	filter.setAttribute("aria-label", "筛选任务");
	const rows = el("div", "rows");
	const render = () => {
		const chosen = tasks.filter((task) => {
			switch (filter.value) {
				case "":
					return true;
				case "running":
					return !task.terminal;
				case "failed":
					return task.terminal && !task.reportId;
				case "subscription":
					return !!task.subscriptionId;
				default:
					return task.impact === filter.value;
			}
		});
		rows.replaceChildren(...chosen.map((t) => taskRow(t, projects)));
		if (!chosen.length) rows.append(empty("暂无符合条件的任务。", "tasks"));
	};
	filter.onchange = render;
	render();
	return el("div", "stack", heading("最近任务", filter), rows);
}

function inboxView(items: Notification[]) {
	const view = el(
		"div",
		"stack",
		heading("收件箱"),
		el("p", "muted", "仅展示已核实影响且命中规则的提醒。查看报告可核对证据并纠正判断。"),
	);
	if (!items.length) view.append(empty("暂无确认提醒。"));
	for (const n of items) {
		view.append(
			el(
				"section",
				"panel",
				el(
					"div",
					"heading",
					el("h2", "mono", `${n.packageName}@${n.targetVersion}`),
					el("span", "badge affected", "高影响"),
					el("span", `badge ${n.read ? "" : "running"}`, n.read ? "已读" : "未读"),
				),
				el(
					"p",
					"",
					`${projectName(projects, n.projectId)} · ${n.changeType === "removal" ? "API 移除" : "破坏性变更"} · ${reason(n.reason)} V${n.ruleVersion}`,
				),
				el("code", "", `${n.file}:${n.line}`),
				el("small", "", date(n.createdAt)),
				el(
					"div",
					"actions",
					button("查看报告", () => go(`task/${n.taskId}`), "openReport", "inspect"),
					!n.read &&
						button(
							"标记已读",
							() => {
								if (!retry()) void write({ kind: "read", id: n.notificationId });
							},
							"markRead",
							"done",
						),
				),
			),
		);
	}
	return view;
}

function pendingView(items: Pending[]) {
	const view = el("div", "stack", heading("待核实"), el("p", "muted", "这些订阅检查存在证据缺口，未发送确认提醒。"));
	if (!items.length) view.append(empty("暂无待核实事项。", "pending"));
	for (const row of items) {
		view.append(
			el(
				"section",
				"panel",
				el(
					"div",
					"heading",
					el("h2", "mono", `${row.packageName}@${row.targetVersion}`),
					el("span", "badge uncertain", "待核实"),
				),
				el("small", "", `${projectName(projects, row.projectId)} · ${date(row.createdAt)}`),
				el("p", "", reason(row.reason)),
				row.evidenceSnippet && el("blockquote", "", row.evidenceSnippet),
				button("查看报告", () => go(`task/${row.taskId}`), "openReport", "inspect"),
			),
		);
	}
	return view;
}

function choose(id: string) {
	if (id === project.value) return;
	context = {};
	project.value = id;
}

// Each read finishes before the next starts. Navigation aborts reads, never the Durable task.
async function watch(id: string, mode?: "detailed") {
	const signal = visit.signal;
	let delay = 500;
	let displayed: TaskSummary | undefined;
	while (!signal.aborted) {
		try {
			const task = await api<TaskSummary>(`tasks/${id}`);
			choose(task.projectId);
			const trace = () => run(async () => traceView(task, await api<TaskTrace>(`tasks/${id}/trace`)));
			if (task.reportId) {
				const endpoint = `reports/${encodeURIComponent(task.reportId)}`;
				const [report, items] = await Promise.all([api<Report>(endpoint), api<Feedback[]>(`${endpoint}/feedback`)]);
				context = {
					packageName: report.packageName,
					targetVersion: report.targetVersion,
					reportId: report.reportId,
				};
				content.replaceChildren(
					reportView(report, projectName(projects, task.projectId), trace, () => correct(report)),
					composer("继续提问，或描述这份报告中的误判…"),
					historyView(items),
				);
				if (mode === "detailed") {
					for (const detail of content.querySelectorAll("details")) detail.open = true;
					await trace();
				}
				return;
			}
			// Avoid replacing a focused trace button on every poll.
			if (
				task.terminal ||
				displayed?.status !== task.status ||
				displayed.checkpoint !== task.checkpoint ||
				displayed.installedVersion !== task.installedVersion
			) {
				content.replaceChildren(taskView(task, trace));
				displayed = task;
			}
			if (task.terminal) return;
			delay = 500;
		} catch (error) {
			if (signal.aborted) return;
			if (error instanceof APIError && error.status < 500) throw error;
			connection.textContent = "等待重连";
			connection.className = "offline";
			delay = Math.min(delay * 2, 10000);
		}
		await new Promise<void>((resolve) => window.setTimeout(resolve, document.hidden ? Math.max(delay, 4000) : delay));
	}
}

async function run(fn: () => Promise<void>) {
	const signal = visit.signal;
	try {
		await fn();
	} catch (error) {
		if (!signal.aborted) failure(error);
	}
}

function load(mode?: "detailed") {
	visit.abort();
	visit = new AbortController();
	dialog.close();
	content.replaceChildren(el("p", "muted", "正在加载…"));
	notice.replaceChildren();
	window.scrollTo(0, 0);
	const [, taskId] = /^#task\/(\d+)$/.exec(location.hash) ?? [];
	const key = location.hash.slice(1);
	const page = Object.hasOwn(pages, key) ? (key as keyof typeof pages) : taskId ? "tasks" : "new";
	if (page === "new") context = { packageName: context.packageName };
	required("#section").textContent = taskId ? "任务详情" : pages[page];
	for (const link of nav.querySelectorAll("a"))
		link.setAttribute("aria-current", link.hash === `#${page}` ? "page" : "false");
	run(async () => {
		const list = await api<Project[]>("projects");
		retry();
		const items = await api<Notification[]>("inbox");
		projects = list;
		const selected = project.value;
		project.replaceChildren(...projects.map((p) => new Option(`${p.name} · ${p.projectId}`, p.projectId)));
		project.disabled = !projects.length;
		if (projects.some((p) => p.projectId === selected)) project.value = selected;
		else context = {};
		const current = projects.find((p) => p.projectId === project.value);
		const unread = items.filter((n) => !n.read).length;
		const count = required("#unread");
		count.textContent = unread ? String(unread) : "";
		if (taskId) return watch(taskId, mode);
		switch (page) {
			case "new":
				content.replaceChildren(home(await api<TaskSummary[]>("tasks"), current));
				break;
			case "tasks":
				content.replaceChildren(taskList(await api<TaskSummary[]>("tasks")));
				break;
			case "subscriptions":
				content.replaceChildren(
					subscriptionView(projects, current, await api<Subscription[]>("subscriptions"), propose),
				);
				break;
			case "inbox":
				content.replaceChildren(inboxView(items));
				break;
			case "pending":
				content.replaceChildren(pendingView(await api<Pending[]>("inbox/pending")));
				break;
			case "evolution":
				content.replaceChildren(
					current
						? improvementsView(current, await api(`evolution/${encodeURIComponent(current.projectId)}`))
						: empty("没有已授权的项目。"),
				);
		}
	});
}

for (const key of Object.keys(pages) as (keyof typeof pages)[]) {
	const link = el("a", key, icon(key === "new" ? "plus" : key), pages[key]);
	link.href = `#${key}`;
	if (key === "inbox") {
		const count = el("span", "count");
		count.id = "unread";
		link.append(count);
	}
	link.onclick = (event) => {
		if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		go(key);
	};
	nav.append(link);
}
const reload = button("", load, "icon", "reload");
reload.setAttribute("aria-label", "刷新工作台");
reload.title = "刷新工作台";
required("header").append(reload);
project.onchange = () => {
	context = {};
	go(location.hash === "#evolution" ? "evolution" : location.hash === "#subscriptions" ? "subscriptions" : "new");
};
window.addEventListener("hashchange", () => load());
window.addEventListener("online", () => load());
load();
