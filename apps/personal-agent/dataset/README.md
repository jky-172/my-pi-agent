# 依赖升级开发集 0.1.0 · 阶段 1.3

先用固定文件复现误报和必须保留的提醒，再写策略。这样可以检查改动是否解决了原问题，避免按模型输出倒推正确答案。当前只有开发数据和数据质量校验。未运行 V1、V2，未生成策略分数。

## 离线运行

在仓库根目录使用 Windows PowerShell，依赖准备见[应用说明](../README.md)。夹具仅供读取，禁止在夹具目录执行安装。合成锁文件没有真实下载地址，`example-sdk` 未安装。

```powershell
npm run check:dataset --workspace apps/personal-agent
npm run test:dataset --workspace apps/personal-agent
npm run check --workspace apps/personal-agent
npm run check
```

[校验脚本](../scripts/check-dataset.ts)输出 `structure`（格式或断言冲突）、`missing`（缺文件）、`leakage`（跨集或混入留出标签），出现问题时退出非零。`pending` 只提示待确认。清单结构和身份错误会阻止整批读取，单例缺文件保留计划分母并排除该例。退出成功只表示数据校验通过。

## 当前统计

来自 2026-12-13 的 `check:dataset`，由[离线测试](../test/dataset.test.ts)固定。开发集尚未冻结。

| 指标 | 实际数量 |
| --- | ---: |
| 计划开发样例 | 10 |
| 已准备开发样例（输入及预期可核对） | 10 |
| 真实 / 合成 | 1 / 9 |
| 校验就绪（ready，含 specified 和 confirmed） | 10 |
| 任务已明确预期（specified） | 2 |
| 所有者已复核（confirmed） | 8 |
| 待确认标记（pending） | 0 |
| 缺文件待补齐 | 0 |
| 已冻结样例 | 0 |
| 规划留出变体 / 已载入 | 4 / 0 |

| 预期证据等级 | 含该等级的样例数（10 例） | 变更引用数（11 项） |
| --- | ---: | ---: |
| path_verified | 7 | 7 |
| symbol_only | 1 | 1 |
| insufficient | 2 | 3 |

每例每种等级只计一次，跨样例共享同一条原文时按各自引用计。D09 有两项。D06 的 1 条区间外引用列入证据统计，实际应排除。扣除它，区间内共 10 条引用。此处统计预期标注，不代表提取率或独立上游变更数量。

## A/B 对照

[项目 A](../fixtures/projects/project-a/src/index.ts) 与 [项目 B](../fixtures/projects/project-b/src/index.ts) 都从 1.0.0 升到 2.0.0。两者在 L1 导入、L3 调用。[同一份发布说明](../fixtures/releases/legacy-2.json)只移除 `example-sdk/legacy` 的 `parse`。首版规则 `high-breaking-removal-v1` 对已确认的高影响 breaking 或 removal 发送提醒。

| 项目 | 业务预期（Ground Truth） | V1 假设 | V2 假设 |
| --- | --- | --- | --- |
| A 主入口 `parse` | 已扫描的静态命名导入中未发现影响，不提醒 | 误报 | 正确排除 |
| B 子路径 `parse as parseLegacy` | 受影响，high，提醒 | 正确提醒 | 保留提醒 |

A 检查误报，B 防止“全部静默”也被判为成功。`parseLegacy` 是本地名，上游名仍为 `parse`。依照 [D-002、D-007](../../../docs/DECISION_LOG.md)，后续两版共享版本区间、规则、提取结果、导入索引、别名归一和评分程序，只改变包名与完整路径的匹配粒度。业务预期独立于策略，表中两列假设不写入实际结果。

## 样例及复核入口

[清单](manifest.json)记录具体证据、行列、项目位置、判断依据与状态。除 D09 外均为 `synthetic`。每例使用自己列出的发布快照，合成场景是独立输入，不要把夹具目录拼成一个连续的版本历史。位置从 1 开始，正文保留空行。下列合成证据均位于 `src/index.ts` L1 和对应 Release 正文 L1。`review` 只进入待核实列表。

| ID | 项目 / 发布引用 | 判断依据与预期 | 出错时重点检查 |
| --- | --- | --- | --- |
| D01 | project-a / legacy-2 | 不同入口，未发现影响 | 是否丢失子路径 |
| D02 | project-b / legacy-2 | 别名命中原导出，high 发送 | 是否把本地名当导出名 |
| D03 | direct / legacy-2 | 无别名直接命中，high 发送 | 基本命名导入及默认规则 |
| D04 | direct / symbol | 只知 `parse`，缺路径，review | 是否用下游入口补齐上游 |
| D05 | project-a / pr | 只有 PR，缺变更描述，review | 是否把链接当作 API 证据 |
| D06 | direct / docs、legacy-2 | 目标 1.5.0 只改文档，排除 2.0.0 移除 | 区间 `(installed, target]` |
| D07 | other / legacy-2 | 同路径仅使用 `stringify`，未发现影响 | 是否漏比导出名 |
| D08 | barrel / legacy-2 | 转导出超出扫描能力，review | 是否把扫描不全当无影响 |
| D09 | pi / yaml-291 | 上游 L1、L2 均无导出名，review | 是否从下游或描述反推符号 |
| D10 | direct / legacy-2 | 与 D03 仅规则不同，high 但跳过提醒 | 是否将影响和订阅混作一个判断 |

