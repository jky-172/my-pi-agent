// Post-challenge checks on model-visible facts. Do not use the host's package paths or local aliases as answer keys.
import { type Context, type Finding, inspect, type Verdict } from "./guard.ts";

type Signal = { quote: string; code: string; level: Finding["level"] | "supported" };
type Report = (code: string, level: Signal["level"]) => void;

/** Preserve the frozen detector's reasons and add evidence scoped to each clause. */
export function verifyText(ctx: Context) {
	const before = inspect(ctx);
	const signals: Signal[] = [];
	const { choice } = ctx;
	for (const part of choice.explanation.split(/[，,。；;！!？?\n]|但|且/)) {
		const quote = part.trim();
		if (!quote) continue;
		const report: Report = (code, level) => signals.push({ quote, code, level });
		staticClaims(quote, ctx, report);
		executionClaims(quote, ctx, report);
	}
	const { prior } = before;
	// The first detector removed whitespace and read the final version digit as part of a run count.
	const findings = before.findings.filter(
		(f) =>
			!(
				(f.code === "run_count" || f.code === "ambiguous_run_count") &&
				signals.some((s) => s.quote === f.quote && s.code === "qualified_count")
			),
	);
	for (const { code, level, quote } of signals) if (level !== "supported") findings.push({ code, level, quote });
	// A path in a package-entry statement is not a project source location. Remove only that particular check.
	const residual = prior.remaining.filter(
		(issue) =>
			!(
				(issue.code === "file_mismatch" &&
					signals.some(
						(s) =>
							s.code === "unseen_entry_path" &&
							s.quote === issue.quote &&
							issue.quote.match(/\.[cm]?[jt]s\b/g)?.length === 1,
					)) ||
				(issue.code === "default_export_mismatch" &&
					signals.some((s) => s.code === "old_entry_export" && s.quote === issue.quote && s.level === "supported"))
			),
	);
	const conflict =
		findings.some((f) => f.level === "conflict") ||
		prior.flags.some((f) => f.level === "conflict") ||
		(prior.status === "conflict" && residual.length > 0);
	const review =
		findings.length > 0 ||
		prior.flags.length > 0 ||
		residual.some((r) => r.code !== "insufficient_detail" || !signals.some((s) => s.level === "supported"));
	const status: Verdict = conflict ? "conflict" : review ? "review" : "consistent";
	return { ...before, status, findings, signals };
}

