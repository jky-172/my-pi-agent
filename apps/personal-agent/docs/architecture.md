# 一条依赖提醒如何跨进程完成

> 只在新版移除了我用到的 API 时提醒我。

[发布 200](../fixtures/releases/legacy-2.json) 删除了 `example-sdk/legacy` 的 `parse`。[项目 A](../fixtures/projects/project-a/src/index.ts) 从根入口导入同名符号，[项目 B](../fixtures/projects/project-b/src/index.ts) 在 `src/index.ts:1` 从子路径导入并改名为 `parseLegacy`。在已扫描的静态命名导入范围内，只有 B 命中。若 B 的报告刚写进事务草稿，进程就退出，重启后用户还能收到唯一一条提醒吗？

下面沿这个例子看谁执行、谁决策、哪些数据一起生效，以及 [F03 实测](../experiments/reliability/walkthrough/results.json)怎样区分草稿和正式结果。[启动说明](../README.md) · [产品操作](demo-guide.md) · [设计取舍 D-006 至 D-027](../../../docs/DECISION_LOG.md)

## 1. 系统架构

```mermaid
flowchart TB
    UI["浏览器"] -->|同源请求| API
    CLI["终端模拟发布"] --> Feed["进程内 Release 源"]
    API["HTTP 工作台<br/>绑定身份与会话"] --> Intent["意图、确认、纠正"]
    API --> View["任务、报告<br/>收件箱与轨迹查询"]
    Intent -->|任务、订阅、反馈| Hub["Pi Durable<br/>Harness"]
    Feed --> Scan["应用调度器<br/>到期回扫"]
    Scan -->|事件入队| Hub
    Hub --> Task["依赖分析任务"]
    Task -->|按任务配置| Agent["Pi Agent Core<br/>与 Faux"]
    Agent -->|受限调用| Tools["三个只读工具"]
    Task -->|宿主取证| Tools
    Task --> Verdict["宿主核验影响<br/>与提醒规则"]
    Verdict -->|提交报告与结果| Hub
    View --> Hub
    Guard[("owner.sqlite")] -. 独占写入权 .-> Hub
    Hub --> DB[("session.sqlite")]
    Tools --> Files["snapshots<br/>项目与发布原文"]
    Scan --> Files
    Task -. 阶段事件 .-> Obs[("trace.sqlite · 可选")]
    View -.-> Obs
```

图中实线表示主要调用与数据流。虚线表示写入前提或可缺失的观测。HTTP 工作台、订阅检查和 Durable 任务调度都在本机同一个 Node.js 进程内运行，由 [runService](../src/runtime/startup.ts) 管理生命周期。

| 层 | 从哪里读代码 | 要保持的行为 |
| --- | --- | --- |
| 交互 | [页面](../web/src/app.ts)、[HTTP](../src/web/server.ts)、[会话绑定](../src/runtime/workbench.ts) | 仅监听 `127.0.0.1`。宿主指定用户，写入校验来源、JSON 字段与 `X-Workbench-Session`。换库、换目录或换用户时拒绝旧页面提交，避免相同报告编号串库。摘要不授予权限 |
| 个人助手 | [指令分派](../src/web/workbench.ts)、[意图](../src/subscriptions/intent.ts)、[订阅](../src/subscriptions/subscription.ts)、[反馈](../src/feedback/feedback.ts) | 固定规则解析明确的单包请求，缺参先问。长期委托先预览后确认。事实纠正按用户追加，沿原报告追到任务、证据和版本 |
| 主动执行 | [扫描](../src/scheduler/scheduler.ts)、[筛选和快照](../src/scheduler/release-check.ts) | 首次启动检查到期项，随后定时回扫。按订阅和发布编号去重，入队后才承认该事件已接收 |
| Agent 执行 | [任务阶段](../src/analysis/task.ts)、[模型阶段](../src/analysis/agent-phase.ts)、[实时授权](../src/analysis/execution.ts)、[预算](../src/agent/budget.ts) | 每次执行受原工具上限和当前授权共同约束。模型只提交候选，程序核验事实、影响和提醒条件 |
| 持久化 | [启动与关闭](../src/runtime/startup.ts)、[文件存储](../src/analysis/store.ts)、[任务索引](../src/analysis/requests.ts)、[站内索引](../src/inbox/decision.ts) | Durable Doc 是可随任务提交的结构化文档。业务库保存任务、检查点、订阅、事件、证据、报告、站内记录和反馈。快照按 SHA-256 摘要单独存文件 |
| 观测与验证 | [阶段遥测](../src/runtime/telemetry.ts)、[业务轨迹](../src/analysis/trace.ts)、[浏览器测试](../test/workbench.test.ts)、[实验断言](../scripts/reliability/assertions.ts) | 阶段耗时可能因强杀丢失。进度、预算和恢复结论以业务记录为准。独立进程核对重开前后状态，生成[可复算的结果](../experiments/reliability/README.md) |

