# 3.3　让一次分析在权限和预算内完成

在[这次强杀实验](../experiments/governance/report.md)中，Durable 扣掉 14 次模型尝试，父进程只看到了 13 次 Faux 接收记录。多出的一次发生在 E 的断点上，程序刚写完预留就被杀，模型还没收到请求。测试者知道停在哪里，重启后的程序只看得到一条没有结算的预留。保留这次扣额，可以防止在请求已送达但尚未结算时漏记请求。

[开发前的十项差距和 Pi 源码 15 问](pi-governance.md) · [35 个知识点与 7 道面试题](governance-study.md) · [实测报告](../experiments/governance/report.md) · [可核对的原始数据](../experiments/governance/results.json) · [技术决策 D-016 至 D-018](../../../docs/DECISION_LOG.md)

## 从一个可复现的任务开始

按 [README](../README.md) 准备仓库依赖与构建输出。以下命令在 Windows PowerShell 的同一窗口运行。测试目录应由自己控制，使用新的空目录。所有命令均使用离线输入。

```powershell
Set-Location apps/personal-agent
$dir = Join-Path $env:TEMP ("pi-governance-" + [guid]::NewGuid())
$q = '帮我分析 example-sdk 从当前安装版本升级到 2.0.0，会不会影响我的项目？如果有影响，请告诉我需要修改哪些位置。'
$env:PA_MAX_ATTEMPTS = '4'
$env:PA_MAX_TOOLS = '8'
$env:PA_TIMEOUT_MS = '45000'
$env:PA_TOOL_TIMEOUT_MS = '30000'
$env:PA_TASK_TIMEOUT_MS = '300000'
$run = npm run --silent agent -- $dir faux b project-b $q prepared | ConvertFrom-Json
npm run --silent agent -- $dir recent
$log = npm run --silent agent -- $dir trace b | ConvertFrom-Json
$task = npm run --silent agent -- $dir trace-task $log.taskId | ConvertFrom-Json
$log.budget
$log.attempts | Select-Object number,settlement,usage
$log.tools | Select-Object origin,tool,status
$log.phases | Select-Object phase,outcome,durationMs,next
$log.verification
npm run --silent agent -- $dir export b (Join-Path $dir 'b.json')
npm run --silent agent -- $dir export b (Join-Path $dir 'b.md')
```

本机这条命令产生了 2 次模型尝试、2 次宿主取证、1 次模型工具调用，结果为 `affected / exact_match`。首轮只发出工具调用，`firstTextMs` 为空。Faux 没有可信账单，两次请求的 Token 数都为空。`report b` 是另行查看授权业务报告的命令。只有公开夹具实验显式使用 `--experiment` 时才会打印未经校验的模型候选，不能拿它当普通 Trace 导出。

`recent` 在当前演示根目录扫描会话，按创建时间列出最近 20 条，`unavailable` 表示未能检查的目录数。CLI 每个 `analysisId` 独立打开一个会话。Durable 数字 ID 只在该库内唯一。若多个目录都出现任务 8，`trace-task` 会拒绝歧义，应使用 `trace b`。导出使用新文件，已有文件会触发 `trace_export_failed`。查询会取得守卫并打开 Harness，打开时 Durable 可协调遗留的 running 状态。查询不会调用 `resume()` 或等待任务运行。服务正持有守卫时可用同一进程的 `traceTask` 或 `traceAnalysis`。

## 一条链路，四个职责

```mermaid
flowchart TD
  H[受信宿主确定身份、项目和模型] --> I[校验输入与权限]
  I --> T[Durable 请求映射、任务与执行上限]
  T --> P[每个阶段重查授权和截止时间]
  P --> A[Pi Agent Core]
  A --> S[streamFn 等待即时预留]
  S --> M[Pi AI 调用固定 Provider]
  M --> J[按 attemptId 结算]
  J --> A
  A --> C[工具预检和逐项预留]
  C --> G[实际访问前复核权限]
  G --> F[查询或复用事实]
  F --> A
  A --> V[候选与已有证据交叉校验]
  V --> B[提交证据和下一检查点]
  B --> R[影响判定、报告及终态]
  P -.阶段事件.-> O[Chord SQLite 观测]
  T -.业务记录.-> Q[授权查询]
  O -.可缺失的跨度.-> Q
```

