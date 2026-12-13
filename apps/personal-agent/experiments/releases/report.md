# Execa 发布说明证据实验

## 样本与方法

- 开发侧仓库 [sindresorhus/execa](https://github.com/sindresorhus/execa)。Execa 提供 Node.js 子进程调用 API。该仓库及派生样例不进入留出集。
- 按 published_at 严格早于 2026-12-12T00:00:00Z 筛选公开正式发布，排除草稿和预发布。全部分页后按发布时间、ID 依次降序取前 5 条，保留空正文。
- 采集开始于 2026-12-12T13:07:37.301Z，成功获取 1 页，本轮失败 0 页。空正文 0 条。任意一页失败则不生成快照。
- 提取器 rules-1。离线按英文动词、行内代码和同句路径判定。行为变更小节含 now 或 no longer 的列表项作为 other 候选，普通修复不自动入选。合成测试不参与统计。
- [原始快照](snapshot.json) · [逐项结果](changes.json) · [AI 初审与人工复核清单](review.md)

## 实测分布

| 指标 | 实测结果 |
| --- | ---: |
| Release 总数 | 5 |
| 包含候选变更的 Release 数 | 2 |
| 无候选变更的 Release 数 | 3 |
| 候选变更总数 | 10 |
| path_verified | 0 |
| symbol_only | 0 |
| insufficient | 10 |
| path_verified 占全部候选项的比例 | 0.0% (0/10) |

分母是提取器输出的候选项。没有候选不代表没有影响。尚无人工确认标签，不能据此计算准确率、召回率或总体覆盖率。

| 发布 | published_at | 候选所在原文行（从 1 开始） |
| --- | --- | --- |
| [v10.2.1](https://github.com/sindresorhus/execa/releases/tag/v10.2.1) | 2026-10-23T09:14:25Z | 无 |
| [v10.2.0](https://github.com/sindresorhus/execa/releases/tag/v10.2.0) | 2026-10-18T05:44:48Z | 5、6、7 |
| [v10.1.1](https://github.com/sindresorhus/execa/releases/tag/v10.1.1) | 2026-10-13T06:57:57Z | 无 |
| [v10.1.0](https://github.com/sindresorhus/execa/releases/tag/v10.1.0) | 2026-10-06T16:08:09Z | 5、6、7、8、9、10、11 |
| [v10.0.1](https://github.com/sindresorhus/execa/releases/tag/v10.0.1) | 2026-07-31T02:10:27Z | 无 |

## 各等级首个真实样例

### path_verified

本批 0 项，无真实样例。

### symbol_only

本批 0 项，无真实样例。

### insufficient

[v10.2.0 原文](https://github.com/sindresorhus/execa/releases/tag/v10.2.0)。evidenceSnippet 是未改写的原文片段。

~~~json
{
  "releaseId": 416260671,
  "sourceLocation": {
    "line": 5,
    "column": 3,
    "sectionLine": 1
  },
  "evidenceSnippet": "Exceeding [`maxBuffer`](docs/api.md#optionsmaxbuffer) now terminates the subprocess with [`killSignal`](docs/api.md#optionskillsignal), instead of leaving it running and the promise pending  f6de9be",
  "evidenceLevel": "insufficient",
  "reason": "missing_export_name",
  "changeType": "other"
}
~~~

## 技术结论（AI 初审）

本批可以确认完整入口的候选有 0 项。上例中的 maxBuffer 和 killSignal 是选项，docs/api.md 指向文档，无法确认受影响的导出名。即使出现函数名，也应先分清修改的是函数本身、参数还是类型。详见[逐条复核](review.md)。

隐含的行为变化、跨行指代和复杂列表容易漏提。后续可用 LLM 提议候选、区分选项与导出，再由程序回查原文及版本范围。原文缺失的入口仍需独立上游证据。保留 MVP 三级标准，暂不据此调整架构或推断下游影响。
