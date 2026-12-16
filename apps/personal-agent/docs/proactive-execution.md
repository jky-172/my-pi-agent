# 第 4 周 · 客户端离线后，谁来发现升级并决定提醒

用户确认「持续关注 example-sdk，只在移除我正在使用的 API 时提醒我」后关掉客户端。此时有两件事需要分别保证。

1. 服务再次看到同一条 Release 时，能认出之前已经接收的分析任务。
2. 用户打开收件箱时，提醒能指向一份已经提交的报告，并解释当时使用了哪条规则。

这分别对应下面的**入队提交**和**终态提交**。中间的分析可能耗时、失败或被重启打断，交给 Pi Durable 分阶段执行。长期委托如何生效见[订阅与确认](subscriptions.md)。

## 4.3 服务何时检查

[runService](../src/runtime/startup.ts) 先取得[单实例写入权](../src/runtime/instance-guard.ts)，注册正式任务 `personal.dependency-analysis` 并打开原库。Pi 的 [Harness 调度器](../../../packages/durable/src/harness/scheduler.ts)负责恢复已有任务。应用的 [scheduler](../src/scheduler/scheduler.ts) 负责按订阅发现新任务。两者通过 Durable 任务衔接，早期固定输入的 [reminder.ts](../src/reminder.ts) 不参与这条调用链。

### 重启时有两种进度

```mermaid
flowchart TD
    A["runService 打开同一数据目录"] --> B{"取得 owner.sqlite 写入权？"}
    B -->|否| X["退出，尚未打开业务库"]
    B -->|是| C["注册任务，Harness.open 打开 session.sqlite"]
    C --> D["恢复未完成任务，保留检查点与已提交证据"]
    D --> M{"有历史订阅且缺少显式授权函数？"}
    M -->|是| N["拒绝启动，关闭会话并释放写入权"]
    M -->|否| E["harness.resume 开启执行"]
    E --> F["Pi 按检查点执行任务"]
    E --> G["应用 await scheduler.start"]
    G --> H["首轮 tick 补查到期的 active 订阅"]
    H --> I{"发现符合条件的事件？"}
    I -->|是| J["按事件映射去重并提交新任务"]
    J -->|新增任务| F
    J --> K["首轮结束，启动周期扫描并进入 serve"]
    I -->|否| K
    F --> L["按权限查询已提交报告及收件箱"]
    K --> L
```

`harness.resume()` 开启执行后立即返回。原任务可能仍在分析，补查已能开始。**任务检查点**记录下一个分析阶段，**订阅位置**记录已经接收入队的发布进度。前者解决执行中断，后者帮助理解停机期间新增了哪些事件。重启无需等待老任务完成，也无需为错过的每个定时器刻度各发一次请求。

`serve` 回调代表整个服务的寿命。宿主应在服务关闭时结束它，单个客户端断开只结束对应请求。[前台入口](../scripts/start.ts)支持停止信号，但没有默认接通上游数据源。`withAgent` 单独使用时可在启用调度前检查库内状态，实验 E 用它制造「任务已入队，尚未执行」的重启点。

**恢复入口**。只要目录中有过已确认的订阅，重开时就用显式提供 `tools.authorize` 的 `runService`，并提供原任务需要的模型与传输函数。默认 `start` 和手动演示 CLI 会在启动调度前拒绝接管，返回 `subscription_host_required`。即使订阅已取消，过去入队的分析也可能还在等执行。Pi 的 [waitForTask](../../../packages/durable/src/harness/harness.ts) 自身也会唤醒整个会话。底层 `withAgent` 仅供受信宿主使用，直接调度前也要保证策略适用于整个会话。见 [D-022](../../../docs/DECISION_LOG.md)。

**在途撤权**。宿主保留传入的同一个 `tools` 对象，撤权时可替换其 `authorize` 或 `allowRepository` 函数使其返回 `false`。已创建的上下文会在下一个复检点读取新函数。已经发出的请求无法撤回，任务创建时冻结的工具上限仍有效。

### 从到期时间到触发事件

`tick()` 读取订阅快照，只选 `active && nextCheckAt <= now()`。`pollMs` 是服务扫描频率，默认 30 秒。`intervalMs` 是每条订阅自己的检查间隔。成功检查，包括没有新事件的检查，都会在提交时把 `nextCheckAt` 设为当前时间加间隔。到期只代表有资格执行，实际开始还要等一次扫描。

[连接器](../src/connectors/github-releases.ts)和[批次准备](../src/scheduler/release-check.ts)按以下顺序处理。

