// Recheck claims in their original context. Only evidence, never case IDs, model names or developer reviews.
import type { StaticCase } from "../week3/static.ts";
import { refine } from "../week3-explain/refine.ts";
import type { Logs, Proposal } from "../week3-live/ranking.ts";
import type { RepairChoice } from "../week3-repair/ranking.ts";

export type Verdict = "consistent" | "conflict" | "review";
export type Finding = { code: string; quote: string; level: "conflict" | "review" };
export type Context = { item: StaticCase; p: Proposal; choice: RepairChoice; logs?: Logs };

/** Keep the first post-hoc interpretation and every new reason separate. Ambiguity never clears a conflict. */
export function inspect(ctx: Context) {
	const { item, p, choice, logs } = ctx;
	const prior = refine(item, p, choice, logs);
	const findings: Finding[] = [];
	const selected = choice.ids.map((n) => item.rows[1].sites[n - 1]);
	const released = p.checked?.result.changes.filter((c) => c.evidenceLevel !== "insufficient") ?? [];
	const mentioned = choice.explanation
		.split(/[，,。；;！!？?\n]|但|且/)
		.map((s) => s.trim())
		.filter(Boolean);
	for (const quote of mentioned) {
		const add = (code: string, level: Finding["level"]) => findings.push({ quote, code, level });
		const text = quote.replace(/[\s`“”"'‘’]/g, "");
		const release = /(?:发布说明|发布记录|提案)(?:中)?(?:只|仅|唯一)(?:涉及|包含|提到|改变)/.exec(text);
		if (release) {
			const scoped = /(?:已核实|已验证|经核验|已提供|本次可见)(?:的)?$/.test(text.slice(0, release.index));
			if (!scoped) add("release_scope", "review");
			const name = /^(?:了)?(?:未被使用的)?([\w$]+)/.exec(text.slice(release.index + release[0].length))?.[1];
			if (name && !released.some((c) => c.exportName === name))
				add("unverified_release_symbol", scoped ? "conflict" : "review");
		}
		if (item.rows[1].sites.length && /(?:无|没有|缺少).{0,10}发布说明(?:或|及)对应绑定/.test(text))
			add("binding_scope", "review");
		// A package and a member separated by whitespace are two tokens. Check every symbol in a list.
		const list = quote.match(/[\w$]+(?:\s*[、/]\s*[\w$]+)+(?=\s*(?:等|的)?(?:生产)?(?:调用|绑定|导入))/);
		if (list && /所选|选中|ids/i.test(quote)) {
			const call = /调用/.test(quote);
			const production = /生产/.test(quote);
			for (const name of list[0].split(/\s*[、/]\s*/)) {
				if (
					!selected.some(
						(s, i) =>
							(!call || s.kind === "call") &&
							(!production || item.details.ranked[choice.ids[i] - 1]?.group === "production") &&
							(s.members[0] ?? s.exportName) === name,
					)
				) {
					add("selected_symbol_mismatch", "conflict");
					break;
				}
			}
		}
		const symbol = /([\w@/-]+)\.([\w$]+)(?:的)?具名导入/.exec(text);
		if (
			symbol &&
			!/未验证|尚未|假设|拟议|如果|例如|改为|没有|并非|不是/.test(text) &&
			item.details.ranked.some(
				(s) => s.entry === symbol[1] && s.exportName === "default" && s.members.includes(symbol[2]),
			) &&
			!item.details.ranked.some((s) => s.kind === "import" && s.entry === symbol[1] && s.exportName === symbol[2])
		)
			add("default_member_as_named", "conflict");
		if (
			/(?:入口|require|import).{0,40}(?:已发生变化|已发生变更|被列为变更|已改变|确有变更|有破坏性变化)/i.test(
				text,
			) &&
			!item.details.api.some((a) => a.changes.length) &&
			!/并非|并未|没有|未必|不能|无法/.test(text)
		)
			add("empty_entry_changes", /可能|疑似|假如|是否/.test(text) ? "review" : "conflict");
		if (
			/(?:静态|候选|导入|编译|检查|加载).{0,18}(?:直接证明|足以证明|证明了|意味着).{0,20}(?:调用已执行|运行时安全|可以安全升级|所有调用)/.test(
				text,
			) &&
			!/不代表|不能|并非|不足以|无法|不意味着/.test(text)
		)
			add("overclaim", "conflict");
		const address = /([\w./-]+\.[cm]?[jt]sx?)\s*(?::|：|第)\s*(\d+)/.exec(quote);
		if (address) {
			const positions = item.rows[1].sites.filter((s) => s.file === address[1] && s.line === Number(address[2]));
			const required = /默认导入|导入了|是导入/.test(text)
				? "import"
				: /调用了|是调用|调用点/.test(text)
					? "call"
					: null;
			if (
				required &&
				positions.length &&
				!positions.some((s) => s.kind === required) &&
				!/不是|并非|没有/.test(text)
			)
				add("site_kind", "conflict");
		}
		if (!logs) continue;
		if (
			choice.decision === "regression" &&
			choice.cause === "insufficient" &&
			/(?:因|由于|源于|根因是|归因于).{0,14}(?:默认|default)导出.{0,8}(?:缺失|不可用|被移除)/i.test(text) &&
			!/无法|不能|可能|未能/.test(text)
		)
			add("cause_scope", "review");
		const both =
			(text.includes(item.info.from) && text.includes(item.info.to)) ||
			(/原锁|旧锁/.test(text) && /新锁|目标锁/.test(text));
		const count =
			/(?:共计|总共|合计|共|各自|分别|各|每侧|每个版本)?([一二两三四五六七八九\d]+)次(?:运行|执行|检查|均|通过|失败|typecheck|加载)/i.exec(
				text,
			);
		if (count && both) {
			const n = Number(
				count[1]
					.replace("两", "二")
					.replace(/[一二三四五六七八九]/, (v) => String("零一二三四五六七八九".indexOf(v))),
			);
			const each = /各|分别|每侧|每个版本/.test(count[0]);
			const total = /共|合计/.test(count[0]);
			const perSide = logs.filter((l) => l.label.startsWith("A")).length;
			if (!each && !total && n === perSide) add("ambiguous_run_count", "review");
			else if (n !== (each ? perSide : logs.length)) add("run_count", "conflict");
		}
	}
	const status: Verdict =
		prior.status === "conflict" || findings.some((f) => f.level === "conflict")
			? "conflict"
			: prior.status === "review" || findings.length
				? "review"
				: "consistent";
	const note =
		!logs && choice.decision === "unknown" && choice.ids.some((n) => item.details.ranked[n - 1]?.risk)
			? "static_risk_abstention"
			: null;
	return { status, prior, findings, note };
}
