# 3.4 质量修复与独立验收

2026-12-14，Windows，Node.js 24.23.0。基于 `4f481ce943d56ebe7c68eafe81f5358cd768e5ff` 加未提交的第三周工作区。Pi Durable 1.8.0，入口 `packages/durable/src/index.ts`，源码树 `b20f3f2b9571f2aeadb931a5757940ab31f26b45`。输入为[首周快照](../releases/snapshot.json)，按采集器的 LF JSON 计算 SHA-256 为 `6fcb4a66bc29b5ec3ce2998b09de975f7d39bca94f7865288a45ec82b0e03ac2`。[历史响应](../agent/comparison.json)与首周记录保持原样。未读取留出集，未访问真实供应商。

## 3.4.1 同库重启与授权

[扩权与缺失快照](../../test/quality-permissions.test.ts)使用项目 B、临时 SQLite 和真实 Durable 调度。初次仅 Agent 两例通过，规则路径失败两例。旧规则任务实际执行 1 次查询并返回确定结论，丢失权限配置的规则任务也完成。修复后四例均通过。

| 同库重开并扩权 | 旧请求实际查询 | 新请求实际查询 | 结论 |
|---|---:|---:|---|
| 规则 | 0 | 1 | 旧任务在查询前以 `scope_denied` 停止 |
| Agent + Faux | 0 | 1 | 旧查询被拒，未得到确定结论，已占用 2 次模型尝试 |

新请求均确认 `affected` 并定位 `parseLegacy`。重交旧 ID 不更新授权、预算或结果。规则路径按实际工具调用事件计数，Agent 按已执行调用与持久化查询交叉检查。[事务测试](../../test/analysis.test.ts)核对创建、请求映射和授权上限同次出现。

[撤权探针](../../test/quality-revocation.test.ts)还复现了报告计算完毕时撤查询权仍然成功提交的窗口。现已在计算后复核，连同刚查完用法的窗口都禁止提交。撤项目权后，规则和 [Agent 场景 D](../../test/governance-recovery.test.ts) 均在已取证后强杀、重开，得到 `scope_denied`，恢复新增快照读取、HTTP、Faux 请求均为 0。网络使用替身，模型没有再次收到证据。

独立验收发现另一处窗口。在 `authorized` 回调中撤销项目权限，事后拦住报告仍来不及阻止文件读取。新增三例修前全部失败，规则提取、Agent 入口、报告生成分别多读 1、2、2 次快照。[阶段执行器](../../src/analysis/task.ts)现将准备阶段已有的复核移到所有阶段实际计算前。复测三处新增读取均为 0，均以 `scope_denied` 停止，无模型请求、无报告。

## 3.4.2 历史记录与当前重放

[历史报告](../agent/report.md)称标签不足。[首周人工意见](../releases/review.md)已足以判断上游提取，未标注下游影响。原先两条记录均标 `pending`，离线计分入口缺失。新增[清单](review-v1.json)逐项关联复核行号。共 10 项纳入、28 项明确排除（含复核补注一项）、1 项待定。另 7 行未获逐项结论。待定的 v10.1.1 L8 不进分母。

| 结果 | 发布覆盖 | 输出 | 位置命中 | 漏提 | 误提 | 错级 | 错升路径 | 零候选发布 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 人工纳入 | 5/5 | 10 | 10 | — | — | — | — | 3 |
| 历史 rules-1 | 5/5 | 10 | 9 | 1 | 1 | 1 | 0 | 3 |
| 当前 rules-2 重放 | 5/5 | 11 | 10 | 0 | 1 | 0 | 0 | 3 |
| execa-1 原始、校验 | 未知 | 截断 | — | — | — | — | — | — |
| execa-2 原始 | 声明 1/5 | 0 | 0 | 10 | 0 | 0 | 0 | 5 |
| execa-2 历史校验 | 同上 | 0 | 0 | 10 | 0 | 0 | 0 | 5 |
| execa-2 当前校验重放 | 同上 | 0 | 0 | 10 | 0 | 0 | 0 | 5 |

两次 HTTP 均为 200。第一次生成到 2048 Token 截断，无完整候选。第二次 JSON 结构合法，只声明 r1。r2 与 r4 各产生一次 `omitted_change`，它统计有遗漏的发布，人工清单统计漏掉的变更。规则错级在 r2 L7，漏项在 r2 L16，额外算入了 r4 L6 的平台修复。10 项里只有 2 项仅符号，另外 8 项证据不足。没有完整路径正例。