1. 复核项目、快照、包、登记仓库和读取权限。选定目标版本前 `targetVersion` 为空串，选定后逐个目标再次授权。每页请求前重查访问权。
2. 从第 1 页获取已登记仓库的 Releases，按 `Link` 中的 `rel=next` 判断是否继续。请求地址由宿主按页码构造，不跟随响应里的 URL 或重定向。每页最多 100 条、8 MiB，最多 10 页，整轮网络读取默认超时 30 秒。相同 ID 且各保留字段一致的重复记录合并，冲突记录使这轮失败。
3. 排除草稿、未发布、预发布、其他包以及不高于锁定安装版本的发布。无法识别的标签保留为证据缺口，不能成为升级目标。稳定版本的可能发布时间须与有效订阅时段相交。`startAt` 取本次委托的确认时间，取消后重新订阅有新起点。
4. 以发布时间的 Unix 毫秒升序排列，同一毫秒按数值 `releaseId` 升序。成功提交后，`cursor` 取旧位置和本轮最后一个新入队位置的较大者。同一 ID 后来编辑了发布时间也不改变首次接纳的位置。纯重复检查只更新调度信息，迟到的新 ID 可以入队且不会使游标回退。分析报告里的版本区间则按语义版本和 ID 排序，见 [fetchReleaseRange](../src/tools/fetch-release-range.ts)。

**为什么还要回扫旧页？** 假设上次接收了 `(10 点, 42)`，下一轮才出现 `(10 点, 41)`。只取大于游标的记录会漏掉 41。当前每次完整遍历可获取的页面，用持久化事件映射识别增量。41 若符合订阅时间范围且从未入队，仍会触发分析，游标保持在 42。上游编辑同一个 ID 的正文不会重开原任务。

**暂停期间怎么算？** 11 点暂停、12 点恢复，选择 `skip` 会保留左闭右开区间 `[11 点, 12 点)`。10 点半发布但迟到的事件仍可触发。`catchUp` 不新增跳过区间。两种恢复都把下次检查安排在恢复时刻。此前发布或跳过的版本仍可能是后续升级区间的证据。

**同秒内先后不明怎么办？** 用户在 `00:00:00.400` 确认。上游给出 `00:00:00.000Z` 时按毫秒比较，排除该发布。若只给出 `00:00:00Z`，则整秒都有可能，确认后还剩 600 毫秒。扣除确认前和已跳过的所有时段后，只要还有可用时间就入队。这样能保留暂停前或恢复后同秒的发布，也可能多接纳实际上不在有效时段的一条发布。排序和原始证据仍用上游时间。见 [D-024](../../../docs/DECISION_LOG.md)。

### 失败与退出

| 场景 | 行为 |
| --- | --- |
| 同一订阅检查重叠 | 进程内 `running` 集合避免同一调度器重复发起检查，提交时再验证状态，防止另一轮结果覆盖进度 |
| 不同订阅同时到期 | 各自启动异步检查，分别提交。先获取完整数据的订阅可先入队，整轮 `tick` 会等所有检查结束 |
| 第二页失败、限流、超时、第 10 页仍有下一页 | 整批放弃，游标不动。只在订阅仍未变化时另行提交 `lastError`、检查次数、连续失败数和下次时间 |
| 连续失败 | 下次延迟取订阅间隔和指数退避的较大者。退避从 1 秒开始翻倍，封顶 1 小时。每次到期只查一轮，成功后清除连续失败和错误 |
| 服务停止 | `stop()` 清除定时器，发出取消信号，等待在途检查结束。随后关闭 Harness 及其存储、观测库，最后释放守卫。注入的请求函数须响应取消信号 |

代价是每轮请求数随仓库历史增长，订阅数和事件映射增大也会抬高扫描成本。超过分页上限会持续失败并退避。分页期间上游仍能变化，短暂出现又被删除的发布可能永远看不到。时间精度和时钟偏差也会影响起点判断。当前只面向单实例、小规模订阅。

**面试追问**　服务重启时，怎样区分「没发现」与「已入队但没执行」？为什么仅靠最后一次发布时间会漏事件？可用[调度测试](../test/scheduler.test.ts)复查同毫秒乱序、失败页和取消，结合实验 B、F、J 核对无客户端执行、暂停和停机补查。

## 4.4 一次提交接收整批事件

如果先提交游标再创建任务，进程在两步之间退出可能留下没有任务的进度。反过来分两次提交，重开后又要判断已有请求和旧进度能否对应。这里把「所有事件已有任务」和「本次检查成功」放在同一个 Durable 提交里。

### 六个 ID 各自标识什么

