# F08–F10 如何核对模型预算与撤权

项目 B 的一次正常分析需要两轮 Faux 响应。第一轮要求查询 `parse` 的导入，第二轮根据查询证据返回候选结论。如果进程在第二轮响应抵达时突然退出，Faux 已经处理了两次请求，数据库里却可能只有一次结算。仅看账本无法推断供应商收到了几次请求。

下表列出[计划](../experiments/reliability/plan.json)中各窗口的**断言预期**。逐次实测值应从[分批报告](../experiments/reliability/report.md)和相应批次的 `results.json` 核对。

## F08 与 F09 的三个观察位置

1. [子进程](../scripts/reliability/child.ts)在 Faux 响应函数入口增加 `sample.requests`。命中目标窗口时，先在数据库外写下观察记录，再通知父进程强杀。计数独立于任务账本。
2. 重开原库时，`sample.before.tasks[0]` 记录调度前的检查点、已提交证据和账本。Pi Durable 恢复任务的执行资格。[应用](../src/analysis/task.ts)在再次进入阶段时才把遗留的 `reserved` 更新为 `unknown`。
3. [父进程](../scripts/reliability/governance.ts)对照各次观察与最终账本，核实任务和尝试 ID、重试关系、冻结的绝对截止时间及工具调用。重试要申请新额度。前一次状态未知时，原预留继续占用名额。

| 强杀位置 | 重开后、调度前的尝试状态 | 预期每个进程的 Faux 收件数，按启动顺序 | 最终剩余 |
|---|---|---|---:|
| F08 A 首次 `reserved` 已提交 | 预留 | 0、2 | 1 |
| F08 B 首次 `provider_received` | 预留 | 1、2 | 1 |
| F08 C 第二次 `response_received` | 已结算工具请求、预留 | 2、1 | 1 |
| F08 D `agent_analysis` 阶段提交成功 | 两次均已结算 | 2、0 | 2 |
| F09 `exhaust` 每次收件后中断，共四次 | 最后一次重开时三次未知、一次预留 | 1、1、1、1、0 | 0 |

A 和 B 对恢复进程留下相同的账本。实验者能从观察记录区分是否发送，业务程序不能凭此退款。C 中 [Agent Core 的事件监听器](../src/agent/analysis-agent.ts)已收到完整响应，任务的 `persist` 对 `response_received` 只发观察事件，下一次 `settled` 才写库。已保存的查询应复用。D 还提交了核验过的证据和下一阶段 `assess_impact`，可跳过模型。

F09 要求四次重开时的剩余额度依次为 3、2、1、0。最后一个进程应保留锁定版本和发布区间，以 `model_budget_exhausted` 结束，不产生报告或提醒。它属于安全停止。每次重开的原始记录都保存在 `attempts`，`details.timing` 单列最后一次重启到可查的时间。

`details.budget` 中的 `reservations` 来自所有预留提交事件，`released` 等于该次数减去最终账本条数。`receipts` 是各进程的收件数，`received` 为总和，`afterRestart` 排除首次进程。`settled` 和 `unknown` 分别统计已结算与结果未知的条目。[预算实现](../src/agent/budget.ts)以持久化尝试总数限制请求。Faux 不测真实计费，供应商已收到的请求可能重复收费。

## F10 如何区分拒绝访问、回滚和隐藏历史

[撤权探针](../scripts/reliability/governance-revocation.ts)在指定事件改变离线宿主对项目 B 的当前授权。原订阅、工具权限上限与快照引用保持不变。只有 `before_restart` 强杀进程，其他窗口用同一进程内的权限变化区分具体拒绝位置。

| 撤权位置 | 应观察到的行为 |
|---|---|
| `before_scan` | 不取页，扫描返回 `scope_denied`，不推进游标 |
| `after_fetch` | 离线源已返回一页，拒绝接纳，原游标不动 |
| `queued` | 调度暂停时任务已入队，启动后拒绝取证 |
| `evidence` | 已提交锁定版本，拒绝下一步 |
| `before_send` | 已有导入查询，第二次预留后撤权，第二次发送标记为 `not_sent` |
| `before_finalize` | 在 `inbox_drafted` 撤权，最后一次验权使报告、决策和提醒草稿一起回滚 |
| `before_restart` | 发布区间已提交后强杀。新宿主从启动时就拒绝授权，补查和原任务均需停止 |
| `before_detail` | 保留此前合法提交的结果。同一会话的报告、任务和轨迹 HTTP 查询从 200 变为 404，列表隐藏相关记录 |

`details.revocation.before` 记录本进程撤权前的累计次数。跨进程时另查 `attempts[0].sample.extra.beforeExit`。`after` 中的 `files`、`pages`、`model` 分别是撤权后快照目录的同步文件读取、上游取页和 Faux 收件增量。`exposed` 是撤权后通过收件箱、历史、订阅及任务轨迹查询仍能读取的条目数。这四项都应为零。`denials` 记录宿主实际拒绝的次数，每例还要验证本人能通过两步确认取消委托。

这些检查覆盖当前离线宿主、固定输入和指定的访问入口。撤权无法收回已发送给外部服务的内容，也不会抹去用户此前已经看到的报告。
