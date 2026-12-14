# 从 `agent.prompt()` 跟到下一次模型请求

一次升级分析为什么会多次调用模型？假设已经拿到锁定版本和发布记录，知道上游移除了 `example-sdk/legacy` 的 `parse`。模型还需要一条项目证据。它先发出 `find_symbol_usage` 请求，宿主查到本地别名 `parseLegacy`，模型在**下一次请求**中才看到这条结果。只保存最后一句话，就无法解释结论来自哪里。

以下按 [Personal Agent 锁定的 Pi 版本](../package.json) 阅读。图里的两轮是对协议的示意。文末有可单步运行的离线测试，另见 [三项工具的协议](pi-tool-calling.md) 和[业务实现](tools.md)。

## 一次完整的 Tool Calling

```mermaid
sequenceDiagram
    participant H as 应用宿主
    participant A as Agent
    participant L as runLoop
    participant P as Pi AI 与模型
    participant T as 业务工具
    H->>A: 订阅事件，prompt 启动已确认的任务
    A->>L: runAgentLoop（消息、上下文、配置、事件接收器、信号、streamFn）
    L-->>A: agent_start，turn_start，输入消息事件
    L->>L: prepareRequest → transformContext 注入证据 → convertToLlm → normalizeContext
    L->>P: streamFn（模型、消息、请求选项）
    P-->>L: start，toolcall_start，toolcall_delta，toolcall_end，done
    L-->>A: message_end（assistant 含 toolCall，id 为 c1）
    L-->>A: tool_execution_start（c1）
    L->>L: 查表、预处理、参数校验、beforeToolCall
    alt 通过预检
        L->>T: execute（c1，参数，取消信号，更新回调）
        T->>T: 核对授权与快照，复用或查询用法
        T-->>L: 摘要、状态、结构化结果
        L->>L: afterToolCall
    else 未知工具、参数错误或调用被阻止
        L->>L: 构造 isError 结果
    end
    L-->>A: tool_execution_end（c1）
    L-->>A: message_start，message_end（toolResult，toolCallId 为 c1）
    L->>L: 追加结果，finishTurn
    L-->>A: turn_end
    opt 仍需继续且宿主允许
        L-->>A: turn_start
        L->>P: 重新构造请求，带上 c1 和对应结果
        P-->>L: start，文本事件，done
        L-->>A: message_end（assistant 候选答案）
        L->>L: finishTurn
        L-->>A: turn_end
    end
    L-->>A: agent_end
    A->>A: 等待订阅者，finishRun
    A-->>H: prompt 完成，宿主检查停止原因和证据
```

## 从输入到回答

### 1. Pi Agent Core 和 Pi AI 各做什么？

一次普通的 LLM 调用给出一次响应，响应可以只包含“请查询用法”。[Pi AI](../../../packages/ai/README.md) 负责模型、认证、请求协议、流式响应和用量，把不同供应商的返回值转换成统一消息。[Agent Core](../../../packages/agent/README.md) 持有对话，识别工具请求，执行工具，追加结果，决定要不要再问一次。这段反复执行的控制流程叫 **Agent Loop**。

这里的 ReAct 指模型根据手头证据决定下一步行动，再根据观察结果调整下一步。上例中的行动是查询导入，观察是本地别名和来源位置。复盘只需看可观察的工具请求、结果和候选答案，无需记录模型的隐藏推理。应用还得回答 Pi 无法替项目决定的问题，例如该用户能查哪个快照、哪些引用足以支撑影响结论。

### 2. `Agent` 和 `agentLoop()` 是怎样的关系？

