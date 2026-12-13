# 阶段 1.2 · 从 Release 到可核对的证据

这个实验只回答一个问题。给定一条发布说明，读者能否从原文同时指出**发生什么变化、涉及哪个导出、来自哪个完整入口**？[报告](report.md)给出本批分布，[复核清单](review.md)保留有争议的候选和漏提线索。两个文件都不提供项目影响标签。

## Windows PowerShell 复跑

在仓库根目录，按[应用说明](../../README.md)准备好工作区依赖。以下操作不请求 GitHub，不调用模型。测试先比较冻结结果，报告命令只重写 `changes.json` 和 `report.md`，不会覆盖快照或复核清单。

```powershell
npm run test:releases --workspace apps/personal-agent
npm run report:releases --workspace apps/personal-agent
npm run check --workspace apps/personal-agent
npm run check
```

只有重新采集才需要联网。以下命令把新响应写到临时目录的独立文件。默认采集目标为原快照，已有文件会拒绝覆盖。后续发布说明可能被编辑或删除，固定时间边界不能代替保存原文。

```powershell
$file = Join-Path $env:TEMP ("execa-" + [guid]::NewGuid() + ".json")
npm run collect:releases --workspace apps/personal-agent -- "$file"
```

## 样本及采集方式

采集前选定 [Execa](https://github.com/sindresorhus/execa)。这个 npm 包提供 Node.js 子进程 API，历史公开发布持续更新，文档包含 `execa` 和 `$` 等调用示例，适合观察选项与导出名混淆的风险。它及派生材料仅供开发，后续应排除在留出集外。具体判定只能使用快照里的正文。

1. [采集脚本](../../scripts/collect-releases.ts)匿名调用 [List releases](https://docs.github.com/en/rest/releases/releases#list-releases) 的 `GET /repos/{owner}/{repo}/releases`，获取发布记录。单纯 Git 标签不在样本中。`id` 标识发布，`tag_name` 为标签，`html_url` 指向原文，`body` 完整保留 Markdown、换行和空值。`collectedAt` 为本轮请求开始时间。
2. 每页 100 条。按 [Link 头的 next 关系](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api)在同一接口递增页号，读取全部页面。剔除 `draft`、`prerelease` 和无 `published_at` 的记录。按发布时间严格早于 `2026-12-12T00:00:00Z` 筛选，按 ID 去重，按发布时间降序、同时间 ID 降序取前 5 条。样本不足时返回实际数量，不替换空正文。
3. [GitHub 主限额](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)通常为匿名每 IP 每小时 60 次，用户认证每小时 5,000 次，另有次级限制。这里不读取 Token，单页超时 30 秒。网络失败、403、429、响应不合法等情况在标准错误记录时间、仓库、页码和失败类型，退出非零，不保存部分样本，不打印响应头或正文。

## 为什么这样实现

| 路线 | 实现与运行成本 | 易错点和解释方式 | 适用阶段 |
| --- | --- | --- | --- |
| 确定性规则 | 少量本地代码，无模型成本 | 明确句型能直接复现。复杂指代、嵌套列表、隐含变化易漏 | 当前对照基线 |
| LLM 结构化提取 | 需提示、模型预算和格式校验 | 能处理更多自然语言表达，可能误把参数当导出或补出路径。生成的理由需要回查 | 后续候选发现实验 |
| LLM 提议，程序核验 | 还需保存原文、验证定位、约束工具分支 | 可拒绝无原文支撑的升级。仍会遗漏候选，校验规则也需测试 | 后续正式分析 |

这里比较的是预期能力和风险，未运行模型对比。Pi 的 [getLatestVersion](../../../../packages/coding-agent/src/utils/tools-manager.ts#L99) 通过重定向取最新标签，[parseChangelog](../../../../packages/coding-agent/src/utils/changelog.ts#L111) 按版本切分本地文件。我们需要分页读取正文、逐项核验，采用 Node 内置 fetch 和小型英文规则。复用 [pi-schema](../../../../packages/schema/src/index.ts) 的编译校验与静态类型推导，沿用阶段 1.1 的 node:test 和[冻结夹具](../../../../packages/schema/test/fixtures/meta-schemas/README.md)做法。这里不需要运行 [Pi Evals](../../../../packages/evals/README.md) 的模型对照。

## 离线数据流与断点

```powershell
node --conditions=source --inspect-brk apps/personal-agent/scripts/report-releases.ts
```

1. 在 [readSnapshot](../../src/releases.ts) 的 `snapshot.validate` 检查仓库、截止时间和五条记录。网络输入和磁盘 JSON 分别校验。`rawBody` 是不可信文本，代码不执行其中的指令、不打开链接。
2. 在 [extractChanges](../../src/extraction.ts) 调用 `classify` 前停下，观察 `origin`。建议条件为 `origin.releaseId === 416260671 && origin.sourceLocation.line === 5`。核对列 3、标题行 1 和原文片段。行列从 1 开始，列按 JavaScript UTF-16 代码单元计。跳过围栏和缩进代码，按行及部分句界拆分，不解析完整 Markdown。
3. 在 `classify` 检查动词、导出名和同一句的显式路径。命名移除、弃用、重命名和明确 breaking 句式可进入命名分支。路径必须明确出现并与给定包名或其子路径一致。包名只用于排除不匹配项。缺路径则 `symbol_only`，范围歧义或检测到同名否定陈述时降为 `insufficient`。单独 PR、Breaking 标题也不构成路径证明。解析器只支持有限的英文语法，可能漏掉合法包名、跨句否定、条件和别名。
4. 本批开发文本启发了一个通用候选规则。`Behavior changes` 下带 `now` 或 `no longer` 的列表项可进入 `other`。该规则不提升证据等级。上述断点处的 `maxBuffer` 是选项，导出不明，因此判为 `insufficient`。用[合成测试](../../test/extraction.test.ts)观察另两条分支和 Schema 拒绝的字段组合。
5. 在 [replay](../../scripts/report-releases.ts) 中观察 `changes` 和 `summarize` 的分母。[快照测试](../../test/releases.test.ts)反向定位每一项，校验类型、候选行和生成物。采集测试只使用内存中的模拟响应。

后续 Harness 应让模型提出候选，让宿主核验原文位置和版本区间并限制工具调用。即使原文足以确认路径，也仍需核对项目对同一路径和导出名的实际使用。`symbol_only` 只允许查候选位置，`insufficient` 结束查询，两者都维持 `uncertain`。本实验未实现这些下游步骤。
