// Check explicit statements against the same evidence shown to the ranker. Never repair its answer.
import { diagnostics } from "../week3/diagnostics.ts";
import type { Site } from "../week3/score.ts";
import type { StaticCase } from "../week3/static.ts";
import { candidates, type Logs, type Proposal } from "../week3-live/ranking.ts";
import type { RepairChoice } from "../week3-repair/ranking.ts";

type Issue = { code: string; quote: string };
type Result = { status: "conflict" | "review" | "consistent"; issues: Issue[] };
type Sites = ReturnType<typeof candidates>;
type Check = (supported: boolean, code: string) => void;
type Review = (code: string) => void;

/** An explicit contradiction takes precedence over ambiguity. Consistency only covers recognized claims. */
export function checkExplanation(item: StaticCase, p: Proposal, choice: RepairChoice, logs?: Logs): Result {
	const pool = candidates(item);
	const selected = choice.ids.map((n) => pool[n - 1]);
	const changes = p.checked?.result.changes.filter((c) => c.evidenceLevel !== "insufficient") ?? [];
	const released = new Set(changes.map((c) => c.exportName));
	const issues: Issue[] = [];
	let conflict = false;
	let grounded = false;
	const reported = logs?.flatMap((l) => diagnostics(l.text, item.task.plan.sources).map((d) => d.site)) ?? [];
	const anchor = reported.find((s) => s.file === choice.file && s.line === choice.line);
	let focus = pool.filter((s) => s.file === anchor?.file && s.line === anchor.line);
	const parts = choice.explanation.split(/[，,。；;！!？?\n]|但|且|(?<=通过|失败|成功)(?=目标锁|原锁|[AB]\d?\b)/);
	for (const part of parts) {
		const quote = part.trim();
		if (!quote) continue;
		const text = quote.replace(/[\s`“”"'‘’]/g, "");
		const review = (code: string) => {
			if (!issues.some((i) => i.code === code && i.quote === quote)) issues.push({ code, quote });
		};
		const tentative =
			/(?:可能|或许|疑似|推测|不排除|有待|若|假如|是否|尚难|无法确认|不能断定|待核实|尚不清楚|未能确认)/.test(text);
		const check: Check = (supported, code) => {
			if (supported) grounded = true;
			else if (tentative) review("uncertain_claim");
			else {
				conflict = true;
				review(code);
			}
		};
		versions(quote, item, check, review);
		const sites = locations(text, pool, selected, reported, anchor, check, review);
		if (sites.length) focus = sites;
		const scope = sites.length ? sites : /该行|该处|此行|此处|上述位置/.test(text) ? focus : [];
		entries(text, item, scope, check, review);
		bindings(text, pool, selected, scope, released, check, review);
		execution(quote, item.info.publicCheck, logs, check, review);
	}
	if (!grounded && !issues.length) issues.push({ code: "insufficient_detail", quote: choice.explanation });
	return { status: conflict ? "conflict" : issues.length ? "review" : "consistent", issues };
}

function versions(text: string, { info }: StaticCase, check: Check, review: Review) {
	for (const m of text.matchAll(/\b(v?\d+\.\d+\.\d+)\b/gi)) {
		const version = m[1].replace(/^v/i, "");
		const before = text.slice(0, m.index).trimEnd();
		if (/(?:Node(?:\.js)?|typescript|TS)@?$/i.test(before)) {
			review("environment_version");
			continue;
		}
		const after = text.slice(m.index + m[0].length).trimStart();
		const old =
			/(?:原锁|旧锁|旧版|原版本|基线|升级前|从|A[12]?)(?:为|是|版本|[:：=])?$/.test(before) ||
			/^(?:→|->|升级至|升级到)/.test(after);
		const target = /(?:新锁|目标锁|目标版本|新版|升级后|升级至|升级到|→|->|B[12]?)(?:为|是|版本|[:：=])?$/.test(
			before,
		);
		check(
			old ? version === info.from : target ? version === info.to : version === info.from || version === info.to,
			"version_mismatch",
		);
	}
}

// Candidate numbers, file coordinates and reported failures address different sets.
function locations(
	text: string,
	pool: Sites,
	selected: Sites,
	reported: Site[],
	anchor: Site | undefined,
	check: Check,
	review: Review,
) {
	const found: Sites = [];
	for (const m of text.matchAll(/(?:候选(?:编号|ID)?|编号|ids?[:：=])#?(\d+(?:[、/]\d+)*)/gi)) {
		for (const n of m[1].split(/[、/]/)) {
			const site = pool[Number(n) - 1];
			check(!!site && (!/^ids/i.test(m[0]) || selected.includes(site)), "selector_mismatch");
			if (site) found.push(site);
		}
	}
	let file: string | undefined;
	for (const m of text.matchAll(
		/([\w./-]+\.(?:[cm]?[jt]sx?|json))(?=[:：#第\d]|[^\w.]|$)|(?:[:：#]L?|第|行号[:：]?|\bL)(\d+)(?:行)?(?:[:：C第](\d+)列?)?/g,
	)) {
		if (m[1]) {
			if (/^node\.js$/i.test(m[1])) continue;
			file = m[1].replace(/^file:\/\/\/case\/|^\/case\/|^\.\//, "");
			if (!pool.some((s) => s.file === file)) {
				if (pool.some((s) => s.file.endsWith(`/${file}`))) review("partial_path");
				else check(false, "file_mismatch");
			}
			continue;
		}
		if (!file && !/行|^L|^#L/.test(m[0])) continue;
		if (!file && /发布说明|release|原文/i.test(text)) continue;
		const line = Number(m[2]);
		// A bare line can be disambiguated only when both the public diagnostic and submitted location agree.
		const path = file ?? (anchor?.line === line ? anchor.file : undefined);
		const matching = pool.filter(
			(s) =>
				(!path || s.file === path || s.file.endsWith(`/${path}`)) &&
				s.line === line &&
				(!m[3] || s.column === Number(m[3])),
		);
		check(matching.length > 0, "location_mismatch");
		if (!path && new Set(matching.map((s) => s.file)).size > 1) review("ambiguous_line");
		if (/报错|抛出|异常|Error|诊断|故障行/.test(text) && !/未报错|未抛出|无异常|无诊断|未发现|尚未/.test(text))
			check(
				reported.some((site) => matching.some((s) => site.file === s.file && site.line === s.line)),
				"diagnostic_location",
			);
		found.push(...matching);
	}
	return found;
}

function entries(text: string, item: StaticCase, sites: Sites, check: Check, review: Review) {
	const changes = item.details.api.flatMap((a) => a.changes);
	const risks = item.details.ranked.filter((r) => r.risk && (!sites.length || sites.some((s) => s.id === r.id)));
	const denied =
		/(?:无|没有|缺少|未见|不存在|未提供|缺乏|未标注)(?:任何|对应|明确|具体|直接|精确|相关|的)*(?:发布包|包级|入口|静态|package_entry).{0,6}风险|(?:发布包|入口|静态)风险(?:证据)?(?:为空|缺失|不存在|为null)|(?:该行|此行|行|绑定)(?:的)?(?:无|没有|未标记|不存在)(?:任何)?(?:风险证据|风险标记)/i.test(
			text,
		);
	if (denied) check(!risks.length, "entry_risk_denied");
	else if (/(?:该行|此行|行|所选|绑定).{0,6}(?:有|存在|标注了)(?:明确)?(?:入口|发布包)风险/.test(text))
		check(risks.length > 0, "entry_risk_invented");
	const empty =
		/(?:变更|差异|changes)(?:项|列表|记录|集合)?(?:为)?(?:空|\[\]|零)|(?:入口|changes).{0,16}(?:无|没有|未见|未发生|不存在)(?:任何|明确|具体|相关|绑定|入口|的)*(?:变更|变化|差异)|(?:无|没有|未见|不存在)(?:具体|明确)?入口(?:变更|差异|变化)/i.test(
			text,
		);
	if (empty) check(!changes.length, "entry_change_denied");
	else if (
		/(?:入口|changes).{0,24}(?:发生|存在|出现|包含|有|显示)(?:了|具体|明确|实际|破坏性|不兼容的)*(?:变更|变化|差异)|(?:入口|changes)(?:已变更|改变|变动|变更了|有变化|非空)|(?:存在|发现|确认|已发生|有)(?:具体|明确)?入口变更/i.test(
			text,
		)
	)
		check(changes.length > 0, "entry_change_invented");
	const missing =
		/default_unavailable|(?:移除|删除|取消|缺少|缺失|不再提供|没有|不提供|放弃).{0,5}(?:默认|default)导出|(?:默认|default)导出.{0,6}(?:不可用|移除|删除|缺失|不再存在)/i.test(
			text,
		);
	const available =
		/(?:仍然?|继续)(?:提供|保留|支持).{0,5}(?:默认|default)导出|(?:默认|default)导出(?:仍然?|依旧)?(?:可用|存在|未被?移除)|(?:未|没有)移除(?:默认|default)导出/i.test(
			text,
		);
	const removed = changes.some((c) => c.kind === "default_unavailable");
	if (available && removed) check(false, "default_export_mismatch");
	else if (missing && !available) check(removed, "default_export_mismatch");
	if (/named_removed|subpath_unavailable/.test(text))
		check(
			changes.some((c) => text.includes(c.kind) && c.kind !== "default_unavailable"),
			"entry_kind_mismatch",
		);
	if (/入口文件|解析路径/.test(text) && /变化|改变|变更/.test(text)) review("entry_path_claim");
}

function bindings(
	text: string,
	pool: Sites,
	selected: Sites,
	sites: Sites,
	released: Set<string>,
	check: Check,
	review: Review,
) {
	const release = /(?:已核实|已验证|经核验)(?:的)?(?:发布说明|release|提案)|verifiedProposal/i;
	if (/(?:无|没有|缺少|缺乏)(?:已核实的?)?(?:发布说明|发布记录)|verifiedProposal(?:为)?(?:空|null|\[\])/i.test(text))
		check(!released.size, "release_denied");
	else if (release.test(text) && /涉及|指向|确认|表明|显示|变更/.test(text)) {
		const name = /(?:涉及|指向|exportName[:：=]?)(?:exportName)?([\w$]+)/i.exec(text)?.[1];
		check(name ? released.has(name) : released.size > 0, "release_mismatch");
	}
	if (/(?:无|没有|不存在)候选|候选(?:池|列表)?为空/.test(text)) check(!pool.length, "pool_mismatch");
	const bound = sites.length ? sites : /(?:ids|所选|选中)/i.test(text) ? selected : pool;
	const matches = (symbol: string) =>
		bound.some((s) => s.exportName === symbol || s.members.includes(symbol) || s.entry === symbol);
	const absent = /(?:无|缺少|没有|不存在|未发现|未使用|未引用).{0,12}(?:绑定|引用|调用|使用)/.test(text);
	if (absent && !release.test(text)) {
		const named = [...released].filter((name) => text.includes(name));
		if (named.length) check(!named.some(matches), "binding_mismatch");
		else if (!/对应|该导出|该符号/.test(text)) check(!bound.some((s) => s.kind !== "config"), "binding_denied");
	}
	if (!/调用|导入|绑定|引用|成员/.test(text) || absent) return;
	for (const m of text.matchAll(
		/(?:调用|导入|绑定)([a-zA-Z_$][\w$]*(?:\.[\w$]+)?)|([a-zA-Z_$][\w$]*(?:\.[\w$]+)?)(?:的)?(?:生产)?(?:调用|绑定|引用)/g,
	)) {
		const token = m[1] ?? m[2];
		if (
			/^(?:ids?|call|import|require|default|typecheck|load|exportName|changes|verifiedProposal|.*\.[jt]sx?)$/i.test(
				token,
			)
		)
			continue;
		const [name, member] = token.split(".");
		if (member)
			check(
				bound.some((s) => s.entry === name && s.members.includes(member)),
				"binding_mismatch",
			);
		else if (!release.test(text)) check(matches(name), "binding_mismatch");
	}
	if (!sites.length) return;
	if (/调用/.test(text) && !/未调用|无调用|非调用/.test(text))
		check(
			sites.some((s) => s.kind === "call"),
			"binding_kind",
		);
	if (/导入/.test(text) && !/未导入|无导入|非导入/.test(text))
		check(
			sites.some((s) => s.kind === "import"),
			"binding_kind",
		);
	if (/生产/.test(text) && /测试/.test(text) && sites.length === 1) review("ambiguous_role");
}

function execution(quote: string, kind: string, logs: Logs | undefined, check: Check, review: Review) {
	const text = quote.replace(/\s/g, "");
	if (
		/不(?:能|足以)?(?:代表|表示|证明|说明|保证|确认|推断|视为|等于|意味着|据此)|未(?:能)?验证运行时|无法(?:验证|证明|确认|断言|判定)|(?:尚未|并未|未能|没有)(?:覆盖|验证)|(?:分支|路径|运行时)(?:仍)?未(?:被)?(?:验证|覆盖|运行)/.test(
			text,
		)
	)
		return;
	if (
		/(?:完全兼容|保证兼容|可安全升级|没有任何风险|零风险|无任何回归|运行时.{0,6}(?:已验证|无变化|无风险|无影响|正常|兼容|均通过|行为一致)|(?:全部|所有|未运行的?|未执行的?).{0,8}(?:分支|路径|测试|行为|用例).{0,6}(?:通过|覆盖|验证|无影响|正常|安全|兼容|无风险)|(?:已验证|已覆盖|已执行).{0,8}(?:运行时|所有|全部|业务分支|调用路径))/.test(
			text,
		)
	)
		check(false, "execution_overclaim");
	if (/(?:无|缺少|没有|未提供|未见)(?:运行|执行|检查|公开|测试)?日志/.test(text)) {
		check(!logs?.length, "logs_denied");
		return;
	}
	const typecheck = /typecheck|类型检查|\btsc\b/i.test(text);
	const load = /\bload\b|加载/.test(text);
	const notRun = /(?:未|没有|未能)(?:运行|执行|进行|完成)(?:过)?(?:类型检查|typecheck|加载|load|检查)/i.test(text);
	const installed = /安装(?:失败|出错)|未能安装|无法安装|install_failed/.test(text);
	const fail =
		/未通过|没通过|失败|报错|出错|抛出|阻止加载|加载异常/.test(text) && !/未报错|没有报错|无报错/.test(text);
	const pass = !fail && /通过|运行成功|检查成功|未报错|无报错|加载成功/.test(text);
	const result = /[AB][12]|原锁|目标锁|运行|执行|检查|日志|安装|均|两次|基线/.test(text) || typecheck || load;
	const exit = /(?:exit(?:code)?|退出码|返回码)[:：=为]?(-?\d+)/i.exec(text);
	const errors = [...quote.matchAll(/\b(?:[A-Z][a-zA-Z]+Error|E[A-Z_]{3,}|TS\d{3,})\b/g)];
	if (!logs) {
		if (
			!notRun &&
			(exit || errors.length || installed || (result && (pass || fail) && !/会|可能|预计|或将/.test(text)))
		)
			check(false, "unobserved_run");
		return;
	}
	const explicit = [...quote.matchAll(/\b[AB][12]\b/g)].map((m) => m[0]);
	const old = /原锁|旧锁|基线|升级前|\bA\b/.test(quote);
	const target = /目标锁|新锁|升级后|\bB\b/.test(quote);
	const rows = logs.filter((l) =>
		explicit.length ? explicit.includes(l.label) : old === target || l.label.startsWith(old ? "A" : "B"),
	);
	const all = /均|都|全部|各两次|四次/.test(text) || old !== target || explicit.length > 0;
	const supports = (fn: (l: Logs[number]) => boolean) => rows.length > 0 && (all ? rows.every(fn) : rows.some(fn));
	if (notRun) {
		check(
			(typecheck && kind !== "typecheck") || (load && kind !== "load") || supports((l) => l.exit === null),
			"check_not_run",
		);
		return;
	}
	if (result && (pass || fail || exit)) {
		if (typecheck || load) check((typecheck && kind === "typecheck") || (load && kind === "load"), "check_mismatch");
		if (installed)
			check(
				supports((l) => !!l.error && /^(?:install_failed|E[A-Z_]+)$/.test(l.error)),
				"install_mismatch",
			);
		else if (pass || fail) {
			if (!all && rows.some((l) => l.exit === 0) && rows.some((l) => l.exit !== 0) && !errors.length)
				review("ambiguous_run");
			else
				check(
					supports((l) => l.exit !== null && (pass ? l.exit === 0 : l.exit !== 0)),
					"result_mismatch",
				);
		}
	}
	if (exit)
		check(
			supports((l) => l.exit === Number(exit[1])),
			"exit_mismatch",
		);
	for (const m of errors) {
		const negated = /(?:无|没有|未|未见|未出现|未抛出|未报告|并非|不是|不存在)(?:任何)?$/.test(
			quote.slice(0, m.index).trimEnd(),
		);
		check(
			supports((l) => negated !== (l.error === m[0] || l.text.includes(m[0]))),
			"diagnostic_mismatch",
		);
	}
}