| 标识 | 来源与唯一范围 | 保留语义 |
| --- | --- | --- |
| `subscriptionId` | 确认创建时生成的 UUID | 一次委托，修改偏好、暂停或恢复沿用，取消后新建会换 ID |
| `releaseId` | 登记上游返回的数值 ID | 标识发布事件，同一版本号不能替代它 |
| `analysisId` | 订阅生成 `event_<subscriptionId>_<releaseId>`，请求索引按用户隔离 | 关联一次逻辑分析，即时请求不能占用该格式 |
| `taskId` | Durable 在当前 Session 分配 | 执行、检查点、预算及恢复都用同一任务 |
| `reportId` | 成功终态的 `report-<taskId>` | 当前 Session 中一份已提交报告，失败任务没有正式报告 |
| `notificationId` | 仅 `notify` 分支生成 `notification-<taskId>` | 在所属用户收件箱中定位和标记已读，跳过和待核实没有此 ID |

业务幂等键为 `(subscriptionId, releaseId)`。同一用户的两个项目可以分别接收同一发布，同一订阅反复看到它只保留首次映射。`SubscriptionEvents` 按订阅存储 `releaseId → analysisId、taskId`，`Requests` 按用户和分析请求定位任务。

### 定时检查到原子入队

```mermaid
sequenceDiagram
    participant S as 应用调度器
    participant U as 已登记上游
    participant P as 本地快照
    participant T as Durable 提交
    participant D as session.sqlite
    S->>S: 选到期订阅，检查当前授权
    loop 按页码读取直到末页
        S->>U: 复核权限并请求一页
        U-->>S: 返回发布记录与分页信息
    end
    alt 任一页失败或越界
        S->>T: harness.commit 仅在状态仍有效时记录失败与退避
    else 读取完整
        S->>S: 查询已有事件，排序并筛选新目标
        S->>P: 核对项目锁定版本，保存区间快照
        S->>T: root.commit 提交整个批次
        T->>T: 重读订阅、配置修订号、检查状态与事件映射
        alt 检查已过期
            T-->>S: 丢弃旧结果
        else 仍可接收
            loop 每个未映射事件
                T->>T: admit 使用同一 Tx 创建任务、执行配置和映射
            end
            T->>T: 再查取消和授权，推进位置及下次时间
            T->>D: 一次写入整批变更
            D-->>S: 提交成功，任务可由 Pi 执行
        end
    end
```

**提交前**，[prepareBatch](../src/scheduler/release-check.ts)先在内存中检查每个新目标的授权与引用范围。订阅已绑定项目快照及安装版本，每个目标需要 `(installedVersion, targetVersion]` 内的稳定发布和无法识别的标签证据。任一目标超过 100 个引用就整批报 `release_limit`，此时尚未写入发布快照。已映射事件不再创建输入，其发布仍可作为新目标的证据。

整批预检通过后，逐次复核写入权限，共用区间里的同一份发布在这轮只写一次。[快照存储](../src/analysis/store.ts)先写文件再按 SHA-256 引用。文件系统和 SQLite 没有跨系统事务，写入中断或提交前订阅失效仍可留下无引用文件。恢复需要原库及其 `snapshots` 目录，不能用当前工作树静默替换缺失快照。

**提交内**，[commitBatch](../src/scheduler/scheduler.ts) 用 `tx.doc` 重读订阅。`revision` 能识别检查过程中发生的「暂停后立即恢复」。`attempts`、`nextCheckAt` 和游标则能识别刚完成但游标没动的另一轮检查。即使提交前已经查过映射，这里也重新判断。新事件调用[事务内 admit](../src/analysis/requests.ts)，由共享的 `createAnalysis` 调用 `tx.createTask`，最后再查授权。若某个目标已被撤权，即使草稿里创建了多个任务，抛错也会放弃整个提交。

即时入口 `submitAnalysis` 自己调用 `root.commit`，可以复用相同输入的旧请求。调度器直接向 `admit` 传入现有 `Tx`，避免嵌套提交。[Pi 的事务实现](../../../packages/durable/src/session/transaction.ts)禁止在任务表写入后再用 `tx.task` 读表。事件文档让混合新旧事件的批次能够查重，免去创建任务后再回查任务表。[SQLite 存储](../../../packages/durable/src/storage/sqlite/storage.ts)负责落库。

### 配置冻结、动态权限和独立预算

