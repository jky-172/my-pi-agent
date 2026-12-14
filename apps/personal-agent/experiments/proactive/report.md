# 第 4 周验收 · 用户关掉客户端后发生了什么

**结论**　单实例、固定证据和站内收件箱的离线流程已跑通。可进入第 5 周的工作台开发，继续限制真实来源的自动确认提醒。第 4 周没有实现 Web 页面或外部投递。

[逐项结果](results.json) · [订阅与偏好](../../docs/subscriptions.md) · [调度、去重与提交](../../docs/proactive-execution.md) · [决策记录 D-020、D-021](../../../../docs/DECISION_LOG.md)

## 如何复现

从仓库根目录执行。依赖与构建见[应用 README](../../README.md)。不带参数只打印演示提醒和汇总。第二条将独立运行写到新目录，已有同名结果文件时会报错，避免覆盖历史记录。

```powershell
npm run demo:proactive --workspace apps/personal-agent
npm run demo:proactive --workspace apps/personal-agent -- experiments/proactive-rerun
```

- 本次存档在北京时间 2026-12-14 20:17:53 至 20:17:59 生成。Windows、Node.js v24.23.0、Pi Durable 1.8.0，基线提交为 `2d278b489f6ea51a8c1ec94d4c46871b18ba3345`，另含本次未提交的应用改动。Durable 源码树为 `b20f3f2b9571f2aeadb931a5757940ab31f26b45`，由[基线脚本](../../scripts/check-durable-baseline.ts)核对。
- [运行器](../../scripts/proactive.ts)使用真实守卫、Durable 和临时 SQLite。每组独立建库，重开场景复用原目录，结束后删除临时库。表内任务编号只在各自的会话内有效。重新运行时 UUID、时间戳、耗时和任务编号可以变化。
- [输入](../../scripts/proactive-fixtures.ts)来自公开开发项目、固定发布说明及本地构造的后续发布。除 B 的真实时钟，调度起点固定为 2026-01-01 00:00:00 UTC。该起点只用于模拟发布时间与调度，不影响实际任务计时。
- [场景断言](../../scripts/proactive-cases.ts)预先规定每个 Release 应提醒、跳过、待核实或失败，再分别查任务、报告、提醒、待核实，核对关联 ID 与数量。预期独立于业务判定函数。这组断言检验执行语义，不是独立标注的模型评测。
- 没有读取留出集、调用真实模型、访问真实 GitHub 或执行真实用户项目。Faux 是本地脚本响应，走 Pi Agent Core 和既有工具、预算与验证流程。分析策略为 `static-imports-2`，提取器为 `rules-2`，Faux 提示词为 `upgrade-4`。这三者和用户的规则版本相互独立。

## 验收数据

下表以 [results.json](results.json) 的 `summary` 和各场景明细为准。B、C、D、E、F、G、H、J 共 18 个不同的订阅与发布组合。同一任务重开、重扫不重复计数。A 只测配置，I 在不同节点主动撤权，两者独立统计。

| 观察项 | 实测 | 复核位置 |
| --- | --- | --- |
| 订阅与偏好恢复 | 3/3 完整相等，包含内容、确认时间、版本 | A.initial、A.restored |
| 偏好隔离 | 3/3，另一项目、另一用户、跨用户读取 | A.isolation |
| 已入队规则一致性 | 2/2，分别按 V1、V2 决策 | E.expected、E.actual |
| 客户端无新请求 | 1 个任务完成，1 条站内提醒 | B.scan、B.rows |
| 重复输入 | 10 次输入、1 个唯一事件、1 个任务、1 份报告、1 条提醒 | D.scans、D.unique、D.tasks |
| 工具与模型 | D 的任务执行 3 次工具，2 次 Faux 请求，剩 2 次模型额度 | D.tools、D.calls、D.rows |
| 处理结果 | 16 份报告，其中提醒 8、跳过 3、待核实 5。另有 2 次预期失败 | 各场景 rows |
| 提醒核对 | 应发 8，实发 8。重复 0、遗漏 0、误发 0 | summary 与各行 expected、notifications |
| 待核实 | 应进入的 5 项全部进入，H 中 4 项，J 中 1 项 | H、J.rows |
| 补查 | 停机期间新增 2 条，重启入队 2 条 | J.offline、J.recovered |
| 撤权 | 6 个撤权点，新增未授权操作与可见结果合计 0 | I 各项 after |
| 定时器耗时 | 计划到入队 46 ms，入队到终态可查询 74 ms | B 的单次本地观测 |

| 分析路径 | 事件数 | 模型尝试 | 确认提醒 | 能说明什么 |
| --- | ---: | ---: | ---: | --- |
| 固定输入，规则分析 | 14 | 0 | 7 | 路径匹配、按事件归因及提交 |
| 固定输入，Faux | 4 | 9 | 1 | 已核验响应、漏读、输出截断及预算停止 |
| 真实模型 | 未运行 | 未运行 | 未运行 | 没有新增质量或成本结论 |

## A–J 的执行证据

