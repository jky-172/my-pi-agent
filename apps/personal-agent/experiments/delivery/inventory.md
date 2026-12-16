# 第 8 周 · MVP 功能验收清单

**交付范围是单机、只读的 npm 依赖升级分析与订阅。** 用户可以立即查一次影响，也可以确认一条长期委托。服务在浏览器退出后仍能处理订阅，将结果写入本地收件箱。代码、测试和历史实测分别列出，便于从具体行为查回依据。

[需求与验收条件](../../../../personal-dependency-agent-mvp.md) · [技术决策](../../../../docs/DECISION_LOG.md) · [本地运行](../../README.md) · [逐批核对](#历史实验逐批核对)

## 交付边界与范围冻结

- **本地运行。** 每个数据目录只允许一个服务写入。Pi Durable 1.8.0 通过 SQLite 持久化任务与业务记录，应用另存项目、发布快照文件。受信宿主提供身份和授权。仅适用于本机，不提供跨主机调度或公网多租户部署保证。
- **工作台演示。** [离线宿主](../../src/web/offline.ts)注册项目 A、B 和转导出示例。即时任务通过 Pi Agent Core 调用 Faux（按脚本返回响应的本地模型替身），订阅走规则分析。三个目标版本各有独立的固定输入。演示不需模型密钥或在线 GitHub 请求。
- **真实来源。** [GitHub 连接器](../../src/connectors/github-releases.ts)可读取已登记公开仓库的 Release。真实文本可能缺少导出名或入口，静态命名导入也不能覆盖动态导入和复杂转导出。真实来源的无人值守确认提醒当前不支持。仅交付站内结果，不保证邮件、短信等外部投递，外部模型也可能重复计费。
- **本周冻结。** 工作限于修复已有流程、安装与演示、必要交互、交付测试和证据整理。明确延期的工作包括多 Agent 协作、通用个人记忆、向量数据库、外部通知、分布式部署、自动学习或改写策略、正式 V1/V2 对照和大规模模型准确率评测。

**40 项清单中，33 项在限定范围内已验证，6 项验证有限，1 项明确延期。** 验证有限的项目仍缺真实来源、语义覆盖或足量样本。实验编号 A、B 等以各自链接的报告为准，F01–F15 指第 7 周最终回归的故障类型。

## 即时分析

[同一条发布说明](../../fixtures/releases/legacy-2.json)只移除了 `example-sdk/legacy` 的 `parse`。[项目 A](../../fixtures/projects/project-a/src/index.ts)从根入口导入同名符号，[项目 B](../../fixtures/projects/project-b/src/index.ts)从被移除的入口导入并起名 `parseLegacy`。两者锁定版本都是 1.0.0，分析目标都是 2.0.0。核对报告时先看完整入口，再看上游导出名。

| 功能 | 状态 | 核心实现与测试 | 实测依据和限制 |
| --- | --- | --- | --- |
| 自然语言分析请求 | 已实现但验证有限 | [意图解析](../../src/agent/intent.ts) · [测试](../../test/intent.test.ts) | [工作台 A](../workbench/report.md)从中文请求创建任务。只解析单包只读请求，文字不能切换授权项目、批量升级或修改源码。 |
| 参数补充 | 已实现且已验证 | [对话处理](../../src/web/workbench.ts) · [测试](../../test/workbench.test.ts) | [工作台 B](../workbench/report.md)缺包名和版本时没有入队，补齐后新建一个任务。不能用“最新版”代替明确的目标稳定版。 |
| 读取锁定版本 | 已实现且已验证 | [read_dependency](../../src/tools/read-dependency.ts) · [测试](../../test/read-dependency.test.ts) | [工具实测](../tools/report.md)读取 A、B 的 1.0.0 和 Pi 节选的 yaml 2.9.0。支持 npm 锁文件 v2/v3 的根级直接依赖，节选单独标记，不探查安装目录。 |
| 获取升级区间 | 已实现但验证有限 | [fetch_release_range](../../src/tools/fetch-release-range.ts) · [测试](../../test/fetch-release-range.test.ts) | [在线采集](../tools/results.json)按 `(锁定版, 目标版]` 过滤稳定版，yaml 留下 2.9.1。仅一次历史在线观测，GitHub 分页完成不能证明 npm 发布史完整。 |
| Release 变更提取 | 已实现但验证有限 | [规则](../../src/extraction.ts) · [模型候选核验](../../src/agent/verification.ts) · [测试](../../test/quality-verification.test.ts) | [质量复核](../quality/report.md)验证有限英文句式。只有符号时可列候选，禁止用下游导入补齐上游路径。真实样本缺完整路径正例。 |
| TypeScript 静态导入分析 | 已实现且已验证 | [语法树索引](../../src/analysis/import-index.ts) · [测试](../../test/import-index.test.ts) | [工具 A/B](../tools/report.md)指定子路径分别命中 0、1 处。[主动执行 H](../proactive/report.md)转导出导致 `incomplete_scan`。范围限静态命名导入。 |
| 别名归一 | 已实现且已验证 | [索引](../../src/analysis/import-index.ts) · [find_symbol_usage](../../src/tools/find-symbol-usage.ts) · [测试](../../test/find-symbol-usage.test.ts) | [工具 B](../tools/results.json)按 `parse` 命中第 1 行第 10 列并保留本地名 `parseLegacy`。引用位置不能证明运行时执行过。 |
| 结构化影响报告 | 已实现且已验证 | [影响判断](../../src/analysis/impact.ts) · [测试](../../test/tool-analysis.test.ts) | [工作台 F](../workbench/report.md)区分 `affected`、`not_found` 和 `uncertain`。未发现只适用于扫描范围。执行失败无成功报告，提醒另行判断。 |
| 证据追溯 | 已实现且已验证 | [阶段证据](../../src/analysis/task.ts) · [详情](../../src/web/tasks.ts) · [测试](../../test/web-tasks.test.ts) | [工具 A/B](../tools/report.md)各有锁版本、发布区间、变更、导入和判定五项引用。[F13](../reliability/regression/cases.md)缺失或损坏快照时停止，不能拿新文件替代旧证据。 |

[模型循环](../../src/agent/analysis-agent.ts)和[模型接入](../../src/agent/model.ts)另有[循环测试](../../test/analysis-agent.test.ts)与[适配测试](../../test/agent-model.test.ts)。真实模型的历史请求使用旧提示词。当前离线演示可以验证工具调用、候选核验和执行流程，无法衡量真实模型的输出质量。

## Personal Agent 能力

| 功能 | 状态 | 核心实现与测试 | 实测依据和限制 |
| --- | --- | --- | --- |
| 长期委托 | 已实现且已验证 | [订阅记录](../../src/subscriptions/subscription.ts) · [测试](../../test/subscriptions.test.ts) | [主动执行 A](../proactive/report.md)重开后三份配置一致。按用户、项目和包隔离，同一组合仅保留一个未取消委托。 |
| 用户确认 | 已实现且已验证 | [意图](../../src/subscriptions/intent.ts) · [确认](../../src/subscriptions/subscription.ts) · [测试](../../test/subscriptions.test.ts) | [工作台 E、H](../workbench/report.md)重复确认复用结果，旧修订返回 409。预览时规则尚未生效，冲突后要重新核对。 |
| 结构化偏好 | 已实现且已验证 | [规则](../../src/subscriptions/subscription.ts) · [判定](../../src/inbox/decision.ts) · [测试](../../test/inbox.test.ts) | [工作台 F](../workbench/report.md)仅选移除时过滤其他破坏性变更。可设最低影响级别和类型，目前能确认的移除与破坏性变更均为高影响。 |
| 订阅生命周期 | 已实现且已验证 | [状态转换](../../src/subscriptions/subscription.ts) · [测试](../../test/proactive.test.ts) | [主动执行 F](../proactive/report.md)暂停期间无新增任务，恢复选择补查或跳过分别创建 1、0 个。暂停、取消不改已入队任务，撤权另行生效。 |
| 偏好版本冻结 | 已实现且已验证 | [入队输入](../../src/analysis/requests.ts) · [测试](../../test/proactive.test.ts) | [主动执行 E](../proactive/results.json)与 [F11](../reliability/regression/cases.md)各有两个任务，均按入队时的规则判定。偏好版本与导入匹配策略相互独立。 |
| 定时检查 | 已实现且已验证 | [调度器](../../src/scheduler/scheduler.ts) · [发布检查](../../src/scheduler/release-check.ts) · [测试](../../test/scheduler.test.ts) | [主动执行 B、J](../proactive/report.md)到期自动检查，重开补入 2 条。需服务运行且上游仍可读取。每轮最多 10 页，每目标最多 100 条发布引用。 |
| 主动执行 | 已实现且已验证 | [服务启动](../../src/runtime/startup.ts) · [测试](../../test/workbench.test.ts) | [工作台 D](../workbench/report.md)退出 Chrome 后新建并完成一个任务。演示发布源在内存中，尚未入库的注入内容可能随服务退出而丢失。 |
| 站内提醒 | 已实现且已验证 | [提醒决策](../../src/inbox/decision.ts) · [测试](../../test/inbox.test.ts) | [主动执行 G](../proactive/report.md)只提醒项目 B。需触发发布自身的变更命中导入与已确认规则，单凭区间内的历史命中不会发提醒。 |
| 待核实记录 | 已实现且已验证 | [决策](../../src/inbox/decision.ts) · [查询](../../src/inbox/notifications.ts) · [测试](../../test/inbox.test.ts) | [主动执行 H、J](../proactive/report.md)合计 5 项待核实，不计确认提醒未读数。截断、额度耗尽等执行失败单列。 |

## 可靠性

| 功能 | 状态 | 核心实现与测试 | 实测依据和限制 |
| --- | --- | --- | --- |
| 单实例互斥 | 已实现且已验证 | [目录守卫](../../src/runtime/instance-guard.ts) · [测试](../../test/instance-guard.test.ts) | [早期守卫](../guard/README.md)和 [F15](../reliability/regression/cases.md)验证同目录争用与接管。依据 `owner.sqlite` 写锁判断，不能通过删锁文件强占存活进程。 |
| 持久化任务 | 已实现且已验证 | [请求映射](../../src/analysis/requests.ts) · [测试](../../test/analysis.test.ts) | [分析 I](../analysis/README.md)并发提交八次得到同一任务。同一库、同一用户和请求 ID 下，相同输入复用任务，改动输入会冲突。 |
| 检查点恢复 | 已实现且已验证 | [阶段执行](../../src/analysis/task.ts) · [测试](../../test/analysis-recovery.test.ts) | [分析 C、D、J](../analysis/README.md)比较提交前后中断。证据随检查点一起保存，未提交阶段可重进。恢复须保留原库和快照。 |
| 事件去重 | 已实现且已验证 | [事件索引](../../src/scheduler/scheduler.ts) · [测试](../../test/scheduler.test.ts) | [主动执行 D](../proactive/results.json)同一订阅和 Release ID 扫描 10 次只产生一个任务。[F06](../reliability/regression/cases.md)覆盖重启。新订阅或新发布 ID 独立计数。 |
| 原子入队 | 已实现且已验证 | [调度事务](../../src/scheduler/scheduler.ts) · [测试](../../test/scheduler-admission.test.ts) | [F01、F02、F12](../reliability/regression/cases.md)核对事件映射、任务与扫描位置一并提交。事务前写入的快照文件可能没有引用，见 F13。 |
| 原子结算 | 已实现且已验证 | [终态提交](../../src/analysis/task.ts) · [测试](../../test/inbox.test.ts) | [F03–F05](../reliability/regression/cases.md)在报告草稿、收件箱草稿及提交后中断。成功订阅任务的报告、提醒或其他决策及终态同库生效，范围不含外部系统。 |
| 模型预算 | 已实现且已验证 | [预算账本](../../src/agent/budget.ts) · [测试](../../test/governance-budget.test.ts) | [F08、F09](../reliability/regression/measurements.md)请求前预留，重启不重置。结果未知仍占额度，F09 用完 4 次即停。预留数不能替代实际账单。 |
| 权限撤销 | 已实现且已验证 | [执行授权](../../src/analysis/execution.ts) · [测试](../../test/quality-revocation.test.ts) | [F10](../reliability/regression/measurements.md)八例撤权后新增受限读取、取页、模型收件和结果暴露均为零。入队授权是上限，当前权限可收紧，已发请求无法撤回。 |
| 服务强制终止恢复 | 已实现且已验证 | [服务接管](../../src/runtime/startup.ts) · [进程测试](../../scripts/reliability/process.ts) · [恢复测试](../../test/governance-recovery.test.ts) | [最终回归](../reliability/regression/measurements.md)自动恢复组 45/45 达到预期。由新进程重开原目录，未覆盖断电、磁盘故障或异机接管。 |

## Web 与用户反馈

| 功能 | 状态 | 核心实现与测试 | 实测依据和限制 |
| --- | --- | --- | --- |
| Web 对话 | 已实现且已验证 | [页面入口](../../web/src/app.ts) · [宿主](../../src/web/workbench.ts) · [测试](../../test/workbench.test.ts) | [工作台 A、B、J](../workbench/report.md)验证提交、追问和不可信文本展示。项目、模型和身份由本地宿主限定。 |
| 异步任务查询 | 已实现且已验证 | [接口](../../src/web/server.ts) · [详情](../../src/web/tasks.ts) · [测试](../../test/web-api.test.ts) | [工作台 A、F](../workbench/report.md)先拿任务 ID，再轮询至终态。终态可见时间只测了一个样本，无实时推送承诺。 |
| 页面刷新恢复 | 已实现且已验证 | [任务页面](../../web/src/tasks.ts) · [测试](../../test/workbench.test.ts) | [工作台 C 及丢回执补测](../workbench/report.md)刷新后仍查原任务。未拿到回执时可手动用原请求重试。[F14](../reliability/regression/cases.md)另测服务中断。 |
| 订阅管理 | 已实现且已验证 | [订阅页面](../../web/src/subscriptions.ts) · [测试](../../test/workbench.test.ts) | [工作台 D、E](../workbench/report.md)验证创建与双页修改冲突。旧预览不能覆盖新版，页面不管理宿主授权。 |
| 收件箱 | 已实现且已验证 | [查询及已读](../../src/inbox/notifications.ts) · [测试](../../test/web-isolation.test.ts) · [接口测试](../../test/web-api.test.ts) | [工作台 D、H、I](../workbench/report.md)重开可见未读，重复标记只改变同一条记录，跨用户查询遭拒。隔离验证采用本地测试宿主。 |
| 运行轨迹 | 已实现但验证有限 | [轨迹查询](../../src/analysis/trace.ts) · [测试](../../test/governance-trace.test.ts) | [工作台 A](../workbench/report.md)页面与接口阶段数一致。[治理实验](../governance/report.md)观察到遥测缺失，恢复和计费核对须回查持久化状态及供应商记录。 |
| 用户事实纠正 | 已实现且已验证 | [反馈表单](../../web/src/feedback.ts) · [持久化](../../src/feedback/feedback.ts) · [测试](../../test/feedback.test.ts) | [工作台 G、H](../workbench/report.md)纠正可重查，重发同一请求不会重复写。保存用户主张，原报告和偏好不变，不自动生成真值标签。 |
| 反馈证据关联 | 已实现且已验证 | [反馈查询](../../src/feedback/feedback.ts) · [测试](../../test/feedback.test.ts) | [工作台 G、K](../workbench/report.md)一条反馈可追溯原任务、报告、版本和冻结引用。[F14](../reliability/regression/cases.md)验证中断重试。快照缺失时标记 `replay_missing`。 |

## 评测能力

| 功能 | 状态 | 核心实现与测试 | 实测依据和限制 |
| --- | --- | --- | --- |
| 固定开发样例 | 已实现且已验证 | [数据校验](../../src/dataset.ts) · [测试](../../test/dataset.test.ts) | [开发集 0.1.0](../../dataset/README.md)准备 10 例，真实 1、合成 9，已冻结 0。固定输入可复查，校验通过不代表策略得分。 |
| 上游真实 Release 文本复核 | 已实现但验证有限 | [发布处理](../../src/releases.ts) · [测试](../../test/releases.test.ts) | [人工复核](../releases/review.md)与[逐项清单](../quality/review-v1.json)覆盖 Execa 五条发布，缺少配套下游项目和完整路径正例。 |
| 提取器离线评分 | 已实现但验证有限 | [评分脚本](../../scripts/score-extraction.ts) · [测试](../../test/quality-score.test.ts) | [质量结果](../quality/results.json)按发布 ID 和原文行列配对。位置命中、错级、漏提与误提分列，不能推出项目影响判定准确率。 |
| 检查点成本对照 | 已实现且已验证 | [F07 成对断言](../../scripts/reliability/checkpoint.ts) · [恢复测试](../../test/analysis-recovery.test.ts) | [六对观测](../reliability/regression/measurements.md)中副本重读与原库续跑业务结果相同，重复业务读取合计从 13 次降至 0 次。未证实提速或节省模型费用。 |
| 正式 V1/V2 路径策略评测 | 明确延期 | 现有[路径匹配](../../src/analysis/impact.ts)与[工具回归](../../test/tool-analysis.test.ts)仅覆盖开发场景 | [开发集计划](../../dataset/README.md)列出两版假设。尚无正式成对评测、对应验收测试或留出结果，第 9–10 周再开展。 |

区分三种比较。项目 A/B 改变下游导入，使用同一 `static-imports-2` 策略。订阅规则 V1、V2 改变用户愿意接收的变更类型。正式路径策略评测需要固定同一输入、提取结果、导入索引、别名归一和评分程序，仅改变匹配粒度。本次没有读取留出集。

## 历史实验逐批核对

以下为对归档原始记录的复核。第 2–5 周记录来自 2026 年 12 月 13–14 日的 Windows 本机，Node.js v24.23.0、Pi Durable 1.8.0。各阶段代码、数据目录、输入和注入点可能不同。任务编号只在各自会话内有效。这里不把重跑、分组测试或后续复核累计为新样本。

| 阶段与来源 | 从记录核对到的结果 | 统计范围 |
| --- | --- | --- |
| [2.1 守卫](../guard/README.md) · [首批](../guard/2026-12-13T08-50-24.432Z/results.json) · [追加](../guard/2026-12-13T08-51-11.231Z/results.json) | D 场景竞争接管分别通过 3/3、30/30。两批全部场景分别强杀 5、32 次。 | 只用 D 的竞争轮数作接管分母。早期固定业务记录不覆盖完整订阅。 |
| [2.2 单任务](../analysis/README.md) · [首批](../analysis/2026-12-13T09-29-39.743Z/results.json) · [追加](../analysis/2026-12-13T09-30-32.475Z/results.json) | 每批正向恢复 8/8、强杀 10 次，G 一例含 3 次。另做 1 对和 3 对检查点对照，每对重复阶段 3 → 0。 | H2 缺快照按预期失败，单列。对照从空库重建，指标是阶段数，与 F07 的工具读取数分开。 |
| [3.1 工具](../tools/report.md) · [记录](../tools/results.json) | `ab` 按包查询 A、B 各命中 1 处。B 和 Pi 节选每轮各查 24 次，复用索引后各自的解析次数从 24 次降至 1 次。在线请求 1 次，91 条发布筛出 1 条，结论 `missing_change`。 | 每个索引样本只有一个文件，Pi 只有一行源码。无大项目耗时结论，离线重放不增加在线样本。 |
| [3.2 真实模型](../agent/report.md) · [切换凭据后分析](../agent/live.json) | Qwen3-8B 的 9 个任务共 22 次请求，供应商报告用量为 34,581 Token。5 份报告含 1 份受影响、1 份未发现和 3 份不确定，另有 4 个任务失败。 | `upgrade-1` 至 `upgrade-3` 含同场景重跑。[切换前 3 个任务](../agent/previous.json)和 [Execa 两次对照](../agent/comparison.json)各自单列，不能据此评估 `upgrade-4`。 |
| [3.2 本地模型替身](../agent/faux.json) · [恢复记录](../agent/recovery.json) | 3 个命令行示例。另有 7 个进程中断场景，6 个产生报告，B1 按额度限制停止。 | 使用脚本化响应。进程与 SQLite 实际运行，未产生供应商用量数据。 |
| [3.3 治理](../governance/report.md) · [记录](../governance/results.json) | 越权请求拒绝 9/9。末次额度竞争 10 轮，每轮 10 个提交仅 1 个成功。强杀 8 次，预留 14 次，Faux 收件 13 次，结算未知 7 次。 | 独立核对的 69 次阶段开始中有 18 次缺少对应结束记录，包含故意破坏观测存储的情形。预留、收件和未知结算有重叠。 |
| [3.4 质量](../quality/report.md) · [原文](../releases/snapshot.json) · [记录](../quality/results.json) | 人工纳入 10 项，排除 28 项，待定 1 项。`rules-1` 命中 9 个位置，其中 1 项错级，另漏 1、误提 1。`rules-2` 重放命中 10 个位置，仍误提 1 项。 | 同一批五条 Execa 发布。纳入项中仅符号 2 项、证据不足 8 项。两次历史模型响应一次截断、一次仅声明读过 1/5 且输出为空。重放无新请求。 |
| [第 4 周主动执行](../proactive/report.md) · [记录](../proactive/results.json) | B–H、J 的 `rows` 共 18 个订阅与发布组合。16 份报告分为 8 次提醒、3 次跳过和 5 项待核实，另有 2 次预期失败。 | A 配置、I 六处撤权及[后续复核](../proactive/revalidation-4.6.md)单列。固定样例下的提醒条数不代表真实误报率。 |
| [第 5 周工作台](../workbench/report.md) · [汇总](../workbench/results.json) · [浏览器](../workbench/browser.json) | Chrome 159 验证 9 个场景，另用 HTTP 并发和双身份宿主验证 H、I，共 11/11。K 重开后读回 15/15 个对象。 | 任务与其报告分别算一个查询对象。多个场景共享同一目录，15 个对象不能算作 15 次重启。 |

第 7 周最终回归按独立的[计划](../reliability/regression/manifest.json)和[原始记录](../reliability/regression/results.json)统计。完整分母、源码摘要、强杀判定和只读复算步骤见[可靠性指标复核](metrics.md)。