| 职责 | Pi 已有机制 | 应用补充 |
|---|---|---|
| 任务上下文 | Durable 任务、运行信号、检查点、事务队列、SQLite | [请求入口](../src/analysis/requests.ts)按用户和请求去重，固定输入、绝对期限与获准工具 |
| 工具权限 | Agent Core 的工具注册、参数校验、`beforeToolCall`、消息配对 | [工具协议](../src/tools/protocol.ts)与[适配器](../src/tools/agent-tools.ts)复核当前主体、范围、仓库、索引和缓存 |
| 执行预算 | `streamFn`、Pi AI 流、`TaskRuntime.commit` | [尝试记录](../src/agent/budget.ts)与[模型入口](../src/agent/analysis-agent.ts)限制请求、工具、时间与输出 |
| 观测 | Agent 事件、Durable 状态、Chord SQLite Telemetry | [跨度写入](../src/runtime/telemetry.ts)与[脱敏查询](../src/analysis/trace.ts)关联模型、工具、执行轮次和证据 |

Pi 的内置模型任务和本应用独立创建的短生命周期 Agent 有不同的观测路径。直接调用 `streamSimple` 的模型用量由应用从流读取。为了避免把异常文本、关联凭据或原始消息写入 SQLite，应用只把白名单字段映射成 Chord 接受的阶段跨度。没有额外的模型循环、权限服务、独立预算库或采集服务。

## 权限实际检查在哪里

身份、注册的项目根与仓库、快照摘要、任务类型、策略版本、预算和凭据都来自宿主。CLI 只允许 demo 的公开样例。程序化使用时，宿主先认证，再用 `freezeGithubInput` 校验所属项目和根目录，绑定 `ToolPolicy.authorize` 到当前用户、项目、固定摘要与允许的数据源。`submitAnalysis` 是受信 API，不能直接接收模型提供的身份、摘要或策略。默认 `demoAccess` 不提供私有项目身份认证。私有调用不能借用它。

```mermaid
flowchart TD
  R[创建或恢复任务] --> S{用户、项目、快照、上游仍获准}
  S -->|否| D[scope_denied，停止使用证据]
  S -->|是| W[三项实现 ∩ 策略 ∩ 创建时上限 ∩ 当前权限]
  W --> P[注册过滤后的工具]
  P --> B{本项有额度}
  B -->|否| E[返回预算错误，处理完同批 ID]
  B -->|是| A{名称、参数和当前授权有效}
  A -->|否| X[拒绝本项，不访问底层数据]
  A -->|是| Q{同范围且完整的已提交事实}
  Q -->|是| U[复核后复用]
  Q -->|否| G[校验路径或固定仓库，执行只读查询]
  U --> F[返回安全摘要]
  G --> F
```

- `static-imports-2` 只用三个业务工具。创建任务时两个读取权限必须具备，快照验证与报告都需要它们。`allowedTools` 可以继续收窄，`allowTool` 与 `allowRepository` 在使用时重查。恢复时新增授权不能扩大旧工具集。执行中失去授权会阻止后续访问，已发出的请求无法撤回。
- 3.4.1 修正了规则任务的遗漏。两条路径都在 [submitAnalysis](../src/analysis/requests.ts) 的创建事务里保存 `execution.allowedTools`。相同请求 ID 只取回原映射。规则任务不设模型期限、不写尝试账本。[阶段入口](../src/analysis/task.ts)检查将使用的查询与已有查询。`authorized` 回调和预留提交期间都可能撤权，因此实际读取或复用前复核一次，计算后提交结果前再复核一次。没有查询需求的弱证据仍可产生待核实结果。工具内部继续经过 [checkAccess](../src/tools/protocol.ts)。
- 没有执行配置、缺少工具上限或 Agent 缺少截止时间的在途记录会以 `missing_execution_policy` 停止，不能从今天的授权还原过去的授权。保留旧库和已完成报告供审计，重新授权后用新请求 ID 创建任务。输入或提示版本已失效的任务会先被输入校验拒绝。见[权限回归](../test/quality-permissions.test.ts)和[撤权回归](../test/quality-revocation.test.ts)。
- [read_dependency](../src/tools/read-dependency.ts) 只接收包名，读取授权快照的清单与锁文件。模型无法指定路径、切换根目录或安装包。[项目边界](../src/tools/project.ts)检查文件名、链接、目录与摘要，加载时还会拒绝伪造的非目标目录。
- [fetch_release_range](../src/tools/fetch-release-range.ts) 只接受包与目标版本，锁版本来自前一项。仓库由应用注册。[GitHub 连接器](../src/connectors/github-releases.ts) 固定 HTTPS 主机，按页构造请求，禁止重定向，复核每页许可。Release 正文和分页链接不能选择新主机。分页不完整只提供有限证据。超时或撤权时不把部分结果当成功。
- [find_symbol_usage](../src/tools/find-symbol-usage.ts) 在当前任务的 TypeScript 快照内解析，命中索引前照样检查。业务事实由作用域和查询字段逐项比较，按包、导出名、导入路径匹配。摘要只用于诊断重复请求。不完整记录不能当成成功缓存返回。
- `tool_execution_start` 发生在 Core 查找与校验前。未知工具和非法参数在额度内也消耗一个名额。宿主在 `beforeToolCall` 和工具内部再次核对，越权字段或其他项目请求得到 `scope_denied`，错误参数可得到 `invalid_input`。单项拒绝允许改正后继续合法查询。项目撤权则终止任务。重建上下文前复核历史事实，拒绝后只保留宿主审计。`lookupAnalysis` 是受信调度和恢复检查入口，会返回业务数据，不能直接提供给用户。

