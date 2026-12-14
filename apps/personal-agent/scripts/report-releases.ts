// Offline replay. Keep review notes separate so regeneration cannot overwrite owner decisions.
import { writeFile } from "node:fs/promises";
import { type Change, extractChanges, baselineVersion as extractorVersion } from "../src/extraction.ts";
import { experiment, readSnapshot, repository, sampleSize } from "../src/releases.ts";

export function summarize(changes: Change[]) {
	const counts = { path_verified: 0, symbol_only: 0, insufficient: 0 };
	for (const change of changes) counts[change.evidenceLevel]++;
	const total = changes.length;
	const ratio = total
		? `${((counts.path_verified / total) * 100).toFixed(1)}% (${counts.path_verified}/${total})`
		: "不适用（没有候选项）";
	return { ...counts, total, ratio, withCandidates: new Set(changes.map((c) => c.releaseId)).size };
}

export async function replay() {
	const { releases, cutoff, collectedAt, pages } = await readSnapshot();
	const changes = releases.flatMap((release) => extractChanges(release, "execa", extractorVersion));
	const stats = summarize(changes);
	const empty = releases.filter((r) => !r.rawBody?.trim()).length;
	const lines = [
		"# Execa 发布说明证据实验",
		"",
		"## 样本与方法",
		"",
		`- 开发侧仓库 [${repository}](https://github.com/${repository})。Execa 提供 Node.js 子进程调用 API。该仓库及派生样例不进入留出集。`,
		`- 按 published_at 严格早于 ${cutoff} 筛选公开正式发布，排除草稿和预发布。全部分页后按发布时间、ID 依次降序取前 ${sampleSize} 条，保留空正文。`,
		`- 采集开始于 ${collectedAt}，成功获取 ${pages} 页，本轮失败 0 页。空正文 ${empty} 条。任意一页失败则不生成快照。`,
		`- 提取器 ${extractorVersion}。离线按英文动词、行内代码和同句路径判定。行为变更小节含 now 或 no longer 的列表项作为 other 候选，普通修复不自动入选。合成测试不参与统计。`,
		"- [原始快照](snapshot.json) · [逐项结果](changes.json) · [AI 初审与人工复核清单](review.md)",
		"",
		"## 实测分布",
		"",
		"| 指标 | 实测结果 |",
		"| --- | ---: |",
		`| Release 总数 | ${releases.length} |`,
		`| 包含候选变更的 Release 数 | ${stats.withCandidates} |`,
		`| 无候选变更的 Release 数 | ${releases.length - stats.withCandidates} |`,
		`| 候选变更总数 | ${stats.total} |`,
		`| path_verified | ${stats.path_verified} |`,
		`| symbol_only | ${stats.symbol_only} |`,
		`| insufficient | ${stats.insufficient} |`,
		`| path_verified 占全部候选项的比例 | ${stats.ratio} |`,
		"",
		"分母是提取器输出的候选项。没有候选不代表没有影响。尚无人工确认标签，不能据此计算准确率、召回率或总体覆盖率。",
		"",
		"| 发布 | published_at | 候选所在原文行（从 1 开始） |",
		"| --- | --- | --- |",
	];
	for (const release of releases) {
		const rows = changes.filter((c) => c.releaseId === release.releaseId).map((c) => c.sourceLocation.line);
		lines.push(
			`| [${release.tagName}](${release.releaseUrl}) | ${release.publishedAt} | ${rows.join("、") || "无"} |`,
		);
	}
	lines.push("", "## 各等级首个真实样例");
	for (const level of ["path_verified", "symbol_only", "insufficient"] as const) {
		const item = changes.find((c) => c.evidenceLevel === level);
		lines.push("", `### ${level}`, "");
		if (!item) {
			lines.push("本批 0 项，无真实样例。");
			continue;
		}
		const release = releases.find((r) => r.releaseId === item.releaseId);
		if (!release) throw new Error(`Unknown source release ${item.releaseId}`);
		lines.push(
			`[${release.tagName} 原文](${release.releaseUrl})。evidenceSnippet 是未改写的原文片段。`,
			"",
			"~~~json",
			JSON.stringify(item, null, 2),
			"~~~",
		);
	}
	lines.push(
		"",
		"## 技术结论（AI 初审）",
		"",
		`本批可以确认完整入口的候选有 ${stats.path_verified} 项。上例中的 maxBuffer 和 killSignal 是选项，docs/api.md 指向文档，无法确认受影响的导出名。即使出现函数名，也应先分清修改的是函数本身、参数还是类型。详见[逐条复核](review.md)。`,
		"",
		"隐含的行为变化、跨行指代和复杂列表容易漏提。后续可用 LLM 提议候选、区分选项与导出，再由程序回查原文及版本范围。原文缺失的入口仍需独立上游证据。保留 MVP 三级标准，暂不据此调整架构或推断下游影响。",
		"",
	);
	return { changes, markdown: lines.join("\n") };
}

if (import.meta.main) {
	const { changes, markdown } = await replay();
	await writeFile(new URL("changes.json", experiment), `${JSON.stringify(changes, null, 2)}\n`);
	await writeFile(new URL("report.md", experiment), markdown);
	console.log(summarize(changes));
}
