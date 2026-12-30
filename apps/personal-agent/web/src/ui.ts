// UI primitives accept text or nodes. Release notes, imports and user messages stay plain text.
import type { Project, Rule } from "../../src/web/contracts.ts";

type Child = Node | string | undefined | null | false;

export function required<T extends HTMLElement = HTMLElement>(selector: string, parent: ParentNode = document) {
	const element = parent.querySelector<T>(selector);
	if (!element) throw new Error(`缺少页面元素 ${selector}`);
	return element;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, css = "", ...children: Child[]) {
	const element = document.createElement(tag);
	if (css) element.className = css;
	for (const child of children) if (child) element.append(child);
	return element;
}

const paths = {
	plus: "M12 5v14M5 12h14",
	tasks: "M3 12a9 9 0 1 0 3-6.7L3 9m0-5v5h5m4-2v5l3 2",
	subscriptions: "M5 13a7 7 0 0 1 14 0v4l2 2H3l2-2v-4ZM10 22h4M2 7l3-4m17 4-3-4",
	inbox: "M3 14 6 4h12l3 10v6H3v-6Zm0 0h5l2 3h4l2-3h5",
	pending: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM9 9a3 3 0 1 1 4 2.8q-1 .3-1 2.2m0 3h.01",
	package: "m12 2 9 5v10l-9 5-9-5V7l9-5Zm0 20V12L3 7m9 5 9-5m-4.5 2.5L7.5 4.5",
	arrow: "M4 12h16m-7-7 7 7-7 7",
	send: "M12 20V4m-7 7 7-7 7 7",
	chevron: "m9 5 7 7-7 7",
	reload: "M20 9a8.5 8.5 0 1 0 0 6m0-11v5h-5",
	close: "m6 6 12 12M6 18 18 6",
	trace: "M2 12h5l3-8 4 16 3-8h5",
	evolution: "M3 4v16h18M6 14l5-5 4 3 6-8m-6 0h6v6",
	code: "m7 7-5 5 5 5m10 0 5-5-5-5m-3-2-4 14",
	feedback: "M4 4h16v12h-9l-6 5v-5H4V4Zm4 4h8m-8 4h5",
	done: "m5 12 5 5L20 7",
	inspect: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
	pause: "M8 5v14M16 5v14",
	play: "m7 4 12 8L7 20Z",
	settings: "M3 7h5m4 0h9M3 17h10m4 0h4M8 5h4v4H8zM13 15h4v4h-4z",
};
export function icon(name: keyof typeof paths) {
	const ns = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(ns, "svg");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("aria-hidden", "true");
	const p = document.createElementNS(ns, "path");
	p.setAttribute("d", paths[name]);
	svg.append(p);
	return svg;
}

export function button(label: string, click: () => void, css = "", glyph?: keyof typeof paths, id = "") {
	const b = el("button", css, glyph && icon(glyph), label);
	b.type = "button";
	if (id) b.id = id;
	b.onclick = click;
	return b;
}

export function submit(label: string, id: string, glyph?: keyof typeof paths) {
	const b = el("button", "primary", glyph && icon(glyph), label);
	b.type = "submit";
	b.id = id;
	return b;
}

export function select(id: string, options: Record<string, string>, current?: string) {
	const s = el("select");
	s.id = s.name = id;
	for (const [value, text] of Object.entries(options)) s.add(new Option(text, value));
	if (current) s.value = current;
	return s;
}

export function field(label: string, input: HTMLElement) {
	return el("label", "field", label, input);
}

export function data(...rows: [string, Child][]) {
	const dl = el("dl");
	for (const [key, value] of rows) if (value) dl.append(el("dt", "", key), el("dd", "", value));
	return dl;
}

export function empty(message: string, glyph: keyof typeof paths = "inbox") {
	return el("p", "empty", icon(glyph), message);
}

export function heading(title: string, ...actions: Child[]) {
	return el("div", "heading", el("h1", "", title), el("span", "spacer"), ...actions);
}

export const dialog = required<HTMLDialogElement>("dialog");
dialog.onclose = () => {
	if (!dialog.open) dialog.replaceChildren();
};

export function show(title: string, body: Node, css = "") {
	const close = button("", () => dialog.close(), "close icon", "close");
	close.setAttribute("aria-label", "关闭");
	const h = el("h2", "", title);
	h.id = "dialogTitle";
	dialog.className = css;
	dialog.replaceChildren(el("div", "dialogHead", h, close), el("div", "alert"), body);
	if (!dialog.open) dialog.showModal();
	dialog.scrollTop = 0;
}

export function date(value?: number | string) {
	return value === undefined ? "未记录" : new Date(value).toLocaleString("zh-CN", { hour12: false });
}

export function duration(ms: number | null) {
	return ms === null ? "未记录" : ms < 1000 ? `${Number(ms.toFixed(2))} ms` : `${(ms / 1000).toFixed(2)} s`;
}

export function projectName(projects: Project[], id: string) {
	return projects.find((p) => p.projectId === id)?.name ?? id;
}

export function ruleText(rule: Rule) {
	const levels = { high: "高", medium: "中", low: "低" };
	const types = rule.changeTypes.map((type) => (type === "removal" ? "API 移除" : "破坏性变更"));
	return `${levels[rule.minimumImpact]}影响及以上 · ${types.join("、")}`;
}
