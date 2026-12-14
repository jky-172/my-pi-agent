# 阶段 3.2　把一次模型分析放进可恢复任务

3.4 更新见[质量验收](../experiments/quality/report.md)。[规则分类](../src/extraction.ts)使用已冻结的 `extractorVersion`，确定性阶段与 Agent 核验共用。首周报告命令固定 `rules-1`。新任务的 `rules-2` 允许行为变化最多建立符号证据。新提示默认 `upgrade-4`，旧任务保留原提示版本。旧实验命令中的显式 `upgrade-1` 只选择旧提示。

在[单请求对照](../scripts/compare-extraction.ts)里按首周顺序编号。在[正式分析](../src/agent/context.ts)里按工具返回的版本升序编号。跨任务通过发布 ID 对齐。两者均先生成本次引用清单，模型自己填 `reviewed`。校验器分开记录已声明、缺少、重复、未知引用和漏项所在的发布。对照看 `C.coverage`，正式报告看 `analysis.candidateCoverage`，任务文档看 `journal.coverage`。`complete` 仅说明引用声明齐全，必须再查 `outcome`、校验问题与采集、扫描覆盖。`empty` 只说明未发现规则可证的遗漏。独立补充的符号不计入模型输出。

从一个具体问题开始。项目 B 写了 `import { parse as parseLegacy } from "example-sdk/legacy"`。上游说 ``Removed `parse` from `example-sdk/legacy`.``。只有等上游原文、锁定版本、项目导入三份证据对齐，报告才能写「受影响」。如果上游只提到 `parse`，即使 B 确实用了这个名字，也只能列出候选。

建议先跑下面的离线例子，依次看 [Pi 核心源码与 Tool Calling 时序图](agent-core.md)、[补参规则](upgrade-intent.md)、[实际任务记录](../experiments/agent/report.md)。源码导读覆盖框架 15 问和教学题 1–22。本文用真实案例解释业务实现和教学题 23–35。

## 在 Windows PowerShell 复现

在仓库根目录按 [README](../README.md) 准备依赖与构建产物。以下命令在同一个 PowerShell 中运行，默认使用本机临时目录。每个分析 ID 有独立的 `analysis-<ID>` 子目录。Pi 的 `resume()` 会唤醒当前会话所有可运行任务，这个隔离方式可以防止演示某条请求时意外唤醒另一条。底层业务索引仍支持同一会话内多个用户和任务。

```powershell
Set-Location apps/personal-agent
$dir = Join-Path $env:TEMP ("pi-upgrade-" + [guid]::NewGuid())
$q = '帮我分析 example-sdk 从当前安装版本升级到 2.0.0，会不会影响我的项目？如果有影响，请告诉我需要修改哪些位置。'
npm run --silent agent -- $dir faux ask project-b '分析一下 axios 升级有没有风险'
npm run --silent agent -- $dir faux a project-a $q discover
npm run --silent agent -- $dir faux b project-b $q prepared
npm run --silent agent -- $dir faux weak project-b '分析 example-sdk 升级到 1.1.1' prepared
npm run --silent agent -- $dir report b
$log = npm run --silent agent -- $dir trace b | ConvertFrom-Json
$log.budget
$log.tools
$log.verification
$log.attempts | Select-Object number,status,inputBytes,firstResponseMs,firstTextMs,durationMs,usage
npm run test:agent
npm run agent:recovery
npm run --silent agent:compare -- (Join-Path $dir 'offline-comparison') faux
```

[CLI](../scripts/agent.ts) 先解析意图。`ask` 只问目标版本，不创建数据库或任务。当前公共入口支持 A、B、direct、barrel、other 的 example-sdk 指定样例，以及 pi 的 yaml 节选。`1.1.1` 是本次新增的合成被动语态样例。给定 GitHub URL 仅用于识别已登记的包名和版本。CLI 从本地读取固定 Release，不会跟随任意链接或读取用户私有项目。程序化接入 GitHub 须另给 `freezeGithubInput` 的授权根、逐次授权函数和 `githubRequest`。

下方命令会访问硅基流动。只在自行决定运行新批次时执行。先在 Windows 的环境变量设置中配置 `SILICONFLOW_API_KEY`。若已在当前 PowerShell 中安全注入，可跳过从用户级刷新这一步。不要把密钥作为命令行参数或写入项目文件。

