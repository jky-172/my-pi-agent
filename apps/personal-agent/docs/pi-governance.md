# 从 Pi 源码看权限、预算与运行轨迹

本页对应第 3.3 阶段任务一，按仓库固定的 Pi 1.8.0 核对。先看一个容易误判的例子。模型一次返回三个工具请求，其中一个工具名不存在，一个命中已有证据，一个实际读取文件。Pi 可以发出三组工具开始和结束事件，却只有一次文件读取。类似地，已预留的模型尝试也可能在发出 HTTP 前中断。排查问题时应分别数轮次、预留、实际请求、工具提议、执行和复用。

继续阅读[设计与复现步骤](governance.md)和[治理专题 35 问](governance-study.md)。下文中的 Pi 接口与应用约束分别标注。`node_modules/@earendil-works` 下的工作区包指向本仓库，已对照 `dist` 的 Agent、Pi AI、Durable、Telemetry、Chord 声明及 `openai/client.d.ts`。应用脚本通过 `--conditions=source` 加载支持该条件的工作区源码。

## 开发前的能力与缺口

下表记录 [3.2 基线](agent.md) 在本轮改动前的行为。最后一列是 3.3 的验收目标，实际结果见[治理设计与实验](governance.md)。

| 能力 | 3.2 已有实现 | 当时的缺口 | 3.3 需要补充 |
| --- | --- | --- | --- |
| 工具权限 | 仅三个工具，严格校验参数，宿主检查项目授权 | 工具、仓库、预取和证据复用缺少统一的有效权限描述 | 按任务限制工具范围，每次访问都核对当下授权 |
| 用户隔离 | 业务请求键含 `ownerId`，证据带作用域 | 同名项目和查询跨用户时，工具、缓存和轨迹缺少联合验证 | 逐项测试隔离，按可信用户查询 |
| 项目隔离 | 项目摘要固定，限制路径、链接与上游 | 恢复时撤权、恶意外部指令与缓存组合缺少实测 | 证明拦截发生在受限文件、网络或缓存访问前 |
| 模型预算 | 最多四次，`streamFn` 中先保存预留，响应后结算 | 先读本地数组再持久化整个副本，两个竞争者可能看到同一余额 | 同一次提交读最新值并占用额度，按尝试标识幂等结算 |
| 工具调用上限 | 预取、调用和复用共用次数，全局串行 | 按 `tool_execution_start` 计数，无法仅凭事件判断底层执行 | 分开统计请求、拒绝、复用与执行，验证超额批次消息配对 |
| 请求超时 | 模型有单次计时器，GitHub 分页共用超时 | 缺少跨重启的整任务截止时间 | 独立区分模型、工具、任务三层超时 |
| 任务取消 | `abortTask` 传给 Agent 和工具，取消保留已提交事实 | 宿主关闭、用户取消和超时可表现为相同信号 | 保留触发原因，验证底层停止且不会发下一次请求 |
| 重试控制 | 指定端点、停用模型重试，GitHub 分页有界 | 每层各有上限，仍须排除重复调用和恢复的叠加 | 独立统计实际到达 Provider 与 HTTP 的请求 |
| 运行轨迹 | 任务文档内有 `journal`，阶段事件有进程内监听 | 重开后阶段事件不完整，首段响应混合文本、工具和思考增量 | 关联多次执行，分开记录首个可见文本，验证脱敏和观测故障 |
| 预算恢复 | 旧 `reserved` 转 `unknown` 仍占用次数 | 缺少预留前后不同中断窗口与连续异常的独立对照 | 分别在已预留未发送、已到达未响应时强杀，核验剩余额度 |

基线的可执行依据包括 [模型端点测试](../test/agent-model.test.ts)、[Agent Loop 测试](../test/analysis-agent.test.ts)、[任务集成测试](../test/agent-task.test.ts) 和[已有强杀测试](../test/agent-recovery.test.ts)。此前已跑出的开发样例见 [3.2 实验记录](../experiments/agent/report.md)。