[评分脚本](../../scripts/score-extraction.ts)先检查固定快照摘要、版本区间和按序的五组发布 ID、引用、版本、单条摘要。在对应正文内定位完整引文，以发布 ID、行、列配对。首项占用该位置，重复、歧义、无法定位、待定、未标注项进入 `exceptions`。错级仍计入位置命中。原始候选的等级按其声称的字段推算，填入口表示声称路径已确认。宿主采信等级另算。零候选按该发布 ID 收到的输出数计算，和已读声明分开。

[逐项结果](results.json)的 `history` 用归档 A、B、C，`replay` 重新执行规则和校验器，始终使用同一条 B。没有模型输出时保留 null。仅评分脚本读取清单，提取器只拿原文。详见[漂移与重复计分测试](../../test/quality-score.test.ts)。

## 3.4.3 固定候选，单测校验器

[模拟响应](../../scripts/quality-candidate.ts)固定五条已读、十条完整原句、行为变化和空路径。只有 v10.2.0 第 7 行的 `$` 和第 16 行的 `execaNode` 提议了符号。没有模型请求。离线命令的 `simulation` 分支可复跑两版。

| 规则 | 采信 | 仅符号 | 证据不足 | 校验问题 | 最终影响 |
|---|---:|---:|---:|---|---|
| rules-1 | 8/10 | 0 | 8 | unverified_symbol、unverified_change、omitted_change × 2 | uncertain |
| rules-2 | 10/10 | 2 | 8 | omitted_change × 1、missing_usage_query × 2 | uncertain |

旧版只按行为小节将第 7 行标成缺导出名，第 16 行在 Fixes 下没有对应的子句。新版[分类器](../../src/extraction.ts)核对默认值的归属，或核对独立调用表达式与具体行为的关系。两项都只支持 `symbol_only / missing_import_path`。仍有一次遗漏诊断来自 r4 的平台修复。规则把它纳入，人工明确排除。另两次警告表示没有下游查询。不能把采信十句写成校验零问题。

[边界测试](../../test/quality-verification.test.ts)更换名称和句式，并使用项目 B 的真实静态导入。命中别名也只展示候选位置。伪造路径会触发 `unsupported_import_path`。选项、实例方法、文档、否定、模糊修复、截短引文未建立符号证据。两版规则仅适用于支持的英文句式。历史模型没有提交这十句，模型召回没有因此提高。

## 3.4.4 逐条覆盖和空结果

[对照入口](../../scripts/compare-extraction.ts)始终完整发送五条公开原文。历史 `execa-2` 返回值和当时“仅 r1 已读、空候选”的格式示例相同。可能受示例引导，现有数据无法确定因果。`execa-3` 去掉该示例，明确列出本次五个短引用，要求逐条读完并逐项引用。没有补写响应。执行上限为一次，不带工具。

[正式分析](../../src/agent/context.ts)通过 Agent Core 的 `transformContext` 注入已获授权的原文。先前每条最多 1638 个 UTF-16 码元，实际五条长度为 149、2209、789、1764、143。修前测试观测到 r2、r4 各被截成 1638，总共只送入 4357。`upgrade-4` 在总长未超过 8192 时保留全部 5054 个码元。超过时仍会截断，最多八条。对照按采样顺序，正式分析按版本升序，例子中的 v10.2.0 分别为 r2 与 r4。跨任务按 ID 核对。

两条路径共用[候选格式、覆盖与来源校验](../../src/agent/verification.ts)。`complete` 只指已读引用齐备且无重复、未知。`omitted` 记录有规则子句未采信的发布。`outcome` 还会区分下列情况。采集完整性、项目扫描和最终影响单独核对。

| Faux 返回或上下文 | 观测 |
|---|---|
| 只写 r1、重复、未知引用 | `uncovered`，分别保留缺失、重复、未知列表，不能推断项目安全 |
| 全部已读但五条都没候选 | `omitted`，r2 和 r4 有规则可识别的变更，独立符号不计入模型命中 |
| 整条引文有效，但漏掉同一发布的其他变更 | 保留合格候选，仍标 `omitted` |
| 脚本化完整候选 | 对照中 11 项被采信，含人工排除的平台修复，仍有两项缺项目查询。只验证协议 |
| 只有目标发布的节选、已读、无可识别变更 | `empty`，正式分析仍为 `uncertain`，发布采集覆盖不足 |
| 输出被截断 | `failed / output_truncated`，即使片段碰巧能解析，也不生成校验结果或报告 |