```powershell
$env:SILICONFLOW_API_KEY = [Environment]::GetEnvironmentVariable('SILICONFLOW_API_KEY', 'User')
if ([string]::IsNullOrWhiteSpace($env:SILICONFLOW_API_KEY)) { throw '缺少硅基流动密钥' }
$env:PA_MODEL_ID = 'Qwen/Qwen3-8B'
$env:PA_PROMPT_VERSION = 'upgrade-1'
$env:PA_MAX_ATTEMPTS = '4'
$env:PA_MAX_TOOLS = '8'
$env:PA_MAX_OUTPUT = '2048'
$env:PA_TIMEOUT_MS = '120000'
npm run --silent agent -- $dir siliconflow live-a project-a $q discover --experiment
npm run --silent agent -- $dir siliconflow live-b project-b $q prepared --experiment
npm run --silent agent -- $dir siliconflow live-yaml pi '帮我看看这个 Release 会不会影响当前项目 https://github.com/eemeli/yaml/releases/tag/v2.9.1' discover --experiment
$log = npm run --silent agent -- $dir trace live-b | ConvertFrom-Json
$log.attempts | ForEach-Object { $_.usage }
npm run --silent agent -- $dir report live-b
npm run --silent agent:compare -- (Join-Path $dir 'execa') siliconflow
```

`--experiment` 仅用于公开样例，额外打印当前进程观察到的未验证候选文本。不要当作正式报告。3.3 起，默认输出和 `trace` 返回[脱敏后的关联记录](governance.md)，用 `report` 查看业务报告。`--experiment` 的 `events` 和 `elapsedMs` 仍只描述当前进程。3.2 的[原始记录](../experiments/agent/live.json)保留当时格式，旧任务缺少截止时间和授权上限，请用新目录运行。在分析过程中按 Ctrl+C 走 `abortTask`。进程意外退出后使用相同目录和请求 ID，如 `npm run --silent agent -- $dir resume-faux b`。真实模式需显式选择 `resume-siliconflow`。终态直接读结果，无法为失败任务重置预算。换输入、模型或上限需新 ID。实验对照同目录重跑复用原结果。

## 外层与内层怎样协作

| 取舍 | A 固定程序 | B 全自主循环 | C Durable 外层与受限循环 |
| --- | --- | --- | --- |
| 模型自主性 | 仅解释 | 决定大部分步骤 | 决定要补哪些证据 |
| 可控性 | 高 | 依赖工具边界及停止条件 | 授权、上限、提交均由宿主控制 |
| 恢复 | 可按步骤 | 需重跑或维护对话快照 | 已提交业务阶段加取证记录 |
| Token | 通常一次解释 | 多轮历史重复输入 | 最多四次，已有事实只给摘要 |
| 重复工具 | 固定流程易消除 | 同参数可能多次请求 | 复用命中仍消耗调用额度 |
| 实现 | 简单，分支全写在宿主 | 原型短，补恢复较难 | 多一个分析阶段和预留记录 |
| 测试 | 固定输出 | 路径多变 | Faux 测协议，真实模型查事实与边界 |
| 业务可靠性 | 规则可解释，语义有限 | 生成结果需要独立验证 | 可信字段由程序产生，允许不确定 |

采用 C。保留 2.2 的确定性路径作为基线。默认 `prepared` 先跑两个成本可控的读操作。`discover` 则从没有业务证据开始，检查模型是否知道先查锁文件。两者使用相同的模型入口、三个可执行工具、宿主授权、校验和终态提交。没有硬编码真实模型的调用顺序。

```mermaid
flowchart TD
  Q[用户请求与宿主已确认项目] --> I{意图完整且在范围内}
  I -->|否| X[补字段或说明不支持]
  I -->|是| F[固定输入与请求映射]
  F --> M{启动方式}
  M -->|prepared 或确定性| D[read_dependency → load_releases]
  D -->|确定性| E[extract_changes → find_usage]
  M -->|discover| L
  D -->|prepared| L
  subgraph L[agent_analysis]
    A[创建独立 Pi Agent] --> P[投影证据与预留请求]
    P --> B[Pi AI 流式模型]
    B -->|请求工具| T[验证参数和授权，执行或复用]
    T --> J[提交工具事实并回注]
    J --> P
    B -->|候选文本| V[宿主校验]
  end
  V -->|通过或证据不足| S[assess_impact]
  V -->|格式错误或缺必要输入| Z[失败终态与原因]
  E --> S
  S --> R[finalize 单次提交报告与成功终态]
```

