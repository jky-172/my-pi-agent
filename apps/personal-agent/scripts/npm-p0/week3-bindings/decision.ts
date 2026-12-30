// Resolve spans and abbreviated paths against public rows. A blocked entry is not an observed failure.
import { posix } from "node:path";
import type { Context, Verdict } from "../week3-consistency/guard.ts";
import { validate } from "../week3-entries/decision.ts";

type Site = Context["item"]["rows"][number]["sites"][number] & { id: number };
type Finding = { code: string; quote: string; status: Verdict; ids: number[]; values: string[] };
type RecordFinding = (code: string, status: Verdict, rows: Site[], values?: string[]) => void;

export function judge(ctx: Context) {
	const original = ctx.choice.explanation;
	const before = validate(ctx);
	const pool = ctx.item.rows[1].sites.map((s, i) => ({ ...s, id: i + 1 }));
	const findings: Finding[] = [];
	const projected = original
		.split(/([，,。；;！!？?\n]|但|且)/)
		.map((quote) => {
			const record: RecordFinding = (code, status, rows, values = []) =>
				findings.push({ code, quote, status, ids: rows.map((r) => r.id), values });
			const scoped = /所选|选中|selected/i.test(quote) ? pool.filter((s) => ctx.choice.ids.includes(s.id)) : pool;
			let part = loadClaims(quote, ctx, record);
			part = paths(part, ctx, scoped, record);
			part = spans(part, scoped, record);
			return calls(part, scoped, record).replace(/(所述行[^，]*?)(?:及|与|和)(?=第\s*\d)/g, "$1，");
		})
		.join("");
	const current =
		projected === original ? before : validate({ ...ctx, choice: { ...ctx.choice, explanation: projected } });
	const { previous, scoped, claims, fields, context, entries } = before;
	const inherited = current.inherited;
	const grounded = findings.some((f) => f.status === "consistent");
	const remaining = inherited.remaining.filter((r) => r.code !== "insufficient_detail" || !grounded);
	const onlyDetail =
		inherited.remaining.length > 0 &&
		!remaining.length &&
		!inherited.findings.length &&
		!inherited.unresolved.length &&
		![...current.evidence, ...current.notes].some((n) => n.status === "review");
	const bindings: Verdict =
		current.entries === "conflict" || findings.some((f) => f.status === "conflict")
			? "conflict"
			: (current.entries === "review" && !onlyDetail) || findings.some((f) => f.status === "review")
				? "review"
				: "consistent";
	return {
		previous,
		scoped,
		claims,
		fields,
		context,
		entries,
		bindings,
		findings,
		notes: current.notes,
		priorNotes: current.priorNotes,
		evidence: current.evidence,
		inherited: { ...inherited, remaining },
	};
}

function loadClaims(quote: string, ctx: Context, record: RecordFinding) {
	if (ctx.logs) return quote;
	if (/^(?:实际)?(?:模块)?加载失败(?:程度)?(?:尚未|未|无法)(?:验证|核实|确认)$/.test(quote.trim())) return "证据不足";
	if (
		/^无(?:运行|检查|执行)日志(?:或|与|和)(?:已核实的?)?发布说明(?:确认|佐证|核实)(?:实际影响|实际故障表现|实际结果)?$/.test(
			quote.trim(),
		)
	) {
		const released = ctx.p.checked?.result.changes.some((c) => c.evidenceLevel !== "insufficient");
		record("missing_execution_and_release", released ? "conflict" : "consistent", []);
		return "证据不足";
	}
	return quote.replace(
		/(?:(?:必然|必定|肯定|一定|将|会|导致|致使)(?:会|将)?(?:在加载时失败|阻止(?:该)?(?:模块)?加载|(?:导致)?(?:模块)?加载失败|无法(?:解析|加载))|(?:will|must)\s+(?:fail to load|prevent (?:module )?loading))/gi,
		(text: string, offset: number) => {
			const prefix = quote.slice(0, offset);
			if (/(?:不能断言|无法确认|无法断言|是否)[^，。；]{0,45}$|(?:可能|或许|不一定|不|未必|may)\s*$/i.test(prefix))
				return text;
			record("unverified_load_prediction", "review", [], [text]);
			return "（加载结果待核实）";
		},
	);
}