### 同一分析任务的两条路径

- **工作台即时分析**使用 [Faux](../src/agent/faux.ts)，即脚本化的本地模型响应。宿主先用 [read_dependency](../src/tools/read-dependency.ts) 读取锁定版本，再用 [fetch_release_range](../src/tools/fetch-release-range.ts) 取得区间 `(1.0.0, 2.0.0]` 的发布。短时 Agent 请求 [find_symbol_usage](../src/tools/find-symbol-usage.ts) 查导入，随后提出变更候选。[宿主](../src/agent/verification.ts)核对原句、发布来源、版本区间和工具事实。即时任务没有订阅触发信息，成功时只交付报告。
- **工作台订阅**使用规则提取和静态查询，不发模型请求。F03 的实验宿主[显式给订阅配置 Faux](../scripts/reliability/child.ts)，以便同时验证账本和取证复用。两条路径都走[影响判断](../src/analysis/impact.ts)与 `finalize`。已核验路径和上游导出名须同时匹配，动态导入、转导出等相关扫描缺口会限制结论。

工作台只接[固定开发快照](../src/web/offline.ts)。[公开 GitHub Releases 连接器](../src/connectors/github-releases.ts)依赖宿主授权和传输函数，仓库由[上游清单](../src/tools/protocol.ts)限定。真实来源尚未开放无人值守确认提醒。

## 2. 从长期委托到主动提醒

```mermaid
sequenceDiagram
    actor U as 用户
    participant W as 工作台与订阅服务
    participant D as Pi Durable
    participant C as 应用调度器
    participant A as 分析任务
    U->>W: 项目 B，只提醒移除
    W->>D: 保存候选与修订号
    W-->>U: 展示范围、版本和规则
    U->>W: 确认创建订阅
    W->>D: 复核后写订阅与回执
    Note over U,W: 关闭网页，服务继续运行
    Note over C,A: 终端用 release 模拟发布 200
    C->>D: 读取到期订阅
    Note right of C: 按授权回扫发布
    C->>D: 读取事件映射
    Note right of C: 冻结新事件范围
    C->>D: 事务一，接收事件、创建任务并更新检查位置
    D->>A: 执行任务
    A->>D: 保存证据与进度
    Note over A: 核对发布、用法、规则
    A->>D: 事务二，提交结果
    U->>W: 重开收件箱
    W->>D: 按当前权限查询
    W-->>U: 提醒、报告及依据
    U->>W: 确认报告反馈
    W->>D: 追加意见，保留原判断
```

[工作台](../src/web/workbench.ts)为订阅设置 5 秒间隔，[离线宿主](../src/web/offline.ts)每 500 毫秒查看哪些订阅到期。页面的查询只更新显示。服务停止期间没有扫描，重启后补查仍然可见的发布。本地模拟源仅驻留在进程内，未接收的发布要再次模拟。