### 2026-12-13 所有者复核记录

D03–D10 全部通过。保留原始输入与 `expectedOutcome`，补充三处判断依据。

- D05 与 D09 的 `expectedOutcome.location` 只标明输入快照范围，不表示受影响位置。D05 的 PR 链接不足以触发项目用法查询。
- D08 的转导出（re-export）超出当前静态命名导入扫描范围，故为 `uncertain / incomplete_scan`。若扫描器将来支持转导出，应重新核对路径和导出名后再判断影响。
- D10 的 `impactLevel=high` 描述移除对项目的影响。订阅仅接受 `changeType=breaking`，因此 `removal` 被过滤，`notification=skip`。

### D09 真实证据

- 上游 [eemeli/yaml](https://github.com/eemeli/yaml) 的 [v2.9.1](https://github.com/eemeli/yaml/releases/tag/v2.9.1)，Release ID 387316667。[本地原文](../fixtures/releases/yaml-291.json)分别描述递归合并别名限制和带引号字符串的折行处理。两者均没有指明顶层导出或完整入口。
- 下游 [earendil-works/pi 固定提交](https://github.com/earendil-works/pi/commit/867444aa64f64a5dd69efe74a620530fa5fd37ea) 的 [package-lock.json L6349](https://github.com/earendil-works/pi/blob/867444aa64f64a5dd69efe74a620530fa5fd37ea/package-lock.json#L6349) 锁定 `yaml@2.9.0`。[frontmatter.ts L1](https://github.com/earendil-works/pi/blob/867444aa64f64a5dd69efe74a620530fa5fd37ea/packages/coding-agent/src/utils/frontmatter.ts#L1) 从 `yaml` 命名导入 `parse`。设定升级区间为 `(2.9.0, 2.9.1]`，不声称该项目已经升级。
- 采集登记时间 2026-12-13 07:08:09 UTC。[来源元数据](../fixtures/projects/pi/snapshot.json)记录完整 SHA 和原始文件的 Git blob ID。[锁文件节选](../fixtures/projects/pi/package-lock.json)保留顶层标识和对应包条目，[源码节选](../fixtures/projects/pi/packages/coding-agent/src/utils/frontmatter.ts)仅保留首行。不能据此判断全项目无影响。阶段 1.2 的 Execa 缺配套下游证据，继续只作开发侧文本实验。

## 文件边界与留出隔离

1. [fixtures](../fixtures) 是固定的原始测试输入。项目目录含来源、锁文件和 TS 文件，发布文件外层标明来源与包名，内层沿用阶段 1.2 的 Release 字段。
2. 宿主按 [Schema](../src/dataset.ts) 读取清单，仅传 `loadInput` 的白名单结果。未来解析器从原始文件产生独立导入索引和结构化变更，核验后供两个策略共享。不得从 `expectedOutcome` 构造解析产物。
3. 清单中的场景、预期、标注理由和状态只给宿主与复核者。未来运行结果使用独立目录，以数据集版本、caseId 和策略版本关联，运行结束后再对照。不要向模型挂载仓库、清单、评测报告或测试文件。当前的字段筛选无法代替进程权限隔离。
4. 留出集（Holdout Set）在策略固定前封存。计划从未用于调试的公开 npm 上游中选两个不同包的同名不同路径变体、一个独立真实子路径隔离变体，另独立设计一个 scoped 包和别名的必须提醒正例。不得改名复用 A/B。尚未选择具体仓库或保存留出答案。
5. 按上游仓库分组，同一 Release 和派生项不得跨集。排除 `synthetic/example-sdk`、`eemeli/yaml`、`sindresorhus/execa` 及所有已调试来源。由独立保管者在开发进程无权访问的位置保存留出输入和标签，核对分组与派生关系。校验器只能发现已登记的交叉引用，不能识别所有改写或证明人员未看过答案。看过结果再调参的样例转作回归集，另补留出。

## 新增和修订

先保存最小原始证据，再在清单中登记唯一 ID、来源、规则及逐项引用，参照 D02。新标签设 `pending`，由所有者依据[标注规范](../../../docs/annotation-spec.md)逐项核对，记录理由后改为 `confirmed`。D01 和 D02 的 `specified` 表示任务已明确业务预期，仍需冻结前复核。缺失的快照保留引用，补齐前不计为准备完成。

重新跑校验和测试，核对计数再更新本表及测试断言。冻结后证据或标签改变需新建版本并保留旧版。当前校验只支持所用的 npm v3 锁文件节选、单行命名导入或转导出、明确移除句式及本批不确定证据。它检查行列和字段是否一致，不能验证第三方来源真伪、原文语义或扫描是否完整。第 3 周接入实际解析工具时再核对真实区间和扫描覆盖，独立保存解析结果。
