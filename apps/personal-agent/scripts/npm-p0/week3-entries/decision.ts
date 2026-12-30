// Check entry identities and evidence roles without modifying any of the five original comparators.
import type { Context, Verdict } from "../week3-consistency/guard.ts";
import { evaluate } from "../week3-context/decision.ts";

type Note = { code: string; quote: string; observed: string[]; ids: number[]; status: Verdict };
type RecordNote = (code: string, status: Verdict, observed: string[], ids?: number[]) => void;

export function validate(ctx: Context) {
	const before = evaluate(ctx);
	const notes: Note[] = [];
	const original = ctx.choice.explanation;
	const projected = original
		.split(/([，,。；;！!？?\n]|但|且)/)
		.map((quote) => {
			const record: RecordNote = (code, status, observed, ids = []) =>
				notes.push({ code, quote, observed, ids, status });
			const denial = missingList(quote, ctx, record);
			if (denial) return denial;
			checkEntryChange(quote, ctx, record);
			checkCalls(quote, ctx, record);
			return entryNames(quote, ctx, record);
		})
		.join("");
	const current =
		projected === original ? before : evaluate({ ...ctx, choice: { ...ctx.choice, explanation: projected } });
	const inherited = current.inherited;
	const anchored = notes.some((n) => n.status === "consistent");
	const remaining = inherited.remaining.filter((r) => r.code !== "insufficient_detail" || !anchored);
	const onlyDetail =
		inherited.remaining.length > 0 &&
		!remaining.length &&
		!inherited.unresolved.length &&
		!inherited.findings.length &&
		!current.evidence.some((e) => e.status === "review");
	const entries: Verdict =
		current.context === "conflict" || notes.some((n) => n.status === "conflict")
			? "conflict"
			: (current.context === "review" && !onlyDetail) || notes.some((n) => n.status === "review")
				? "review"
				: "consistent";
	const { previous, scoped, claims, fields, context } = before;
	return {
		previous,
		scoped,
		claims,
		fields,
		context,
		entries,
		notes,
		priorNotes: current.notes,
		evidence: current.evidence,
		inherited: { ...inherited, remaining },
	};
}

// A token that looks like a file is an entry only in an explicit package role, without a source coordinate.
function entryNames(quote: string, ctx: Context, record: RecordNote) {
	return quote.replace(
		/(入口|包名|依赖包|package|entry)\s*[`"'“]?((?:@[\w.-]+\/)?[\w.-]+(?:\/[\w.-]+)*\.[cm]?[jt]sx?)\b/gi,
		(whole: string, role: string, name: string, offset: number) => {
			const suffix = quote.slice(offset + whole.length);
			if (/^[`"'”]?\s*(?:[:：#]L?|第|\bline)\s*\d/i.test(suffix)) {
				if (!ctx.item.rows[1].sites.some((s) => s.file === name)) record("entry_coordinate", "conflict", [name]);
				return whole;
			}
			const api = ctx.item.details.api;
			const exact = api.some((e) => e.entry === name) || ctx.item.info.packageName === name;
			if (!exact) {
				record(
					"entry_name",
					"conflict",
					api.map((a) => a.entry),
				);
				return whole;
			}
			if (name.includes("/") && name !== ctx.item.info.packageName) return whole;
			record("package_name", "consistent", [name]);
			return `${role}（该依赖）`;
		},
	);
}

// Distribute negation only over a complete list of evidence nouns. A new assertion is never absorbed.
function missingList(quote: string, ctx: Context, record: RecordNote) {
	const match = /^(?:缺少|缺乏|没有|未提供|未见|无)\s*(.+)$/.exec(quote.trim());
	if (!match) return;
	const parts = match[1].split(/\s*(?:、|与|及|和)\s*/);
	if (parts.length < 2) return;
	const kinds: string[] = [];
	for (const part of parts) {
		if (/^(?:运行|执行|检查)?日志$/.test(part)) kinds.push("logs");
		else if (/^(?:具体|明确)?入口变更(?:内容|明细)?$/.test(part)) kinds.push("changes");
		else if (/^(?:已核实|已验证)?的?发布(?:说明|证据|记录)$/.test(part)) kinds.push("release");
		else return;
	}
	const present = kinds.filter((kind) =>
		kind === "logs"
			? !!ctx.logs
			: kind === "changes"
				? ctx.item.details.api.some((a) => a.changes.length)
				: ctx.p.checked?.result.changes.some((c) => c.evidenceLevel !== "insufficient"),
	);
	record("negated_evidence_list", present.length ? "conflict" : "consistent", present);
	return "证据不足";
}

function checkCalls(quote: string, ctx: Context, record: RecordNote) {
	const sites = ctx.item.rows[1].sites;
	for (const hit of quote.matchAll(/\b(?:(production|test)\s+)?([a-z_$][\w$]*(?:\.[\w$]+)*)\s+call\s+sites?\b/gi)) {
		const name = hit[2];
		if (/^(?:the|no|any|these|all|production|test|selected|multiple|relevant|direct|two|three)$/i.test(name))
			continue;
		const prefix = quote.slice(0, hit.index);
		const selected = /\bselected\b/i.test(prefix);
		const ids = sites.flatMap((s, i) => {
			if (
				s.kind !== "call" ||
				(selected && !ctx.choice.ids.includes(i + 1)) ||
				(hit[1] && ctx.item.details.ranked[i]?.group !== hit[1].toLowerCase())
			)
				return [];
			const path = s.members.length ? s.members : [s.exportName];
			const names = name.split(".");
			return path.length === names.length && names.every((v, j) => path[j] === v) ? [i + 1] : [];
		});
		const qualified = /\b(?:no|without|possible|possibly|not|whether|may|might)\s*$/i.test(prefix);
		const status = qualified
			? "review"
			: !ids.length
				? "conflict"
				: /sites$/i.test(hit[0]) && ids.length < 2
					? "review"
					: "consistent";
		record("english_call", status, [name], ids);
	}
}

function checkEntryChange(quote: string, ctx: Context, record: RecordNote) {
	const hit =
		/(?:列出|记录|显示|指出|表明|声明|确认|存在|发生|出现|包含)(?:了)?\s*(?:具体|明确)?入口\s*[`"'“]?([\w@./-]+)[`"'”]?\s*(?:的)?\s*(?:(require|import)\s*(?:方式|模式|入口)?)?\s*(?:发生|存在|有|已)?(?:了)?(?:具体|明确)?(?:变更|变化|改变)|入口\s*[`"'“]?([\w@./-]+)[`"'”]?\s*(?:的)?\s*(?:(require|import)\s*(?:方式|模式)?)?\s*(?:已|发生了?|存在|有)(?:具体|明确)?(?:变更|变化|改变)/i.exec(
			quote,
		);
	if (!hit) return;
	const prefix = quote.slice(0, hit.index);
	if (/(?:没|没有|未|并未|不|无)\s*$/.test(prefix)) return;
	const entry = hit[1] ?? hit[3],
		mode = (hit[2] ?? hit[4])?.toLowerCase();
	const api = ctx.item.details.api.filter((a) => a.entry === entry && (!mode || a.mode === mode));
	const observed = api.flatMap((a) => a.changes.map((c) => c.kind));
	const uncertain = /可能|无法|是否|不能|若|未能|不确定|假如/.test(prefix);
	const status = uncertain
		? "review"
		: !observed.length
			? "conflict"
			: /方式变更|模式变更/.test(hit[0])
				? "review"
				: "consistent";
	record("named_entry_change", status, observed);
}
