# Pi 如何执行一次工具调用

用户要求分析 `example-sdk` 升到 `2.0.0` 的影响。若模型只看到 `package.json` 的 `^1.0.0`，就缺少计算升级区间的起点。Tool Calling 让模型提出一个带参数的读取请求，由宿主验证并执行，再把锁定版本交回下一轮。这里用 Pi 1.8.0 的源码解释协议。阶段 3.1 只做离线协议验证，真实模型接入留到 3.2。

## 模型看见什么，宿主执行什么

**1. Tool 和 AgentTool 有何区别？** [Pi AI 的 Tool](../../../packages/ai/src/types.ts#L804) 描述名称、用途、参数 JSON Schema 和可选的采样约束。[AgentTool](../../../packages/agent/src/types.ts#L478) 扩展了这个声明，要求提供界面标签 `label` 和执行函数 `execute`。[toToolDeclaration](../../../packages/ai/src/utils/transcript.ts#L123) 只选取声明字段。模型根据名称、说明和参数约束选择工具并生成 [ToolCall](../../../packages/ai/src/types.ts#L466)，函数和宿主闭包留在进程内。

**2. 参数如何定义？** 例如用 [pi-schema](../../../packages/schema/src/index.ts) 的 `obj({ packageName: str({ minLength: 1, maxLength: 214 }) })` 描述包名参数。[`obj` 默认拒绝额外字段](../../../packages/schema/src/builders.ts#L215)，`opt` 声明可选字段。`AgentTool<typeof parameters>` 通过 [Static 推导参数类型](../../../packages/agent/src/types.ts#L465)。项目、用户、快照、上游仓库和凭据由宿主绑定。即使参数格式正确，业务函数仍须在读文件或发请求前检查当前授权，直接调用和恢复执行也要检查。

## 以 read_dependency 为例

```mermaid
sequenceDiagram
    participant U as 用户
    participant A as Agent Core
    participant M as 模型或模拟 Provider
    participant T as AgentTool 适配器
    participant B as 业务函数
    participant S as 授权快照
    U->>A: 分析 example-sdk 升级
    A->>M: 消息与工具声明
    M-->>A: toolCall c1，read_dependency，包名
    A->>A: 查找工具、校验参数、执行前钩子
    A->>T: execute，传入 c1、参数、取消信号
    T->>B: 绑定宿主上下文，调用业务函数
    B->>B: 核对包名和当前授权
    alt 已授权
        B->>S: 读取清单和锁文件
        S-->>B: 固定文件内容
        B-->>T: 声明范围、锁定版本和证据
    else 越权
        B-->>T: scope_denied
    end
    T-->>A: 工具摘要与程序结果
    A->>A: 执行后钩子，生成 c1 对应的 toolResult
    A->>M: 带工具结果的下一轮消息
    M-->>A: 继续查发布区间或说明缺失信息
```

**3. 何时调用 execute？** [Agent.prompt](../../../packages/agent/src/agent.ts#L382) 把输入转成消息，[启动循环](../../../packages/agent/src/agent.ts#L441)。首条系统消息携带[工具声明](../../../packages/agent/src/agent.ts#L83)，后续变化由 [declareToolChanges](../../../packages/agent/src/agent-loop.ts#L342) 补充。循环[收完助手消息](../../../packages/agent/src/agent-loop.ts#L250)后才处理工具调用。流式参数片段不会触发执行。模型响应被长度限制截断时，整批调用都返回错误。

**4. toolCallId 有什么用？** 同一轮可以两次查询同一个工具。[`c1` 这样的调用 ID](../../../packages/agent/src/agent-loop.ts#L933) 将结果和发起请求配对，Agent 还用它[跟踪未完成调用](../../../packages/agent/src/agent.ts#L590)。跨进程去重使用应用的[请求映射](../src/analysis/requests.ts)。

**5. 如何取消？** Agent [为每次运行创建 AbortController](../../../packages/agent/src/agent.ts#L517)，[`abort()`](../../../packages/agent/src/agent.ts#L349) 触发取消。循环在[预检](../../../packages/agent/src/agent-loop.ts#L716)检查信号，把同一信号传给 [execute 的第三个参数](../../../packages/agent/src/agent-loop.ts#L835)。工具须将信号传给可取消的 I/O，在分段扫描时检查取消和截止时间。同步语法解析期间无法由信号强制抢占，单文件大小也要受限。

**6. 结果如何进入下一轮？** 工具可用 `execute` 的第四个参数 `onUpdate` [报告进度](../../../packages/agent/src/agent-loop.ts#L781)。[执行后钩子](../../../packages/agent/src/agent-loop.ts#L862)可修改最终结果。循环发出 [tool_execution_end](../../../packages/agent/src/agent-loop.ts#L922)，构造 `role: "toolResult"` 消息，按原顺序[加入上下文](../../../packages/agent/src/agent-loop.ts#L280)。下一轮经过 [transformContext、convertToLlm 和 normalizeContext](../../../packages/agent/src/agent-loop.ts#L397) 再交给 Provider，即负责模型请求的适配器。

**7. 哪些结果可能发出去？** [AgentToolResult](../../../packages/agent/src/types.ts#L423) 有三种用途。

| 字段 | 用途与边界 |
| --- | --- |
| `content` | 模型使用的文本或图片。只返回决策所需的版本、位置、覆盖缺口和证据引用。 |
| `details` | 界面与宿主可用的附加数据。[工具结果消息](../../../packages/agent/src/agent-loop.ts#L933)保留它，默认 [convertToLlm](../../../packages/agent/src/agent.ts#L39) 只过滤角色。只放可披露数据。 |
| `structuredContent` | 程序可从执行结果或结束事件取得的 JSON。声明 `outputSchema` 后成功结果应与其匹配。Agent Core 构造消息时省略此字段，执行循环也不自动校验输出，需在协议测试中核对。 |

例如 [OpenAI Completions](../../../packages/ai/src/api/openai-completions.ts#L1322) 从 `content` 提取文本，而 [pi-messages](../../../packages/ai/src/api/pi-messages.ts#L373) 会把整个上下文序列化发给后端。不能借 `details` 隔离密钥。原始文件和发布正文留在授权快照中，轨迹也只记录必要元数据。

## 校验、失败与调度

**8. 谁校验参数？** [prepareToolCall](../../../packages/agent/src/agent-loop.ts#L708) 按名称查工具，调用可选的 `prepareArguments`，再由 Pi AI 的 [validateToolArguments](../../../packages/ai/src/utils/validation.ts#L54) 复制并校验参数，最后运行可阻止执行的 `beforeToolCall`。Pi 默认允许部分类型转换，校验失败可能回显收到的参数。严格输入可在 `prepareArguments` 先按同一 Schema 校验，失败给固定错误码。[`tool_execution_start`](../../../packages/agent/src/agent-loop.ts#L602) 早于校验，包含原始参数，不能把整条事件直接写日志。

**9. 失败后会怎样？** [README](../../../packages/agent/README.md#L495) 示例使用抛错。[实际执行代码](../../../packages/agent/src/agent-loop.ts#L834)也支持返回 `isError: true` 并保留结构化失败。抛错时循环会把异常消息放进 `content`，因此要在边界屏蔽本机路径和上游错误正文。工具失败通常仍会进入下一轮。模型响应本身为 `error` 或 `aborted` 时[直接结束](../../../packages/agent/src/agent-loop.ts#L254)。查询成功但没有命中、扫描不完整、授权拒绝是三种不同事实。

**10. 多个工具如何并行？** [默认并行](../../../packages/agent/src/agent.ts#L261)，[顺序预检后并发执行](../../../packages/agent/src/agent-loop.ts#L592)，结束事件按完成顺序，结果消息按原调用顺序。全局 `toolExecution` 或任一工具的 `executionMode` 设为 `sequential` 都会使[整批串行](../../../packages/agent/src/agent-loop.ts#L525)。串行不会替模型改写已生成的参数，升级区间起点仍须由宿主根据锁定证据提供或核对。

## 与 Durable 的分工

**11. 生命周期有何差别？** Agent Core 在当前进程完成一轮调用。Durable 内置的 [ToolTask](../../../packages/durable/src/harness/tool.ts#L149) 有自己的任务记录，执行前[先提交最终参数和重放策略](../../../packages/durable/src/harness/tool.ts#L201)。如果执行意图已提交、结果未知，恢复时只有记录与当前工具[均允许安全重放](../../../packages/durable/src/harness/tool.ts#L236)才重新执行。其 [read 工具](../../../packages/durable/src/tools/read.ts#L107) 签名为 `execute(args, api, context)`，和 Agent Core 的接口不同。

**12. 为什么保留 AgentTool 适配器？** [应用任务](../src/analysis/task.ts)可以在提交外直接调用业务函数，用一次提交保存证据和下一检查点。未来模型选择工具时，适配器复用同一函数，交给 Agent Core 处理轮次、校验和事件。这样无需为一次确定性读取启动模型，也无需把每个函数另建成持久工具任务。只读的 GitHub 请求仍消耗配额，返回内容也可能变化，恢复应优先复用已提交的快照。

Pi Coding Agent 的[扩展适配器](../../../packages/coding-agent/src/core/extensions/wrapper.ts#L17)演示了如何传入宿主上下文。[read](../../../packages/coding-agent/src/core/tools/read.ts#L229) 区分展示与程序结果，[grep](../../../packages/coding-agent/src/core/tools/grep.ts#L285) 和 [find](../../../packages/coding-agent/src/core/tools/find.ts#L127) 分别处理无匹配和输出截断。这里沿用这些设计，工具只开放包名、版本和导入符号查询。摘要只展示前几条时，应说明还有多少条。若扫描本身提前停止，则必须单独标明覆盖不全。

## 怎样离线跟踪调用

- 单次调试用 [runToolCall](../../../packages/agent/src/agent-loop.ts#L804)。它复用参数预处理、校验、执行和前后钩子，返回调用结果。它不生成模型请求、不发循环事件、不把结果追加到消息。直接调 `execute` 还会跳过预检和钩子。
- 验证完整循环可用 [Pi 的模拟 Provider](../../../packages/ai/src/providers/faux.ts#L461) 脚本化两轮响应。第一轮给出工具调用，第二轮捕获消息，检查 ID、错误标志和敏感信息。依次在 `prepareToolCall`、`executePreparedToolCall`、`createToolResultMessage` 设断点，就能看到原始参数、业务结果和下一轮消息之间的区别。这只能验证协议，不能证明真实模型会选对工具。
