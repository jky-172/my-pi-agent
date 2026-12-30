// Match claims against individual columns of the public candidate table, never project internals.
import { assess } from "../week3-claims/decision.ts";
import type { Context, Verdict } from "../week3-consistency/guard.ts";

type Evidence = { code: string; quote: string; ids: number[]; observed: string | number | string[][]; status: Verdict };
type Cite = (code: string, quote: string, rows: Row[], observed: Evidence["observed"], status: Verdict) => void;
type Row = Context["item"]["rows"][number]["sites"][number] & { id: number; group: string };

/** Run the three previous versions on the original answer. Only the new matching pass uses role-aware tokens. */
export function inspect(ctx: Context) {
	const before = assess(ctx);
	const { item, choice } = ctx;
	const pool = item.rows[1].sites.map((s, i) => ({
		...s,
		id: i + 1,
		group: item.details.ranked[i]?.group ?? "config",
	}));
	const selected = choice.ids.map((id) => pool[id - 1]);
	const evidence: Evidence[] = [];
	const cite: Cite = (code, quote, rows, observed, status) =>
		evidence.push({ code, quote, ids: rows.map((r) => r.id), observed, status });
	const projected = choice.explanation
		.split(/([。；;！!？?\n])/)
		.map((sentence) => {
			let local = selected;
			return sentence
				.split(/([，,](?![^[\]]*\])|但|且)/)
				.map((part) => {
					const ids = [
						...part.matchAll(/(?:\bids?|原编号|编号|候选|位置)\s*[:：#]?\s*(\d+(?:[、/]\d+)*)/gi),
					].flatMap((m) => m[1].split(/[、/]/).map(Number));
					if (ids.length) {
						local = pool.filter((r) => ids.includes(r.id));
						if (ids.some((n) => !pool[n - 1])) cite("candidate_id", part, local, "unknown", "conflict");
					} else if (/全部候选|所有候选|all candidates/i.test(part)) local = pool;
					else if (/所选|选中|selected/i.test(part)) local = selected;
					fieldClaims(part, local, cite);
					countClaims(part, pool, selected, cite);
					return tokens(part, ctx, pool, ids.length === 1 ? local : pool, cite);
				})
				.join("");
		})
		.join("");
	const after =
		choice.explanation === projected ? before : assess({ ...ctx, choice: { ...choice, explanation: projected } });
	const grounded = evidence.some((e) => e.status === "consistent");
	const remaining = after.check.remaining.filter((f) => !grounded || f.code !== "insufficient_detail");
	const review =
		after.claims === "review" && (remaining.length || after.findings.length || after.check.unresolved.length);
	const status: Verdict =
		after.claims === "conflict" || evidence.some((e) => e.status === "conflict")
			? "conflict"
			: review || evidence.some((e) => e.status === "review")
				? "review"
				: "consistent";
	return {
		previous: before.previous,
		scoped: before.scoped,
		claims: before.claims,
		fields: status,
		evidence,
		inherited: {
			findings: after.findings,
			remaining,
			unresolved: after.check.unresolved,
			notices: after.check.notices,
		},
	};
}

function polarity(part: string, offset: number, matches: boolean): Verdict {
	const prefix = part.slice(0, offset);
	if (/可能|无法确认|是否|不确定|cannot confirm|\bmay\b/i.test(prefix)) return "review";
	if (/并非|不是|未|没有|不|无|\bnot\b/i.test(prefix.slice(-5))) return "review";
	return matches ? "consistent" : "conflict";
}

function fieldClaims(part: string, rows: Row[], cite: Cite) {
	const pattern =
		/(成员链|成员路径|原导出(?:名)?|member\s*chain|members|exportName|original export)\s*(?:均|都|皆)?\s*(?:为|是|[:：=]|is|are|(?=\[))\s*[`“”"']?(\[[^\]]*\]|空(?:数组)?|无|empty\b|[\w$*]+(?:\.[\w$]+)*)/gi;
	for (const m of part.matchAll(pattern)) {
		const chain = /^(?:成员|member)/i.test(m[1]);
		const observed = rows.map((s) => (chain ? s.members : [s.exportName]));
		const value = m[2].trim();
		const wanted = /^(?:空数组|空|无|empty|\[\s*\])$/i.test(value)
			? []
			: value.startsWith("[")
				? value
						.slice(1, -1)
						.split(/[,，]/)
						.map((t) => t.trim().replace(/^["']|["']$/g, ""))
				: chain
					? value.split(".")
					: [value];
		const matches = observed.map((v) => v.length === wanted.length && v.every((s, i) => s === wanted[i]));
		const universal = /均|皆|所有|全部|都|all\b/i.test(part);
		const ambiguous = !rows.length || (!universal && matches.includes(true) && matches.includes(false));
		const status = ambiguous ? "review" : polarity(part, m.index, matches.every(Boolean));
		cite(chain ? "member_chain" : "original_export", part, rows, observed, status);
	}
}

const numbers = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
function countClaims(part: string, pool: Row[], selected: Row[], cite: Cite) {
	for (const m of part.matchAll(
		/(?:\b(zero|one|two|three|four|five|six|seven|eight|nine|ten)\b|(\d+|[零一二三四五六七八九十两]))\s*(?:个|项|处|条|行|distinct (?:source )?lines of)?\s*(生产(?:代码)?|测试|production|test)?\s*(imports?\b|导入(?:绑定)?|calls?\b|调用(?:点)?|bindings?\b|绑定)/gi,
	)) {
		if (/第\s*$|(?:id|编号|候选|位置|line)\s*#?\s*$|[:：./、\d]\s*$/i.test(part.slice(0, m.index))) continue;
		const count = m[1]
			? numbers.indexOf(m[1].toLowerCase())
			: /^\d+$/.test(m[2])
				? Number(m[2])
				: "零一二三四五六七八九十".indexOf(m[2].replace("两", "二"));
		const kind = /导入|import/i.test(m[4]) ? "import" : /调用|call/i.test(m[4]) ? "call" : null;
		const group = m[3] ? (/生产|production/i.test(m[3]) ? "production" : "test") : null;
		const rows = (/所选|选中|selected/i.test(part) ? selected : pool).filter(
			(s) => (!group || s.group === group) && (!kind || s.kind === kind),
		);
		const names = /^\s+of\s+([\w$]+(?:\/[\w$]+)*)/i.exec(part.slice(m.index + m[0].length))?.[1].split("/");
		const subset = names ? rows.filter((s) => names.includes(s.exportName)) : rows;
		const lines = /行|lines/i.test(m[0]);
		const actual = lines
			? subset.filter((s, i) => subset.findIndex((r) => r.file === s.file && r.line === s.line) === i).length
			: subset.length;
		const status = /至少|至多|at least|at most/i.test(part) ? "review" : polarity(part, m.index, actual === count);
		cite(lines ? "source_line_count" : "binding_count", part, subset, actual, status);
	}
}

function tokens(part: string, ctx: Context, pool: Row[], scope: Row[], cite: Cite) {
	const api = ctx.item.details.api;
	let view = part;
	const hit = /(?:命中|匹配到)(?:了)?(?:记录的|已记录的)?(?:具体)?入口变更/.exec(part);
	if (hit) {
		const relevant = pool.filter((s) => ctx.choice.ids.includes(s.id));
		const changed = relevant.filter((r) => ctx.item.details.ranked[r.id - 1]?.risk);
		const status = polarity(part, hit.index, changed.length > 0);
		cite("entry_change", part, relevant, changed.length, status);
	}
	// Match the exact public entry. A source coordinate or a different path is still checked as a file.
	view = view.replace(/(?:@[\w.-]+\/)?[\w.-]+(?:\/[\w.-]+)+\.[cm]?[jt]sx?\b/g, (path: string, offset: number) => {
		const entry = api.find((a) => a.entry === path);
		if (pool.some((r) => r.file === path)) return path;
		if (!entry) {
			if (path.startsWith(`${ctx.item.info.packageName}/`)) cite("unknown_subpath", part, [], path, "conflict");
			return path;
		}
		if (
			/^\s*(?:[:：#]|第|\bline)\s*L?\d/i.test(part.slice(offset + path.length)) ||
			/(?:源码文件|下游文件|源文件)\s*$/.test(part.slice(0, offset))
		) {
			cite("entry_as_client_file", part, [], path, "conflict");
			return path;
		}
		const rows = scope.filter((r) => r.entry === path);
		if (!rows.length) cite("entry_binding", part, scope, path, "conflict");
		const unavailable = entry.changes.some((c) => c.kind === "subpath_unavailable");
		const denied = /不可用|无法导入|已阻止|被阻断|subpath_unavailable/.test(part);
		const available = /仍可用|仍可导入|未被阻断|可以正常导入|\bis (?:still )?available\b/i.test(part);
		const status = available && unavailable ? "conflict" : denied && !unavailable ? "review" : "consistent";
		cite("package_subpath", part, rows, path, status);

		return "该包子路径";
	});
	// Static names ending in Error are not diagnostic events. Retain explicit execution assertions.
	if (
		/导入|原导出|\bimports?\b|\bexport(?:s|Name)?\b/i.test(part) &&
		!/日志显示|抛出|报错|异常|运行失败|发生错误|throws?|threw|raised|runtime error/i.test(part)
	) {
		view = view.replace(/\b[A-Z][a-zA-Z]+Error\b/g, (name: string, offset: number) => {
			const found = pool.filter((s) => s.kind === "import" && s.exportName === name);
			if (!found.length) {
				if (/导入|\bimports?\b/i.test(part)) cite("unknown_import", part, scope, name, "conflict");
				return name;
			}
			const location = /([\w./-]+\.[cm]?[jt]sx?)\s*(?:第|[:：]|line)\s*(\d+)/.exec(
				view
					.slice(0, offset)
					.split(/[、（(]/)
					.at(-1) ?? "",
			);
			const relevant = location
				? found.filter((s) => scope.includes(s) && s.file === location[1] && s.line === Number(location[2]))
				: found.filter((s) => scope.includes(s));
			cite("import_symbol", part, relevant, name, relevant.length ? "consistent" : "conflict");

			return "该导出";
		});
	}
	view = view.replace(/([\w@/-]+)\s+default(?=\s*(?:导入|绑定|调用))/g, (raw: string, name: string) => {
		const matching = pool.filter((s) => s.entry === name && s.exportName === "default");
		if (!matching.length) return raw;
		cite("default_binding", part, matching, name, "consistent");

		return "default";
	});
	if (/^(?:不能|无法)断言(?:这些|该)?绑定在\s*\d+\.\d+\.\d+\s*中必然加载失败(?:或行为改变)?$/.test(part.trim()))
		view = view.replace(/绑定在(.+)中必然加载失败(?:或行为改变)?$/, "位置在$1中的实际行为");

	return view;
}