- [任务输入](../src/analysis/snapshots.ts)带项目与发布快照、目标版本、分析策略 `skillVersion`、提取器 `extractorVersion` 和可选模型配置。提示词版本 `promptVersion` 属于模型配置。`AnalysisRecords.trigger` 单独保存触发身份、用户规则副本及 `ruleVersion`。V1 入队后改为 V2，旧任务重启仍按 V1 判断。
- [执行策略](../src/analysis/execution.ts)保存创建时可用工具的上限，每个阶段只允许它和当前授权的交集。暂停或取消订阅阻止新任务，已接收任务继续按旧偏好执行。撤销项目、仓库或必要工具权限会阻止后续受限操作。撤权无法收回之前已发送的请求。
- 每个新 Agent 任务有独立的[预算记录](../src/agent/budget.ts)和绝对截止时间。宿主预读和模型请求的工具共享该任务的工具额度，模型尝试另计。调用前记录预留，中断后无法确认是否送达的尝试仍占额度。排队和重启不延长截止时间。重复事件沿用原输入、权限上限和预算余额，已经失败的任务也不会靠重复扫描重试。调度器的分页请求有独立上限，默认规则路径不调用模型。

**面试追问**　已有请求索引为什么还要事件映射？同一批第一条刚建任务，第二条撤权会留下什么？查看实验 D、E、I，并在[调度测试](../test/scheduler.test.ts)中核对整批回滚、重开后的旧任务和预算。

## 4.5 从升级影响到站内提醒

假设项目锁定 1.0.0，2.0.0 移除了 `example-sdk/legacy` 的 `parse`，2.1.0 只改文档。升级到 2.1.0 的完整报告仍应考虑 2.0.0。若直接按「区间内曾受影响」发送提醒，用户会为同一移除收到两条消息。

[正式分析任务](../src/analysis/task.ts) 先读取依赖和发布区间，提取变更、定位静态命名导入、评估影响，最后进入 `finalize`。可选的 [Pi Agent Core](../../../packages/agent/src/agent.ts) 负责模型和工具循环，[宿主核验候选及覆盖](../src/analysis/agent-phase.ts)，再进入同一个影响判断和提交阶段。模型没有写入收件箱的工具。

[影响评估](../src/analysis/impact.ts)覆盖整个升级区间。[提醒判定](../src/inbox/decision.ts)还要求触发 ID 和目标版本对应，并在该次发布里逐条查找上游路径、导出名及项目导入都匹配的变更。只取首个符合规则的命中。上例中的文档发布缺少可分类变更，进入 `unclassified_release` 待核实。若后一个发布可以完整核验但只有旧发布命中，则跳过并记录 `historical_change`。

| 条件 | 最终可见结果 |
| --- | --- |
| `affected` 且本次发布有符合冻结规则的变更 | 保存报告，`notify` 创建一条未读提醒 |
| 仅历史发布命中，或本次变更类型不符合规则 | 保存报告，`skip` 保留原因 |
| `not_found` | 保存报告并跳过，只表明已覆盖的静态命名导入未命中 |
| `uncertain` | 保存报告，`review` 进入待核实，不计入未读提醒 |
| 撤权导致阶段失败、输出截断、预算耗尽等 | 记录任务失败原因，无正式报告或确认提醒 |
| 即时分析或手动复核 | 无订阅触发信息，成功只保存报告 |

### 证据门槛与数据源

沿用[阶段 3.4 的结论](../experiments/quality/report.md)。只有 `path_verified` 才能用于确认命中。`symbol_only` 只能给候选，`insufficient` 表示证据不足。不能用项目里的导入路径补写上游缺失的路径。扫描不完整、仅有 PR 链接、模型漏看发布或输入上下文被截断都不能证明安全。模型输出截断按失败处理，区别于有报告的待核实。

- **固定证据**。`source: "offline"` 仅用于 `synthetic/` 仓库，通过 `scheduler.offlineRequest` 注入本地分页响应。只有该来源及 `versionHistory: "fixture"` 等条件同时满足，才允许订阅确认影响。默认跑规则，主动任务的模型选项只允许 Faux，宿主还需提供 `tools.resolveModel`。
- **真实来源**。宿主负责认证、项目授权、登记仓库和显式注入 `tools.githubRequest`。调度器从 GitHub 读取后固定快照。分析阶段 `maxPages: 0`，只回放快照，保留 `origin: "github"`、原仓库授权和 `unverified_collection` 缺口。即使文字和路径吻合，也只能待核实或失败。离线测试用模拟响应覆盖该分支，不构成真实上游无人值守验收。

实验 G 用公开开发项目对照根入口与 `example-sdk/legacy`。`parse as parseLegacy` 按原导出名 `parse` 匹配，显示时保留本地别名。提醒文件、行号、原文和链接从[实际命中记录](../src/inbox/notifications.ts)取得。当前核实的 `breaking` 和 `removal` 均定为高影响，满足所有支持的最低等级。实验 C 用变更类型区分用户偏好，降低门槛不会提升证据等级。