**用户意图和访问权限有不同的时效。** 例如旧任务入队时只提醒移除，随后用户改为只提醒破坏性变更。旧任务沿用原规则，新任务采用新规则。若用户同时撤销了项目授权，旧任务也必须停止访问。试验分别见 [F11 和 F10](../experiments/reliability/report.md)。订阅修订号 `revision` 用于拒绝过期确认，`ruleVersion` 仅在偏好内容变化时递增。暂停、取消阻止后续接单，恢复订阅时明确选择补查或跳过。

## 3. 两个核心事务

**风险一**是进度已经前进而任务尚未创建。**风险二**是报告已经可见而应有的提醒仍未写入。把每组必须共同出现的记录放入同一次 Durable 提交，中间的取证步骤可以独立保存进度。

```mermaid
flowchart TB
    P["分页回扫<br/>发布快照文件"] --> Admit
    subgraph Admit["事务一 · root.commit / commitBatch"]
        R["复核订阅<br/>进度与授权"] --> K{"事件已入队？"}
        K -->|新事件| N["创建任务与索引<br/>冻结输入、规则<br/>和工具上限"]
        K -->|已接收| O["保留原映射与任务"]
        N --> M["更新进度并验权<br/>F01"]
        O --> M
    end
    M -->|提交返回 · F02| E["Durable 调度任务"]
    E --> T["分阶段提交证据<br/>与下一检查点"]
    T --> H["校验快照<br/>计算影响与决策"]
    H --> Finish
    subgraph Finish["事务二 · runtime.commit / finalize"]
        A["报告草稿 · F03"] --> B["站内索引与决策<br/>草稿 · F04"]
        B --> C["最终验权<br/>返回 completed"]
    end
    C -->|提交返回 · F05| Z["报告、决策和<br/>成功终态一起可查"]
```

- **接收。** [commitBatch](../src/scheduler/scheduler.ts) 在同一个事务中调用 [admit](../src/analysis/requests.ts)，按 `(subscriptionId, releaseId)` 查重。检查位置只记录已接纳事件的最大时间和编号。先收到 200，后到达时间更早的 150，回扫还能发现新编号。重复 200 不创建任务，不刷新预算。抓取不完整或权限失效时不推进位置。当前每次最多 10 页，每个目标最多 100 个发布引用。
- **结算。** [finalize](../src/analysis/task.ts) 把报告写进任务对应的会话文档。对订阅还要写[决策和站内索引](../src/inbox/decision.ts)。`notify` 才进确认提醒，`review` 进待核实，`skip` 保留历史。最后验权失败会丢弃草稿，另行记录任务失败。例子中 2.1.0 的升级区间含 2.0.0 的移除，但新发布只声明破坏性变更，对仅移除规则应返回 `rule_not_matched`。
- **提交外的工作。** 快照文件、外部模型、网络和浏览器回执均不随数据库事务回滚。快照文件先写，进程中断可能留孤立文件。已引用的文件缺失或摘要不符会阻止继续执行。模型按任务预留尝试额度，结果未知仍占额。恢复时须保留原目录中的业务库和快照，不以新文件补历史缺口。

## 4. F03 进程生命周期

```mermaid
flowchart TB
    A["进程 A 已提交证据<br/>下一步 finalize"] --> B["report_drafted<br/>事务回调内暂停"]
    B --> C["父进程核对断点<br/>与 PID 后强杀 A"]
    C --> D["等 A 退出<br/>B 重开原目录"]
    D --> G{"取得 owner.sqlite<br/>写事务？"}
    G -->|否| X["拒绝竞争者<br/>业务库未打开"]
    G -->|是| H["Harness.open<br/>中断任务转回<br/>pending"]
    H --> I["beforeResume<br/>检查任务、证据<br/>和空收件箱"]
    I --> J["resume<br/>仅续跑 finalize"]
    J --> K["原任务完成<br/>报告、提醒各一条"]
    K --> W["计时后打开工作台<br/>查报告和恢复轨迹"]
```