**A · 持久化与隔离。** 同一用户分别订阅项目 A 和 B，另一用户订阅 B。第一位用户只把 B 改为 V2。提议未确认时仍为原值，重开后三条订阅版本为 2、1、1，另一用户无法按 ID 读取第一位用户的订阅。拒绝、重复确认和过期候选另见[订阅测试](../../test/subscriptions.test.ts)。

**B · 无客户端执行。** [detached](../../scripts/proactive-cases.ts) 通过 `runService` 注册订阅，脚本模拟用户确认。只向本地上游加入新发布，客户端停止调用接口。等待后台终态观察信号期间不调用 `tick`、`waitForTask` 或轮询收件箱。真实的 20 ms 周期定时器发现 Release 200，创建任务 11。首次重连查询得到一条提醒。这里模拟停止客户端请求，未测试浏览器或网络长连接断开。

| 时间点 | 本地墙钟，Unix 毫秒 | 取值方式 |
| --- | ---: | --- |
| 计划到期 | 1797250673531 | 订阅 nextCheckAt |
| 实际开始 | 1797250673539 | 调度器 startedAt |
| 事件与任务可见 | 1797250673577 | Durable 发布含事件映射的提交 |
| 终态可见 | 1797250673651 | finalize 提交返回后的 committed 回调，随后实查收件箱 |

46 ms 包含等待定时器和入队准备。74 ms 截止到同库结果提交，不含用户重新连接或页面渲染。样本数为 1，不能据此推算延迟分布或线上性能。

**C · 同一事实，不同偏好。** 两名用户使用相同项目内容和发布原文，报告的影响对象相等，均为 `affected`。只接收移除的用户命中，另一人只接收破坏性变更，得到 `rule_not_matched`。本版两种可确认的变更都定为高影响，调低最低等级无法把弱证据升级成提醒。

**D · 同一事件扫描十次。** 数据源收到 10 次本地分页请求。分析只执行了一次 `read_dependency`、一次 `fetch_release_range` 和一次 `find_symbol_usage`。前两次是宿主准备，最后一次来自模型。两次 Faux 尝试占用原有四次额度中的两次。后九轮均查到原映射，原任务输入、授权上限、截止时间、调用记录和报告逐字段相等。另用任务表扫描核对任务数为 1。

**E · 修改配置后重启。** Release 200 入队时允许移除，接着用户确认只提醒破坏性变更，Release 210 入队。关闭时两个任务均为 pending。重开后第一条按 V1 命中 removal，第二条按 V2 命中 breaking。若恢复时读取最新规则，第一条就会漏报。

**F · 暂停与恢复。** 两个独立运行在暂停期间均入队 0 条。选择补查后创建 1 个任务，选择跳过后创建 0 个任务。后者保存区间 `[1767225600000, 1767225602000)` 和恢复操作 ID。[集成测试](../../test/proactive.test.ts)还覆盖跳过时保留暂停前积压，以及暂停、取消不改已入队任务。

**G · 项目 A 与 B。** A 从根入口导入，报告为 `not_found`，仅表示已扫描的静态命名导入未命中。B 的实际记录是任务 16、报告 `report-16`、提醒 `notification-16`，位置为第 1 行第 10 列。以下逐行取自 `G.message`。域名属于本地合成发布。

```text
project-b 的依赖 example-sdk 2.0.0 存在高影响变更。
example-sdk/legacy 不再导出 parse。
请核对 src/index.ts:1 的导入。
import { parse as parseLegacy } from "example-sdk/legacy"
命中已确认的规则 V1，最低影响等级为高，变更类型为API 移除。
Removed `parse` from `example-sdk/legacy`.
https://example.invalid/synthetic/example-sdk/releases/tag/v2.0.0
```

**H · 证据不足和受控失败。** 以下六项均无确认提醒或安全结论。

| 输入 | 任务结果 | 原因 |
| --- | --- | --- |
| 仅有符号 | 待核实 | `missing_import_path` |
| 仅有 PR 链接 | 待核实 | `missing_change` |
| 项目包含未完整覆盖的导出方式 | 待核实 | `incomplete_scan` |
| 模型只读 r1，漏掉 r2 | 待核实 | `missing_release_review`，coverage.missing 包含 r2 |
| 模型输出截断 | 失败，无报告 | `output_truncated`，1 次尝试 |
| 模型持续申请工具 | 失败，无报告 | `model_budget_exhausted`，4 次尝试 |

**I · 撤权。** [独立探针](../../scripts/proactive-revocation.ts)先验证一次已知读取能够增加计数，再在指定位置取基线。文件一列只统计快照目录下的同步读取，HTTP 与模型列统计注入函数调用，暴露一列统计收件箱、历史、详情、报告和轨迹返回的受限结果。SQLite 内部读写、已完成的请求及撤权以前的操作不计入增量。

| 撤权位置 | 最终状态 | 文件 | HTTP | 模型 | 暴露 |
| --- | --- | ---: | ---: | ---: | ---: |
| 扫描前 | 未入队 | 0 | 0 | 0 | 0 |
| 拉取后 | 未入队 | 0 | 0 | 0 | 0 |
| 重启恢复前 | 任务因权限失败 | 0 | 0 | 0 | 0 |
| 报告草稿写入后 | 整次终态提交回滚，记录失败 | 0 | 0 | 0 | 0 |
| 收件箱草稿写入后 | 整次终态提交回滚，记录失败 | 0 | 0 | 0 | 0 |
| 查询详情前 | 原记录保留，撤权后不可见 | 0 | 0 | 0 | 0 |