### 报告、提醒和终态同步提交

```mermaid
sequenceDiagram
    participant A as 正式任务 finalize
    participant T as TaskRuntime.commit
    participant D as session.sqlite
    participant U as 已认证用户
    A->>A: 校验快照，在提交外构建报告和决策
    A->>T: 开始一次终态提交
    T->>T: 暂存 AnalysisRecords.report
    opt 订阅任务
        T->>T: 暂存 Inbox 条目及 decision 和原因
    end
    alt 最后复核权限通过
        T->>D: 报告、适用的收件箱条目和 completed 一起提交
        U->>D: 通过宿主按当前授权查询
        D-->>U: 报告、提醒或待核实
    else 提交前撤权
        T-->>A: 抛错，放弃全部草稿
        A->>D: 另一次 runtime.commit 记录 failed
    end
```

[Pi 的 TaskRuntime](../../../packages/durable/src/harness/scheduler.ts)将回调返回的任务终态和文档修改放进同一提交。若改成监听完成事件再写提醒，进程可能在报告提交后、写提醒前退出。当前保证限于同一库内的站内记录。没有外部邮件、短信或消息投递，也不能据此推断外部服务只会收到一次请求。

[收件箱接口](../src/inbox/notifications.ts)按已认证用户读取 `list`、`get`、`unreadCount`、`pending`、`history`，用 `report(ownerId, reportId)` 追到报告。`markRead` 在提交内再次检查权限并把 `read` 置为真。历史查询也复核项目、快照、仓库和必要工具授权，涉及使用位置查询的证据还需要 `find_symbol_usage` 权限。已撤权用户不能凭旧 ID 继续取证。

**面试追问**　为什么一份 `affected` 报告可以没有提醒？为什么 `inbox_drafted` 出现了仍可能看不到提醒？结合实验 C、G、H、I 和[收件箱测试](../test/inbox.test.ts)核对历史变更、授权撤销和失败分支。

## 怎么从一次检查追到一条提醒

1. 宿主的 `scheduler.onCheck` 接收本轮观测。比较 `scheduledAt`、`startedAt` 和 `endedAt`，查看 `before`、`after`、`pages`、`fetched`、`duplicates`、`created`。`created.length` 表示本次成功新建的任务数。旧结果被丢弃时标记 `stale`，检查失败可见错误代码。回调本身不持久化。
2. 用 `created` 中的 `taskId` 或 `analysisId` 调用 `agent.traceTask(ownerId, taskId)` 或 `agent.traceAnalysis(ownerId, analysisId)`。[轨迹汇总](../src/analysis/trace.ts)关联规则和策略版本、预算、工具、阶段、恢复次数、影响、决策和报告 ID。`decision.kind === "notify"` 时可取 `notificationId`。受信宿主内部的 `lookupAnalysis` 含原始证据，不能直接暴露给客户端。
3. 恢复只依赖 `session.sqlite` 的任务、检查点、业务文档及其引用的快照。[Chord 观测库](../src/runtime/telemetry.ts) `trace.sqlite` 只保存筛选后的阶段事件。`report_drafted` 和 `inbox_drafted` 在提交前发出，看到草稿事件不能证明事务成功。观测缺失也不能当成工具调用数为零。`owner.sqlite` 只负责写入权。
4. [业务轨迹](../src/analysis/trace.ts)按 Durable 终态解释 `reason` 和 `termination`。`faulted` 只有在结构化错误明确标记 `restart_limit` 时才显示重启超限，其他故障显示 `task_faulted`。`orphaned` 保留 `missing_task`、`task_too_old` 和 `migration_failed` 三种原因，其他情况显示 `task_orphaned`。轨迹不会转发原始异常消息或附加诊断数据。

从仓库根目录运行下列命令。实验 B 使用真实服务入口和短周期定时器，确认后只修改本地上游，直到终态提交才查询收件箱。其他场景可通过注入时钟和 `tick()` 控制检查位置。实验 J 验证正常重开与补查，强制终止、反复注入故障和恢复耗时分布留待第 6 周。

```powershell
npm run test:scheduler --workspace apps/personal-agent
npm run test:inbox --workspace apps/personal-agent
npm run test:proactive --workspace apps/personal-agent
npm run demo:proactive --workspace apps/personal-agent
```

输入和独立预期见[实验场景](../scripts/proactive-cases.ts)，统计方式见[汇总脚本](../scripts/proactive.ts)，本轮实测见[验收报告](../experiments/proactive/report.md)和[逐项结果](../experiments/proactive/results.json)。固定样本可验证提交语义，不能证明生产数据上的遗漏率或误报率。