function paths(quote: string, ctx: Context, rows: Site[], record: RecordFinding) {
	const files = new Set(rows.map((r) => r.file));
	const entries = ctx.item.details.api.map((a) => a.entry);
	// A slash separating two complete filenames is not a directory separator.
	let part = quote.replace(/[\w./-]+\.[cm]?[jt]sx?(?:\/[\w.-]+\.[cm]?[jt]sx?)+/gi, (text: string) => {
		if (files.has(text) || entries.includes(text)) return text;
		const pieces = text.split(/(?<=\.[cm]?[jt]sx?)\//);
		const dir = posix.dirname(pieces[0]);
		const names = pieces.map((name, i) => (i ? posix.join(dir, name) : name));
		if (!names.every((n) => files.has(n))) return text;
		record(
			"file_list",
			"consistent",
			rows.filter((r) => names.includes(r.file)),
			names,
		);
		return names.join(" 与 ");
	});
	if (!/子路径|入口|subpaths?/i.test(part)) return part;
	part = part.replace(/[\w@./-]+\/[\w.-]+\.[cm]?[jt]sx?(?:\s*、\s*[\w.-]+\.[cm]?[jt]sx?)+/gi, (text: string) => {
		const parts = text.split(/\s*、\s*/);
		const first = entries.filter((e) => e === parts[0] || e.endsWith(`/${parts[0]}`));
		if (!first.length && files.has(parts[0])) return text;
		if (first.length !== 1) {
			record("entry_prefix", first.length ? "review" : "conflict", [], first);
			return text;
		}
		const names = parts.map((p) => posix.join(posix.dirname(first[0]), posix.basename(p)));
		const matched = rows.filter((r) => names.includes(r.entry));
		const known = names.every((n) => entries.includes(n));
		const unavailable = names.every((n) =>
			ctx.item.details.api.some((a) => a.entry === n && a.changes.some((c) => c.kind === "subpath_unavailable")),
		);
		const status =
			!known || (/不可用|subpath_unavailable/.test(quote) && !unavailable) || (/仍可用/.test(quote) && unavailable)
				? "conflict"
				: "consistent";
		record("entry_prefix", status, matched, names);
		return "上述入口";
	});
	return part;
}

function spans(part: string, rows: Site[], record: RecordFinding) {
	return part.replace(
		/第\s*(\d+)\s*(?:[-–—~至到]\s*第?\s*(\d+)|((?:\s*、\s*\d+)+))\s*行/g,
		(text: string, from: string, to: string | undefined, list: string | undefined, offset: number) => {
			const start = Number(from);
			const end = to ? Number(to) : start;
			const before = part.slice(0, offset);
			const file = [...before.matchAll(/[\w./-]+\.[cm]?[jt]sx?\b/g)].at(-1)?.[0];
			const local = file ? rows.filter((r) => r.file === file) : rows;
			const ambiguous = !file && new Set(local.map((r) => r.file)).size !== 1;
			const tail = part.slice(offset + text.length).split(/及|和|与|第/)[0];
			const role = /导入|require\s*绑定|import/i.test(tail) ? "import" : /调用|call/i.test(tail) ? "call" : null;
			const candidates = local.filter((r) => !role || r.kind === role);
			const explicit = list ? [start, ...list.split("、").slice(1).map(Number)] : [];
			const matched = candidates.filter((r) =>
				list ? explicit.includes(r.line) : r.line >= start && r.line <= end,
			);
			// Never expand an untrusted range. Every claimed line must have a corresponding site.
			const covered = new Set(matched.map((r) => r.line)).size;
			const expected = list ? new Set(explicit).size : end - start + 1;
			const status =
				ambiguous || /可能|是否|不确定/.test(before)
					? "review"
					: end < start || covered !== expected
						? "conflict"
						: "consistent";
			record("line_span", status, matched, [text, role ?? "site"]);
			return "所述行";
		},
	);
}

function calls(part: string, rows: Site[], record: RecordFinding) {
	return part.replace(/\b([A-Za-z_$][\w$-]*)\s*(?:的)?(?=调用)/g, (name: string, token: string, offset: number) => {
		const possible = rows.filter((r) => posix.basename(r.entry).replace(/\.[cm]?js$/, "") === token);
		if (!possible.length || rows.some((r) => r.exportName === token || r.members.includes(token))) return name;
		const prefix = part.slice(0, offset);
		const pos = /([\w./-]+\.[cm]?[jt]sx?)\s*(?:第|[:：])\s*(\d+)\s*行?(?:对)?\s*$/.exec(prefix);
		const line = /第\s*(\d+)\s*行(?:对)?\s*$/.exec(prefix);
		const file = pos?.[1] ?? [...prefix.matchAll(/[\w./-]+\.[cm]?[jt]sx?\b/g)].at(-1)?.[0];
		const number = Number(pos?.[2] ?? line?.[1]);
		const found = possible.filter(
			(r) => r.kind === "call" && (!number || r.line === number) && (!file || r.file === file),
		);
		const entries = [...new Set(found.map((r) => r.entry))];
		const status = !found.length
			? "conflict"
			: entries.length !== 1 || /不是|并非|可能|是否/.test(prefix)
				? "review"
				: "consistent";
		record("entry_short_call", status, found, entries);
		return "该入口的";
	});
}