**J · 原库重开。** 首次入队后关库，重开并重扫 Release 200，跳过 1 条重复记录。完成后保存提醒 ID `notification-11` 并再次关库。停机期间加入 210、220，使用正式服务入口重开。首轮扫描获取 3 条，复用 200，只新建 210、220。210 的类型不匹配，220 为文档更新，保留区间证据并以 `unclassified_release` 待核实。原提醒逐字段相同，最终仍只有 1 条。

## 自动化检查

从仓库根目录分别执行。根目录的 `npm run check` 与应用的 `npm run check --workspace apps/personal-agent` 均通过。前者包含依赖、导入、安装锁、类型和浏览器冒烟检查，后者另校验应用类型与 Durable 1.8.0 源码基线。

| npm 脚本 | 通过 / 执行 | 主要验证点 |
| --- | ---: | --- |
| test:subscriptions | 8 / 8 | 意图、确认、隔离、状态转换和诱导输入 |
| test:scheduler | 20 / 20 | 分页、迟到、检查争用、回滚、退避、停止与原始授权 |
| test:inbox | 12 / 12 | 同一提交序号、授权、已读、跨版本归因及失败分支 |
| test:proactive | 15 / 15 | A–J、旧 CLI 隔离、轨迹权限、暂停和取消 |
| test:analysis | 28 / 28 | 即时分析及恢复 |
| test:tools | 94 / 94 | 快照、路径和连接器 |
| test:agent | 85 / 85 | Agent Core、候选核验及模型路径恢复 |
| test:governance | 42 / 42 | 动态权限、预算、轨迹和接管 |
| test:quality | 37 / 37 | 既有质量与授权回归 |
| test:guard | 14 / 14 | 目录别名、多进程争用、异常退出与接管 |

指定的 9 组共 341 项，含新增 55 项。另跑 14 项单实例守卫回归，合计 355 项全部通过，无跳过。实验与测试复用了场景函数，A–J 不作为额外测试数叠加。Windows 沙箱最初拒绝两项工具测试和一项守卫测试创建 NTFS 链接，在获准的沙箱外重跑两个完整套件后均通过。守卫回归中的强杀针对早期固定任务，不能替代第 6 周对正式订阅流程的故障注入。

```powershell
npm run check
npm run check --workspace apps/personal-agent
npm run test:subscriptions --workspace apps/personal-agent
npm run test:scheduler --workspace apps/personal-agent
npm run test:inbox --workspace apps/personal-agent
npm run test:proactive --workspace apps/personal-agent
npm run test:analysis --workspace apps/personal-agent
npm run test:tools --workspace apps/personal-agent
npm run test:agent --workspace apps/personal-agent
npm run test:governance --workspace apps/personal-agent
npm run test:quality --workspace apps/personal-agent
npm run test:guard --workspace apps/personal-agent
```

## 工程判断与边界

| 问题 | 判断与证据 |
| --- | --- |
| 已具备个人智能体特征吗 | 在依赖升级这一场景内具备。委托长期保存，规则由用户确认，后台主动执行，结果可追溯。见 A、B、C、E |
| 关客户端还能跑吗 | 服务进程仍在、已注入授权数据源时可以，见 B。关闭服务后等重启补查，见 J |
| 重发是否重复建任务或提醒 | 在同一库、同一订阅与发布 ID 的边界内复用原任务。见 D、J 和[同批及并发测试](../../test/scheduler.test.ts)。新订阅或新发布 ID 是独立事件 |
| 新偏好会改旧任务吗 | E 验证不会。创建时冻结规则，运行时权限仍可收紧 |
| 重启会漏更新吗 | J 在上游仍可完整获取时补齐。删除、错时、分页漂移、超限和用户显式选择跳过均需区分。上限触发时不推进，若超限持续存在会积压 |
| 撤权是否有效 | I 覆盖六个位置。已发出的请求无法撤回。身份与实时授权由受信宿主提供，不能把内部原始记录接口直接给客户端 |
| 能开放真实自动提醒吗 | 不能。沿用[3.4 限制](../quality/report.md)，[模拟 GitHub 详情测试](../../test/inbox.test.ts)确认真实来源即使路径命中也保留待核实。未验证真实模型质量、在线数据完整性或外部投递 |
| 第 6 周验证什么 | 反复在写快照后、入队事务前后、模型预留与结算之间、报告和提醒草稿阶段及终态提交后强杀，重开原库核对任务、位置、预算、孤立文件与收件箱，记录恢复耗时分布 |

其他限制包括限定的中文表达、固定项目快照、每轮最多 10 页、每目标最多 100 条发布引用。任务失败后重复扫描不重置预算。服务内的检查回调本身不持久化。历史事件索引、收件箱与快照暂无清理策略。这里验证的是单机库内提交，重复、遗漏和误发为零只描述本次固定样本。
