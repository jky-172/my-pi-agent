# 幂等、提交与恢复

设项目 B 从 `example-sdk/legacy` 导入了 `parse`。用户确认只关心 API 移除。Release 200 删除该导出。若系统在生成提醒时退出，判断恢复动作的依据是原库的事件、任务和结果三者是否一致。下面列出实验前的假设与核对方法，实测结论见[分批报告](../experiments/reliability/report.md)。

## 故障风险清单

| 编号 | 执行位置 | 失效风险 | 现有保护 | 复查内容 |
|---|---|---|---|---|
| F01 | 推进检查位置的草稿已写 | 漏接发布 | 同一入队事务 | 无新任务和映射，旧进度仍可补查 |
| F02 | 入队提交返回 | 重复接单 | 订阅与发布组成业务键 | 原任务未启动，重扫复用 |
| F03 | 报告草稿 | 提前显示报告 | 终态事务尚未提交 | 仍从 finalize 开始 |
| F04 | 收件箱草稿 | 提前提醒、缺少决策 | 同一终态事务 | 三类结果都未落库 |
| F05 | 终态提交后，页面未更新 | 重复分析 | 成功终态和原 ID | 按原会话查询，零新增分析 |
| F06 | 多次收到 200 | 预算或任务输入被刷新 | SubscriptionEvents | 逐次核对映射与账本 |
| F07 | 证据提交后 | 重复昂贵读取 | 证据与下一步同写 | 工具调用、证据、下一阶段 |
| F08 | 预留至结算 | 已发请求未计数 | 预留占额 | 对照 Faux 收件与持久账本 |
| F09 | 同一请求连续中断 | 重试超过 4 次 | 绝对期限与尝试上限 | 无第 5 次收件，保留失败原因 |
| F10 | 权限收紧 | 旧证据泄露 | 上限与当前授权取交集 | 撤权后读、发、查的增量 |
| F11 | 规则变更 | 恢复套用新偏好 | 冻结 trigger | 原任务 V1，新任务 V2 |
| F12 | 批次中间、分页失败 | 部分入队、遗漏迟到事件 | 完整回扫和同批提交 | 同时发布、重复、乱序以及失败退避 |
| F13 | 文件先于引用 | 孤立文件、读错版本 | 摘要校验 | 无引用、缺失、篡改分别判断 |
| F14 | HTTP 响应丢失 | 重写或串库 | 请求 ID、操作 ID、会话绑定 | 同库重试和异库拒绝 |
| F15 | 实例强杀 | 两个写入者 | owner.sqlite 写事务 | 旧主退出后同时争用，失败方未开业务库 |

## 持久化状态与写入者

| 状态 | 写入者 | 一致性要求 |
|---|---|---|
| 单机写入权 | [instance-guard](../src/runtime/instance-guard.ts) | 连接持有独立写事务。进程退出后锁释放，文件仍在 |
| 宿主注册、随机会话密钥 | [offline](../src/web/offline.ts)、[workbench](../src/runtime/workbench.ts) | 启用调度前核对项目与任务。目录或宿主用户改变会改变会话摘要 |
| 订阅、待确认操作、回执 | [subscription](../src/subscriptions/subscription.ts) | 确认操作要与规则修订同写。暂停或取消影响接单，授权影响读写 |
| 事件与请求索引、任务、进度 | [scheduler](../src/scheduler/scheduler.ts)、[requests](../src/analysis/requests.ts) | 一起接纳。失败退避可另写，不能据此跳过未接纳事件 |
| 快照文件 | [store](../src/analysis/store.ts) | 先发布文件，后存引用。只允许使用校验通过的冻结内容 |
| 运行记录、工具上限、证据、模型账本、报告 | [task](../src/analysis/task.ts)、[budget](../src/agent/budget.ts) | 以任务 ID 定位会话文档，阶段和终态分别有提交边界 |
| 站内索引与已读 | [decision](../src/inbox/decision.ts)、[notifications](../src/inbox/notifications.ts) | 索引随终态提交，标记已读单独验权 |
| 用户反馈 | [feedback](../src/feedback/feedback.ts) | 按用户与请求 ID 检查重复并追加，引用原报告 |
| 观测库 | [telemetry](../src/runtime/telemetry.ts) | 异步写入，可丢失，不作为恢复依据 |

### 任务状态

```mermaid
stateDiagram-v2
    [*] --> pending: 整批入队已提交
    pending --> running: Pi 启用调度并选中任务
    running --> running: 保存证据和下一检查点
    running --> pending: 强杀后可写打开，保留检查点
    running --> completed: 通过最终验权
    running --> failed: 明确失败并已提交
    pending --> faulted: 连续无进展重启达到限制
    completed --> [*]
    failed --> [*]
    faulted --> [*]
```