两者共用 [`runAgentLoop`](../../../packages/agent/src/agent-loop.ts#L111)。[`Agent`](../../../packages/agent/src/agent.ts#L441) 给它传入维护状态和等待订阅者的事件接收器。低层 [`agentLoop()`](../../../packages/agent/src/agent-loop.ts#L47) 给它传入向 `EventStream` 推送事件的接收器，调用者自行消费，循环不会等待外部消费者处理完每条事件。要在下一步执行前强制做检查，必须放进执行路径上的钩子或宿主函数。

### 3. `prompt()` 内部的调用链是什么？

1. [`prompt → normalizePromptInput → runPromptMessages`](../../../packages/agent/src/agent.ts#L382) 将字符串转为带时间戳的 `user` 消息，也能接收消息或消息数组。运行中的同一实例拒绝并发 `prompt()`。
2. [`runWithLifecycle`](../../../packages/agent/src/agent.ts#L517) 创建本次运行的 `AbortController`。[`createContextSnapshot`、`createLoopConfig`](../../../packages/agent/src/agent.ts#L469) 取消息和工具数组的浅拷贝，装入模型、钩子和队列读取函数。
3. [`runAgentLoop → declareToolChanges → runLoop`](../../../packages/agent/src/agent-loop.ts#L111) 追加初始输入，发出启动、回合和消息事件。之后[逐轮准备请求](../../../packages/agent/src/agent-loop.ts#L228)。
4. [`streamAssistantResponse`](../../../packages/agent/src/agent-loop.ts#L390) 整理消息并调用 `streamFn`。它把流中的增量转成 `message_update`，以 `response.result()` 取得完整助手消息，发出 `message_end`。工具参数分片到达时不会启动工具。
5. [`runLoop`](../../../packages/agent/src/agent-loop.ts#L254) 检查停止原因和工具块，按需进入 `executeToolCalls`，回注结果，调用 `finishTurn`，发出 `turn_end`。如需继续就回到准备请求，否则发出 `agent_end`。
6. [`processEvents → finishRun`](../../../packages/agent/src/agent.ts#L560) 完成监听和清理。`await agent.prompt(...)` 的值是 `void`。应从事件或 `agent.state.messages` 检查实际结束方式，不能把 Promise 正常完成当作成功报告。

[`continue()`](../../../packages/agent/src/agent.ts#L393) 则从已有消息继续，通常让末条 `user` 或 `toolResult` 直接进入 `runAgentLoopContinue`，不会重复添加用户输入。空历史或只有系统消息会报错。末条是 `assistant` 时，必须还有排队的 `steer` 或 `followUp` 消息，优先取前者，否则报错。进程重启后仅凭任务 ID 调用它无法找回旧对话。

### 4. System Prompt、Messages 和 Tools 如何组装？

系统提示词规定身份、边界和输出要求。用户消息表达这一次要分析哪个包、哪个目标版本。Release 正文、源码注释及工具返回的外部文本都属于待分析材料，不能提升成系统指令。授权检查留在宿主。

- [`createMutableAgentState`](../../../packages/agent/src/agent.ts#L83) 用 `initialState.systemPrompt` 和工具声明生成首条系统消息。如果传入的历史已经以系统消息开头，就沿用那条消息。读取 `state.systemPrompt` 时会重放系统消息。
- [`toToolDeclaration`](../../../packages/ai/src/utils/transcript.ts#L123) 提取名称、描述、输入 Schema 和可选采样约束。`execute`、宿主闭包、`label`、`outputSchema` 留在本地。[工具声明变更](../../../packages/agent/src/agent-loop.ts#L342)由系统消息的 `toolsAdded`、`toolsRemoved` 表达。
- 最终的 [`TranscriptContext`](../../../packages/ai/src/utils/transcript.ts#L30) 只含 `messages`。适配器从消息重建当前指令和可见工具。例如 [OpenAI Completions](../../../packages/ai/src/api/openai-completions.ts#L1420) 将本项目的声明转换为 `type: "function"` 的工具列表。

### 5. 谁选择工具，谁允许执行？

模型根据问题、已知证据、工具描述和参数 Schema 生成调用。比如 [`usageParams`](../src/tools/find-symbol-usage.ts#L15) 要求包名和导出名，路径可选。上游只说移除了 `parse` 时，模型可以仅按符号查候选，不能根据下游导入反推出上游入口。若把路径设成必填，就容易诱导模型猜测。

在 OpenAI Completions 协议中，助手的 [`tool_calls`](../../../packages/ai/src/api/openai-completions.ts#L1275) 带调用 ID、函数名和 JSON 字符串形式的参数。Pi AI 对[流式片段](../../../packages/ai/src/api/openai-completions.ts#L570)进行组装。下表展示一对消息的关键字段，省略元数据。

| 消息 | 在 Pi 内部要观察的字段 |
| --- | --- |
| 助手的工具块 | `type: "toolCall"`，`id: "c1"`，`name: "find_symbol_usage"`，`arguments: { packageName: "example-sdk", exportName: "parse", importPath: "example-sdk/legacy" }` |
| 工具结果消息 | `role: "toolResult"`，`toolCallId: "c1"`，`toolName: "find_symbol_usage"`，`isError`，`content` |

Function Calling 提供了可识别、可关联的调用协议。把相同 JSON 写在助手的普通文本块里，只会得到一段文本。[循环按 `type === "toolCall"` 筛选](../../../packages/agent/src/agent-loop.ts#L268)，仅凭文本或 `stopReason` 不会执行函数。

### 6. 执行、失败和回注怎样串起来？

[`prepareToolCall`](../../../packages/agent/src/agent-loop.ts#L708) 检查取消信号，按名称查工具，调用可选的 `prepareArguments`，经 [`validateToolArguments`](../../../packages/ai/src/utils/validation.ts#L54) 校验后进入 `beforeToolCall`。未知工具和坏参数到不了这个钩子。通过后才会 [`execute(id, params, signal, onUpdate)`](../../../packages/agent/src/agent-loop.ts#L824)，随后 [`afterToolCall`](../../../packages/agent/src/agent-loop.ts#L862) 可修正结果。执行函数本身仍须核对授权，避免直接调用时绕过限制。

| [工具结果字段](../../../packages/agent/src/types.ts#L424) | 在用法查询中的作用 |
| --- | --- |
| `content` | 供模型的有限摘要，例如命中总数、前三条位置和扫描覆盖情况。第 9 节说明请求时怎样合并它。 |
| `structuredContent` | 宿主可在 `tool_execution_end` 取得完整匹配列表，用于证据核对。构建 `toolResult` 消息时会省略它。 |
| `details` | 会进入消息，默认消息转换只过滤角色。这里适合放可披露的状态，不能放凭据或私有数据。 |

[`createToolResultMessage`](../../../packages/agent/src/agent-loop.ts#L933) 用调用 ID 配对结果。[回注](../../../packages/agent/src/agent-loop.ts#L284)后，下次请求的历史就有助手调用及其结果，适配器再把结果转成 [`role: "tool"` 与 `tool_call_id`](../../../packages/ai/src/api/openai-completions.ts#L1343)。

工具失败通常也会产生 `isError: true` 的结果。比如 `read_dependency_required` 提示先补锁定版本，`scope_denied` 表示当前权限不足，应结束或说明限制。宿主需给出安全、可判读的错误内容，阻止持续越权，不能依赖模型自行放弃。

**同轮多个调用**默认[依次预检，再并发执行](../../../packages/agent/src/agent-loop.ts#L592)，结束事件按各自完成时机发出，结果消息按原始调用顺序排列。全局 `toolExecution` 或本批任一工具的 `executionMode` 为 `"sequential"` 会使[整批串行](../../../packages/agent/src/agent-loop.ts#L518)。[三个业务工具](../src/tools/agent-tools.ts)使用串行。模型在同一批中已经写好了所有参数，如果第二个查询需要模型先理解第一个结果，就必须再请求一次模型。

### 7. 何时结束，怎样防止无限循环？

[终止判断](../../../packages/agent/src/agent-loop.ts#L254)有几条容易混淆的分支。

- 助手返回 `error` 或 `aborted` 时会调用 `finishTurn`，随后结束，钩子不能强制继续。若输出因 `length` 截断且包含工具块，Pi 会[拒绝整批调用](../../../packages/agent/src/agent-loop.ts#L488)，生成错误结果，默认仍可继续。本业务不能把截断内容当完整候选。
- 正常回合在工具结果入列后、`turn_end` 前调用 `finishTurn`。`{ action: "end" }` 直接结束。只要本批并非[所有结果都标明 `terminate: true`](../../../packages/agent/src/agent-loop.ts#L690)，工具结果通常就会触发下一轮。
- `steer()` 提供下一轮输入，`followUp()` 在原本可以停止时追加任务。`{ action: "continue" }` 在没有自然续轮时额外触发一轮。没有工具续轮、待处理消息或显式继续要求时结束。

模型重复请求同一个工具，哪怕每次都失败，也可能形成循环。宿主必须在发请求前检查剩余额度，在执行工具前限制尝试次数，并在回合末检查停止标志。**只限制每次的输出 Token 无法限制总轮数。**

### 8. 模型请求、回合和业务任务怎样计数？

| 单位 | 边界 | 开头示意中的数量 |
| --- | --- | --- |
| 模型逻辑请求 | 一次调用模型流函数，返回一条完整助手消息或错误 | 2 |
| Agent Turn | 从 `turn_start` 到 `turn_end`，包括该响应触发的整批工具 | 2 |
| Agent 运行 | 一次 `prompt()` 或 `continue()` 驱动的生命周期 | 1 |
| Durable 业务任务 | 同一任务 ID 下的输入、取证、分析、校验、提交及必要的恢复 | 1 |

一次响应请求三个工具，仍是一个回合。准备请求时被拦截，可能已经收到 `turn_start`，却没有请求离开机器。Provider 重试又可能使一次逻辑请求产生多次 HTTP 尝试。不能用回合数计算实际费用。

## 请求构造与宿主约束

### 9. `prepareRequest`、`transformContext` 和 `convertToLlm` 各改变哪一层？

上下文工程就是决定本次请求要给模型看哪些事实、如何表达来源、如何在长度限制内保留正确含义。这里的关键是明确改变会持续多久。

| 顺序 | Pi 在哪里调用 | 作用范围 |
| --- | --- | --- |
| 1 | [`prepareNextTurn`](../../../packages/agent/src/agent-loop.ts#L195) | 仅当已有完成的回合并将继续时运行，可准备新的上下文、待加消息、模型或思考级别。 |
| 2 | [`prepareRequest(request, signal)`](../../../packages/agent/src/agent-loop.ts#L228) | 包括首轮，每次都在待发消息入列后调用。返回的 `context`、`model`、`thinkingLevel` 影响本轮和后续轮次。该钩子无法通过独立的 `messages` 字段追加消息，也不会重新轮询插队队列。 |
| 3 | [`transformContext(messages, signal)`](../../../packages/agent/src/agent-loop.ts#L400) | 将 `AgentMessage[]` 变成本次请求的 `AgentMessage[]`。需要修改内容时，返回新数组及改动过的消息副本，原地修改会污染共享历史。[契约](../../../packages/agent/src/types.ts#L231)要求转换失败时返回安全的消息列表，并由宿主阻止不安全的请求。 |
| 4 | [`convertToLlm(messages)`](../../../packages/agent/src/agent.ts#L39) | 产出 Pi AI 的 `Message[]`。默认只保留 `system`、`user`、`assistant`、`toolResult` 四种角色，不负责字段脱敏。 |
| 5 | [`normalizeContext → getApiKey → streamFn`](../../../packages/agent/src/agent-loop.ts#L406) | 规范化为消息序列，按配置解析认证，再把模型、上下文和请求选项交给模型层。 |

项目的 [`buildContext`](../src/agent/context.ts) 将相关锁定版本、带引用的发布片段、查询结果和覆盖缺口放入本次用户消息。成功工具结果保留一条指向合并后数据的短消息，错误结果提供下一步纠错线索。同一证据不用在每条历史结果中展开一遍。[已有证据复用](../src/tools/agent-tools.ts)还减少了文件访问和上游请求，前提是任务范围、授权、参数和快照都匹配。

直接塞入整个锁文件和全部源码会挤占输出空间、引入无关或敏感文本，也让模型更难找到变更出处。优先保留目标、约束、当前变更、原文引用和覆盖缺口。要裁掉旧工具历史时，应将一条助手消息和它发出的**全部**调用结果视为一组。如果只保留 `c1` 的结果，供应商可能找不到对应的调用。若保留调用却删掉结果，协议又会出现未回答的请求。当前实现保留这些配对。

### 10. 在哪里接管模型请求？

[`AgentOptions.streamFn`](../../../packages/agent/src/agent.ts#L115) 是每个实例的入口。它接收 `(model, context, options)`，可异步返回 `AssistantMessageEventStream`。按 [`StreamFn` 契约](../../../packages/agent/src/types.ts#L27)，模型调用失败要用流中的错误事件和最终 `error` 或 `aborted` 消息表达。旧版调用方可用[默认流函数](../../../packages/agent/src/stream-fn.ts)，不同用户的权限和预算不宜放进全局默认值。

例如 [`runAnalysisAgent`](../src/agent/analysis-agent.ts) 先用 `prepareRequest` 检查授权和剩余次数。`transformContext` 构造证据失败时，保留异常到 `failure`，返回空数组。流函数用 Pi AI 的 [`lazyStream`](../../../packages/ai/src/api/lazy.ts#L65) 包装异步准备操作。内部 `guard()` 发现失败就阻断请求，`lazyStream` 将异常转为流内错误，模型不会收到空上下文。`prompt()` 返回后再把原始异常交给宿主处理。

- **参照实现**见 [Coding Agent 的 SDK](../../../packages/coding-agent/src/core/sdk.ts#L403)。它用 `streamFn` 转交 [`ModelRuntime.streamSimple`](../../../packages/coding-agent/src/core/model-runtime.ts#L749)。这个类的私有 [`prepareRequest`](../../../packages/coding-agent/src/core/model-runtime.ts#L672) 做认证和 Provider 准备，与上一节的 Agent 回调属于不同层。Pi AI 也支持 [`createProvider` + `createModels`](../../../packages/ai/README.md#L1348) 注册自定义供应商。
- **本项目的单端点路径**用 [`siliconFlow`](../src/agent/model.ts) 绑定白名单内的模型和固定地址，认证使用 `SILICONFLOW_API_KEY`。这里按 [Pi AI 的直接调用接口](../../../packages/ai/README.md#L1488) 使用 [`openai-completions.streamSimple`](../../../packages/ai/src/api/openai-completions.ts#L652)。离线用 [`createFauxCore`](../../../packages/ai/src/providers/faux.ts#L461) 和 `setResponses`。两者都交给同一个 [`runAnalysisAgent`](../src/agent/analysis-agent.ts)，无需向进程全局注册模型。
- **兼容性**要按实际端点配置。Pi 的 [`detectCompat`](../../../packages/ai/src/api/openai-completions.ts#L1537) 没有硅基流动专用分支。绑定模型的 `compat` 可以指定 `maxTokensField: "max_tokens"`、禁用 `store`，并按模型选择思考参数格式。工具块、调用 ID、流末用量是否符合预期仍需用真实响应检查。
- **请求限制**通过流函数的选项传入 `signal`、`timeoutMs`、`maxTokens`、`maxRetries: 0`。[基础选项转换](../../../packages/ai/src/api/simple-options.ts#L49)会根据剩余上下文进一步收紧输出上限。[适配器](../../../packages/ai/src/api/openai-completions.ts#L294)关闭 SDK 重试，Pi 自己的 [`retryProviderRequest`](../../../packages/ai/src/utils/provider-retry.ts#L115) 读取 `maxRetries`。`maxRetryDelayMs` 只限制等待时长。切勿将模型或用户提供的任意 [`samplingParams`](../../../packages/ai/src/types.ts#L247) 合并进请求，它能覆盖已设字段。

### 11. 订阅事件时能观察哪些事实？

[`agent.subscribe(listener)`](../../../packages/agent/src/agent.ts#L275) 返回取消订阅函数。[`processEvents`](../../../packages/agent/src/agent.ts#L575) 先更新内部状态，再依次等待 `listener(event, signal)`。因此异步持久化会影响后续执行，监听器若等待同一次运行的 `waitForIdle()` 会互相等待。

| [事件](../../../packages/agent/src/types.ts#L528) | 如何解读 |
| --- | --- |
| `agent_start`、`turn_start` | 分别标记循环和回合开始。要精确观察发请求，仍需在 `streamFn` 或传输层计数。 |
| `message_start`、`message_update`、`message_end` | 先按角色区分用户、助手和工具。助手结束消息里可读 `stopReason`、`usage` 和完整调用块。 |
| `tool_execution_start`、`tool_execution_update`、`tool_execution_end` | 开始事件早于预检，连无效尝试都会触发。更新事件只在工具报告进度时出现。结束事件提供结果与错误状态，实际读盘、外部请求和复用需要工具层区分。 |
| `message_end` 且角色为 `toolResult` | 可按调用 ID 观察结果消息。检查下一轮实际输入，才能确认经过上下文转换后模型能看到什么。 |
| `turn_end`、`agent_end` | 一轮结束及本次循环结束。等待 `prompt()` 或 `waitForIdle()` 完成后再释放资源。 |

不要整体序列化事件。原始参数、响应头、错误正文和推理块可能包含私有内容。发生异常时，[Agent 还可能合成失败助手消息](../../../packages/agent/src/agent.ts#L542)，因此助手的 `message_start` 时刻可能只是本地失败通知，不能一律解读为收到第一个正文 Token。Pi AI 的 [`pi.ai.first_chunk`](../../../packages/ai/README.md#L1207) 同样可能标记初始化错误。直接调用底层 API 不会自动创建 `Models.streamSimple` 的请求跟踪记录。[应用监听器](../src/agent/analysis-agent.ts)把请求启动到首次 `message_update` 携带 `text_delta`、`toolcall_start` 或 `thinking_delta` 的时间记为 `firstResponseMs`，不保留推理文本。

### 12. 如何将任务取消传到模型和工具？

[`agent.abort()`](../../../packages/agent/src/agent.ts#L350) 触发当前运行持有的信号。`prompt()` 的第二个参数用于图片，外部任务信号需要宿主桥接。启动前先检查外部信号，运行期间监听 `abort` 并调用 `agent.abort()`，把信号沿 `streamFn` 和工具 `execute` 的第三个参数传下去。覆盖整个流的超时计时器也能触发这条路径。

循环在[工具预检](../../../packages/agent/src/agent-loop.ts#L718)拒绝已取消的调用。模型请求、文件扫描和网络 I/O 都需配合响应。只让外层 Promise 超时返回会留下后台工作，已启动的同步解析也无法被信号抢占。可对照[用法扫描](../src/tools/find-symbol-usage.ts#L43)在文件之间让出执行权并检查取消。运行结束后清理计时器、外部监听和订阅，等待 Agent 空闲。

### 13. 如何记录模型请求和 Token？

**先分清预算和用量。** 在 [Agent 的 `streamFn`](../src/agent/analysis-agent.ts) 中，先持久化额度预留，成功后再启动模型流。预算按预留计，离线调用看 Faux 的 `state.callCount`，真实 HTTP 请求可在传入适配器的 `fetch` 入口计数。[`onResponse`](../../../packages/ai/src/types.ts#L191) 只能证明收到了响应，连接失败时可能没有它。已预留却没有结算的记录只能说结果未知，不能据此断言已计费或未发送。

**再确认用量来源。** OpenAI Completions 适配器通过 [`onProviderStreamEvent`](../../../packages/ai/src/api/openai-completions.ts#L463) 暴露原始流事件。应用的 [`reportedUsage`](../src/agent/analysis-agent.ts) 只读取 `usage` 中的数字，检查输入与输出之和是否等于总量。每次请求只记一份最终用量，不能把多份累计快照相加。按 [`parseChunkUsage`](../../../packages/ai/src/api/openai-completions.ts#L1457) 的口径，总输入为 `input + cacheRead + cacheWrite`，输出为 `output`，其中已含推理 Token。供应商未提供可信统计时写“未知”，避免把初始化的零当实测。Faux [按字符长度估算用量](../../../packages/ai/src/providers/faux.ts#L248)，只能用于模拟。

## 从一段对话到可恢复的任务

### 14. Agent 内存和 Durable 记录有什么区别？

| 观察位置 | 持有的数据 | 进程退出之后 |
| --- | --- | --- |
| [`AgentState`](../../../packages/agent/src/types.ts#L382) | 系统提示、模型、思考级别、工具、消息，及 `isStreaming`、`streamingMessage`、`pendingToolCalls`、`errorMessage` | 当前运行对象消失。不能恢复网络流、半截工具参数或待完成 Promise。 |
| [`AnalysisRecords` 和任务检查点](../src/analysis/task.ts) | 已提交的取证结果、请求及工具记录、报告，以及任务下一步应运行的阶段 | 从最后一次成功提交的业务状态继续。未提交的分析工作可能重做。 |

每次分析都创建独立的 `Agent` 实例，并按用户、项目、快照和任务绑定工具与证据。[`reset()`](../../../packages/agent/src/agent.ts#L364) 会保留重放过的系统和工具基线，浅拷贝消息数组也不会隔离工具闭包。两种操作都不能代替任务间隔离。

### 15. 怎样把短时循环放进长期任务？

1. [`createDependencyAnalysisTask`](../src/analysis/task.ts) 选择 `agent_analysis` 阶段。[`analyzePhase`](../src/analysis/agent-phase.ts) 读取本任务已提交的证据和运行记录，核对快照，创建这一轮分析所需的环境。
2. [`runAnalysisAgent`](../src/agent/analysis-agent.ts) 在数据库提交之外运行 Agent。预留、结算和取证等关键进度可以单独提交，业务阶段仍停留在 `agent_analysis`。进程如果在发请求之后、写结果之前退出，保留已占额度，重启时用现有证据重新构造输入。上游有可能已经计费。
3. 宿主对候选输出执行 [`parseCandidate` 和 `verifyCandidate`](../src/agent/verification.ts)。将校验后的证据和下一检查点一起提交，再由任务判定影响，最终把报告和成功终态一起提交。模型说“完成”本身不会发布报告。

这个边界支持**业务阶段恢复**。即使恰好在每次工具执行后写入了证据，也无法据此宣称能逐 Token 或逐回合恢复、外部请求恰好执行一次。

## 离线单步跟踪 Pi 循环

从仓库根目录运行以下 PowerShell 命令。它只使用本机项目样例和模拟响应，执行实际的 Pi 循环与工具。用调试器启动同一命令即可依次停在下表位置。

```powershell
Push-Location apps/personal-agent
try {
    node --conditions=source --test --test-name-pattern="a faux turn" test/agent-tools.test.ts
} finally {
    Pop-Location
}
```

| 断点 | 先猜测，再检查 |
| --- | --- |
| [测试设置响应](../test/agent-tools.test.ts#L41) | 同一条助手消息请求了四次调用。第四次针对未授权包。 |
| [准备模型请求](../../../packages/agent/src/agent-loop.ts#L228) | 第一次查看 `currentContext.messages` 中的工具声明，第二次查看 `toolResult`。 |
| [工具预检](../../../packages/agent/src/agent-loop.ts#L708) | 查看 `toolCall.id`、名称和原始参数。第四次包名格式合法，仍会被业务权限检查拒绝。 |
| [构建结果消息](../../../packages/agent/src/agent-loop.ts#L933) | 对照 `finalized.result` 和返回值，查看哪个字段留给宿主。 |
| [第二次模型请求](../test/agent-tools.test.ts#L44) | 看四个结果的顺序和错误标记，再对照 [`callCount` 断言](../test/agent-tools.test.ts#L55)。 |
| [运行清理](../../../packages/agent/src/agent.ts#L560) | 查看 `isStreaming` 和 `pendingToolCalls` 如何复位。 |

这条测试直接使用三个工具，便于看清原始摘要。调试完整业务时再停到 [`buildContext`](../src/agent/context.ts) 和 [`runAnalysisAgent`](../src/agent/analysis-agent.ts)，对照上下文筛选前后的消息与请求预留记录。Faux 的脚本指定了工具，它能验证调用协议与权限，不能证明真实模型会选对工具或抵抗诱导指令。

继续阅读可从 [Pi 自带的上下文转换测试](../../../packages/agent/test/agent-loop.test.ts#L306)、[并行结果排序测试](../../../packages/agent/test/agent-loop.test.ts#L721)、[续轮测试](../../../packages/agent/test/agent-loop.test.ts#L1396) 和[最小初始化示例](../../../packages/agent/examples/mcp-codemode/main.ts#L31) 开始。