[A/B/C/E 的脚本](../scripts/governance-permissions.ts)用真实 Pi 循环、模拟模型、文件读探针和本地 HTTP 替身。A 拒绝另一个项目，B 用同名项目和不同别名检验跨用户隔离，C 拒绝未知工具后继续合法查询，E 把诱导句放进发布正文和源码注释。测试还确认正文确实进入模型上下文。D 在独立进程中撤权再接管，使用首进程的正向读取校验探针。这些用例验证了特定宿主边界，未测出真实模型识别所有提示注入的能力。

## 预算的可靠边界

[settings](../src/agent/model.ts) 提供配置和范围校验。[sameInput](../src/analysis/snapshots.ts) 逐字段比较，同一用户和请求 ID 拒绝变更参数。权限、时间和模型都不能由工具参数改写。

| 范围 | 默认值 | 保存与生效位置 |
|---|---|---|
| 整个 Agent 分析任务 | 4 次模型尝试，8 次工具，工具最多可配置到 12 次 | 输入固定 `PA_MAX_ATTEMPTS`、`PA_MAX_TOOLS`。文档数组长度代表已占名额，含未决和未知 |
| 单次模型生成 | 2048 输出 Token、45 秒 | `PA_MAX_OUTPUT`、`PA_TIMEOUT_MS`，由 Provider 参数和流计时器执行 |
| 单次工具 | 30 秒 | `PA_TOOL_TIMEOUT_MS`，覆盖单次扫描或一次 Release 查询的全部分页 |
| 任务截止 | 300 秒 | `PA_TASK_TIMEOUT_MS`，提交时保存 `createdAt + taskTimeoutMs`，排队和停机计入，提交前补参不计入 |
| 一次 Agent 循环 | 沿用上述剩余额度 | 临时消息、流、计时器和当前调用 ID 留在内存，重建循环不会创建新名额 |
| 仅诊断 | 阶段耗时、首个文本、HTTP 状态、注入摘要 | 即使用量缺失或阶段观测过期，仍可通过 Durable 判断剩余额度 |

模型和工具预算适用于配置了 `agent` 的分析任务。早期确定性基线没有模型循环。对默认值的取舍是保留 3.2 的请求、输出和工具上限，继续给分页工具 30 秒。4 次 45 秒请求加常规准备与查询可在约 5 分钟内结束。任务时限独立生效，不保证每次调用都能用完单项时限。

```mermaid
stateDiagram-v2
  [*] --> Checking
  Checking --> Refused: 未授权、取消、超时或无名额
  Checking --> Reserved: 同一事务检查并提交
  Reserved --> Settled: 正常响应或确定未发送
  Reserved --> Unknown: 超时、失联或重启后仍未结算
  Settled --> Settled: 相同结果重放
  Settled --> Conflict: 已确认字段冲突
  Unknown --> Checking: 有必要时另开新尝试
  Settled --> Checking: 新一轮
  Refused --> [*]
  Conflict --> [*]
```

