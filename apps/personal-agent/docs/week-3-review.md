# 第 3 周验收评审

**有条件通过。** 三项工具、真实模型调用和任务预算已跑通。可以开始第 4 周的本地调度和去重开发。建议先修复旧任务权限扩大问题，再接入无人值守执行。真实文本提取尚不能支撑自动提醒，现阶段应保留待核实结果。

2026-12-14，Windows，Node.js 24.23.0。评审对象是第二周提交 `4f481ce` 加当前工作区，包括未跟踪文件。依据为 [MVP 第 3 周目标](../../../personal-dependency-agent-mvp.md#L188)、[工具与预算要求](../../../personal-dependency-agent-mvp.md#L81)、[首周复跑要求](../../../personal-dependency-agent-mvp.md#L111)及 [D-012 至 D-018](../../../docs/DECISION_LOG.md#L102)。以下优先级是本次评审建议。原计划没有设模型准确率阈值。

## 主要发现

### 1. 高优先级 · 无模型任务重启后能使用入队时未获准的工具

[D-016](../../../docs/DECISION_LOG.md#L130) 和[治理说明](governance.md#L91)要求旧任务只能使用创建时与当前均获准的工具。本次用公开项目 B 和临时 SQLite 库复现了两条路径的差异。

1. 通过 `withAgent` 和 `freezeInput` 入队两个请求，使用不同请求 ID。一个走确定性规则，一个配置 `settings("faux", "prepared", {})`。只允许读取依赖和发布区间。调度前关闭服务。
2. 重开同一库，允许全部三项工具。让模拟模型请求查询 `example-sdk/legacy` 的 `parse`，恢复调度。
3. Agent 拒绝查询，返回 `scope_denied`，保存 0 次查询。无模型任务执行 1 次查询并生成 `affected` 报告。两者均应保持 0 次查询。

[请求入口](../src/analysis/requests.ts#L68)仅在提供 `input.agent` 时保存执行配置。[权限检查](../src/analysis/execution.ts#L40)在没有配置时跳过创建时上限，[确定性查询阶段](../src/analysis/task.ts#L189)因此可使用新授权。这是旧任务范围扩大。本次没有观察到跨用户读取。

**修复与复验**　沿用 [Agent 的授权快照](../src/analysis/execution.ts#L60)，让两条路径都持久化创建时允许的工具集，模型预算仍只用于 Agent。补一组相同输入的重启对照，验证新增授权只对新任务有效，撤权立即生效。旧任务两条路径都不能执行新获准的查询。

### 2. 高优先级 · 首周文本已复跑，报告漏用了已有人工复核结果

[第三周报告](../experiments/agent/report.md#L69)称无法统计漏提和误提。[首周复核](../experiments/releases/review.md#L8)已有 10 项人工纳入的上游变更，另有 1 项待定。可以按这 10 项评价提取效果。判断下游项目是否受影响还需要独立的项目证据。

本次重新计算[首周快照](../experiments/releases/snapshot.json)的 SHA-256，与[两次对照](../experiments/agent/comparison.json)均一致。5 个发布 ID、逐条摘要及重跑的规则输出均一致。用当前校验器重放第二次响应，重现了原始条目和问题列表。

| 同一批 5 条发布 | 输出项 | 命中人工条目 | 漏提 | 误提 | 命中但错级 | 误升为路径已验证 | 零候选发布 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 人工复核 | 10 | 10/10 | — | — | — | — | 3 |
| rules-1 | 10 | 9/10 | 1 | 1 | 1 | 0 | 3 |
| execa-2 模型原始输出 | 0 | 0/10 | 10 | 0 | 0 | 0 | 5 |
| execa-2 同一响应经校验 | 0 | 0/10 | 10 | 0 | 0 | 0 | 5 |

- 按发布 ID 和原文位置匹配，错级单列。规则漏掉 v10.2.0 第 16 行的 `execaNode`，多算 v10.1.0 第 6 行的平台修复，把 v10.2.0 第 7 行的 `$` 降为证据不足。人工等级分布为 0 项路径已验证、2 项仅符号、8 项证据不足。v10.1.1 第 8 行仍待定。
- [execa-1](../experiments/agent/comparison.json#L187) 在 2048 个输出 Token 处截断，无法计分。[execa-2](../experiments/agent/comparison.json#L372) 仅声明读过 r1，其余 4 条未确认。5 条都没有输出候选，这不表示读完了全部发布。程序报告的两次 `omitted_change` [按发布计数](../src/agent/verification.ts#L149)，对应两条含漏项的发布。
- 两次实验使用不同提示方式。上表只说明这批公开文本的结果。没有真实路径正例，无法估计识别完整路径的能力。

**修复与复验**　保留历史响应，在[对照脚本](../scripts/compare-extraction.ts#L128)输出后单独关联人工清单。将执行状态、已读覆盖和逐项得分分别展示。用现有两份响应离线复算应能得到上表，并保留截断记录。

### 3. 中优先级 · 即使模型准确提交两项弱证据，校验器也会拒绝

为隔离校验器影响，本次把人工纳入的 10 句原文构造成一份**模拟候选**，标记 5 条均已读，变更类型为 `behavior`，路径全部为 `null`。只有 [第 7、16 行](../experiments/releases/review.md#L27)填写人工确认的导出名。结构校验通过，程序仅接受 8 项，全部为 `insufficient`。

| 原文 | 人工判断 | 当前结果 |
| --- | --- | --- |
| v10.2.0 L7 的 `$` 默认选项变化 | `symbol_only` | [字段核验](../src/agent/verification.ts#L238)返回 `unverified_symbol` |
| v10.2.0 L16 的 `execaNode()` 行为修复 | `symbol_only` | [原句匹配](../src/agent/verification.ts#L127)返回 `unverified_change` |

两项在原始模型响应中就已缺失。上述实验独立说明，仅改善模型输出仍会丢掉候选。建议沿用已有弱证据校验方式，补充可从原句验证的行为变更，保留选项名、文档链接和不明确描述的反例。复验时两项应仅支持候选查询，缺路径仍为 `uncertain`，不能升级为确认影响。

## 逐项目标

| 第 3 周目标 | 判断 | 可核对的证据 |
| --- | --- | --- |
| 三项只读工具 | 已验证 | [工具实验](../experiments/tools/report.md)及定向测试覆盖锁版本、升级区间、完整入口和别名。合成 A 未命中，B 命中 `parseLegacy`，缺路径维持待核实。 |
| 模型接入 | 已验证 | [历史真实请求](../experiments/agent/live.json)中，新凭据批次 9 个任务、22 次请求、34,581 Token。产出 5 份报告，其中 2 份明确结论均为合成项目，3 份待核实。另 4 次分别因截断、结构错误、JSON 错误和预算耗尽失败。包含重跑。 |
| 复跑首周文本 | 部分完成 | 原快照已复跑，本次补算上游提取对照。两次模型实验均未产生可用的变更项，原报告缺少逐项比较。 |
| 完成一次真实分析 | 有限范围已验证 | [cold-yaml](../experiments/agent/live.json#L1930) 使用真实模型、公开发布快照和 Pi 源码节选，2.9.0 → 2.9.1，得到 `uncertain / unverified_change`。在线采集在 [3.1](../experiments/tools/report.md) 单独执行。不能推断整个项目安全。 |
| 权限校验 | 部分完成 | [撤权恢复](../test/governance-recovery.test.ts)通过，恢复后未读取快照或请求模型。无模型任务扩大权限的反例见发现 1。 |
| 预算检查 | 已验证 | [发送前预留](../src/agent/analysis-agent.ts#L219)、[事务校验](../src/agent/budget.ts#L84)与[并发测试](../test/governance-budget.test.ts)。连续四次中断后剩余额度为 0，第五个进程实收请求为 0。仅验证本地计数和模拟接收。 |

## 本次复验范围

从仓库根目录执行以下命令。应用静态检查、类型检查和 Durable 基线检查均通过。

```powershell
npm run check --workspace apps/personal-agent
npm run test:tools --workspace apps/personal-agent
npm run test:agent --workspace apps/personal-agent
npm run test:governance --workspace apps/personal-agent
npm run test:analysis --workspace apps/personal-agent
```

工具首次 92/94，两项在创建 NTFS 链接时遇到沙箱 `EPERM`。在允许链接的环境中，从应用目录运行 `node --conditions=source --test test/project.test.ts`，7/7 通过。去掉重复项后，工具 94、模型 85、治理 42、分析 28，共 249 项通过。额外离线复现实验未计入该总数。

本次没有新增付费请求、拉取线上发布或读取留出集。真实模型结果来自阶段 3.2 的历史记录，尚未验证 3.3 最终代码与真实供应商联跑的效果。未修改实现、原始报告或人工结论。

## 建议的处理顺序

1. 先为两类任务补上授权变化的重启测试，修复无模型任务的权限上限。
2. 用已有响应完成首周清单的离线计分，让后续每次修改都能比较同一批变更。
3. 用两条误拒原文验证校验器，再处理模型未读完发布的问题。分别记录模型提交了多少、程序接受了多少、仍有多少待核实。