修前[对照测试](../../test/quality-coverage.test.ts)复现了单条示例、无谓截断和缺少覆盖字段，截断停止机制原已生效。[正式任务测试](../../test/quality-formal.test.ts)首轮 6/7，只有完整原文检查失败，补测旧版本和有效空结果后 9/9。每个正式任务实际消耗 1 次 Faux 请求，任务上限仍为 4 次，输出上限仍为 2048 Token。Faux 可以按脚本直接返回长文本，无法证明真实输出能在 Token 限额内完成。

### 可选真实复测，未执行

必须先单独确认本批预算。仅使用上述五条原文、Execa 10.0.0 → 10.2.1、硅基流动国内站 `Qwen/Qwen3-8B`、`execa-3` 和 `rules-2`。在已安全配置凭据的隔离 PowerShell 中，从仓库根目录运行一次。对照最多 1 次请求，最多 2048 输出 Token，超时 120 秒。成功、漏读、无候选、截断、格式错误、中断或超时均停止，保留该目录，不自动重试。不要复用 3.2 已耗尽的额度。

```powershell
$dir = Join-Path $env:TEMP ("pa-execa-3-" + [guid]::NewGuid())
$env:PA_MODEL_ID = 'Qwen/Qwen3-8B'
$env:PA_MAX_ATTEMPTS = '1'
$env:PA_MAX_OUTPUT = '2048'
$env:PA_TIMEOUT_MS = '120000'
npm run --silent agent:compare --workspace apps/personal-agent -- $dir siliconflow
```

新记录应单独保存，供后续离线计分。真实模型读完率、漏提、输出截断和新版正式调用的效果均未验证。

## 离线复现与验收

从仓库根目录运行。环境准备见 [README](../../README.md)。计分只生成本目录的 `results.json`。无需启动服务或配置密钥。

```powershell
npm run check
npm run check --workspace apps/personal-agent
npm run test:tools --workspace apps/personal-agent
npm run test:agent --workspace apps/personal-agent
npm run test:governance --workspace apps/personal-agent
npm run test:analysis --workspace apps/personal-agent
npm run test:releases --workspace apps/personal-agent
npm run test:quality --workspace apps/personal-agent
npm run quality:score --workspace apps/personal-agent
git diff --check
```

| 检查 | 实测 |
|---|---|
| 根目录与应用检查、Durable 基线、Git 空白检查 | 通过 |
| 工具 | 94/94。沙箱内首次 92/94，NTFS 硬链接和目录联接创建被拒，允许创建链接后原命令通过 |
| Agent / 治理 | 85/85、42/42 |
| 分析 / 发布 | 28/28、22/22 |
| 新增质量回归 | 37/37，含权限 11、计分 3、行为证据 4、对照及覆盖 10、正式任务 9 |
| 合计 | 308 项通过，无跳过。重复运行不重复计数 |

独立复算直接读取首周快照和清单，逐行核对结果文件里 114 条比较记录的原文及位置，重算命中、漏提、误提和错级，均一致。这些记录包含历史、重放和模拟对同一原句的重复比较。独立样本仍只有 5 条发布、10 项已纳入的上游变更。连续两次生成的 JSON 文件 SHA-256 均为 `d8ed787b39936985c2d946ebb6825b827094405c7e6df9896810ea2cd7fa0dcb`。

### 第四周准入

1. **旧任务扩权问题已在验证范围内消除。** 两种调度路径都保留入队上限，重开后扩大授权只对新任务生效。无上限的旧记录停止，不能自动恢复。已发出的外部请求无法撤回。见[授权说明](../../docs/governance.md)。
2. **能分别测量漏提与误拒。** [原始响应](../agent/comparison.json)第二次漏掉十项。固定十项合格输入后，校验器拒绝数从 2 降到 0。结果只支持这批原句，真实模型改进仍待验证。
3. **有条件进入第四周本地开发。** 可开发定时检查、用户确认偏好、按事件去重和站内收件箱，用固定已核验证据演练提交与恢复。真实发布驱动的无人值守确认提醒继续暂停。漏读、输出失败、未核实路径、采集或扫描不完整时不自动确认影响或宣告安全。还要独立验证真实路径正例、真实模型覆盖、撤权和提醒提交前后中断。未实现这些第四周功能，也未作正式策略切换。