1. `prepareRequest` 提前停止无权限或无额度的轮次。`transformContext` 只重建授权范围内的输入。`streamFn` 在 `lazyStream` 中创建一个唯一 `attemptId` 和拟提交记录。
2. [任务的 persist](../src/analysis/task.ts) 等待 `runtime.commit` 的即时提交。Durable 在会话队列里重读任务，拒绝已终止、已标记取消、宿主关闭或过期的调用。`publishJournal` 对照事务草稿中的最新次数、版本、截止时间与固定配置。`reserveAttempt` 拒绝超额、重复 ID、序号冲突和并存的未决请求。旧副本也不能通过随后提交工具结果覆盖新预算。
3. 提交成功后在事务外复核许可和取消，再进入 `runtime.stream`。硅基流动传输在实际交给 `fetch` 前、Faux 在进入流之前运行 `onSend`。`delivery=sent` 表示本地开始发送，服务器是否接收只能靠独立证据确认。没有提交成功就没有外部请求。
4. `message_end` 记录停止原因、耗时和真实回包。`settleAttempt` 按序号和 ID 更新同一条记录。相同结果重复结算无变化，冲突返回 `settlement_conflict`。汇总只遍历持久化条目一次。缓存输入与推理 Token 是子项，不能再加一次。
5. 预留后确定尚未发送时标 `not_sent`，保留一次尝试。超时或中断无法可靠判定远端状态时标 `unknown`，不退次数。`settlement` 表示请求结果是否已知，`usage` 表示是否收到可信用量。正常完成的 Faux 请求也缺少真实用量。没有可信记录时总量为 `null`，部分缺失时单列已知小计和缺失条数。没有估价或冻结资金。

工具另算。`prepared` 路径先扣两个宿主读取名额，`discover` 按模型选择扣额。程序逐项预留，先完成的工具可给下一项提供锁版本和查询事实。命中完整证据会节省底层读取，仍消耗一个工具名额。重复与失败不会无限循环。剩余 2 次却收到 5 个提议时，后 3 个进入 `denied`，不再扣额，`beforeToolCall` 阻止执行。Pi 为每个 ID 生成结果，`finishTurn` 在批次结束后停止。预算竞争实验另用 10 个并发 Durable 提交争抢最后一个名额。

## 超时、取消与重试

| 触发 | 宿主行为 |
|---|---|
| 用户取消 | `abortTask` 标记任务，运行信号到 `Agent.abort()`、模型、工具、HTTP 和扫描。中止处理器保留已提交证据，终态 `aborted` |
| 宿主正常关闭 | 取消在途执行，观测为 `shutdown`，任务仍可接管。新进程记录执行 ID，旧预留按未知处理 |
| 模型超时 | 从发起单次请求到流结束持续计时，触发真实取消，`termination=model_timeout`。等待 Agent 空闲并清理监听器 |
| 工具超时 | HTTP 接收和分页共用限时，扫描分文件检查时间。准备阶段直接失败，模型工具可在剩余额度内按错误结果继续。单次同步解析可能越过截止时刻 |
| 任务超时 | 阶段入口、提交前、发送前和工具检查同时核对墙钟，合并信号取消在途请求，`task_timeout` 不续期 |
| 网络、429、服务异常 | 当前 Provider 和 SDK 重试均为 0，固定端点每次流只允许一个 POST。GitHub 不在连接器内重试，可保留限流提示。模型可在权限和双重预算内请求新的工具调用 |
| 错误参数、损坏快照、格式失败、无额度 | 不自动重试相同失败。可纠正单个工具请求。输入或最终输出无效明确失败，证据不足时返回 `uncertain`。人工重新提交需要新业务 ID |
| 阶段恢复 | 仅重做未提交的工作，新的模型尝试使用新 ID，关联 `retryOf` 和 `retryReason`，按链长统计重试次数。工具用 `repeatOf` 与 `source` 区分实际重做和复用 |

同一次业务请求不能通过更换模型或重复提交刷新预算。SDK 的超时或本地取消只保证按支持的方式中止客户端工作。远端可能已经执行。更换 Provider 时要重新检查重试、重定向、流取消和用量协议。没有实现跨任务总限流。

## 如何沿 Trace 定位结果