[task.ts](../src/analysis/task.ts) 只保存下一阶段。`agent_analysis` 完成时同时写入前四项证据和下一阶段 `assess_impact`。之后复用 [assessImpact](../src/analysis/impact.ts) 和原来的 `finalize`。任何外部调用都在提交回调之外。`not_found` 特指扫描范围内未发现匹配。`affected` 要有可归属的上游移除或破坏性变更和实际命中。证据不足保留 `uncertain`。三者都能完成任务，执行失败不会伪造报告。

## 模型与上下文

- [model.ts](../src/agent/model.ts) 绑定单个模型和 Pi AI 的 `openai-completions.streamSimple`。Pi 的 Coding Agent [ModelRuntime](../../../packages/coding-agent/src/core/model-runtime.ts) 还管理模型目录、登录和扩展，本应用用不到整套交互环境。Pi AI 的单端点入口足够，仓库的 Provider 适配、工具转换、流解析仍然生效。无需引入 Coding Agent 或改 Pi 源码。与全局目录路径不同，这个调用点自行记录请求和用量。
- 配置来源是受信宿主与环境变量，真实供应商必须显式选择。允许 [Qwen3-8B](https://www.siliconflow.cn/models/Qwen%2FQwen3-8B) 和 [Qwen3.5-4B](https://www.siliconflow.cn/models/Qwen%2FQwen3.5-4B)。国内站的价格和可用性可能变化，运行前自行核对。当前默认 8B，4B 实验曾发生等待超时。默认 45 秒，允许 1–120000 毫秒，输出默认 2048，工具默认 8、最多 12，模型默认及最大均为 4。实验整批上限由操作者按记录控制，未实现跨任务金额或次数账户。
- [官方接口](https://docs.siliconflow.cn/docs/api/chat-completions-post) 与[真实适配测试](../test/agent-model.test.ts)共同确定 `max_tokens`、`enable_thinking: false`、SSE、工具消息和用量。仅允许固定 HTTPS 端点的一次 POST，重建请求头、拒绝重定向。Key 在进程内交给该供应商。若 SDK 会额外读取管理凭据、组织、项目、自定义头或日志配置，入口报 `isolated_provider_environment_required`，应使用隔离的进程环境。没有其他供应商降级。
- [context.ts](../src/agent/context.ts) 的 System Prompt 写明任务、工具职责、外部文本权限、证据归属和终止条件。`upgrade-1` 为初始基线。`upgrade-2` 增加已完成步骤提示。`upgrade-3` 指导可选路径参数，最后一次请求用 Pi 的 `onPayload` 移除新工具声明并传 `response_format.json_schema`。`upgrade-4` 沿用这个边界，移除单条已读的空答案示例。正文总长在限额内时保留全文，超过时按条均分并标记截断。参数和 Prompt 版本随任务冻结，改版本不得沿用同一 ID。
- `prepareRequest` 在每轮检查授权和额度。`transformContext` 将原始问题改写为确认后的任务，附锁版本、短引用、原文、覆盖和查询预览。最多 8 条发布，共 8192 个 UTF-16 码元，每个查询最多 3 个命中。正文始终在用户层。`convertToLlm` 用 Pi 默认实现。`streamFn` 对规范化消息的 UTF-8 JSON 设 49152 字节硬限，超限停止。此长度不同于 HTTP 负载和 Token 数。裁掉的发布仍可在宿主快照中查找，存在裁剪则降级。
- [createAgentTools](../src/tools/agent-tools.ts) 在同一任务内按授权范围、项目摘要、包、目标、来源和查询参数复用。宿主核对离线发布引用归属。检索复用当前索引，重启后已有查询结果可以直接使用，尚未查询的符号可能需要重建索引。缓存命中照样检查权限。每次运行使用新 Agent、工具闭包和取消信号。退出时移除监听、清除定时器、等待空闲。

## 候选为什么不能直接生成报告

```mermaid
flowchart LR
  P[模型文本] --> S{单个 JSON 与封闭 Schema}
  S -->|不合法| F[停止并记录格式错误]
  S -->|合法| C[核对发布引用、仓库、包与版本区间]
  C --> Q[全篇定位原句与动作归属]
  Q --> T{能核实到哪一层}
  T -->|入口明确| A[path_verified]
  T -->|只有符号| B[symbol_only]
  T -->|无法归属| D[insufficient 或拒绝]
  A --> U[核对静态导入和扫描范围]
  B --> N[uncertain]
  D --> N
  U --> I[程序判定影响]
  N --> R[确定性报告与引用]
  I --> R
```

**23–24　格式与语义。** `parseCandidate` 先限制 32768 字节，对完整回答做 `JSON.parse` 和 Pi Schema 校验，拒绝多余字段、非法分类、Markdown 和拼接对象。不会猜测残缺 JSON。`verifyCandidate` 再检查短引用、数字 ID、发布仓库、标签、URL、开闭区间、原句、动作和归属。[verification.ts](../src/agent/verification.ts) 从完整文档定位来源行列，拒绝从否定句、计划标题和代码示例里单独截取肯定片段。合法 JSON 完全可以写出不存在的第 99 行。

| 输出方式 | 本次处理 |
| --- | --- |
| 每轮原生结构化采样 | 容易干扰工具选择，未作为默认协议 |
| JSON Schema | `pi-schema` 同时提供本地编译校验和可传给供应商的标准 Schema。历史实测使用 `upgrade-3` 最后一次与 `execa-2`，`upgrade-4` 和 `execa-3` 只做离线验证。成功收到合规形状仍可能漏读发布 |
| 专用结果工具 | 需要处理额外调用、终止和重复提交，当前没有第四个工具 |
| 纯 JSON 文本 | 默认路径，兼容 Faux 和真实模型。格式失败明确停止，无自动纠正请求 |

**25–27　路径和不确定性。** 下游有 `legacy` 导入，模型可能据此猜测上游也是该路径。校验器只允许上游同一条明确语句给出入口，无法证明时只保留符号。`verifyUsage` 逐项核对导出名、入口、文件、行列和本地别名，别名不得反向充当导出名。按包宽查可以再过滤到路径，窄查不能排除其他入口。项目节选、未分类发布、缺失查询、冲突、裁剪及覆盖缺口都不能证明安全。没有被接受的变更时，若全篇能独立确认弱符号，报告以 `independent_symbols` 标明来源，原拒绝原因保留。此分支只能得到不确定，也从不计作模型通过校验的结果。

**28　任务分工。** 稳定版本比较、锁文件、AST、引用和影响等级交给程序。模型负责阅读非结构化语句、提出候选、选择补查证据。重命名关联原名。弃用、未来移除、模糊破坏描述与行为变化均不能冒充已移除。规则能证明的句式有限，语义上合理的改写也可能被拒绝。迁移建议用模板，未发现官方替代 API 时不命名替代方案。

## 失败后可以恢复什么

```mermaid
flowchart TD
  C[读取 Durable 业务检查点] --> H{已有终态}
  H -->|是| R[返回原结果或失败原因]
  H -->|否| V[核对权限、版本与快照]
  V --> K{已提交校验证据}
  K -->|是| A[继续判定或提交报告]
  K -->|否| U[未结算预留标为 unknown，继续占用额度]
  U --> L{仍有额度}
  L -->|否| F[保留已取证据并失败]
  L -->|是| B[重建短时 Agent 与已知事实]
  B --> P[立即提交 reserved]
  P --> M[调用模型，结算结果]
  M --> T[按需取证，立即提交工具事实]
  T -->|还需推理| L2[在当前循环再次检查额度]
  L2 -->|可继续| P
  L2 -->|耗尽| F
  T -->|得到候选| J[提交校验证据与下一阶段]
  J --> A
  M -.进程中断.-> C
```

**29–30　状态所有权。** [AnalysisRecords](../src/analysis/task.ts) 保存可重用的业务证据、尝试记录、校验问题和报告。Pi Agent 内存持有消息、排队动作和流。长任务在可验证的检查点继续。内层重建时不会恢复半截生成或模型隐藏推理。业务阶段内的独立写入只更新文档，不提前推进检查点。

**31–32　崩溃与费用。** 在 `streamFn` 里先提交 `reserved` 再发请求。网络送达和本地提交没有共同事务。供应商已处理但结果尚未保存时，重启只能记作 `unknown`。即使恰好是在发出之前崩溃，也会保守占用一次。新请求可能重复计费。模型已结束但校验结果未提交时，旧候选不会作为可信数据恢复。[恢复实验 D](../experiments/agent/recovery.json) 的断点在验证成功之后。

**33–34　消除重复与限制。** 预取和模型工具共享工具上限，每次调用之前预留，复用和预检失败也消耗一个位置。单次工具可能读取多页 GitHub，页数上限单独固定。只保存已提交证据。模型请求的 Pi 和 SDK 隐式重试关闭，传输函数另有一次发送限制。`AbortSignal` 从 Durable 传给 Agent、模型和工具，单次超时触发 `agent.abort()`。同步 AST 解析最快在文件之间响应。退出不会取消已经送达上游的成本。

**35　排查顺序。** 用 `analysisId` 读取 `trace`。先看任务状态和 `journal.stop`，再按 `attempts[].number` 对齐 `calls[].attempt`。检查注入数量、裁剪、HTTP 状态、首段响应耗时、用量、拒绝原因与 `returned`。`returned` 表示循环追加了结果，只有后续请求才能证明模型有机会读到。查 `issues`、`queries` 和报告原文定位业务问题。最后看 `committed` 与终态是否一致。工具调用 ID 为本地顺序号，避免让模型任意字符串进入日志。

## 手工跟一次真实的 B

以下使用留存记录 `new-b`。在 [live.json](../experiments/agent/live.json) 搜这个 ID。`taskId = 8` 只在这个演示会话内唯一。在下表函数处设断点，先用 `faux b` 走宿主，再对照真实模型的额外两次复用。

| 断点与输入 | 模型看到什么、宿主做什么 | 提交结果与此刻崩溃的后果 |
| --- | --- | --- |
| [parseUpgradeIntent](../src/agent/intent.ts) 接到中文问题和已确认的 project-b | 只提取 example-sdk 与 2.0.0，尚未调用模型 | 未建任务，可重新提交 |
| [freezeInput](../src/analysis/snapshots.ts) 与 [submitAnalysis](../src/analysis/requests.ts) | 固定项目、发布哈希、模型、版本与上限，检查同 ID 输入是否相同 | 映射和任务一起提交。重试沿用 8 |
| [read_dependency、load_releases](../src/analysis/task.ts) | 两次宿主预取，核对锁版本 1.0.0，区间 (1.0.0, 2.0.0]，发布 200 | 分别保存证据和下一阶段。已提交发布可直接复用 |
| [runAnalysisAgent](../src/agent/analysis-agent.ts) 和 [buildContext](../src/agent/context.ts) | 前两轮均已有锁版本和 r1。模型仍要求 read_dependency、fetch_release_range，宿主逐次复核后复用 | 两个请求均占额度，两次复用没有额外访问。请求途中退出，未结算次数继续计入 |
| [createAgentTools](../src/tools/agent-tools.ts) 第三轮 | 模型根据移除句选择 find_symbol_usage，传 parse 与 example-sdk/legacy。AST 命中 src/index.ts 第 1 行第 10 列、本地名 parseLegacy | 先提交结果，回注工具消息。此处重启可复用该查询 |
| [parseCandidate、verifyCandidate](../src/agent/verification.ts) 第四轮 | 模型已见查询摘要，给出 removal、原句和位置。宿主依照 200、r1 与文件事实复核 | 校验前崩溃时已无新请求额度。校验成功提交后只需继续 assess_impact |
| [assessImpact](../src/analysis/impact.ts) 与 [finalize](../src/analysis/task.ts) | 程序从精确命中产生 affected、high 和迁移建议，无模型请求 | 先提交判定，再同一提交保存 report-8、五项引用与终态。之后只读原报告 |

## 面试追问与参考回答

1. **为什么模型请求不能在 Durable 提交回调里执行？** 提交只能原子地决定本地状态。把慢网络放进去会占住提交队列，也无法撤回已送达的请求。
2. **已有锁版本，为什么还会有四次请求？** 模型仍可能重复请求。B 的两个命中省了文件访问与重新取证，模型已经做出的两次选择仍产生 Token。
3. **如何区分一次工具失败和一次模型失败？** 前者有带调用关联的工具状态，可以回注纠错。后者由流的停止原因、HTTP 状态和尝试记录说明，没有工具结果可伪造。
4. **如何防止把同名导入当作同一 API？** 索引保留上游名、本地别名和模块入口。先从发布核实归属，再过滤命中。路径不明时只给候选。
5. **模型 JSON 完全合法为何仍不发布确定结论？** Execa 返回了合法对象，却只标记阅读一条。覆盖、语义、查询和归属都独立于形状。
6. **强杀后为何不恢复最后一条助手消息？** 助手可能只生成半个调用。重建已提交的事实能避免非法消息对，代价是未提交推理可能重做。
7. **哪些是自己实现的工程能力？** Pi 提供循环、事件、Provider、工具调度、SQLite 存储和任务恢复。应用决定需求补参、权限、证据投影、预算预留、快照归属、验证和报告发布边界。

当前只覆盖受控开发场景。没有完整费用账户、通知、长期记忆、Web 工作台或正式 V1/V2 评测。扩展前应先看[实测失败与评审清单](../experiments/agent/report.md)。
