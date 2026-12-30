// Host-only display after evaluation. Never read a model explanation or change a prediction.
import { isDeepStrictEqual } from "node:util";
import { digest } from "../week3/cases.ts";
import type { Prediction, Site } from "../week3/score.ts";
import type { StaticCase } from "../week3/static.ts";
import type { Logs } from "../week3-live/ranking.ts";

type Summary = { source: "host"; status: "supported" | "abstained" | "rejected"; text: string };

export function evidenceSummary(item: StaticCase, row: Prediction, logs?: Logs): Summary {
	const { caseId, packageName, from, to, publicCheck } = item.info;
	const scope = logs ? `公开 ${publicCheck} 检查` : "静态分析";
	const render = (status: Summary["status"], detail: string): Summary => ({
		source: "host",
		status,
		text: `${packageName} ${from} → ${to}，${scope}。${detail}不能据此确认调用已执行或升级整体安全。`,
	});
	const rejected = render("rejected", "未取得通过核验的结构化结果，不给出结论。");
	if (row.caseId !== caseId || row.group !== (logs ? "E" : "C")) return rejected;
	if (row.status === "timeout") return render("rejected", "请求超时，不给出结论。");
	if (row.status === "not_run") return render("rejected", "本轮未运行模型，不给出结论。");
	if (row.status !== "completed") return rejected;
	if (row.decision === "unknown")
		return row.reason === "abstain" && !row.claims.length
			? render("abstained", "保留弃答，现有主张不足以判断升级影响。")
			: rejected;
	const [claim] = row.claims;
	if (
		row.claims.length !== 1 ||
		claim.from !== from ||
		claim.to !== to ||
		claim.decision !== row.decision ||
		!claim.check
	)
		return rejected;
	const site = claim.site;
	if (!site || !row.sites.some((s) => isDeepStrictEqual(s, site))) return rejected;
	const selected = item.rows[1].sites.filter((s) => row.sites.some((r) => isDeepStrictEqual(s, r)));
	const binding = selected.find((s) =>
		site.kind === "diagnostic" ? s.file === site.file && s.line === site.line : isDeepStrictEqual(s, site),
	);
	if (!binding) return rejected;
	const location = (s: Site) => `${s.file}:${s.line}`;
	const risk = item.details.ranked.find(
		(s) =>
			s.file === binding.file && s.line === binding.line && s.column === binding.column && s.kind === binding.kind,
	)?.risk;
	const entry = risk === "default_unavailable" ? "该入口的默认导出不可用（default_unavailable）。" : "";
	if (!logs) {
		if (claim.scope !== "static" || row.decision !== "risk") return rejected;
		if (row.reason === "package_entry" && claim.check === item.details.check && risk)
			return render("supported", `${location(binding)} 存在发布包入口风险。${entry}`);
		if (row.reason === "release" && claim.check.startsWith(`${caseId}/proposal/`))
			return render("supported", `已核验的发布说明与 ${location(binding)} 的绑定相关，提示静态风险。`);
		return rejected;
	}
	if (claim.scope !== "tested" || claim.check !== `${caseId}/${publicCheck}/${digest(logs)}`) return rejected;
	const [a, b, c, d] = logs;
	if (
		logs.length !== 4 ||
		a.label !== "A1" ||
		b.label !== "B1" ||
		c.label !== "A2" ||
		d.label !== "B2" ||
		logs.some((r) => r.error || r.exit === null) ||
		a.exit !== 0 ||
		c.exit !== 0
	)
		return rejected;
	if (row.decision === "passed" && binding.kind === "call" && b.exit === 0 && d.exit === 0)
		return render("supported", `原锁和目标锁各两次检查均通过。${location(binding)} 仅为相关静态调用位置。`);
	if (row.decision !== "regression" || site.kind !== "diagnostic" || !b.exit || b.exit !== d.exit) return rejected;
	const call = selected.find(
		(s) => s.kind === "call" && s.file === binding.file && s.entry === binding.entry && s.line !== binding.line,
	);
	const candidate = call ? `${location(call)} 仍是静态候选。` : "";
	return render(
		"supported",
		`原锁两次通过，目标锁两次失败，${location(binding)} 重复出现新增诊断，确认本检查下的回归。${entry}${candidate}`,
	);
}
