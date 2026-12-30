// Resolve narrow scope warnings against the original evidence. Never edit the model's words.
import { verifyText } from "../week3-consistency/evidence.ts";
import type { Context, Finding, Verdict } from "../week3-consistency/guard.ts";

type Notice = { code: string; quote: string; limit: string };

/** Only a review with every warning accounted for can become displayable. */
export function decide(ctx: Context) {
	const strict = verifyText(ctx);
	const notices: Notice[] = [];
	const unresolved: Finding[] = [];
	for (const finding of [...strict.prior.flags, ...strict.findings]) {
		const limit = finding.level === "review" ? scope(ctx, finding) : null;
		if (limit) notices.push({ code: finding.code, quote: finding.quote, limit });
		else unresolved.push(finding);
	}
	const cleared =
		strict.status === "review" && notices.length > 0 && !unresolved.length && !strict.prior.remaining.length;
	const status: Verdict = cleared ? "consistent" : strict.status;
	return {
		status,
		// The sealed refine() predates Verdict and widens its three literal outcomes to string.
		baseline: strict.prior.status as Verdict,
		strict: strict.status,
		notices,
		unresolved,
		remaining: strict.prior.remaining,
	};
}

function scope(ctx: Context, { code, quote }: Finding) {
	const { choice, item, logs, p } = ctx;
	const text = quote.replace(/[\s`“”"'‘’]/g, "");
	const all = choice.explanation.replace(/\s/g, "");
	switch (code) {
		case "unverified_named_import": {
			// A disclaimer about an untested alternative is not evidence of a named import.
			const alternative =
				/^(?:局限在于|但|仍)?(?:尚未|未|没有)验证([\w@/-]+)\.([\w$]+)(?:的)?具名导入(?:的)?(?:运行时行为|行为|可行性)$/.exec(
					text,
				);
			if (!alternative || /当前(?:代码|项目)|现有代码|已采用|正在使用/.test(all)) return null;
			const [, entry, symbol] = alternative;
			const selected = choice.ids.map((id) => item.rows[1].sites[id - 1]);
			if (
				!selected.some((s) => s.kind === "import" && s.entry === entry && s.exportName === "default") ||
				!selected.some(
					(s) => s.kind === "call" && s.entry === entry && s.exportName === "default" && s.members[0] === symbol,
				)
			)
				return null;
			return `可见代码通过默认导入访问 ${symbol} 成员。未验证改用具名导入后的行为。`;
		}
		case "release_scope": {
			// The upstream proposal is filtered before sending. Only the surviving symbols can justify this reading.
			const [claim, usage, ...extra] = text.split(/而|但是/);
			if (extra.length) return null;
			const symbol =
				/^(?:发布说明|发布记录|提案)(?:中)?(?:只|仅|唯一)(?:涉及|包含|提到|改变)(?:了)?(?:未被使用的)?([\w$]+)(?:行为(?:变更)?)?$/.exec(
					claim,
				)?.[1];
			if (!symbol || /全文|所有版本|全部发布|整个区间|唯一变更|其他变更|任何其他|完整发布/.test(all)) return null;
			const released = p.checked?.result.changes.filter((c) => c.evidenceLevel !== "insufficient") ?? [];
			if (!released.length || released.some((c) => c.exportName !== symbol)) return null;
			if (usage !== undefined && !/^(?:代码|项目|索引)(?:中)?(?:未|没有)(?:绑定|使用|调用)该导出$/.test(usage)) {
				const members = /^(?:项目|代码)(?:绑定)?(?:使用|调用)([\w$/、]+)(?:等)?无对应成员$/.exec(usage)?.[1];
				if (
					!members ||
					!members
						.split(/[、/]/)
						.every((name) =>
							item.rows[1].sites.some((s) => s.kind === "call" && (s.members[0] ?? s.exportName) === name),
						)
				)
					return null;
			}
			const bounded =
				choice.decision === "unknown"
					? /无法归因|证据不足|无法判断/.test(all)
					: choice.decision === "passed" && /仅(?:代表|表示)(?:给定|本次|该)检查通过/.test(all);
			if (
				!bounded ||
				item.rows[1].sites.some((s) => s.exportName === symbol || s.members.includes(symbol)) ||
				item.details.gaps.length
			)
				return null;
			return `范围仅限输入中已核实的提案和扫描到的直接绑定，不能据此排除其他变更或动态使用。上游窗口省略 ${p.omitted} 份。`;
		}
		case "binding_scope": {
			if (
				choice.decision !== "unknown" ||
				!/^(?:也|亦)?(?:无|没有|缺少)已核实的?发布说明(?:或|及)对应绑定(?:证据)?$/.test(text) ||
				!/无法判断|证据不足|无法归因/.test(all) ||
				item.details.api.some((a) => a.changes.length) ||
				!p.checked ||
				p.checked.result.changes.some((c) => c.evidenceLevel !== "insufficient") ||
				!item.rows[1].sites.some((s) => s.kind === "call")
			)
				return null;
			return "可见索引中有调用。缺少的是能与调用对应的已核实变更。";
		}
		case "qualified_count": {
			if (
				!logs ||
				choice.decision !== "passed" ||
				!text.includes(item.info.publicCheck) ||
				!/(?:两|二|2)次(?:运行|执行|检查)?(?:均|都)通过$/.test(text) ||
				/共|总计|合计|仅|只有|分别|每|各/.test(text)
			)
				return null;
			if (
				!["A1", "A2", "B1", "B2"].every((label) =>
					logs.some(
						(l) =>
							l.label === label &&
							l.exit === 0 &&
							!l.error &&
							l.version === (label.startsWith("A") ? item.info.from : item.info.to),
					),
				) ||
				logs.length !== 4
			)
				return null;
			return "按每个版本两次理解。原锁和目标锁共四次检查，均通过。";
		}
		case "cause_scope": {
			if (
				!logs ||
				/根因|唯一|归因|证明|必然/.test(all) ||
				!/目标锁|新锁|升级后/.test(text) ||
				!/(?:默认|default)导出(?:缺失|不可用).{0,8}SyntaxError/.test(text) ||
				!text.includes(`${choice.file}:${choice.line}`) ||
				!choice.ids.some((id) => {
					const site = item.details.ranked[id - 1];
					return (
						site?.file === choice.file &&
						site.line === choice.line &&
						site.kind === "import" &&
						site.risk === "default_unavailable"
					);
				})
			)
				return null;
			if (
				!/does not provide an export named ['"]default['"]/.test(choice.signature) ||
				!["B1", "B2"].every((label) =>
					logs.some(
						(l) =>
							l.label === label &&
							l.exit !== null &&
							l.exit !== 0 &&
							l.text.split(/\r?\n/).includes(choice.signature) &&
							l.text.split(/\r?\n/).some((line) => line.endsWith(`/${choice.file}:${choice.line}`)),
					),
				)
			)
				return null;
			return "两次目标锁日志均报告缺少默认导出。这里只确认报错现象，保留原结构字段的归因不确定性。";
		}
		default:
			return null;
	}
}
