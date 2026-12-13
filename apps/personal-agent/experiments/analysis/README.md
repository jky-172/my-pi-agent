# 2.2 依赖升级分析如何从上次提交继续

用户要把 `example-sdk` 从 `1.0.0` 升到 `2.0.0`。如果变更提取已经提交，查项目用法时进程退出，重开后应看到三条证据和 `{ "phase": "find_usage" }`。即使客户端没收到响应，同一请求也只关联一个任务和一份成功报告。

[首批实测](2026-12-13T09-29-39.743Z/report.md) · [追加三轮对照](2026-12-13T09-30-32.475Z/report.md) · [逐进程记录](2026-12-13T09-30-32.475Z/results.json) · [决策 D-011](../../../../docs/DECISION_LOG.md#d-011-即时分析用任务-id-关联证据按用户和请求去重)

## 在 PowerShell 复现

在仓库根目录运行。沿用[应用安装与构建说明](../../README.md)，本机使用 Node 24.23.0、SQLite 3.54.1、Durable 1.8.0。离线运行，无需密钥。使用新的本地目录，避免与常驻服务争用同一个守卫。

```powershell
$data = Join-Path $env:TEMP ("pi-analysis-" + [guid]::NewGuid())
npm run analysis --workspace apps/personal-agent -- $data create learn-22 project-b
npm run analysis --workspace apps/personal-agent -- $data status learn-22
npm run analysis --workspace apps/personal-agent -- $data checkpoint learn-22
npm run analysis --workspace apps/personal-agent -- $data resume learn-22
npm run analysis --workspace apps/personal-agent -- $data evidence learn-22
npm run analysis --workspace apps/personal-agent -- $data report learn-22
npm run analysis --workspace apps/personal-agent -- $data create learn-22 project-b
npm run analysis --workspace apps/personal-agent -- $data resume learn-22
```

[命令入口](../../scripts/analysis.ts)固定用户 `demo`，请求 ID 为 `learn-22`。`create` 冻结当前夹具，只入队，方便观察 `pending/read_dependency`。`status`、`checkpoint`、`evidence`、`report` 不启动调度，打开库本身会做崩溃恢复整理。`resume` 启动这个库的所有可运行任务，等待指定任务，向标准错误打印阶段事件，向标准输出打印结果。已完成时检查点为 `null`。本机首次得到任务 8，重复提交返回原 `report-8`，最后一次恢复没有阶段事件。跨库 ID 可能相同。

服务启动时 [runService](../../src/runtime/startup.ts#L36) 会自动恢复，无需重新执行 `create`。命令行每次都经同一个守卫，服务持锁时命令以 2 退出。手动演示会保留 `$data` 供查看，自动实验只清理自己创建的临时库。

```powershell
npm run test:analysis --workspace apps/personal-agent
npm run demo:analysis --workspace apps/personal-agent -- 1
npm run demo:analysis --workspace apps/personal-agent -- 3
```

每次 `demo:analysis` 都先跑主实验，数字指定随后追加的成对对照轮数。脚本先保存计划，每例结束更新带 UTC 时间的 `report.md` 和 `results.json`，失败或未完成项也保留。用下面的命令核实追加批的 J 案例。换成本机新输出目录即可复查自己的运行。

```powershell
$run = Get-Content apps/personal-agent/experiments/analysis/2026-12-13T09-30-32.475Z/results.json -Raw -Encoding UTF8 | ConvertFrom-Json
$j = $run.trials | Where-Object id -eq J
$j.attempts | ForEach-Object {
    $_.message.observation.trace | Where-Object kind -eq phase_started | Select-Object phase,restarts,taskId
}
$j.attempts[1].message.observation.before | ConvertTo-Json -Depth 12
$j.final.report | ConvertTo-Json -Depth 8
```

检查三件事。第二个进程提交请求数 `submissions` 为 0。调度前 `before.evidence` 已有前三项。合并两段 `phase_started` 后，只有 `find_usage` 出现两次。想看相反情形，把 J 换成 C，提取计算完成但未提交，第二次必须再提取。

## 任务里究竟存什么

持久化执行（Durable Execution）把能继续工作的最小状态写进存储。进程重启会重新调用阶段函数，局部变量、调用栈和未返回的 Promise 都会丢失。任务状态机明确规定当前位置、允许的转移和终点。Agent Loop 负责一次分析中模型如何选择工具、消费结果、继续推理。这里用确定性代码，暂时没有模型循环。

| 数据 | 位置和生存期 | 选择理由 |
|---|---|---|
| Task Input | [AnalysisInput](../../src/analysis/snapshots.ts#L33)，创建后由任务记录保留 | `ownerId`、`analysisId`、`projectId`、`packageName`、`targetVersion`、项目和发布快照摘要、`inputVersion=1`、`skillVersion=static-imports-1`、`extractorVersion=rules-1`。已安装版本从锁文件读取。即时分析没有订阅规则，省去 `ruleVersion` |
| 原文 | `$data/snapshots/<sha256>.json` | 项目封装元数据、锁文件和源码。每份发布记录独立保存。摘要相同复用文件，重开后按摘要定位 |
| Checkpoint | [Checkpoint](../../src/analysis/task.ts#L21)，可运行状态的一部分 | 以 `phase` 区分的 TypeScript 联合类型，只有下一阶段名。任务 ID 已能定位所有证据，无需重复带上数组和原文 |
| 结构化证据 | [AnalysisRecords](../../src/analysis/task.ts#L61)，Session 文档族按 `String(taskId)` 分开 | 顺序追加五种带 `kind` 的证据。引用形如 `8/extract_changes`。读取时校验证据次序与阶段，避免漏项或错用别的任务的结果 |
| 最终报告 | 同一成员的 `report` | 一个任务一个报告位置。含版本区间、快照、策略、提取器、结论与证据引用。终态后仍可按用户和请求查询 |
| Task Result | `state.outcome.result` | 成功回执含用户、请求、任务和报告 ID、策略版本、影响判定和证据引用。执行状态统一由 Durable 维护 |
| 业务幂等索引 | [Requests](../../src/analysis/requests.ts#L16)，另一个 Session 文档族 | 每个用户和请求 ID 对应一个 taskId。比较时读原任务输入，不再保存输入副本 |
| 临时对象与日志 | 内存、标准错误或实验记录 | 正则匹配、解析对象、耗时和故障探针可丢失，不参与调度 |

**为什么文档选 Session 作用域？** [文档的 scope、history 和 fork](../../../../packages/durable/src/types.ts#L45) 决定生命周期和分叉语义。只有对话级文档选择 `latest` 或 `rewindable`，分叉可按配置继承当前值、初值或可回溯的历史值。任务级文档会在[终态事务中退役](../../../../packages/durable/src/session/transaction.ts#L1020)。这里报告随本地 Session 保存，不随对话分叉复制，也不依赖任务结束后的检查点。`defineDoc` 定义单例，`defineDocFamily` 用同一定义按键寻址。`checkpointWhen` 控制文档何时写完整基底，与业务任务检查点无关。

**为什么检查点保持小？** 状态转移提交完整的新状态。反复携带源码和历史发布文本会放大写入，任务结束后又失去查询位置。对话历史适合给模型提供上下文，摘要、重置或分叉都可能改变可见内容。对话里的一句“已分析”无法证明证据与业务状态同批落库。

**输入如何固定？** [freezeInput](../../src/analysis/snapshots.ts#L64) 只读白名单夹具，不读取 `dataset/manifest.json` 的答案、场景或规则。先写临时文件再改名，之后才提交任务。每次读取检查 UTF-8 和摘要，按需校验结构、项目、包、来源、版本与时间，发布报告前再核对原始引用。更改外部源不会影响旧任务。相同版本标识必须对应相同实现，目前只支持一套版本，未知版本拒绝执行。未来升级须保留旧实现或显式迁移，不能把新代码沿用为旧版本。

文件与 SQLite 没有跨介质事务。提交前崩溃可能留下无引用文件，备份和迁移必须带上快照目录。哈希用于检测内容变化，不解决恶意替换整个数据目录或机器断电。CLI 的 `create` 会重新冻结当前源并比较，恢复和查询只依赖已有记录及固定快照。

## 一次请求如何变成一次执行

[defineTask](../../../../packages/durable/src/tasks.ts#L5) 校验名称并包裹定义。[TaskDefinition](../../../../packages/durable/src/types.ts#L372) 要求版本、初始状态、覆盖全部阶段的处理函数和取消处理。定义是运行时代码，进程每次在 [Harness.open 前注册](../../src/runtime/startup.ts#L67)。真正创建记录时 [tx.createTask](../../../../packages/durable/src/session/transaction.ts#L503) 执行一次 `initial(input)`，生成 ID，保存 `pending` 和首个检查点。重开已有任务不会再执行 `initial`。

[原生 requestId](../../../../packages/durable/src/harness/submissions.ts#L230) 在对话提交路径按 conversationId 查 submission。[tx.createTask](../../../../packages/durable/src/types.ts#L1063) 没有这个选项。应用在 [root.commit](../../src/analysis/requests.ts#L37) 中读取用户与请求对应的索引，键用用户 ID 长度界定两段。首次提交创建任务、空证据文档、映射。并发提交由同一 Session 的提交队列依次处理。

- **相同键、相同输入** 带回原任务 ID。已完成时还带回原报告 ID。失败、取消后也保留原记录。
- **相同键、输入不同** [逐字段比较](../../src/analysis/snapshots.ts#L93)，包括有序的发布引用与版本，返回 `request_conflict`。不会修改旧任务。
- **换用户或请求 ID** 可以创建新任务，证据按任务隔离。这里的用户 ID 表示归属，尚未接入身份认证。
- **幂等性** 指重复处理同一业务请求仍得到同一业务结果。守卫挡住第二个进程，挡不住同一进程中的八个请求。业务索引也无法让两个 Harness 安全地同时写同一数据库。

[TaskRecord](../../../../packages/durable/src/types.ts#L739) 保留原输入。[TaskState](../../../../packages/durable/src/types.ts#L686) 表示执行进度。[TaskOutcome](../../../../packages/durable/src/types.ts#L649) 表示终态。下图聚焦业务路径，取消和失败可发生在任何活动阶段。

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> running : resume 按保存的 phase 继续
    state running {
        [*] --> read_dependency : 新任务
        read_dependency --> load_releases : 锁定版本
        load_releases --> extract_changes : 发布引用
        extract_changes --> find_usage : 结构化变更
        find_usage --> assess_impact : 导入位置
        assess_impact --> finalize : 影响判定
    }
    running --> pending : 中断重开 保留原阶段
    finalize --> completed : 报告与成功终态
    running --> failed : 业务错误
    running --> aborted : 取消处理
    running --> faulted : 未捕获异常或连续无进展达上限
    completed --> [*]
    failed --> [*]
    aborted --> [*]
    faulted --> [*]
```

### 六个阶段与安全重放

Phase 是执行工作的函数，Checkpoint 是下一次调用哪个函数所需的数据。拆分依据是能否独立复用、能否明确失败位置，以及是否存在必须验证的提交边界。保留独立的影响判定，报告提交失败时可直接使用已确定的结论。解析 JSON、算摘要等小操作不再单独切阶段。

| 阶段 | 提交前的计算及来源 | 同一次提交保存 | 未提交就中断时 |
|---|---|---|---|
| `read_dependency` | [锁文件](../../src/analysis/snapshots.ts#L183)确定 `node_modules/example-sdk` 版本，检查升级方向 | 依赖证据 + `load_releases` | 重读冻结项目 |
| `load_releases` | [核对发布来源](../../src/analysis/snapshots.ts#L202)，过滤 `(installed, target]`，要求目标发布存在 | 发布 ID、链接、引用 + `extract_changes` | 重读冻结发布 |
| `extract_changes` | 用 [1.2 提取器](../../src/extraction.ts)处理选中原文 | 变更类型、路径、导出名、原文片段及位置、证据等级 + `find_usage` | 同版本重新提取 |
| `find_usage` | [夹具导入适配器](../../src/analysis/impact.ts#L23)读取冻结源码 | 文件、行号、路径、导出名、别名、扫描完整度 + `assess_impact` | 重查冻结源码 |
| `assess_impact` | [判断逻辑](../../src/analysis/impact.ts#L43)比较上游路径和导出名与下游导入 | 结论和理由 + `finalize` | 只重算已提交证据 |
| `finalize` | 验证引用并生成报告与回执 | 同一文档的 `report` + `terminal/completed` | 先查终态，未完成才重进 |

项目 A 直接从 `example-sdk` 导入 `parse`，本轮仅移除 `example-sdk/legacy` 的 `parse`，所以没有发现匹配。项目 B 从子路径导入并重命名为 `parseLegacy`，因此命中。符号相同但上游没写路径，只能列为候选。证据不足、节选或不支持的导入语法保守返回 `uncertain`。多条变更中有未决证据时也采用保守结论，暂不实现完整策略评测。

1.2 的五条真实 `execa` 发布没有配对的下游项目。[离线测试](../../test/analysis-input.test.ts)复读这批原文，提取到十条证据不足的变更。完整任务使用 1.3 的项目及发布夹具和同一提取器，另验证真实 `yaml` 节选。范围限稳定版 `X.Y.Z` 和演示用单行静态命名导入。`not_found` 只表示给定覆盖范围内未发现匹配。

## 为什么一次提交可以保护两种数据

原子提交（Atomic Commit）让一组写入一起生效或一起不生效。先推检查点后写证据，崩溃可能让下一阶段读不到输入。先写证据后推检查点，则可能重复追加。最终步骤同理，先标完成会留下没有报告的成功任务，先发布报告会给重试留下重复发布窗口。

```mermaid
sequenceDiagram
    participant U as 调用方
    participant A as Personal Agent
    participant H as Durable
    participant D as session.sqlite
    U->>A: 提交用户、请求 ID 和项目
    A->>A: 冻结原始输入并固定版本
    A->>H: root.commit 读取请求索引
    alt 第一次创建
        H->>D: 同一事务写请求映射、任务、空证据
    else 相同请求且输入一致
        H->>H: 比对原输入，复用任务
    end
    H-->>A: 返回待执行的任务 ID
    A->>H: resume
    loop 五个取证与判断阶段
        H->>A: 按 checkpoint.phase 调用阶段
        A->>H: snapshot 读取已提交证据
        A->>A: 在提交外完成计算
        A->>H: runtime.commit 修改文档草稿并返回新状态
        H->>D: 同一事务保存证据和下一检查点
        D-->>H: 已提交
    end
    H->>A: finalize
    A->>A: 核对快照并组装报告
    A->>H: runtime.commit 写报告并返回成功终态
    H->>D: 同一事务保存报告和终态
    H-->>A: waitForTask 得到回执
    A-->>U: 按业务 ID 返回报告
```

源码可以沿这条调用链阅读。

1. [阶段入口](../../src/analysis/task.ts#L153) 先用 `runtime.snapshot` 读已提交文档，检查上游证据，再执行本地计算。当前每项证据只有该任务写入。网络、模型和扫描都应留在提交外。
2. [TaskRuntime.commit 契约](../../../../packages/durable/src/types.ts#L285) 要求在提交队列中重新读取任务。调用已失效、准备关闭、已达终态或正常执行遇到取消标记等情况下可以拒绝。回调里只使用 `tx`，调用另一个排在自己后面的 Session 读取可能一直等不到结果。
3. [应用回调](../../src/analysis/task.ts#L198) 用 `tx.doc` 修改草稿并返回新状态。[调度器](../../../../packages/durable/src/harness/scheduler.ts#L2849) 在同一个 `tx` 上调用 [#commitState](../../../../packages/durable/src/harness/scheduler.ts#L2581)。返回的是完整替换状态，有状态更新时立即持久化。本任务没有普通子任务，因此可直接进入 `terminal`。仍有普通子任务时框架可能先进入 `completing`。
4. [SQLite Storage](../../../../packages/durable/src/storage/sqlite/storage.ts#L161) 将这批写入放入同一数据库事务。[集成测试](../../test/analysis.test.ts#L27) 通过 [observeCommits](../../../../packages/durable/src/types.ts#L1294) 捕获实际发布，逐批断言含分析文档的 7 次提交。一次创建，五次证据推进，一次报告终结。调度器预留任务等内部提交另计。
5. [查询](../../src/analysis/requests.ts#L59) 先解析稳定映射，在同一提交队列位置读取任务和对应文档。草稿只在回调中有效，所以返回脱离草稿的 JSON 值。

**退出位置决定重放范围。** 阶段未开始就执行保存的阶段。开始了或计算完但尚未提交，内存结果丢失，重做该阶段。回调里已改草稿仍然可以全部丢失。SQLite 正在提交、进程未收到结果时，两种完整状态都有可能，重开后以实际记录为准。提交成功便继续下一阶段。终态已持久化则直接查报告。案例 E 在回调返回前强杀，未覆盖 SQLite 写盘指令中间的断电。

## 案例 J 逐步调试

[追加批的原始记录](2026-12-13T09-30-32.475Z/results.json) 中，用户 `demo`，请求 `upgrade`，任务 ID 8。旧进程 PID 为 5324，新进程 PID 为 3336。

```mermaid
sequenceDiagram
    participant P as 实验父进程
    participant O as 旧进程
    participant G as owner.sqlite
    participant D as Durable 与 session.sqlite
    participant N as 新进程
    O->>G: BEGIN IMMEDIATE 取得写入权
    O->>D: 第三次阶段提交，保存变更和 find_usage
    O-->>P: IPC 通知 find_usage 已进入，阻塞在探针
    P->>O: 强制终止测试子进程
    Note over O,G: 进程退出，系统回收写锁
    P->>P: 等待旧进程退出
    P->>N: 原目录启动，不再提交请求
    N->>G: 取得写入权
    N->>N: 注册相同任务定义
    N->>D: Harness.open 重开存储
    D->>D: running 转 pending，保留 find_usage
    D-->>N: 原任务 8、三项证据、restarts 为 1
    N->>D: resume
    D->>N: 从 find_usage 入口重放
    N->>D: 提交用法证据和 assess_impact
    N->>D: 提交判定证据和 finalize
    N->>D: 一次提交 report-8 和 completed
    N->>D: 关闭 Harness
    N->>G: 释放守卫
```

| 步骤与建议断点 | 此时能观察到什么 |
|---|---|
| 1. [注册和创建](../../src/analysis/requests.ts#L52) | `initial` 选定 `read_dependency`。项目摘要以 `b076dbb1` 开头，发布摘要以 `c6b689b4` 开头。第一次提交后的证据列表为空 |
| 2. [阶段分派](../../../../packages/durable/src/harness/scheduler.ts#L2344) 和 [证据写入](../../src/analysis/task.ts#L201) | 任务先后保存锁定的 `1.0.0`、发布 200、带 `path_verified` 的移除记录。第三次提交后的检查点为 `find_usage` |
| 3. [子进程的同步探针](../../scripts/analysis-attempt.ts#L22) 与 [父进程强杀](../../scripts/analysis-experiment.ts#L141) | 旧进程已进入第四阶段，读到前三项证据，尚未执行导入匹配。进程被终止，没有运行取消回调，也没有写 `failed`。磁盘仍保留 `running/find_usage` |
| 4. [守卫](../../src/runtime/instance-guard.ts#L10) 和 [启动入口](../../src/runtime/startup.ts#L48) | 新进程先获得 `owner.sqlite` 写入权，注册相同定义，再打开原 `session.sqlite`。守卫文件仍在，禁止删锁抢占 |
| 5. [Harness.open](../../../../packages/durable/src/harness/harness.ts#L609) → [Scheduler.open](../../../../packages/durable/src/harness/scheduler.ts#L493) | 扫描活跃任务。上次的 `running` 转回 `pending`，保留检查点，`restarts` 从 0 到 1。此时业务阶段还没有运行 |
| 6. [恢复前读取](../../scripts/analysis-attempt.ts#L42) → [resume](../../../../packages/durable/src/harness/scheduler.ts#L529) | 复查原任务和三条证据，然后启动调度。`resume` 只启用调度，`waitForTask` 等待终态。没有再次创建任务或重算前三个阶段 |
| 7. [用法匹配](../../src/analysis/impact.ts#L23) → [结论](../../src/analysis/impact.ts#L43) | `src/index.ts` 第 1 行从 `example-sdk/legacy` 导入 `parse as parseLegacy`，路径和上游名一致。提交用法后进度改变，连续重启计数清零。再提交 `affected/high` 和 `finalize` |
| 8. [报告草稿和终态](../../src/analysis/task.ts#L204) → [关库后重开核验](../../scripts/analysis-experiment.ts#L209) | 恢复后只有 `find_usage → assess_impact → finalize` 三次调用。原库中一个任务、一份 `report-8`、五条证据。结果含 `exact_match` 和源码位置，终态不再有检查点 |

手动单步优先调试 `scripts/analysis.ts` 的 `create` 和 `resume`，不受故障实验父进程 30 秒看门狗的限制。案例 J 的探针停在阶段入口，观察到的两次阶段开始不代表完成过两次导入扫描。

## 失败、取消、崩溃和可观测性

| 情况 | 对外语义与处理 |
|---|---|
| 非法请求、额外字段、未知版本、不同输入复用同一业务键 | 入队前拒绝 `invalid_input` 或 `request_conflict`，不创建另一任务。源文件在冻结前缺失时也没有任务可恢复 |
| 分析得出 `affected`、`not_found` 或 `uncertain` | 都是 `terminal/completed`，报告保留理由和证据。缺路径可以返回候选位置 |
| 任务执行中依赖不存在、快照丢失或损坏、证据顺序不符 | [显式提交失败](../../src/analysis/task.ts#L188)，错误码为 `dependency_not_found`、`snapshot_missing`、`snapshot_invalid` 或 `evidence_missing`，非法版本方向为 `invalid_input`。保留阶段、用户、请求、任务、已有引用、消息和 `retryable:false`。修复后换请求 ID 分析 |
| 主动取消 | `abortTask` 请求取消，框架调度 [abort 处理](../../src/analysis/task.ts#L149) 提交 `aborted`。已提交证据保留 |
| 未捕获的阶段异常或无有效进度 | 框架仍在运行，能按[调度器契约](../../../../packages/durable/src/harness/scheduler.ts#L2540)记录 `faulted`。这与明确提交的业务失败分开 |
| 整个进程退出 | 等待下一次打开和调度。连续无状态进展的运行中断达到 [默认 5 次](../../../../packages/durable/src/harness/agent.ts#L61)，自定义任务在[再次预留时](../../../../packages/durable/src/harness/scheduler.ts#L2016)会被判 `faulted`。改变状态会清零，正常关闭不累计，G 在不同位置中断三次，四次进入的计数为 0、1、1、1 |

[pi.durable.phase](../../../../packages/durable/src/harness/telemetry.ts#L77) 已定义任务、阶段、是否重开后首次调用和结果等观测字段。精确停在计算后、草稿写入后等业务边界还需要 [AnalysisTrace](../../src/analysis/task.ts#L43)。记录 `phase_started`、`computed`、`report_drafted`、`committed`、`failed`，附 ISO 时间、耗时、业务键、任务 ID、连续重启计数、证据引用以及下一阶段、结论或错误码。

`restarts` 并非累计恢复次数。刚创建就中断的 `pending` 恢复也可能为 0。实验结合进程、提交次数、调度前快照及事件统计，保存情况以重新打开后读到的任务与文档为准。日志可能在提交之后、送达之前丢失。应用不从日志重建进度，不依赖遥测后端。

## 实验与可写进简历的数据

[父进程](../../scripts/analysis-experiment.ts#L96) 复用 2.1 的[子进程启动、看门狗与清理](../../scripts/experiment-child.ts)，每例独立临时目录。子进程到达指定事件后发出 IPC 消息，用 `Atomics.wait` 同步停住。父进程核对事件与阶段，向自己的子进程发出 `SIGKILL`，等退出后再启动下一进程。没有以固定等待时间推测进度。结束后再次通过守卫开库，核对任务、快照、证据前缀、报告与结果。

| 案例 | 中断点或输入操作 | 每批实测 |
|---|---|---|
| A | 正常运行 | 五条结构化证据，一份可追溯的报告 |
| B | 创建已提交，未开始第一阶段 | 同一 ID 从 `read_dependency` 继续 |
| C | 提取已计算，尚未提交 | 复用两条，重进提取 |
| D | 提取已提交，未开始查用法 | 复用三条，直接查用法 |
| E | 已写报告草稿，回调尚未返回 | 无报告，`finalize` 重跑一次 |
| F | 报告与终态提交后，客户端未获响应 | 重开即终态，零阶段调用，重提返回原报告 |
| G | 依赖提交后、提取提交后、报告草稿三次中断 | 同一任务，进度没有倒退，报告一份 |
| H | 提取后修改临时副本中的源码 | 旧任务仍为 `affected`，新请求为 `not_found` |
| H2 | 提取后删除临时项目快照 | `failed/snapshot_missing`，保留三条证据，零报告 |
| I | 同实例并发提交八次 | 八个回执指向同一任务，一份报告 |
| J | 进入 `find_usage` 后 | 原任务重进第四阶段，复用三条证据 |

**两批分开报告。** [首批](2026-12-13T09-29-39.743Z/report.md)和[追加批](2026-12-13T09-30-32.475Z/report.md)各执行 11 个主案例，其中 8 个正向恢复、1 个正常、1 个预期业务失败、1 个并发去重。每批正向恢复 8/8，强杀边界 10/10，G 的三次中断属于同一个案例。H2 的一次强杀单独统计，不进入正向成功分母。两批主实验均未观察到超时、漏命中、重复任务、重复报告或已提交证据丢失。每批有 4 次未提交阶段重进，分别是 C、E、G、J。按同一任务同一阶段去重，每批正向恢复确认复用 21 条证据。两批使用同一组故障类型，不能当作 16 种故障，也不能估算生产成功率。

**成对对照。** 双方均在第三个阶段提交后强杀。A 组从另一个空目录重新创建任务，B 组用原库恢复，逐对比较冻结输入、完整证据和影响结论。计数覆盖两个进程，取自实际阶段开始事件，不含单独的摘要复核和重复读取快照字节。报告数按最终执行库统计。

| 每轮的业务操作 | 从头执行 | 检查点恢复 |
|---|---:|---:|
| 读取锁定版本 | 2 | 1 |
| 加载发布区间 | 2 | 1 |
| 提取变更 | 2 | 1 |
| 查询用法 | 1 | 1 |
| 重复阶段 | 3 | 0 |
| 复用证据 | 0 | 3 |
| 最终报告 | 1 | 1 |

| 从拉起第二个进程到收到关库后完成消息 | 从头执行 ms | 检查点恢复 ms |
|---|---:|---:|
| 首批 1 | 1205.99 | 1286.96 |
| 追加 1 | 1219.46 | 1166.88 |
| 追加 2 | 1230.27 | 1129.21 |
| 追加 3 | 1146.15 | 1165.63 |

两轮快、两轮慢。计时包含 Node 冷启动、守卫、开关库和基线的重新建任务。样本小，顺序固定，没有网络或模型。能证明减少了重复的业务阶段，不能声称提速或节省多少模型费用。

**简历表述建议**

> 基于 Pi Durable 和 SQLite 实现六阶段依赖升级分析。在 Windows 本地两批实验中，16 次正向恢复运行覆盖 20 次强制终止，未观察到重复任务、重复报告或已提交证据丢失。四组成对实验中，变更提取提交后中断的重复执行阶段均从 3 个降至 0 个。

## 接入模型前要掌握的边界

**重放安全性** 指同一阶段因不确定是否执行成功而再次运行时，能控制结果和副作用。本轮仅依赖固定快照与已提交文档。将来一旦服务端成功、客户端来不及保存回执就退出，恢复时仍可能再次调用。

| 语义 | 具体含义 |
|---|---|
| At-most-once，至多一次 | 每个用户和请求键最多关联一个任务，一个任务至多一份已提交的报告。失败或取消可能是零份。若外部调用见到未知结果就放弃，可能漏执行 |
| At-least-once，至少一次 | 在持续重启且最终能取得进展的前提下，尚未提交的阶段可能执行多遍。重启上限、取消或永久故障都会限制最终成功，不能承诺必达 |
| Exactly-once，恰好一次 | 对成功任务，单写入者、业务去重和终态共同提交使同一库中恰好可见一份报告。无法推出代码只运行一次或外部系统只扣一次费 |

[`runtime.memo`](../../../../packages/durable/src/harness/scheduler.ts#L2889) 在活跃任务内按名称保存小型 JSON 值，第一次写入胜出。可用来在请求前固定第三方幂等键。`memo` 不能替代业务索引，任务完成后也不用于查询报告。Pi 的[恢复测试](../../../../packages/durable/test/harness-tasks-recovery.test.ts#L114)展示了保存意图、使用稳定键调用服务和提交回执的区别。

| 未来的操作 | 需要的恢复边界 |
|---|---|
| GitHub API | 提交外读取，限定仓库和区间，固定响应与引用后再推进。重读可能遇到内容变化或额外限流消耗 |
| LLM | 在提取或判定阶段接入 Pi Agent Core，绑定模型、提示版本、项目范围和工具权限。在事务外调用，校验结构、原文位置和证据后再提交结果 |
| 外部通知 | 与业务结果同时记投递意图。用稳定键向下游投递，回执不明时先查下游。缺乏去重支持时必须接受重复或漏发风险 |
| 项目文件写入 | 先核对授权和原文件版本，记录目标摘要。恢复时比对实际内容，已生效则跳过，有冲突就停止，避免盲写 |

**未知费用按 [MVP 2.4](../../../../personal-dependency-agent-mvp.md#24-工具与预算) 处理。** 未来每个任务最多尝试 4 次模型请求。发出前持久化预留次数，限制输入输出，关闭绕开计数的隐式重试。收到回执后结算可得用量。只有能证明未发出才释放预留，结果未知保守计一次，新尝试重新预留。预算耗尽停止调用，保留证据。本阶段没有实现或测量模型调用。

### 推荐阅读与面试问题

先读 [startup.ts](../../src/runtime/startup.ts)、[requests.ts](../../src/analysis/requests.ts)、[task.ts](../../src/analysis/task.ts)，再读 [snapshots.ts](../../src/analysis/snapshots.ts)、[impact.ts](../../src/analysis/impact.ts) 和[原子性测试](../../test/analysis.test.ts)。框架示例可依次看 [10 文档](../../../../packages/durable/test/examples/10-extension-state.ts)、[11 任务](../../../../packages/durable/test/examples/11-tasks.ts)、[12 恢复](../../../../packages/durable/test/examples/12-recovery.ts)。[23 子任务](../../../../packages/durable/test/examples/23-child-tasks.ts) 和 [40 外部等待](../../../../packages/durable/test/examples/40-tool-waits-for-webhook.ts) 用于理解本阶段未使用的能力。

1. **为什么选择 Durable，是否还需要 LangGraph？** Pi 已经提供任务定义、调度、检查点、文档事务、恢复与取消。六个顺序阶段可以直接表达。多一套编排机制还要解决进度归属与一致性。应用只实现宿主守卫、请求键、输入固定、业务计算、证据和实验。
2. **如何证明检查点推进时证据已经存在？** 先用 `observeCommits` 核对同一 `seq` 中的任务状态与文档，再对比 C 和 D 在重开后的差异。只看控制台打印成功不足以证明持久化。
3. **客户端断线重试与进程崩溃恢复有什么区别？** 前者查用户和请求 ID 的映射并比较原输入，后者直接从库中找到未完成任务。F 验证响应丢失，J 验证阶段中断。
4. **项目中同名的 parse 为什么能有不同结论？** 需要同时比较完整导入路径和上游导出名。本地别名只用于解释代码位置。缺路径时保留候选并返回 `uncertain`。
5. **一次报告是否代表只调用或付费一次？** 本地原子提交只覆盖本地状态。远端成功、本地未落库的窗口仍在。需要下游幂等键、回执核对和保守预算预留。

[第 2 周验收](../../../../personal-dependency-agent-mvp.md)的固定输入链路和接管已验证。可以进入 3.1，建议先把锁文件读取接入首个带项目范围校验的只读工具。本次到 2.2 为止，未实现正式扫描器、网络、模型、订阅或通知。
