// Resolve source references against the visible index, then replay the frozen checks on disambiguated tokens.
import type { Context, Finding, Verdict } from "../week3-consistency/guard.ts";
import { decide } from "../week3-scope/decision.ts";

type Site = Context["item"]["rows"][number]["sites"][number];
type Report = (code: string, level: Finding["level"]) => void;
const filePattern = /[\w./-]+\.(?:[cm]?[jt]sx?|json)\b/gi;
const coordinates = /(?:[:：]L?|#L|第|\bline)\s*(\d+)(?:\s*行)?(?:\s*(?:第|:|：|C)\s*(\d+)\s*列?)?/gi;

/** Preserve both comparators and the model's original text. Projection is local to the matching pass. */
export function assess(ctx: Context) {
	const old = decide(ctx);
	const findings: Finding[] = [];
	const resolved: string[] = [];
	const original = ctx.choice.explanation;
	const projected = original
		.split(/([，,。；;！!？?\n]|但|且)/)
		.map((quote) => {
			const report: Report = (code, level) => findings.push({ quote, code, level });
			const part = project(quote, ctx, report);
			if (part !== quote) resolved.push(quote);
			return part;
		})
		.join("");
	const check = projected === original ? old : decide({ ...ctx, choice: { ...ctx.choice, explanation: projected } });
	const status: Verdict =
		check.status === "conflict" || findings.some((f) => f.level === "conflict")
			? "conflict"
			: findings.length
				? "review"
				: check.status;
	return { previous: old.baseline, scoped: old.status, claims: status, findings, resolved, check };
}

function project(quote: string, ctx: Context, report: Report) {
	const { choice, item, p, logs } = ctx;
	const sites = item.rows[1].sites;
	const selected = choice.ids.map((id) => sites[id - 1]);
	const text = quote.replace(/[\s`“”"'‘’]/g, "");
	// Only a fully bounded disclaimer may be read as an absence of evidence.
	const disclaimer =
		/^(?:尚未|无法|不能)确认(?:该绑定在)?(?:(\d+\.\d+\.\d+)(?:中)?的?)?(?:具体入口变更或受影响绑定|入口或绑定变更影响|具体变更|具体入口变更)$/.exec(
			text,
		);
	if (
		disclaimer &&
		!logs &&
		choice.decision === "unknown" &&
		selected.length &&
		!item.details.api.some((a) => a.changes.length) &&
		!p.checked?.result.changes.some((c) => c.evidenceLevel !== "insufficient")
	) {
		if (disclaimer[1] && disclaimer[1] !== item.info.to) report("disclaimer_version", "conflict");
		return "证据不足";
	}
	const scope = /所选|选中|selected/i.test(quote) ? selected : sites;
	const paths = [...quote.matchAll(filePattern)];
	let splitKinds = false;
	for (const [i, path] of paths.entries()) {
		const file = path[0].replace(/^\.\//, "");
		const within = quote.slice(path.index + path[0].length, paths[i + 1]?.index);
		const refs = [...within.matchAll(coordinates)];
		const local = scope.filter((s) => s.file === file);
		if (!local.length && /\bline\s+\d+/i.test(within)) report("english_file", "conflict");
		if (!local.length) continue;
		for (const [j, ref] of refs.entries()) {
			const line = Number(ref[1]),
				column = ref[2] ? Number(ref[2]) : undefined;
			const at = local.filter((s) => s.line === line && (column === undefined || column === s.column));
			const phrase = within.slice(ref.index + ref[0].length, refs[j + 1]?.index);
			if (!at.length) {
				report("source_position", "conflict");
				continue;
			}
			const localClaim = phrase.split(/是否受影响|是否存在风险|是否兼容/)[0];
			const kinds = roles(localClaim);
			if (kinds.length > 1 && !kinds.every((kind) => at.some((s) => s.kind === kind)))
				report("ambiguous_role", "review");
			if (kinds.length === 1) {
				if (/不是|并非|未调用|没有|是否|可能|not\s/i.test(localClaim)) report("qualified_role", "review");
				else if (!at.some((s) => s.kind === kinds[0])) report("source_role", "conflict");
				else if (refs.length > 1 || paths.length > 1) splitKinds = true;
			}
			const cjs = at.filter((s) => s.exportName === "module.exports");
			if (/\b(?:CommonJS|module\.exports)\b/i.test(phrase) && !cjs.length) report("commonjs_form", "conflict");
			checkMembers(phrase, at, report);
		}
	}
	let view = quote;
	if (splitKinds) {
		// The earlier detector applies the final action to the first coordinate. Each role above has its own site.
		view = view.replaceAll("调用点", "调用").replaceAll("是调用", "为调用").replaceAll("调用了", "调用");
	}
	if (/\b(?:module\.exports|CommonJS)\b/i.test(quote)) {
		const bound = scope.filter((s) => s.exportName === "module.exports");
		if (!bound.length) report("commonjs_binding", "conflict");
		else {
			checkMembers(quote, bound, report);
			view = view
				.replace(/\bmodule\.exports(?![.\w$])/g, "require")
				.replace(/\bCommonJS(?=\s*(?:的)?绑定)/gi, "require");
		}
	}
	// Keep whitespace-delimited filenames separate when the legacy tokenizer removes all spaces.
	return view
		.replace(filePattern, (file, offset: number) => {
			const before = offset > 0 && /\w\s+$/.test(view.slice(0, offset));
			const after = /^\s+[a-z]/i.test(view.slice(offset + file.length));
			return (before ? "（" : "") + file + (after ? "）" : "");
		})
		.replace(/\bline\s+(\d+)/gi, "第$1行");
}

function roles(phrase: string) {
	const kinds: Site["kind"][] = [];
	if (/导入|require绑定|\bimport(?:s|ed)?\b/i.test(phrase)) kinds.push("import");
	if (/调用|\bcall(?:s|ed)?\b/i.test(phrase)) kinds.push("call");
	return kinds;
}

function checkMembers(phrase: string, sites: Site[], report: Report) {
	for (const match of phrase.matchAll(/\bmodule\.exports\.([\w$]+)/g)) {
		if (!sites.some((s) => s.exportName === "module.exports" && s.members[0] === match[1]))
			report("commonjs_member", "conflict");
	}
}