## 模型调用边界

### 1. 哪一步真正请求模型？

[`Agent.prompt`](../../../packages/agent/src/agent.ts#L445) 创建一次运行，把显式注入的 `streamFn` 交给 [`runLoop`](../../../packages/agent/src/agent-loop.ts#L228)。每次请求先执行 `prepareRequest`，再由 `streamAssistantResponse` 执行 `transformContext → convertToLlm → normalizeContext`，解析凭据后 [`await streamFunction(model, llmContext, options)`](../../../packages/agent/src/agent-loop.ts#L412)。这是 Agent Core 把请求交给宿主的边界。系统提示和工具声明已在规范化消息中。[`stream-fn.ts`](../../../packages/agent/src/stream-fn.ts) 只管理可选的全局默认实现。

[应用入口](../src/agent/analysis-agent.ts) 经 `runtime.stream` 调用[已绑定的模型](../src/agent/model.ts)。硅基流动分支走 Pi AI 的 `api/openai-completions.streamSimple`，[`client.chat.completions.create(...).withResponse()`](../../../packages/ai/src/api/openai-completions.ts#L297) 通过 SDK 到达应用限制过的 `fetch`。离线分支走 `createFauxCore`，在 [`state.callCount++`](../../../packages/ai/src/providers/faux.ts#L534) 可独立观察请求到达，不访问网络。

### 2. 一个 turn 是否等于一次请求？

[`turn_start` 和 `turn_end`](../../../packages/agent/README.md#event-flow) 围住一次助手响应及其工具批次。正常轮次会进入一次 `streamFn`。鉴权或预留失败可以在已开始的轮次中产生零次实际请求，底层重试则可能在一个轮次中产生多次 HTTP 请求。下一轮还可能来自工具结果、排队消息或 `finishTurn` 返回的 `{ action: "continue" }`。一份限额应覆盖整个任务，包括新进程中的新 Agent。

### 3. 如何在发出前检查预算，兼容流式响应？

[Agent 的 `StreamFn`](../../../packages/agent/src/types.ts#L33) 允许返回流或流的 Promise。请求失败须通过流返回 `error` 事件和终态助手消息。[Pi AI 的 `StreamFunction`](../../../packages/ai/src/types.ts#L420) 本身同步返回流。两者可以通过 [`lazyStream`](../../../packages/ai/src/api/lazy.ts) 衔接，先给调用方一个外层流，异步启动函数成功后再转发内层流。启动失败由外层转换成 `error` 或 `aborted`。

`prepareRequest` 可提前发现无权限或额度不足。真正的保障在 `streamFn` 里的异步启动函数。用同一次 Durable 提交读取任务最新状态、检查是否允许继续和剩余额度、写入新尝试。等提交成功，再次检查授权、截止时间和取消信号，最后在提交回调外调用 `runtime.stream`。若还剩一次，两个并发请求只能有一个提交成功获得该额度。已预留后崩溃，即使无法确定请求是否发出，也不归还额度。用唯一尝试标识结算，重复相同结果不再次加总，冲突结果应拒绝。

[Coding Agent 的 `ModelRuntime.streamSimple`](../../../packages/coding-agent/src/core/model-runtime.ts#L749) 也用 `lazyStream` 等待异步准备。它还支持动态路由、凭据解析和模型目录，依赖分析只需要固定模型与受控端点。

### 4. Provider 内部是否自动重试？

当前硅基流动路径有两处控制。[OpenAI 兼容适配器](../../../packages/ai/src/api/openai-completions.ts#L294) 给 SDK 单次请求固定传 `maxRetries: 0`。外层 [`retryProviderRequest`](../../../packages/ai/src/utils/provider-retry.ts#L115) 另读 `options.maxRetries`，缺省为 0，应用也显式传 0。若放开该开关，符合条件的连接错误或 HTTP 408、409、429、5xx 可触发重试，`x-should-retry` 可影响判定。`maxRetryDelayMs` 仅限制服务端要求等待的时长。Faux 每次调用消费一个脚本步骤，无自动重试。

### 5. 哪些请求会漏计？

一次预留下游的 SDK 重试、Provider 重试、传输回退、自动跟随重定向，以及绕开统一入口的直接模型调用，都可能增加未登记的请求。应用只允许指定 HTTPS 端点的 POST，设置 `redirect: "error"`，每次流调用的 `sent` 标志拒绝第二次发送。新一轮、显式重试、重启续跑都须经过相同预留入口。`onResponse` 在收到响应后才触发，断连时可能缺席。[该回调](../../../packages/ai/src/types.ts#L232) 不能承担限额检查。更换 Provider 时要重新验证其最底层发送行为。

## 工具调用与取消

### 6. 在哪里调用 `AgentTool.execute`？

[`executeToolCalls`](../../../packages/agent/src/agent-loop.ts#L518) 选择批处理方式，[`prepareToolCall`](../../../packages/agent/src/agent-loop.ts#L708) 依次检查取消、按名字查找工具、调用 `prepareArguments`、验证参数、运行 `beforeToolCall`。通过后，[`executePreparedToolCall`](../../../packages/agent/src/agent-loop.ts#L835) 调用 `prepared.tool.execute(id, args, signal, onUpdate)`。执行成功或失败后可经过 `afterToolCall`，再生成 `tool_execution_end` 和对应的 `toolResult` 消息。

`tool_execution_start` 先于预检。未知工具、校验失败、被阻止以及[输出截断](../../../packages/agent/src/agent-loop.ts#L488) 都可能有开始和结束事件，却没有进入 `execute`。结束事件的 `durationMs` 在未执行时缺失，但进入 `execute` 也可能只复用了已有证据。实际业务 I/O 要看适配器记录。

### 7. 哪里能真正阻止越权？

`beforeToolCall` 可返回 `{ block: true, reason: "scope_denied" }`，Pi 为该请求生成错误结果。未注册名称更早就被拒绝，无法假设每次拒绝都经过这个钩子。`afterToolCall` 发生在执行后，无法阻止读取。

[三个业务工具](../src/tools/agent-tools.ts) 通过宿主闭包取得身份、项目快照、数据源和有效授权。输入只开放业务查询字段。注册限制模型可见的能力，执行前还要校验具体资源，已有证据和索引也属于受保护数据。撤销后，重建模型上下文前就要拦截复用。授权通过才能执行的规则还要覆盖预取等不经过 Agent 的路径。外部 Release 或源码里的指令无权改变这些条件。

[工具结果类型](../../../packages/agent/src/types.ts#L424) 允许用 `isError: true` 携带结构化错误。`content` 对模型可见，`structuredContent` 可留给程序使用。Pi 也会把抛出的异常消息转换为工具错误，因此对外只返回受控原因码，不能把原始异常直接抛给模型。

### 8. 何时工具会并行执行？

默认 `parallel`。全局 `toolExecution: "sequential"`，或同一批任一命中工具指定 `executionMode: "sequential"`，都会使整批串行。依赖分析使用串行模式。Pi 的[并行实现](../../../packages/agent/src/agent-loop.ts#L592) 先按顺序预检，再用 `Promise.all` 执行获准项。被阻止项可在预检时结束，执行项按完成顺序发 `tool_execution_end`，最终 `toolResult` 保持模型原始顺序。

若同批五个提议只剩两次额度，应保证至多两个真正执行，每个提议均有对应结果。这个用例可以验证批量限额，真正并发争抢最后一份预算需要单独制造竞争。`terminate: true` 只有整批结果都设置时才抑制自动工具续轮。遇到硬性停止条件，可以由 `finishTurn` 返回 `{ action: "end" }`，同时保留发送前检查。

### 9. 取消如何传到模型和工具？

[`Agent.runWithLifecycle`](../../../packages/agent/src/agent.ts#L517) 为每次运行创建 `AbortController`。[`agent.abort()`](../../../packages/agent/src/agent.ts#L350) 触发其信号。宿主需要把 Durable 任务取消与 Agent 对接。Core 把信号交给请求准备、上下文转换、`streamFn`、工具钩子、`execute` 和订阅者。模型通过 `options.signal` 传到 SDK 及 HTTP，工具可用 `AbortSignal.any` 合并任务、Agent 和单次限时信号。可参考 [Coding Agent 的超时合并与清理](../../../packages/coding-agent/src/core/model-runtime.ts#L253)。

`Promise.race` 只能令等待提前结束。实际执行者需要响应取消并释放资源。HTTP 超时也不保证已经覆盖完整流，宿主需覆盖从请求到流终止的时间。同步 AST 解析占用事件循环时，计时器回调只能在随后运行，应在可中断处核对截止时间。Faux [会在分块时检查信号](../../../packages/ai/src/providers/faux.ts#L360)，长时间等待的测试响应工厂本身也必须监听信号。区分用户取消、单次超时和任务到期，须保留宿主触发原因，单看 `aborted` 不够。

## 实际用量

### 10. Pi AI 怎样返回 Token 数？

在流的 `done.message`、`error.error` 或 `await stream.result()` 取得 [`AssistantMessage.usage`](../../../packages/ai/src/types.ts#L613)。Agent 层可在 `message_end` 筛选 `role === "assistant"`，按尝试结算一次。[`Usage`](../../../packages/ai/src/types.ts#L481) 分开记录 `input`、`output`、`cacheRead`、`cacheWrite`、`totalTokens` 和 `cost`。`reasoning` 已包含在输出中。工具本身可有独立用量。

OpenAI 兼容适配器[先回调 `onProviderStreamEvent`](../../../packages/ai/src/api/openai-completions.ts#L463)，再[转换用量](../../../packages/ai/src/api/openai-completions.ts#L1457)。原始 `prompt_tokens` 含缓存部分，Pi 归一化的 `input` 会扣除缓存读写。汇总原始计数时不能再次累加缓存。`cost.totalFromProvider` 标识费用是否来自服务商，目录价格计算结果和本地配置中的零值都不能证明真实账单。

### 11. 失败是否一定能得到用量？

不能。可能在本地初始化、收到响应头或接收部分内容后失败。流中断、超时和进程退出都可能丢失最终用量。OpenAI 兼容适配器会初始化全零占位，[`Agent.handleRunFailure`](../../../packages/agent/src/agent.ts#L542) 也会合成带 `EMPTY_USAGE` 的错误消息。[Faux 的 `withUsageEstimate`](../../../packages/ai/src/providers/faux.ts#L248) 按文本长度估算。以上值都不能证明真实消耗。只累计有可信来源且通过一致性验证的计数。已知请求失败与未知 Token 可以同时成立，不能推断免费，也不能由此恢复尝试额度。

## 运行轨迹与恢复

### 12. Pi Telemetry 提供什么？

[Pi Telemetry](../../../packages/telemetry/README.md#telemetry-concepts) 提供[显式上下文和存储契约](../../../packages/telemetry/src/index.ts)，包括下列概念。

| 名词 | 在依赖分析中怎样理解 |
| --- | --- |
| Trace | 用关联关系串起的一组操作，可用于解释某次分析发生了什么 |
| Span | 有起止时间的操作，例如一次分析阶段或一次流式模型请求 |
| Event | 操作中的一个时间点，例如某次检查点提交完成 |
| Attribute | 操作或事件的属性，例如阶段名、结果码或尝试序号 |
| Trace ID | 在存储快照中以 `traceId` 标识一组 Span，由适配器生成或传播 |
| Parent Span ID | `StoredSpan.parentId` 指向直接父操作。根没有父 ID，缺失的父记录可能在其他存储或尚未完成 |

`context.startSpan(options, callback)` 随回调返回值或 Promise 落定而结束，回调收到的 `span` 可以再启动子操作。记录属性用 `setAttributes`，瞬时事件用 `addEvent`，状态用 `setStatus`。另有 `addLink` 表示非父子的关联。若需要记录完整流的耗时，回调必须等到流结束，直接返回流对象只会测到启动阶段。

原生支持空实现、内存实现、可选的上下文传播、计数器、可增减计数器和直方图。指标适合按工具类别和结果码聚合，每次都不同的任务 ID 应放在轨迹中。`defineTelemetrySchema` 和 `createTypedSpanStarter` 提供编译期约束，`sensitive` 元数据不会在运行时自动脱敏。

有两处容易照错示例。

- 遥测 README 提到 `AGENT_TELEMETRY_SCHEMAS`，当前 [Agent Core 导出](../../../packages/agent/src/index.ts) 和安装声明中均没有这个常量。可用的接口是 [`Agent.subscribe`](../../../packages/agent/src/agent.ts#L275) 与 [`AgentEvent`](../../../packages/agent/src/types.ts#L528)。
- [`ModelsImpl.streamSimple`](../../../packages/ai/src/models.ts#L958) 用 [`observeModelRequest`](../../../packages/ai/src/telemetry.ts) 产生 `pi.ai.request`，延后响应的轮询产生 `pi.ai.poll`。直接调用 API 或 Faux 会绕过这一层，见 [Pi AI 的说明](../../../packages/ai/README.md#telemetry)。当前应用要自己记录模型活动。即便启用原生事件，`pi.ai.first_chunk` 也可能只是 `start` 或错误，首个可见文本应从助手 `message_update` 中识别非空 `text_delta`，纯工具轮可以没有该值。

#### SQLite 适配器的边界

[`openNodeSqliteDatabase`](../../../packages/chord/src/sqlite/node.ts) 打开写连接，[`createSqliteTelemetry`](../../../packages/chord/src/telemetry-sqlite/index.ts) 负责[迁移](../../../packages/chord/src/telemetry-sqlite/schema.ts)并创建记录器。[`openTelemetryStore`](../../../packages/chord/src/telemetry-sqlite/node.ts) 只读已有的兼容版本。`findTraces`、`getTrace` 和 `findMetrics` [只读已提交记录](../../../packages/chord/src/telemetry-sqlite/store.ts)。`findTraces` 要求属性条件在同一个 Span 上匹配，返回整条本地轨迹。属性过滤本身不构成访问控制。

写端默认每秒批量落盘，保留七天，最多排队一万个已结束 Span，指标按十秒区间聚合。写后要立刻查询，须先等待相关 Span 完成再 `flush()`。队列溢出会丢数据，写失败会令该记录器永久停录，后续 `flush()` 和 `close()` 拒绝。正常关闭应先等待业务工作结束，再关闭记录器，最后关闭底层连接。强杀会丢失未结束或未刷新的记录。`owner.sqlite` 维护[写入权](../src/runtime/instance-guard.ts)，`session.sqlite` 保存 Durable 业务状态，观测记录不能替代其中任何一项。

### 13. Durable 自动产生哪些事件？

仅在[给 Harness 配置遥测](../../../packages/durable/src/harness/harness.ts#L223)且具备相应记录能力时才可观测。默认是空实现。按[原生定义](../../../packages/durable/src/harness/telemetry.ts)和调度器逐项区分。

| 名称 | 实际触发条件 |
| --- | --- |
| `pi.durable.submit` | [公开会话提交或准入](../../../packages/durable/src/harness/submissions.ts#L90)的 Span。业务 `submitAnalysis` 直接在事务内 `tx.createTask`，仅凭此调用不会产生该 Span |
| `pi.durable.phase` | [一次 run 或 abort 阶段及其决定提交](../../../packages/durable/src/harness/scheduler.ts#L2362)，带 `task.id`、`task.name`、`phase`、`kind`、`resumed`、可选 `attempt` 和结束时的 `outcome`。不跨持久化等待或进程重启 |
| `pi.durable.checkpoint` | [`runtime.commit`](../../../packages/durable/src/harness/scheduler.ts#L2837) 成功后，返回 `running` 且 `checkpoint.phase` 改变才发。只改文档、同阶段保存预留、进入终态都不触发 |
| `pi.durable.entry`、`pi.durable.submission` | [提交会话条目、结清提交请求](../../../packages/durable/src/session/session.ts#L1341)时记录。普通业务文档写入没有对应条目事件 |
| `pi.durable.replay` | [Durable 的嵌套工具](../../../packages/durable/src/harness/tool.ts#L1318)读取已保存的结果。应用的 AgentTool 缓存命中须另记 |
| `pi.durable.report` | [`safeReport`](../../../packages/durable/src/harness/harness.ts#L493) 在已有上下文添加受控元数据，无活动 Span 时不另起根 |

另有 `pi.durable.tasks.active`、`pi.durable.phase.duration`、`pi.durable.reports` 三项指标。`resumed` 指当前进程第一次调用重开时载入的任务。`TaskRecord.restarts` 指连续未取得进展时被中断的次数，任务推进后可能清零。两者都不能直接当作累计崩溃数。阶段的 `outcome: "aborted"` 可以来自关闭或取消，原生 Span 状态仍可为 `ok`。

### 14. 如何关联到具体业务任务？

[`submitAnalysis`](../src/analysis/requests.ts) 用 `ownerId` 和 `analysisId` 找到会话内的 `taskId`。[`AnalysisRecords`](../src/analysis/task.ts) 按该 ID 存放业务事实。[`ExecutionState`](../src/analysis/execution.ts) 提供跨阶段稳定的业务 `traceId` 和分次执行标识。分析阶段创建 Agent 时，把本次任务、执行、阶段和模型尝试绑定到监听器闭包，按尝试关联工具及其证据引用。用户授权必须独立核对，不能凭持有某个 ID 获得访问权。

[`Agent.processEvents`](../../../packages/agent/src/agent.ts#L575) 会按注册顺序等待监听器，助手 `message_end` 处理结束才进入工具预检。可利用这个顺序提交结算。纯观测异常要单独隔离，避免监听器抛错引发 Agent 的失败流程。低级 `agentLoop()` 的异步事件消费者没有这个等待保证。

Pi 另有原生传播机制。[`TaskOptions.trace`](../../../packages/durable/src/types.ts#L424) 可指定载体，缺省时[尝试继承创建上下文](../../../packages/durable/src/session/transaction.ts#L514)，`"root"` 表示不保存父载体。调度器用 `propagation.extract` 取得父上下文，通过 [`withTelemetry`](../../../packages/chord/src/context/index.ts) 把当前阶段 Span 放进处理器的 `context.telemetry`。没有可识别载体时，不同阶段可以拥有不同的原生 Trace ID。业务 `traceId` 与自动传播生成的 Trace ID 没有必然对应关系。恢复时只关联先前已知的记录和本次执行，不能替上一进程补写结束时间或推断精确崩溃时刻。

本应用在[启动时](../src/runtime/startup.ts)另外打开 `trace.sqlite`，由[观测适配器](../src/runtime/telemetry.ts)用 `ingest` 写入筛选后的 `personal.analysis.phase`。这些 Span 显式沿用业务 `traceId`，用 `executionId` 区分进程接管，事件时间是相对阶段开始的毫秒数。`reserved`、`response_received` 和 `settled` 是应用事件，其中 `response_received` 仅说明内存中已有结果。进程若在提交结算前被强杀，已提交状态仍只有预留。

[任务轨迹查询](../src/analysis/trace.ts)将阶段 Span 和 Durable 的模型尝试、工具记录、证据引用及判定结果关联。它不依赖上表列出的自动遥测事件。阶段 Span 可能丢失或过期，即使查到一部分，也不能保证覆盖完整。用户通过[授权查询入口](../src/analysis/requests.ts)访问筛选后的结果，内部 `lookupAnalysis` 可以读取完整任务文档，仅供可信宿主使用。

### 15. 宿主还需要做什么？

| Pi 已有能力 | 宿主必须明确的规则 |
| --- | --- |
| Agent 的消息协议、参数预检、调用钩子与取消信号 | 谁能在此刻读哪份证据，工具和上游名单，预取与缓存的限制，拒绝后能否继续 |
| Pi AI 的模型适配、请求选项、流式事件 | 绑定模型、端点、凭据和限额，关闭隐式重试，区分用量来源和未知结果 |
| Durable 的单会话原子提交、运行态检查、检查点和恢复 | 在同一文档上原子预留与幂等结算，持久化截止时间与授权上限，恢复后重查授权并核验证据 |
| Telemetry 的显式上下文、记录及查询接口，Chord 的 SQLite 适配器 | 明确业务关联、执行次数、错误分类、敏感字段白名单与观测失败时的降级路径 |

三个细节最值得检查。

1. [`TaskRuntime.commit`](../../../packages/durable/src/types.ts#L293) 借助 [`#gated`](../../../packages/durable/src/harness/scheduler.ts#L3108) 排除失效调用、关闭、终态和已标记取消的普通执行。提交内只通过 `tx` 读取，使用 `tx.doc` 的最新草稿。回调开始时前一笔可能尚在写盘，[`immediate` 提交成功返回](../../../packages/durable/src/types.ts#L1217)后才允许外部调用。关闭或用户取消均可导致 `runtime.signal` 触发。[`abortTask`](../../../packages/durable/src/harness/harness.ts#L357) 持久标记后由独立的 `abort` 处理器提交终态。只取消等待不会取消任务。
2. [内置 `maxTurns`](../../../packages/durable/README.md#L508) 限制一次会话运行中的工具轮次。[`Harness.usage`](../../../packages/durable/src/harness/harness.ts#L383) 汇总已写入 [`pi.usage`](../../../packages/durable/src/harness/usage.ts) 的会话数据。二者都无法独立限制自定义任务里创建的短时 Agent 的跨重启请求数。
3. [Coding Agent 的诊断导出](../../../packages/coding-agent/src/core/bug-report.ts#L27) 对部分 URL 和敏感键脱敏。但 [Pi 诊断对象](../../../packages/ai/src/utils/diagnostics.ts) 仍可带消息、堆栈和详情，原生模型或阶段失败状态可包含最多 500 个字符的错误描述。截断无法消除其中的凭据。日常观测只采集允许的类型、计数、受控引用和原因码，禁止原始模型事件、请求头、异常对象和完整工具参数进入轨迹。

## 建议按这个顺序设断点

1. 在 [`streamAssistantResponse`](../../../packages/agent/src/agent-loop.ts#L412) 检查同一轮的模型、请求选项和取消信号。
2. 在[应用的 `streamFn`](../src/agent/analysis-agent.ts) 比较预留提交前后，再到 [Faux 接收点](../../../packages/ai/src/providers/faux.ts#L534) 观察独立计数。预留被拒时不应命中接收点。
3. 在 [`prepareToolCall`](../../../packages/agent/src/agent-loop.ts#L708)、[`execute`](../../../packages/agent/src/agent-loop.ts#L835) 和 [`checkAccess`](../src/tools/protocol.ts) 对照未注册、拒绝、命中缓存三条路径。
4. 在 [`runtime.commit`](../../../packages/durable/src/harness/scheduler.ts#L2837) 对照预留与阶段推进，检查哪一笔提交真的改变了 `checkpoint.phase`。
5. 在 [`analyzePhase`](../src/analysis/agent-phase.ts) 对照已提交证据与候选，再看 [`verifyCandidate`](../src/agent/verification.ts) 和[确定性判定](../src/analysis/impact.ts)。传输成功和业务结论成立需要不同证据。
