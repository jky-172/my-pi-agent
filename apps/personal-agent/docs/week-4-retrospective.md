# 第 4 周技术复盘 · 从一次确认到一条可追溯的提醒

先做一个判断。用户委托系统关注 `example-sdk`，只提醒 API 移除。Release 200 入队后，用户改成只关注破坏性变更，随后服务重启。**200 还能提醒吗？如果改成撤销项目权限，答案会变吗？**

能否提醒取决于三个不同时间点。**确认时**决定今后接收哪些委托，**入队时**确定本次分析遵守的规则，**每次使用证据时**检查当前是否有权操作。重启还要看上次成功提交到了哪里。

## 1. 跟着实验 E 看偏好何时生效

[实验 E](../scripts/proactive-cases.ts#L249)故意让两个任务都停在 `pending`，关库重开后才执行。项目 B 锁定 `example-sdk@1.0.0`，`src/index.ts:1` 从 `example-sdk/legacy` 导入 `parse as parseLegacy`。上游移除的是导出名 `parse`，匹配时同时核对路径和原名。

| 顺序 | 订阅当前规则 | 这个任务记住了什么 | [归档 E 中的结果](../experiments/proactive/results.json#L735) |
| --- | --- | --- | --- |
| 确认订阅，接收 200 | V1，仅 `removal` | 任务 11 冻结 V1 | 先保持待执行 |
| 确认修改，接收 210 | V2，仅 `breaking` | 任务 15 冻结 V2 | 任务 11 仍为 V1 |
| 关库、重开、执行 | V2 | 各自读取 `trigger.rule` | 200 的移除产生 `notification-11`，210 的破坏性变更产生 `notification-15` |

如果任务 11 在执行时读取最新规则，它会漏掉用户委托时要求的提醒。如果执行前撤销项目权限并一直保持拒绝，下一次复检会让它以 `scope_denied` 失败。后者由[实验 I](../scripts/proactive-revocation.ts)单独验证。编号只在各自的会话内有效。

## 2. 订阅的生命周期和任务的生命周期

[长期偏好](subscriptions.md)绑定已认证用户、项目和包。每个范围最多有一条未取消的订阅，固定项目快照与安装版本。临时要求、误报反馈、发布正文都不能擅自改规则。

1. [propose](../src/subscriptions/subscription.ts#L115) 保存带 `operationId` 的候选和变更前后内容。用户拒绝后这次操作不能再确认。待确认操作不会被调度。
2. [confirm](../src/subscriptions/subscription.ts#L203) 在一次提交中校验本人、授权、`baseId` 和 `baseRevision`，一起写订阅与回执。在仍有权限时重放相同确认，得到原回执。过期修改须重新确认，防止旧客户端覆盖新配置。
3. [状态转换](../src/subscriptions/subscription.ts#L372)决定未来能否接收事件。首次确认进入 `active`，从确认时刻起算并立即到期。`active → paused → active` 保留订阅 ID。两种状态都能改偏好或取消，`cancelled` 是这次委托的终点。重新委托有新 ID 和新起点。

**为什么需要两个版本号？** 假设扫描开始时 `revision=1`、`ruleVersion=1`。扫描期间暂停再恢复，状态又是 `active`，但 `revision=3`，旧扫描必须丢弃。规则没有改，`ruleVersion` 仍为 1。只有规则内容变化才增加它。[D-020](../../../docs/DECISION_LOG.md#L158)

**暂停怎么补？** 10 点检查，11 点暂停，12 点恢复。`catchUp` 允许补查暂停期间的事件，`skip` 仅排除 `[11:00, 12:00)`。10 点半发布但迟到的事件两种方式都要查。若上游只给整秒时间，只要该秒还有一部分处于有效时段就接收，代价是边界上可能多收一条。[时间筛选](../src/scheduler/release-check.ts#L93) · [D-024](../../../docs/DECISION_LOG.md#L186)

## 3. 一条事件跨过哪两个原子提交边界

原子提交指同一次事务中的修改要么全部生效，要么全部放弃。**这里有两个关键业务边界，中间还有多次进度提交。** 订阅确认也有自己的事务。

```mermaid
flowchart TD
    S["应用调度器扫描到期订阅，准备发布快照"] --> A["① root.commit 整批入队"]
    A --> T["Pi Durable 调度原任务"]
    T --> P["执行一个阶段，保存证据和下一检查点"]
    P -->|还有阶段| T
    P -->|进入 finalize| F["校验证据，按触发发布和冻结规则判定"]
    F --> B["② runtime.commit 单个任务发布结果"]
    B -->|最后复检通过| C["报告、决策、Inbox 条目和 completed 一起生效"]
    B -->|复检拒绝| D["放弃结果草稿，另行提交 failed"]
```

### ① 整批入队，解决「这条发布有没有人负责」

假设分两次写库。先把游标推进到 200 就退出，重开时进度显示已经接收，实际却没有任务。先创建任务却没写事件映射，重扫时又无法凭映射认出旧任务。把两次写入合并，就不用猜哪一步做完了。

- **事务外**，[调度器](../src/scheduler/scheduler.ts#L109)对到期的 `active` 订阅逐页复核权限，最多回扫 10 页。[prepareBatch](../src/scheduler/release-check.ts#L18)先检查所有新目标的授权、锁定版本和每个目标最多 100 个发布引用，再写快照。文件和 SQLite 分开持久化，中途退出仍可能留下无引用文件。
- **事务内**，[commitBatch](../src/scheduler/scheduler.ts#L192)重读订阅、修订号、检查次数、下次时间、游标和事件映射。每个新事件都把同一个 `tx` 传给 [admit](../src/analysis/requests.ts#L40)，调用 `tx.createTask`，写请求索引、执行上限、触发身份和规则副本。最后复核取消信号和授权，连同映射、游标和下次检查时间一起提交。
- **整批失败**，不推进游标，不留下这批新任务或映射。订阅仍有效且检查未过期时，可另外记录失败与退避。[撤权回滚测试](../test/scheduler.test.ts#L521)在两条任务都写入草稿后撤权，两条都没落库，恢复授权后才一起入队。

查一条事件时按这条路径走。

```text
(subscriptionId, releaseId) → SubscriptionEvents → analysisId、taskId
(ownerId, analysisId)       → Requests           → 同一个 taskId
taskId                      → AnalysisRecords    → trigger、execution、证据、报告和决策
```

**游标只记录已接纳的最大位置。** 排序键为 `(publishedAt, releaseId)`。同一订阅是否接收过 200 要查事件映射。已接收 200 后再看到更早的 150，若 150 合格且无映射，仍会入队，游标不回退。200 被编辑到更晚的时间也不能推高游标。[重复和迟到测试](../test/scheduler.test.ts#L159) · [D-021](../../../docs/DECISION_LOG.md#L165)

### 两次提交之间，谁在执行分析

[默认规则路径](../src/analysis/task.ts#L124)依次读取依赖、加载发布区间、提取变更、定位项目用法、评估影响，最后进入 `finalize`。每次[保存阶段进度](../src/analysis/task.ts#L554)都把证据与下一阶段写在一起。例如检查点已经是 `find_usage`，恢复时直接用已提交的变更查找项目用法，阶段内尚未提交的局部变量会丢失。

[可选的 Agent 路径](../src/agent/analysis-agent.ts#L168)把模型与工具交互交给 [Pi Agent Core](../../../packages/agent/src/agent.ts#L382)，宿主核验证据、限制预算、决定能否发布。模型调用在事务外执行。调用前先记预算预留，重启后无法确认是否送达的请求仍计入预算，绝对截止时间不延长。第 4 周主动任务只允许本地 Faux 模型。

### ② 单个任务发布结果，解决「用户看到的提醒有没有对应报告」

如果先把任务标成成功，再由监听器补写提醒，进程可能在两步之间退出。成功任务不会重新执行，提醒就可能永久缺失。

[decide](../src/inbox/decision.ts#L49)先区分整段升级风险和本次发布贡献。即使报告是 `affected`，也要在**触发发布**中核实导入路径、导出名、项目用法和冻结规则。实验 C 中两个用户拿到相同影响结论，只有偏好命中的用户收到提醒。

[finalize](../src/analysis/task.ts#L483)在一次 `runtime.commit` 中写 `report`、`decision`、用户的 `Inbox` 条目，最后再验权并返回 `terminal/completed`。[Pi Durable](../../../packages/durable/src/harness/scheduler.ts#L2846)用同一事务应用回调和任务状态。`report_drafted` 和 `inbox_drafted` 只是改了草稿，看到它们仍可能回滚。[SQLite 提交点](../../../packages/durable/src/storage/sqlite/storage.ts#L194)

| 结果 | 正式报告 | 授权用户从哪里看 |
| --- | --- | --- |
| `notify` | 有 | `list` 中有提醒，可追到报告 |
| `review` | 有 | `pending` 中待核实，不计入未读提醒 |
| `skip` | 有 | `history` 有原因，没有提醒 |
| `failed` | 无 | 查获准查看的任务轨迹，无成功决策和收件箱条目 |

## 4. 把撤权放在不同位置，结果怎么变

[createExecution](../src/analysis/execution.ts#L73)保存任务创建时的可用工具上限，[taskContext](../src/analysis/execution.ts#L24)在运行时取它与当前授权的交集。宿主在同一个 `tools` 对象上替换授权函数并明确返回 `false`，已有上下文在下一个复检点也能看到变化。已经发出的请求无法追回。

| 操作时机 | 数据库里留下什么 | 下一次扫描或查询 |
| --- | --- | --- |
| 入队前撤权，或入队事务最后一次复检被拒 | 该批无新任务、无新映射，游标不变 | 恢复授权后，到期回扫仍可接收上游可见的合格事件 |
| 入队后确认暂停或取消，权限保留 | 原任务和冻结规则仍在 | 停止新入队，旧任务仍可能成功提醒 |
| 已入队，恢复执行前或 `inbox_drafted` 时撤权 | 原映射仍在。复检失败，结果草稿作废，[另一次提交](../src/analysis/task.ts#L527)记录 `failed/scope_denied` | 重新授权不能复活失败终态，同一订阅重扫该 ID 不会重建任务 |
| 成功提交后撤权 | 原报告和提醒保留 | [读取与标记已读](../src/inbox/notifications.ts#L8)重新验权，旧 ID 不能绕过授权 |

**看不到订阅，为什么还不能重订？** 撤销旧快照的读取权不会释放订阅名额。经认证的本人可以按项目和包调用 [proposeCancellation](../src/subscriptions/subscription.ts#L159)，确认后调用 `confirmCancellation`，只取回旧订阅 ID 和取消状态。再以新快照单独授权、确认。这样既能终止旧委托，也不会泄露旧证据。[D-023](../../../docs/DECISION_LOG.md#L179)

## 5. 服务重启时，先问事件入队了没有

[runService](../src/runtime/startup.ts#L52)先取得 `owner.sqlite` 的单实例写入权，注册任务并打开 `session.sqlite`，恢复还需要原 `snapshots` 目录。进入调度前检查宿主。只要存在历史订阅，即使已经取消，也需要显式提供 `tools.authorize`。否则返回 `subscription_host_required`。原因是 [waitForTask](../../../packages/durable/src/harness/harness.ts#L372) 也会唤醒整个会话，手动请求可能连带执行别人的待办。[D-022](../../../docs/DECISION_LOG.md#L172)

- **已入队的工作由 Pi Durable 恢复。** [正常关闭](../../../packages/durable/src/harness/scheduler.ts#L616)会中断执行并将仍在运行的任务写回 `pending`。若进程异常退出，下一次[可写打开](../../../packages/durable/src/harness/scheduler.ts#L483)把残留的 `running` 转为 `pending`，增加 `restarts`。打开时还没运行分析，`harness.resume()` 才启动调度。连续无进展中断达到[默认 5 次](../../../packages/durable/src/harness/agent.ts#L61)，该分析任务在[下次调度](../../../packages/durable/src/harness/scheduler.ts#L2016)时会以 `faulted/restart_limit` 终结。
- **尚未入队的事件由应用补查。** [scheduler.start](../src/scheduler/scheduler.ts#L69)先执行一轮 `tick` 检查已到期的活动订阅，再开定时器。它与旧任务恢复可以重叠。客户端关闭而服务还在，定时器照常工作。服务也停了，只能等重开后回扫，已被上游删除的事件可能找不回来。

[实验 J](../scripts/proactive-cases.ts#L393)先接收 200，正常关库后重开，重扫 200 没有新任务。再次停机期间出现 210 和 220，开服后补入两条，分别为 `skip` 和 `review`。与实验 E 对照，J 保留 V1，所以 210 的 `breaking` 没有触发提醒。

### 进程强杀会怎样

以下是根据提交边界作出的**源码推演**，假定原库和快照完整、授权有效且未触发重启上限。正式订阅流程的强杀实验仍是 [R-08](../experiments/proactive/revalidation-4.6.md) 待验项。

| 进程退出点 | 重开后的判断依据 | 接下来怎么处理 |
| --- | --- | --- |
| 入队事务尚未提交 | 查不到新事件映射和任务 | 靠到期回扫重新发现 |
| 已入队，分析尚未完成 | 映射和原任务已在库中 | 按原任务最近提交的检查点继续 |
| 已写提醒草稿，成功事务尚未提交 | 无正式结果，原检查点仍为 `finalize` | 重跑最终阶段并重新验权 |
| 成功事务已经提交，客户端还没看到结果 | `completed` 和报告、决策、条目都已保存 | 重新查询，重扫不会再发一条 |

**关键区别**在于中断时是否已经写下终态。进程中断可以留下可恢复的任务，明确拒绝后成功写入的失败终态会结束这次执行。单库内的结果一致性不能保证外部请求只发生一次。

## 6. 怎样自己验收

在仓库根目录运行。首次构建见 [README](../README.md#在-windows-powershell-运行)。演示使用临时库，不传输出目录可保留归档。

```powershell
npm run demo:proactive --workspace apps/personal-agent
npm run test:subscriptions --workspace apps/personal-agent
npm run test:scheduler --workspace apps/personal-agent
npm run test:inbox --workspace apps/personal-agent
npm run test:proactive --workspace apps/personal-agent
```

本次复跑使用 Node.js 24.23.0 和 Pi Durable 1.8.0，四组依次通过 10、29、12、27 项，共 78 项，失败和跳过均为 0。[A–J 离线演示](../experiments/proactive/report.md)共 18 个事件，16 份报告中有 8 条提醒、5 条待核实、3 条跳过。另 2 个事件按预期因输出截断和预算耗尽失败。固定预期中重复、漏发、误发各 0 条。

- [B](../scripts/proactive-cases.ts#L110) 在客户端没有新请求时由定时器完成 1 个任务。[D](../scripts/proactive-cases.ts#L197) 重复看到同一发布 10 次，只有 1 个任务、1 份报告、1 条提醒，累计 3 次工具执行、2 次 Faux 请求。
- E 的偏好版本匹配 2/2，I 的 6 个撤权点未观察到新增越权操作，J 的停机新增事件补查 2/2。范围限于合成发布、规则和 Faux。真实上游仍受[证据限制](../src/analysis/task.ts#L212)，尚不足以开放无人值守的确认提醒。
- **断点练习**。在[入队测试](../test/scheduler.test.ts#L120)和[结果测试](../test/inbox.test.ts#L26)的 `observeCommits` 回调中看每次提交的 `changes`。前者找同批的任务、请求、分析记录、事件映射与订阅进度。后者在包含 Inbox 的那一次找报告、决策和同一任务的成功终态。验证服务自动恢复时，用[终态提交后的回调](../test/proactive.test.ts#L344)观察结果，避免测试自己调用 `waitForTask` 唤醒任务。

## 7. 面试时怎样讲清楚

> 我把用户确认的订阅和每次发布触发的任务分开保存。应用负责按期发现发布，Pi Durable 负责从检查点继续执行。入队时把事件映射、任务、规则和进度一起提交，完成时把报告、提醒决策和成功终态一起提交。这样既能解释旧任务为什么沿用旧偏好，也能在执行时按最新授权阻止访问。离线实验中同一发布重复出现 10 次，只产生 1 个任务和 1 条站内提醒。

先遮住答案，用「故障发生在哪一步、库里还剩什么、谁负责下一步」回答。

<details>
<summary>1. 既然有游标，为什么还要回扫和保存每个事件的映射？</summary>

游标回答最远接纳到哪里，映射回答某个发布由哪个任务负责。晚到的 150 可以低于游标 200，编辑过时间的 200 也可能高于旧游标。只按时间截断会漏掉前者，误判后者。代价是有界回扫成本和不断增长的映射。

</details>

<details>
<summary>2. 为什么入队时冻结偏好，却不能把授权一起永久冻结？</summary>

偏好解释当时接收的任务，权限决定现在能否使用资源。冻结 V1 让旧任务重启后仍有稳定含义。保留工具上限防止旧任务扩权，运行时复查才能让撤权生效。暂停或取消只改变后续接单资格。

</details>

<details>
<summary>3. 看到了 inbox_drafted，随后服务退出，能否断定用户已有一条提醒？</summary>

不能。要看成功事务是否已经提交。提交前中断可以按检查点恢复，提交前明确拒绝并写入失败终态则结束。提交后有记录也要重新检查读取权。实验验证了撤权回滚和正常重开，强杀窗口仍需单独验证。

</details>