```mermaid
flowchart TD
  T[业务 traceId] --> R[executionId 及恢复起点]
  R --> S1[读取依赖与发布的阶段 Span]
  R --> S2[agent_analysis 阶段 Span]
  S2 --> A1[请求 1 预留和结算事件]
  S2 --> C[工具调用及证据引用]
  A1 -.attemptId 关联.-> C
  S2 --> A2[请求 2 与候选校验]
  C -.已提交事实.-> A2
  R --> S3[assess_impact 与 finalize]
  S3 --> O[reportId 与最终结论]
```

Trace 是按业务 ID 汇合的完整记录。Span 是一次实际观察到结束的阶段调用。Event 是其中的瞬时记录，Attribute 是附带的阶段、执行 ID、下一检查点和证据数等字段。Parent Span ID 只描述真实嵌套。这里多个阶段共享业务 Trace ID，不构造跨进程父跨度。模型返回后才运行的工具以 `attemptId` 关联，并非嵌套在仍进行的生成请求中。

- `owner.sqlite` 只负责进程互斥。`session.sqlite` 保存 Durable 任务、请求映射、证据、执行轮次、尝试和报告。原文保留在快照目录。`trace.sqlite` 保存单独的 Chord 观测。三者职责分离，禁止用阶段日志推进检查点。
- 守卫成功后打开观测连接，默认约每秒批量刷新，保留七天。读取前 `flush`。关闭先收尾 Harness，再关闭观测、数据库，最后释放守卫。观测连接失败或数据缺失时仍返回授权业务摘要。`observation=recorded` 只表示有已落盘的跨度，不能推出全部完整。
- `runs` 记录新宿主第一次进入该任务的阶段与执行 ID。`restarts` 是 Durable 当前连续中断数，状态推进后可能清零。进程强杀不会留下可信的完成时间。查看下一次接管的起点和旧 `unknown` 即可推断中断，不能反推准确崩溃时刻。
- 导出只取业务 ID、摘要、时间、受控枚举、用量和证据引用。所有者和项目名转为摘要，模型指定的调用 ID 留在协议内。普通轨迹不保留消息、正文、凭据、异常堆栈和思考文本。业务 ID 必须由宿主提供无敏感信息的值，常见密钥前缀另做遮蔽。摘要不等于匿名化。原报告和本地 SQLite 仍需文件权限保护。
- 排查错误结论时先看 `status`、`reason`、`termination` 和最后一次 `phases`，再用 `attemptId` 查工具的 `permission`、`source`、`evidenceRef`，最后核对 `verification.issues`、来源和扫描覆盖。`bad_evidence` 的请求正常结束，但候选引文不在原文中，结果为 `uncertain / missing_snippet`。`checked=true` 说明完成了证据核验，`verified=false` 说明存在校验问题。`verified=true` 也不能代替扫描完整性与业务影响判断。`injected` 表示提供了哪些证据摘要，无法证明模型真正关注了哪些句子。
- [观测隔离测试](../test/governance-trace.test.ts)通过 Chord 的 `ingest` 向临时观测库写入含假密钥的异常、事件名、附加字段和一条额外的失败跨度。查询会过滤敏感字段。Durable 中已提交的报告、预算和终态保持不变。

## 亲手复现故障

继续在应用目录执行。每个脚本自行创建隔离的临时目录并清理。强杀只针对实验自己创建的子进程。

```powershell
node --conditions=source scripts/governance-permissions.ts
node --conditions=source scripts/governance-budget.ts
node --conditions=source scripts/governance-traces.ts model_timeout
node --conditions=source scripts/governance-recovery.ts D
node --conditions=source scripts/governance-recovery.ts F
npm run test:governance
npm run demo:governance
npm run check
```

[并发脚本](../scripts/governance-budget.ts)先用三条合成结果填充暂停任务，十个提交者从相同版本出发，走生产使用的 `publishJournal`。把断点放在 `reserveAttempt` 与 `settleAttempt`，查看当前文档、提议版本、序号与 ID。每轮只有一个提交得到第 4 个名额，再重放第 1 次结算三次并注入冲突。合成 Token 只验证幂等性，不进入用量实测。

[撤权脚本 D](../scripts/governance-recovery.ts)在已提交两个准备事实后停在 `agent_start`。父进程强杀，次进程用原目录、相同快照和拒绝策略启动。看 `runs[1]` 的 `snapshotReads`、`httpRequests` 和 `providerRequests`，三项均为 0。审计保留两项证据引用，授权查询返回空。该例从未预留模型请求，因此余额为 4。另有 E 在预留完成但尚未发送时停下，余额为 3。`balances` 逐次核对接管余额，按父进程实收数加明确的发送前预留计算。

