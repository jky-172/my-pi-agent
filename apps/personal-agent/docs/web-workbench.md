# 第 5 周 · Web 工作台

一次面试演示可以从一个问题开始。用户在分析第一轮模型响应期间刷新网页，原来的任务和已经消耗的预算会怎样？

在[浏览器验收](../experiments/workbench/report.md)里，项目 A 的任务在第一次预留额度后刷新。页面从地址中的任务编号重新查询，最终仍只有原任务，完成时两次模型尝试已入账，还剩两次。关闭整个浏览器后，服务还能为新发布创建另一条任务。理解这两个现象，就能区分发起请求的客户端和持续执行任务的运行时。

## 5.1 一个进程怎样服务多个请求

[终端入口](../scripts/workbench.ts)把受信身份、离线工具策略、模拟发布源和 HTTP 监听器交给已有的 [runService](../src/runtime/startup.ts)。Agent Runtime 指持续持有执行所需资源并推进任务的服务。这里它持有实例锁、SQLite 连接、Harness 和调度器。每个请求只借用已启动的服务。

```mermaid
flowchart LR
    B[浏览器 · TypeScript 与 DOM] -->|同源 HTTP| W[Node 工作台]
    subgraph S[一个 runService 实例]
        W --> A[校验身份、输入和当前授权]
        A --> Q[任务与报告查询]
        A --> C[意图、确认、反馈]
        C --> H[Pi Durable Harness]
        Q --> H
        T[订阅调度器] --> H
        H --> P[分析任务]
        P --> L[Pi Agent Core 与 Faux]
        P --> R[规则、导入核验与提醒判定]
        L --> R
        P -.阶段观测.-> O[可选的 Chord 遥测]
        Q -.只读.-> O
    end
    F[终端模拟发布] --> T
    H --> D[(session.sqlite)]
    P --> E[项目与发布快照]
    Q --> E
```

| 问题 | Pi 已提供的能力 | 工作台增加的部分 |
| --- | --- | --- |
| 唯一写入者、进程恢复 | [Harness.open、commit、resume](../../../packages/durable/src/harness/harness.ts) 和 [Durable 调度](../../../packages/durable/src/harness/scheduler.ts) | 复用[应用实例锁](../src/runtime/instance-guard.ts)，在调度前登记和核对[离线宿主用途](../src/runtime/workbench.ts) |
| 模型与工具交互 | [Agent](../../../packages/agent/src/agent.ts)、[Agent Loop](../../../packages/agent/src/agent-loop.ts) | 复用[分析阶段](../src/analysis/agent-phase.ts)和[只读工具编排](../src/agent/analysis-agent.ts)，[Faux](../src/agent/faux.ts)提供可重复的本地候选 |
| 请求与结果 | Durable 的任务、文档、事务和检查点 | [应用路由](../src/web/workbench.ts)将一次输入转成一次明确操作，[查询层](../src/web/tasks.ts)提取页面可见字段 |
| 长期委托和意见 | Durable 文档族与事务 | 复用[订阅](../src/subscriptions/subscription.ts)、[调度](../src/scheduler/scheduler.ts)、[收件箱](../src/inbox/notifications.ts)，增加[独立反馈](../src/feedback/feedback.ts) |

**启动顺序**为获取目录写锁、打开会话、在调度暂停时执行 `beforeResume`、恢复 Harness、启动订阅检查、监听回环端口。新工作台只初始化空的业务目录，冻结公开样例和可选目标。重开时检查已登记的用户范围、项目引用、任务种类和提供方，不用今天的夹具修补缺失的历史文件。普通启动入口拒绝接管工作台目录，即使目录尚无订阅。关闭时先停止 HTTP 接入、等待已开始的处理，停止检查器，再关闭 Harness 和观测，最后释放锁。