[实例守卫](../src/runtime/instance-guard.ts)规范化目录，在独立 `owner.sqlite` 上用零等待的 `BEGIN IMMEDIATE` 持有写入权。正常关闭先停接入和检查，再关 Harness 与遥测，最后释放锁。强杀后等操作系统释放连接，保留守卫文件。若活实例卡住，其他进程仍不能抢占。适用范围限遵守同一入口的单机本地磁盘。

[调度前观测](../scripts/reliability/state.ts)发生在可写打开和宿主校验之后、恢复执行之前。原任务此时保留锁定版本、发布区间、变更、导入查询、影响判断五项证据，下一阶段为 `finalize`，无正式报告、决策或成功终态。若在 F05 退出，这些结果已经可读，无需重做阶段。两个窗口的最终页面可能相同，必须比较中间状态。

[父进程](../scripts/reliability/process.ts)只控制本轮私有子进程。它负责拉起新进程，应用在新进程中自动续跑。项目没有生产进程托管功能。[业务轨迹](../src/analysis/trace.ts)按任务的执行记录数减一计算恢复次数，供[运行详情](../web/src/tasks.ts)显示。阶段遥测可能在强杀时丢失，Durable 的连续重启计数也会在取得进展后重置。详见[注入手册](fault-injection.md)与[历史回归逐例结果](../experiments/reliability/regression/cases.md)。

## 5. Pi 和应用的职责

| 能力 | Pi 提供 | 应用实现 |
| --- | --- | --- |
| 模型与工具回合 | [Agent Core 循环](../../../packages/agent/src/agent-loop.ts) | [在业务阶段内构造短时 Agent](../src/agent/analysis-agent.ts)，限定上下文和调用顺序 |
| 模型接入 | [Pi AI](../../../packages/ai/src/index.ts) 的模型接口与 Faux | [固定模型配置和请求上限](../src/agent/model.ts)，预留、结算与中断处理 |
| 工具 | [AgentTool](../../../packages/agent/src/types.ts)、[Pi Schema](../../../packages/schema/src/index.ts) | [三项只读工具注册](../src/tools/agent-tools.ts)、权限检查、[导入索引](../src/analysis/import-index.ts)与证据核验 |
| 持久执行 | [Durable Harness](../../../packages/durable/src/harness/harness.ts)、[SQLite 存储](../../../packages/durable/src/storage/sqlite/node.ts) | [单实例启动](../src/runtime/startup.ts)、任务阶段、恢复入口及失败条件 |
| 事务提交 | [任务与文档事务接口](../../../packages/durable/src/types.ts) | 选择事件接收、证据进度、报告结算各次提交的字段和业务键 |
| 长期委托 | Durable 会话文档和文档族 | [候选、确认回执、偏好版本与订阅生命周期](subscriptions.md) |
| 主动执行 | [已入队任务调度](../../../packages/durable/src/harness/scheduler.ts) | [到期检查、失败退避、迟到事件回扫、站内提醒](proactive-execution.md) |
| 用户反馈 | Durable 文档提交 | [意见与原报告关联](feedback.md)，按用户去重和脱敏导出 |
| 可观测性 | [Chord SQLite 遥测](../../../packages/chord/src/telemetry-sqlite/index.ts) | 受控事件、执行和尝试编号、授权查询、Web 展示 |
| 恢复验证 | 可写重开、检查点和恢复调度接口 | [故障计划](../experiments/reliability/plan.json)、[进程实验](../scripts/reliability/runner.ts)、[独立复算](../scripts/reliability/report.ts) |

[基线检查](../scripts/check-durable-baseline.ts)同时核对 Durable `1.8.0`、工作区源码入口、Git 树 `b20f3f2b9571f2aeadb931a5757940ab31f26b45` 和源码目录改动。Pi 的任务接口与本地存储是恢复机制的基础。业务去重、授权、预算和结算条件须由应用明确指定。