这里只画本次分析涉及的主要状态。检查点（checkpoint）记录下次进入哪个处理函数。Pi 的[可写打开与调度](../../../packages/durable/src/harness/scheduler.ts)会先把上次遗留的 running 转为 pending 并增加重启计数。仅靠 pending 看不出任务是否执行过。提交下一阶段可以取得进展，单写文档并不等同于推进阶段。连续无进展重启默认上限为 5，见 [agent.ts](../../../packages/durable/src/harness/agent.ts)。终态不会再被调度，重扫也不会让已失败的任务复活。

### 订阅事件的原子入队

```mermaid
flowchart TD
  A[事务外读取全部页并准备快照] --> B
  subgraph B[root.commit]
    C[重读订阅和事件映射] --> D{已接纳}
    D -->|否| E[创建任务和请求索引，冻结输入与权限]
    E --> F[追加事件映射，F12 可在批中中断]
    F --> G[更新检查位置和到期时间]
    D -->|是| G
    G --> H[F01 草稿就绪，复核授权]
  end
  B -->|提交成功| I[F02 可查询整批任务]
  B -->|中断或拒绝| J[原进度保留]
```

游标只表示已接纳发布的最大位置。先收到 200，后收到时间更早的 150，只有按发布 ID 回扫才能发现 150。上游删除、分页漂移、超出页数上限仍可能造成未发现或积压。快照与数据库须一起保留。

### 结果提交

```mermaid
flowchart LR
  A[事务外校验快照并判断影响] --> B
  subgraph B[runtime.commit]
    C[F03 报告草稿] --> D[F04 Inbox 和决策草稿]
    D --> E{最终授权}
    E -->|通过| F[返回 completed]
  end
  E -->|拒绝| G[放弃草稿，另行提交 failed]
  F --> H[F05 提交返回，原结果可查]
```

Pi 在[任务运行时](../../../packages/durable/src/harness/scheduler.ts)把回调产生的文档修改和状态变更交给同一个事务，由 [SQLite 存储](../../../packages/durable/src/storage/sqlite/storage.ts)提交。应用选择哪些数据加入。草稿事件发生在提交回调内部，看到它仍不能证明持久化。成功订阅任务保存一份决策。只有 notify 算确认提醒，review 进待核实，skip 留在历史，不能把总数当提醒数。

### 模型预算

```mermaid
flowchart TD
  A[核对上限、当前权限和原截止时间] -->|不足| S[安全停止]
  A -->|足够| B[立即提交预留]
  B -->|再次验权| C[Faux 收件]
  C --> D[响应抵达内存]
  D --> E[持久结算]
  E --> F[保存核验证据与下一检查点]
  B -->|中断| U[重开保留占额，恢复时标记未知]
  C -->|中断| U
  D -->|中断| U
  U --> A
```

[Agent Core](../../../packages/agent/src/agent.ts)只运行当前分析回合。[宿主](../src/agent/analysis-agent.ts)在发送前提交预留，每次重试重新申请。D-017 选择保守扣额，预留后即使只差一行才发送，进程死后也缺少可用于退款的证明。最终一轮已结算但分析检查点尚未前进时，重建分析仍可能再次调用。供应商收到请求是外部副作用，无法随本地草稿回滚。撤权也不能撤回先前已发送的内容。

## 如何解释可靠性

- 持久执行（Durable Execution）使进程消失后仍能按已保存进度恢复（Recovery）。重放（Replay）可以重新读取原输入并再跑未提交阶段，内存中的模型流、定时器和调用栈都不会恢复。
- 崩溃一致性（Crash Consistency）要求重开时状态可解释。原子提交（Atomic Commit）让一组写入同时生效。失败原子性（Failure Atomicity）要求失败不留下部分变更。
- 至多一次（At-most-once）限制数量，允许零次。至少一次（At-least-once）需要最终能完成，允许重复。业务去重提供幂等性（Idempotency），即重放同一逻辑输入不会额外写一份结果。只有在范围、可达性和成功条件都说明后，才能讨论恰好一次（Exactly-once）。
- 重试预算（Retry Budget）限制结果未知（Unknown Outcome）时的再次调用。它不能让网络获得本地事务的语义。恢复耗时（Recovery Time）按进程启动至正式查询返回计算。
- 普通异常允许 catch、finally 和正常关闭继续运行。进程强杀能检验没有清理机会时的行为。两者均不能推断掉电、磁盘损坏或多主机写入时的结果。
