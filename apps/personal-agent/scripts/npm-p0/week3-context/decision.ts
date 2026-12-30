// Resolve local references before reusing the frozen field verifier. The four controls always see the original.
import type { Context, Verdict } from "../week3-consistency/guard.ts";
import { inspect } from "../week3-fields/decision.ts";

type Note = { code: string; quote: string; projected: string };
type Change = {
	code: "entry_change_record";
	quote: string;
	mode: string;
	entries: string[];
	observed: number;
	status: Verdict;
};

export function evaluate(ctx: Context) {
	const original = ctx.choice.explanation;
	const baseline = inspect(ctx);
	const notes: Note[] = [];
	const changes: Change[] = [];
	const clauses = original.split(/([，,](?![^[\]]*\])|[。；;！!？?\n]|但|且)/);
	let scope: "pool" | "selected" = "pool";
	const projected = clauses
		.map((quote) => {
			if (/^[。；;！!？?\n]$/.test(quote)) scope = "pool";
			const explicit = /全表|全部候选|所有候选|可见候选表|候选表中|all candidates/i.test(quote);
			if (explicit) scope = "pool";
			else if (/所选|选中|已选|selected/i.test(quote)) scope = "selected";
			let part = quote;
			function project(code: string, text: string) {
				if (text !== part) notes.push({ code, quote: part, projected: text });
				part = text;
			}
			// A following id starts a new assertion after a value. Do not split a subject list such as ids 1/2/3.
			project(
				"next_id",
				part.replace(
					/([\]）)]|[\w.$]+)\s*(?:、|以及|和|与|and|\s+)\s*(?=(?:ids?|原编号|编号|候选编号)\s*[:：#]?\s*\d)/gi,
					(raw: string, end: string, offset: number) =>
						/[\]）)]/.test(end) || /成员链|原导出|members|exportName/i.test(part.slice(0, offset))
							? `${end}，`
							: raw,
				),
			);
			project("postposed_count", postposed(part));
			const reference =
				/(?:列出|列举|给出|提供|展示|引用).{0,50}(?:生产|测试)?绑定(?:的)?引用|(?:列出|列举|选取|选出).{0,32}(?:处|个|条)(?:生产|测试)?(?:导入|调用|绑定|引用)/.test(
					part,
				);
			if (
				!explicit &&
				(reference || scope === "selected") &&
				!/所选|选中|selected/i.test(part) &&
				/(?:\d|[零一二三四五六七八九十两])\s*(?:个|条|处|项)?\s*(?:生产|测试)?(?:导入|调用|绑定)/.test(part)
			)
				project("selected_count", `所选${part}`);
			if (
				!ctx.logs &&
				/^(?:故|仍|因此)?(?:无法|不能|难以)(?:核实|确认|判定)(?:任何)?(?:具体)?(?:绑定影响|受影响绑定|入口变更或受影响绑定)$/.test(
					quote.trim(),
				)
			)
				project("impact_disclaimer", "证据不足");
			checkChanges(quote, ctx, changes);
			return part;
		})
		.join("");
	const verified =
		projected === original ? baseline : inspect({ ...ctx, choice: { ...ctx.choice, explanation: projected } });
	const context: Verdict =
		verified.fields === "conflict" || changes.some((c) => c.status === "conflict")
			? "conflict"
			: verified.fields === "review" || changes.some((c) => c.status === "review")
				? "review"
				: "consistent";
	const { previous, scoped, claims, fields } = baseline;
	return {
		previous,
		scoped,
		claims,
		fields,
		context,
		notes,
		evidence: [...verified.evidence, ...changes],
		inherited: verified.inherited,
	};
}

function postposed(part: string) {
	return part
		.replace(
			/(生产(?:代码)?|测试)?(导入(?:绑定)?|调用(?:点|绑定)?|绑定)\s*(?:的)?\s*(?:总数|数量|数目|一共|共计|共|合计|总计|共有|计)\s*(?:为|是|[:：=]|有)?\s*(\d+|[零一二三四五六七八九十两])(?![零一二三四五六七八九十两\d.])\s*(?:个|处|项|条)?/g,
			(_, group: string | undefined, kind: string, n: string) => `${n}个${group ?? ""}${kind}`,
		)
		.replace(
			/\b(production |test )?(imports?|calls?|bindings?)\s+(?:total(?:s)?|count is|count:|number|are)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/gi,
			"$3 $1$2",
		);
}

function checkChanges(quote: string, ctx: Context, out: Change[]) {
	const hit = /(?:存在|发生了?|有|显示|记录了)\s*(?:(require|import)\s*模式(?:下)?的?)?(?:具体|明确)?入口变更/i.exec(
		quote,
	);
	if (!hit) return;
	const prefix = quote.slice(0, hit.index);
	if (/(?:没|未|不|并未|无)$/.test(prefix.trim())) return;
	const mode = hit[1]?.toLowerCase();
	const api = ctx.item.details.api.filter((a) => !mode || a.mode === mode);
	const named = api.filter((a) => quote.includes(a.entry));
	const rows = named.length ? named : api;
	const observed = rows.reduce((n, r) => n + r.changes.length, 0);
	const uncertain = /无法|难以|可能|假如|如果|是否|尚未|不能|不确定/.test(prefix);
	const status = uncertain
		? "review"
		: !observed
			? "conflict"
			: rows.some((a) => !a.changes.length)
				? "review"
				: "consistent";
	out.push({
		code: "entry_change_record",
		quote,
		mode: mode ?? "all",
		entries: rows.map((r) => r.entry),
		observed,
		status,
	});
}