**技术取舍**只用 Node HTTP、Pi Schema、TypeScript、原生 DOM 和仓库已有的 esbuild。五个导航页及详情共享[公开协议](../src/web/contracts.ts)，无需增加路由框架或另一套数据库。DOM 由小型视图函数创建，代价是导航取消、聚焦和表单状态需要显式维护。业务代码留在应用目录，Pi 源码和锁文件不变。选择记录见 [D-025 和 D-026](../../../docs/DECISION_LOG.md#d-025-工作台共享常驻服务浏览器只提交意图和查询)。

### 身份和请求边界

[服务端](../src/web/server.ts)只监听 `127.0.0.1`，演示入口固定用户 `demo`。测试用两个端口由宿主分别绑定两个身份。项目切换只能从已授权列表选取。客户端提交 `ownerId`、密钥、模型、文件路径、快照引用或额外字段会被拒绝。输入中出现的 URL 不会触发通用抓取。当前项目、包、来源和已冻结工具上限仍由应用逐次复核。

- 检查 Host、Origin 和浏览器来源信息。写操作要求同源 JSON，限制为 16 KiB，按接口做闭合结构和长度校验。仅公开首页、样式和编译脚本三项静态资源。响应禁止缓存、嵌入和 MIME 猜测。原始异常、模型消息及存储对象不进入响应。
- 浏览器按文本创建节点。发布原文和反馈不可执行，只有符合 GitHub Release 标签地址格式的 HTTPS 链接可以打开。模拟链接仅显示。权限失效与不存在统一返回 404。跨来源请求返回 403，重复内容不一致或过期确认返回 409。
- 这是可信本机的开发模式。同机程序能构造 HTTP 请求，端口隔离无法代替多用户认证。不要暴露到公网或在不可信的共享账户运行。已经显示的内容无法远程收回，重新查询时复核授权。

### API 速查

路径均相对于 `/api`。首次 `GET /api/projects` 从响应头取得 `X-Workbench-Session`。页面后续 API 请求都携带这个值，所有 JSON POST 必须携带它。只有 `chat` 可以由网页提交即时分析，不提供执行脚本、任意文件读取、模型调用、后台扫描或任务恢复接口。

两个目录都可能有 `report-9`。服务按 [D-027](../../../docs/DECISION_LOG.md#d-027-将工作台写请求绑定到持久化会话目录和宿主用户) 绑定数据库、规范化目录和当前用户。同库同目录同用户重启后标识保持不变。POST 缺少标识或请求携带了其他会话的标识时，服务在业务分派前返回 `409 workbench_session_mismatch`。请切回原工作台或重新打开当前工作台，不能把新标识填入旧请求。

| 请求 | 作用 |
| --- | --- |
| GET `/projects` | 已授权的项目编号、展示名、包及离线目标 |
| POST `/chat` | 必填 `requestId、projectId、message`，可带已确认的包、目标版本、报告编号。返回追问、任务、操作候选、恢复选项、反馈、临时说明或不支持原因 |
| GET `/tasks`、`/tasks/:taskId` | 本人可见列表与指定任务的提交状态、业务结论和报告编号 |
| GET `/tasks/:taskId/trace`、`/reports/:reportId` | 分别取得运行记录和经过授权的业务证据 |
| GET `/subscriptions`、POST `/subscriptions/proposals` | 列出本人配置和调度结果，生成创建、变更、暂停、恢复、取消或撤权终止候选 |
| POST `/operations/:operationId/confirm` 或 `/operations/:operationId/reject` | 以空对象提交确认或拒绝，服务重读保存的操作，确认时核对基础修订号 |
| POST `/operations/:operationId/cancel` | 只确认本人撤权终止候选，返回必要回执，不授予旧证据权限 |
| GET `/inbox`、`/inbox/pending`，POST `/inbox/:notificationId/read` | 分开读取提醒和待核实项，以空对象标记提醒已读 |
| GET 或 POST `/reports/:reportId/feedback` | 查看反馈或确认保存用户意见 |
| GET `/feedback/:feedbackId`、`/feedback/:feedbackId/export` | 按编号追溯，或下载脱敏摘要。字段见[反馈设计](feedback.md) |

## 5.2 从一句话到一个任务

[页面](../web/src/app.ts)分新建分析、最近任务、长期订阅、收件箱和待核实。最近任务支持按状态、影响结论或来源筛选。任务详情将结论、证据、运行详情抽屉和本报告反馈放在一起。新建分析保留刚确认过的包名，切换项目清空上下文。页面不长期保存普通聊天记录。

可以用一次补参区分六个对象。**对话**保存当前页面已确认的上下文。第一条**消息**「这个依赖有风险吗」表达分析**意图**，此时尚无目标版本。用户补齐后，服务生成带冻结输入的**分析请求**，查重后返回 **Durable 任务**编号。任务即使失败也能查到，只有成功提交才产生**报告**。同一任务可以经过多次模型交互。

```mermaid
sequenceDiagram
    participant U as 用户
    participant B as 工作台
    participant W as 应用服务
    participant D as Durable
    participant A as 分析任务
    U->>B: 选择项目并提交
    B->>W: POST /api/chat，携带请求 ID
    W->>W: 解析意图并核对项目
    alt 缺少参数
        W-->>B: 补充包或版本，不创建任务
    else 输入完整
        W->>D: submitAnalysis 提交请求映射
        D->>D: 按用户和请求 ID 查重，必要时创建任务
        D-->>W: 已提交的 taskId
        W-->>B: 返回编号
        par 后台
            D->>A: 从检查点开始执行
            A->>A: 读锁版本和发布，核验导入与影响
            A->>D: 提交报告与终态
        and 页面
            loop 任务尚未结束
                B->>W: GET /api/tasks/:id
                W-->>B: 已提交阶段与状态
            end
        end
        B->>W: 读取报告和反馈，按需展开轨迹
    end
```

[parsePersonalIntent](../src/subscriptions/intent.ts)复用[单包意图](../src/agent/intent.ts)检查批量请求、项目切换和目标版本。只支持明确的单包分析、偏好、反馈和本轮解释。缺少信息先追问。代码位置来自已登记项目，无法在消息里授权别的目录。解析采用固定规则，复杂或未断句的混合输入可能需要用户拆开提交。

**幂等与异步**。浏览器为一次逻辑提交生成一个 `requestId`。离线宿主把它作为 `analysisId` 传给 [submitAnalysis](../src/analysis/requests.ts)。D-017 的尝试账本属于任务，重放相同输入只取原 `taskId`。相同 ID 改了实质输入会冲突。用户明确发起另一轮分析会得到新的 ID。候选和确认也要分开计数。重新预览可能生成新的待确认操作，只有确认原 `operationId` 才会写入长期配置。

```mermaid
flowchart TD
    L[刷新或重新打开] --> U{本标签页有未知结果的提交吗}
    U -->|有| C{原请求与当前工作台标识一致吗}
    C -->|是| M[显示原请求重试或放弃，不自动重发]
    C -->|否或缺失| B[禁止重发，切回原工作台或放弃]
    M -->|用户重试| R[用原 ID 提交并取回回执]
    U -->|无| H{地址有任务编号吗}
    H -->|无| T[从最近任务或收件箱选择]
    T --> G[按授权取任务状态]
    H -->|有| G
    R -->|分析回执| G
    G --> S{状态}
    S -->|运行中| P[稍后再查]
    P --> G
    S -->|成功| A[查询原报告和反馈]
    S -->|失败| F[显示受控原因，停止轮询]
    S -->|临时断连| B[延长间隔再查]
    B --> G
    S -->|权限失效| X[停止读取，清空当前受保护视图]
```

- `#task/12` 是导航位置。已知编号直接查询。断开网页只取消页面发起的读写等待。任务由服务推进，网页不调用 `resume` 或 `waitForTask`，也不占用新的模型预算。
- `sessionStorage` 暂存本标签页待回执的原始命令和会话标识。网络失败或会话不匹配时保留原命令。切回原工作台并刷新后才能手动重试。旧版命令缺少标识时，先核对原记录，再放弃重试。重新输入相同内容会被视为新操作。
- 当前详情每次查询结束再等待 500 ms，后台标签页至少 4 s，临时错误指数退避至 10 s。每次请求超时 12 s。切换页面中止旧查询，终态停止。列表和未读数通过导航或刷新更新。单机演示容许这个延迟，HTTP 已可复用同一套查询和断线重读逻辑，无需维持推送连接。

## 5.3 结论、证据和运行轨迹

同一条 Release 写明从 `example-sdk/legacy` 移除 `parse`。只按符号搜索会把项目 A 也判为受影响。核对时应沿[报告内容](../src/web/tasks.ts)查看发布原句、原文行、完整导入路径、上游导出和本地别名。

| 情况 | 判断 | 复核位置 |
| --- | --- | --- |
| B 从子路径导入并改名为 `parseLegacy` | `affected` | 路径与上游导出均吻合，见[项目 B](../experiments/workbench/screenshots/report.png) |
| A 从包根路径导入同名符号 | `not_found` | 仅在已扫描范围内未命中。按冻结快照补查同名不同入口，见[项目 A](../experiments/workbench/screenshots/different-path.png) |
| 只写移除了 `parse`，未说明入口 | `uncertain` | 有同名候选，不能确认入口。任务可以正常完成，见[待核实报告](../experiments/workbench/screenshots/review.png) |
| 模型响应被截断 | `failed` | 未形成报告，不能当成未发现影响。见[失败页](../experiments/workbench/screenshots/failed.png) |

[读取报告](../src/analysis/report.ts)要求成功终态及用户、任务、输入、快照与报告对应。原文按保存的引用读取，节选最多 1200 字符。冻结的样例没有独立的 Release 标题，标题行使用实际版本标签和发布编号。只显示通过路径检查、格式受限的单行命名导入，缺失时不拼造源码。覆盖缺口和扫描范围单列。原文可追溯不代表证据足够。

[运行详情](../web/src/tasks.ts)合并两类来源。任务状态、预算预留与结算、模型尝试、工具账本、策略与规则版本来自 Durable 记录。[阶段跨度和耗时](../src/analysis/trace.ts)还使用[独立遥测](../src/runtime/telemetry.ts)。后者可能过期、缺失或没有结束事件，因此只作观察。Faux 没有记录 Token 时显示「未记录」。恢复要遵循已提交的业务检查点、预算和权限。单看日志可能重复执行已经提交的阶段。

## 5.4 用户确认与主动执行

两个页面同时看到 V1。第一个确认新增破坏性变更，第二个还在修改旧规则。直接保存第二个表单会覆盖刚确认的意图。[确认服务](../src/subscriptions/subscription.ts)持久化候选和基础修订号，确认时核对身份和当前修订。后提交的过期候选得到 409，页面引导读取新规则并重新预览。用户可以选择拒绝。暂停、恢复和取消同样需要确认，恢复时须明确补查或跳过。恢复订阅不抹掉最近一次失败信息，等实际检查成功再替换。

工作台的检查间隔为 5 秒。终端 `release` 模拟发布 200，[调度器](../src/scheduler/scheduler.ts)按订阅和发布去重，创建带规则快照的分析。默认订阅路径走规则核验。触发发布中有证据且命中规则才写入提醒。发布 210 可以确实影响项目，但仅发生破坏性变更时不符合「只提醒移除」。发布 110 的同名证据进入待核实。旧报告中的 V1 来自入队记录，修改偏好后也不会变成 V2。

离线模拟源只驻留当前进程。请按 [README 演示顺序](../README.md)逐次发布。若先注入弱证据，它也可能落在更高版本的升级区间中，影响整体结论。已接收的任务与历史证据保存在会话目录。

## 5.5 纠正与评测

用户说「这个 API 没有被使用」时，先定位指定报告并展示当时依据。没有目标则列出可选报告，不能默认选最近一条。确认后写入原会话中的反馈文档。用户说「以后不要提醒这种变更」时，从所选通知读取类型，预览排除它之后的规则。如果只剩最后一种，先要求明确选择暂停或改选类型。混合输入分开确认，临时请求只展开当前证据和轨迹。

一次纠正可能针对另一分支或另一个版本，不应直接训练策略或改变长期记忆。后续需要在原快照上独立复核，再按标注规范冻结案例做离线对照。建模、幂等、持久化流程和评测数据流见[反馈文档](feedback.md)。

## 面试时怎样验证

1. **HTTP 返回前掉线，如何证明没有第二次执行？** 复现[浏览器丢回执测试](../test/workbench.test.ts)，比较重试前后的任务编号、列表长度和完整预算账本。只禁用按钮无法覆盖这种场景。
2. **为什么两个页面都能预览，只有一个能提交？** 对照[确认卡片](../experiments/workbench/screenshots/preference.png)与[过期提示](../experiments/workbench/screenshots/conflict.png)，分别解释操作 ID、订阅修订号和规则版本的用途。
3. **日志缺失、原文丢失、结论不确定有什么区别？** 日志缺失影响观察，原文丢失影响复现，结论不确定描述分析证据的强度。分别用[投影测试](../test/web-tasks.test.ts)、[反馈测试](../test/feedback.test.ts)和弱证据报告解释。