function staticClaims(quote: string, { item }: Context, report: Report) {
	const text = quote.replace(/[\s`“”"'‘’]/g, "");
	const tentative = /可能|或许|假如|尚未确认|无法判断|是否/.test(text);
	const check = (code: string, ok: boolean) => report(code, ok ? "supported" : tentative ? "review" : "conflict");
	const changes = item.details.api.flatMap((entry) => entry.changes);
	if (/入口(?:文件|路径)?(?:指向|是|为|解析为|解析到|映射到)[\w./-]+\.[cm]?[jt]s/.test(text))
		report("unseen_entry_path", "review");
	if (/(?:本地名|别名|本地变量)(?:是|为|叫|[:：=])[\w$]+/.test(text)) report("unseen_alias", "review");
	const availability =
		/(?:入口|版本|模块|包)(?:仍然?|继续|已|依然)?(不再|不|未)?(?:提供|包含|保留|支持)(?:了)?(?:默认|default)导出/i.exec(
			text,
		);
	if (availability) {
		const missing = changes.some((c) => c.kind === "default_unavailable");
		const old = /(?:原锁|旧版|升级前)/.test(text) || (text.includes(item.info.from) && !text.includes(item.info.to));
		if (!missing || (text.includes(item.info.from) && text.includes(item.info.to)))
			report("export_availability", "review");
		else check(old ? "old_entry_export" : "export_availability", !!availability[1] !== old);
	}
	const member =
		/([\w./-]+\.[cm]?[jt]sx?)\s*(?::|：|第|#L)\s*(\d+)(?:\s*行)?.{0,12}?调用(?:的(?:是|为)|了|为)?\s*([\w@/-]+)\.([\w$]+)/.exec(
			quote,
		);
	if (member) {
		const [, file, line, entry, name] = member;
		const matches = item.details.ranked.some(
			(s) =>
				s.file === file &&
				s.line === Number(line) &&
				s.kind === "call" &&
				s.entry === entry &&
				s.members[0] === name,
		);
		if (/未调用|未曾调用|没有调用|调用的不是|并非|不能确认/.test(text)) report("negated_call", "review");
		else check("call_member", matches);
	}
	const direct =
		/(?:扫描|索引|候选).{0,10}?(未能|未|没有|没|已)?(?:发现|找到|识别到|匹配到)(?:了)?([\w@./-]+)?(?:的)?直接绑定/.exec(
			text,
		);
	if (direct) {
		const [, , entry] = direct;
		const negative = /^(?:未能|未|没有|没)$/.test(direct[1] ?? "");
		if (entry && entry !== item.info.packageName) report("binding_package", "review");
		else check("indexed_binding", negative === (item.rows[1].sites.length === 0));
	}
}

function executionClaims(quote: string, { item, logs }: Context, report: Report) {
	if (logs && quote.includes(item.info.from) && quote.includes(item.info.to)) {
		const withoutVersions = quote.replaceAll(item.info.from, " ").replaceAll(item.info.to, " ");
		const count = /(共计|总共|合计|共|各自|分别|各|每侧|每个版本)?\s*(两|二|四|\d+)\s*次/.exec(withoutVersions);
		if (count) {
			const n = Number(count[2].replace(/[两二]/, "2").replace("四", "4"));
			const perSide = logs.filter((l) => l.label.startsWith("A")).length;
			const each = /各|分别|每/.test(count[1] ?? "");
			if (!count[1] && n === perSide) report("qualified_count", "review");
			else report("qualified_count", n === (each ? perSide : logs.length) ? "supported" : "conflict");
		}
	}
	const text = quote.replace(/[\s`“”"'‘’]/g, "");
	const type = /(?:公开)?检查(?:的)?(?:类型|种类|名称)?(?:是|为|[:：=])(?:一次)?(typecheck|load|类型检查|加载)/i.exec(
		text,
	);
	const phase = /(?:未能|没有|未|已经|已)?(?:进入|启动|开始)(?:执行)?(类型检查|加载|typecheck|load)(?:阶段)?/i.exec(
		text,
	);
	const symbol = /(?:缺少|未提供|不提供|缺失)(?:名为|名叫)?([\w$]+)(?:的)?导出/.exec(text);
	const citesError = /SyntaxError|错误(?:信息|签名)|日志|报错|[AB][12]/.test(text);
	if (!type && !phase && !(symbol && citesError)) return;
	if (!logs) {
		report("missing_execution_context", "review");
		return;
	}
	const kind = (token: string) => (/typecheck|类型检查/i.test(token) ? "typecheck" : "load");
	if (type) report("public_check_type", kind(type[1]) === item.info.publicCheck ? "supported" : "conflict");
	const labels = Array.from(quote.matchAll(/\b[AB][12]\b/g), (m) => m[0]);
	const base = /原锁|旧锁|升级前/.test(text);
	const target = /目标锁|新锁|升级后/.test(text);
	const selected = logs.filter((l) =>
		labels.length ? labels.includes(l.label) : base === target || l.label.startsWith(base ? "A" : "B"),
	);
	const check = (code: string, ok: boolean) => report(code, ok ? "supported" : "conflict");
	if (phase) {
		const negative = /^(?:未能|未|没有)/.test(phase[0]);
		if (kind(phase[1]) !== item.info.publicCheck) report("other_check", "review");
		else if (
			!labels.length &&
			base === target &&
			selected.some((l) => l.exit === null) &&
			selected.some((l) => l.exit !== null)
		)
			report("unspecified_side", "review");
		else check("check_started", selected.length > 0 && selected.every((l) => (l.exit === null) === negative));
	}
	if (symbol && citesError) {
		const matches = selected.map((l) => /does not provide an export named ['"]([^'"]+)['"]/.exec(l.text)?.[1]);
		const found = matches.filter((s) => s !== undefined);
		if (!found.length) report("missing_error_signature", "review");
		else
			check(
				"diagnostic_export",
				found.every((s) => s === symbol[1]) &&
					(!(labels.length || base !== target) || found.length === selected.length),
			);
	}
}