### 案例 F　第三次请求发出后强杀

```mermaid
sequenceDiagram
  participant A as 原进程
  participant D as Durable
  participant F as Faux 与父进程探针
  participant B as 接管进程
  A->>D: 即时预留 1
  A->>F: 请求 1
  F-->>A: 查依赖和发布
  A->>D: 结算 1 并逐项保存工具事实
  A->>D: 即时预留 2
  A->>F: 请求 2
  F-->>A: 查 parse 用法
  A->>D: 结算 2 并保存查询
  A->>D: 即时预留 3
  A->>F: 请求 3，父进程收到回执
  Note over A,F: 强杀，未保存第 3 次响应
  B->>D: 取得守卫并打开原会话
  D-->>B: agent_analysis、3 次预留、已有事实
  B->>D: 记录接管，标记第 3 次未知
  Note over B,D: 重查授权、时限和快照
  B->>D: 即时预留 4，余额归零
  B->>F: 携带已提交事实请求 4
  F-->>B: 返回候选
  B->>D: 结算、核验、推进检查点
  B->>D: 提交报告与成功终态
```

| 可设置断点的位置 | 已经落盘的状态 | 剩余 |
|---|---|---:|
| [submitAnalysis](../src/analysis/requests.ts) | 选择 `discover`，设置固定授权上限、任务 ID、Trace ID 和期限，起点为 `agent_analysis` | 4 |
| [streamFn 与工具结束事件](../src/agent/analysis-agent.ts) | 第 1 次正常返回两个工具请求。先结算生成，再分别保存锁版本 1.0.0 和 2.0.0 的发布事实 | 3 |
| [符号查询](../src/tools/find-symbol-usage.ts) | 第 2 次请求已结算。命中 `example-sdk/legacy` 的 `parse`，本地别名为 `parseLegacy`，查询保存在同一任务内 | 2 |
| [Faux 工厂 respond](../scripts/governance-attempt.ts) | 第 3 次已预留，父进程确知已接收，业务库没有响应或用量 | 1 |
| [取得守卫](../src/runtime/startup.ts) 与 [stage](../src/analysis/task.ts) | 同一任务和检查点，新执行 ID。第 3 条转为 `unknown`，未退额度。授权和时限通过才读取快照 | 1 |
| [上下文组装](../src/agent/context.ts) | 第 4 次预留指向第 3 次。应用重读授权原文并注入三个事实，不再请求业务工具 | 0 |
| [候选校验](../src/analysis/agent-phase.ts) 与 [终态提交](../src/analysis/task.ts) | 结算第 4 次，验证前四项证据并推进到影响判定，再提交报告和终态 | 0 |

在 `results.json` 的 `recovery` 中选 `case=F`。对比两个 `runs` 的 `executionId`、`receipts` 和 `statuses`。父进程独立观测为 3 + 1 次，任务本身只确认 3 次本地发送，另有 1 次未知。所有 Faux 生成都没有真实 Token。换成 `F2` 会在完整响应返回、结算之前强杀，丢失的内存结果同样不能恢复。`H` 连续强杀四次后，剩余依次为 3、2、1、0，第五个进程没有请求并明确停止。

## 验收结论与限制

可写进简历的表述是“基于 Pi Durable 实现任务级原子预留与幂等结算，在本机 10 轮共 100 个并发预留提交中，每轮仅 1 个抢到最后额度。5 个恢复场景共强杀 8 次，未发生预算重置或超额。”权限组另有 7 次未授权工具调用与 2 次跨用户轨迹查询全部拒绝。此结论限于本地 SQLite、脚本化模型和受控输入。原始记录、分母、失败案例和耗时见[本次报告](../experiments/governance/report.md)。

强杀和存储故障会导致阶段跨度缺失。业务恢复仍以已提交事实为准。无法据此承诺硬实时中断、所有模型抗注入、跨机器协调、掉电耐久、外部账单恰好一次或线上性能。旧版 Agent 任务缺少新增设置与执行边界，当前不替它们补发请求或重建预算，历史公开实验文件保留。新任务请使用新目录。

第 4 周范围以[3.4 验收报告](../experiments/quality/report.md)为准。下一阶段首次设计时应明确无人值守任务采用谁的当前授权、重复事件如何去重、提醒与任务终态如何提交。
