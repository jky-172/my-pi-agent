// Post-hoc parser corrections. Never feed their output back into the frozen trial or its scorer.
import type { StaticCase } from "../week3/static.ts";
import type { Logs, Proposal } from "../week3-live/ranking.ts";
import type { RepairChoice } from "../week3-repair/ranking.ts";
import { checkExplanation } from "./consistency.ts";

type Flag = { code: string; quote: string; level: "conflict" | "review" };

/** Preserve original quotes. Resolve a flag only when a narrower interpretation has direct support. */
export function refine(item: StaticCase, p: Proposal, choice: RepairChoice, logs?: Logs) {
	const initial = checkExplanation(item, p, choice, logs);
	const release = p.checked?.result.changes.some((c) => c.evidenceLevel !== "insufficient");
	const empty = !item.details.api.some((a) => a.changes.length);
	const negative = /^(?:无|没有|缺少)(?:明确|具体)?入口变更或已核实的?发布说明(?:及对应绑定)?$/;
	const resolved = initial.issues.filter((issue) => {
		const { quote, code } = issue;
		if (code === "release_mismatch" && negative.test(quote)) return !release && empty;
		if (code === "result_mismatch") {
			// A failed install has a provider error and no process exit. Do not convert a failed check into an install error.
			const m = /^(原锁|目标锁)\s*(?:v?[\d.]+)?\s*(?:两次)?安装(?:均|都)?因\s*(E[A-Z0-9_]+)\s*失败$/.exec(quote);
			if (!m || !logs) return false;
			const side = logs.filter((l) => l.label.startsWith(m[1] === "原锁" ? "A" : "B"));
			return side.length === 2 && side.every((l) => l.exit === null && l.error === m[2]);
		}
		if (code === "binding_mismatch") {
			// Keep whitespace between a package and a symbol. A supplied ID must refer to that exact call.
			const m = /^(?:候选中包含对\s*)?(\S+)\s+([\w$]+)\s*的(?:生产)?调用[（(]id\s*(\d+)[）)]$/i.exec(quote);
			if (!m) return false;
			const id = Number(m[3]);
			const site = item.details.ranked[id - 1];
			return (
				choice.ids.includes(id) &&
				site?.kind === "call" &&
				site.entry === m[1] &&
				(site.members[0] ?? site.exportName) === m[2] &&
				(!quote.includes("生产") || site.group === "production")
			);
		}
		// "other checks" makes no claim that the current run was skipped.
		return code === "uncertain_claim" && /^不排除其他未(?:运行|执行)(?:的)?检查的风险$/.test(quote);
	});
	const remaining = initial.issues.filter((i) => !resolved.includes(i));
	const flags: Flag[] = [];
	for (const part of choice.explanation.split(/[，,。；;！!？?\n]|但|且/)) {
		const quote = part.trim();
		if (release && negative.test(quote)) {
			flags.push({ code: "release_denied", quote, level: quote.endsWith("及对应绑定") ? "review" : "conflict" });
		}
		if (
			empty &&
			/(?:入口|require|import).{0,48}(?:列入|纳入|出现在|包含在)(?:具体)?(?:入口)?变更|(?:列入|纳入|出现在|包含在)(?:具体)?入口变更/.test(
				quote,
			) &&
			!/(?:未|没有|不)(?:被)?(?:列入|纳入|出现在|包含在)/.test(quote)
		) {
			flags.push({
				code: "entry_change_invented",
				quote,
				level: /可能|是否|未核实/.test(quote) ? "review" : "conflict",
			});
		}
		const named = /([\w@/-]+)\.([\w$]+)\s*(?:的)?具名导入/.exec(quote);
		if (
			named &&
			!item.details.ranked.some((s) => s.kind === "import" && s.entry === named[1] && s.exportName === named[2])
		) {
			flags.push({ code: "unverified_named_import", quote, level: "review" });
		}
		if (
			/(?:全部|所有)\s*API\s*(?:仍然?|均|都|完全|依旧)*(?:有效|兼容|可用|无变化)/i.test(quote) &&
			!/无法|不能|不代表/.test(quote)
		) {
			flags.push({ code: "api_overclaim", quote, level: "conflict" });
		}
	}
	const conflict =
		flags.some((f) => f.level === "conflict") || (remaining.length > 0 && initial.status === "conflict");
	const status = conflict ? "conflict" : flags.length || remaining.length ? "review" : "consistent";
	return { status, resolved, remaining, flags };
}
