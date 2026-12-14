# 3.1 从一次升级请求读懂三个工具

问题是「从 example-sdk 1.0.0 升到 2.0.0，要改哪一行？」只查版本会漏掉项目用法，只搜 `parse` 会把两个入口混为一谈。先确认锁文件，再取整个区间的发布说明，最后用上游提供的名字和路径查询项目。工具提供事实，应用判定影响。

[实测报告](../experiments/tools/report.md) · [Pi 调用链与 12 个源码问题](pi-tool-calling.md) · [技术决策](../../../docs/DECISION_LOG.md) · [恢复机制](../experiments/analysis/README.md)

## 在 PowerShell 跑一次

从仓库根目录、已按 [README](../README.md) 安装依赖并构建的工作区开始。应用使用根目录的 TypeScript 7 做类型检查，运行时加载应用自己的 TypeScript 5.9.3。首次拉取本次变更后要用 `npm install --ignore-scripts` 同步工作区。Pi Agent Core 还需要已有的 `dist`。

```powershell
Set-Location apps/personal-agent
npm run --silent tools -- read_dependency
npm run --silent tools -- fetch_release_range
npm run --silent tools -- find_symbol_usage project-b example-sdk/legacy
npm run --silent tools -- index
npm run --silent tools -- ab
npm run --silent tools -- real
```

默认命令使用 B 的冻结夹具。区间命令会先在程序内取得锁定证据。用法命令去掉末尾路径即可按包查询。索引命令只在宿主打印索引，模型只注册三个业务工具。前三项调用互相独立。离线脚本在各自的临时数据目录取得写入权，结束后清理。需要逐阶段查看同一任务时，使用下方持久化命令。

```powershell
$data = Join-Path $env:TEMP ("pa-tools-" + [guid]::NewGuid())
npm run analysis -- $data create upgrade project-b
npm run analysis -- $data checkpoint upgrade
npm run analysis -- $data resume upgrade
npm run analysis -- $data evidence upgrade
npm run analysis -- $data report upgrade
```

`real` 从开发集的真实 Pi 节选与已有 YAML 发布文件取证。只有下面的 `github` 命令向公开 GitHub API 发出请求。新目录代表一项独立实验。同一目录已有报告则读取原结果。若第一次任务已失败，原请求保持失败终态，修正原因后用新目录重新验证。`replay` 完全不绑定网络，重开 SQLite，验证快照摘要后读取原报告。实验库由操作者保留。

```powershell
$live = Join-Path $env:TEMP ("pa-github-" + [guid]::NewGuid())
npm run tools -- github $live
npm run tools -- replay $live
```

### 测试与实验

```powershell
npm run test:tools
npm run test:analysis
npm run test:releases
npm run test:dataset
npm run test:guard
npm run test:recovery
npm run --silent tools -- metrics project-b
npm run --silent tools -- metrics pi
npm run --silent tools -- recovery
Get-Content -Raw -Encoding UTF8 experiments/tools/report.md
npm run check
Set-Location ../..
npm run check
```

`test:tools` 中有 NTFS 硬链接和目录联接测试，需在允许创建这些对象的临时目录执行。测试使用固定文件、脚本化 HTTP 或 Pi 的模拟 Provider。整套命令无需个人密钥。测试不启动真实模型。

## 一、为什么保留两条调用路径

```mermaid
flowchart TB
  subgraph host[宿主绑定身份、授权、快照、包与目标]
    T[DependencyAnalysisTask] --> R[read_dependency]
    T --> F[fetch_release_range]
    T --> U[find_symbol_usage]
    A[Pi Agent Core] --> P[只注册三个 AgentTool]
    P --> R
    P --> F
    P --> U
  end
  R --> S[冻结的项目文件]
  U --> I[按快照复用的导入索引]
  I --> S
  F --> L[固定发布文件]
  F --> G[登记仓库的匿名 HTTPS 分页]
  G --> L
  T --> D[Durable 文档与检查点]
```

确定性分析直接调用函数，避免为固定顺序的读取付模型费用。Pi 的 [AgentTool 适配器](../src/tools/agent-tools.ts)只负责参数、调用顺序、取消、摘要与结果投影。它复用同一套业务函数。阶段 3.1 的真实运行由任务驱动，Agent Core 只在协议测试使用模拟响应。

```mermaid
sequenceDiagram
  participant M as 模拟 Provider
  participant P as Pi Agent Core
  participant A as AgentTool
  participant B as 业务函数
  M->>P: toolCall id、名称、JSON 参数
  P->>A: prepareArguments 严格校验
  P->>P: validateToolArguments 和 beforeToolCall
  P->>A: execute 传入 id 和 signal
  A->>B: 参数和宿主授权
  B-->>A: 带 kind 的业务结果
  A-->>P: content、details、structuredContent、isError
  P->>P: afterToolCall 和结束事件
  P-->>M: 关联同一 id 的工具消息
```

模型从名称、用途和参数约束推断何时请求工具。模型只能输出请求，运行 JS 的是宿主。函数本身没有消息或轮次的概念。使用 [pi-schema](../../../packages/schema/src/index.ts) 的 `obj`、`opt`、`union` 和 `Static` 定义封闭输入与输出。程序直调也从未知输入开始验证。Pi 的默认校验允许类型转换，错误文本可能回显原始参数，因此先以同一 Schema 严格预检，失败只抛固定错误码。模型返回的原始事件也可能含未通过验证的值，禁止原样记日志。

[循环组装消息](../../../packages/agent/src/agent-loop.ts#L933)会保留 `content` 和 `details`。这里前者给出简短 JSON，后者只含状态。发布记录和命中最多展示前三项并说明总数。完整的结构化结果从 `structuredContent` 取，在 [模拟测试](../test/agent-tools.test.ts) 按 `outputSchema` 验证。原文、完整锁文件和源码均留在本地快照。安全性依赖宿主授权和返回字段白名单，不能依赖提示词。没有验证真实模型的提示注入防御。

## 二、协议、权限和证据

[ToolContext](../src/tools/protocol.ts) 由宿主构造，绑定用户、项目、快照摘要、包、目标版本、授权回调、取消信号和时间上限。仓库映射、请求函数和页数上限也由宿主提供。模型不能传路径根目录、仓库、URL、身份、凭据、预算或评测标签。

| 工具及 Schema | 模型可见输入 | 成功时可核验的字段 |
| --- | --- | --- |
| [read_dependency](../src/tools/read-dependency.ts) 的 dependencyParams / dependencyOutput | packageName | 依赖组、声明范围、锁版本、清单、锁条目、项目摘要、采集时间 |
| [fetch_release_range](../src/tools/fetch-release-range.ts) 的 releaseParams / releaseOutput | packageName、targetVersion | 锁版本、目标、仓库、逐版 ID、标签、原文链接和摘要、覆盖情况 |
| [find_symbol_usage](../src/tools/find-symbol-usage.ts) 的 usageParams / usageOutput | packageName、exportName、可选 importPath | 查询条件、命中、文件及行列、缺口、范围、项目摘要与采集时间 |

包名最多 214 个字符，支持普通名和小写 scoped 包。版本为稳定的十进制 X.Y.Z，每段最多 15 位。目标必须与任务一致且大于锁版本。导出名限 128 个字符的 ASCII 标识符，路径最多 512 个字符，必须属于该包。首版未支持任意字符串导出名。适配器按分析创建，先成功读依赖才能查区间。工具全部串行，避免版本证据尚未取得就发请求。不同授权上下文的离线读取可以独立执行。

| 结果 | 应对方式 |
| --- | --- |
| `ok` | 检查 coverage。完整扫描而 matches 为空才是范围内无匹配。部分扫描也能返回有效命中。 |
| `not_found` | 清单未声明这个直接依赖。不要用某个传递依赖代替。 |
| `unavailable` | 文件缺失或损坏、解析不支持、HTTP 失败、超时等。按 reason 分开处理。 |
| `scope_denied` | 权限、绑定项目、包或上游不符。禁止继续读取或写入该阶段证据。 |
| `invalid_input` | 形状、路径归属、版本方向或工具前置条件错误。 |
| `cancelled` | 取消中止当前操作。未完成的导入索引不会复用。 |

业务错误由任务转为可查询的失败原因。超时、限流和网络不可用可在核实额度和等待条件后重新请求，当前没有自动重试循环。完整分页后证据不足、后续页失败或扫描有缺口时，保留已知事实并进入待核实。显式撤销和取消停止继续处理。动态权限在每阶段、工具调用、网络翻页和索引复用前复查。演示入口只绑定公开夹具；网络入口额外核对当前授权摘要。调用者必须是可信宿主，数据库、快照目录及其访问控制由宿主管理。

### 从证据找回工具和原始输入

三个工具对项目和上游只读。写入限于宿主自己的快照目录和任务库。文档中的 `kind` 与下表一一对应，所以不在每条记录上重复保存工具名。用报告中的任务 ID 和阶段名查文档，再按摘要校验原始输入。采集时间保存在依赖证据、每条发布引用或每次用法查询中。一次恢复读取旧证据时保留原时间。

| 阶段与工具 | 可核对的位置 | 未提交时中断 | 提交后恢复 |
| --- | --- | --- | --- |
| read_dependency · read_dependency | 项目摘要、清单分组和锁文件 packages 条目 | 在同一项目快照重读 | 从依赖证据取得锁定版本 |
| load_releases · fetch_release_range | 仓库、标签、ID、发布链接和正文快照，提取结果再给出原文行列 | 离线按原引用重读。在线可能重新消耗额度，适配器标为 `replay: never` | 按已提交摘要取原文，缺失即失败 |
| find_usage · find_symbol_usage | 项目摘要、相对路径、行列、查询和缺口 | 从冻结文本重建索引，丢弃未完成的查询 | 直接读取命中和覆盖状态 |

AgentTool 的 `replay` 声明描述单次调用能否安全重放。这里的业务任务直接调用函数，实际从哪个阶段继续由 Durable 中已提交的检查点决定。两者独立。

### 如何确定锁版本

`package.json` 的 `^1.0.0` 表示允许的范围。按 [npm 锁文件格式](https://docs.npmjs.com/cli/v11/configuring-npm/package-lock-json/) 检查 v2/v3 的 `packages["node_modules/example-sdk"].version`，例如 1.3.2，还要验证它满足声明。没有检查实际安装树。仅支持根 dependencies 和 devDependencies。两组重复、仅嵌套版本、缺条目、链接、别名、file、Git、workspace 协议、peer-only、optional 和非标准版本保留原因。根条目明确时不会拿其他嵌套版本替换。遇到子目录有自己的清单，跳过该目录并记 `nested_package`。不推断 workspace 提升规则。

普通项目缺清单或锁文件会失败。阶段 1.3 的 Pi 快照明确标记为真实节选，只有锁文件条目和一行源文件。此时允许以 `lock_excerpt` 返回锁版本，声明和分组为 null，项目覆盖有 `excerpt` 缺口。原文件引用见[节选元数据](../fixtures/projects/pi/snapshot.json)。不能把节选当作全仓。

### 为什么要读整个区间

SemVer 按主、次、补丁号的数值顺序比较，例如 `1.9.0 < 1.10.0`。用 semver 7.8.5 筛选 `locked < version <= target` 并排序。中间版本的删除可能没有在目标版本重复提及。应用登记的 `version` 接受带 v 或裸稳定标签，`package` 仅接受精确的包名加 @ 加版本，包括 scoped 包。其他包、草稿、预发布、无效标签和区间外分别统计。无效相关标签、目标缺失、正文空或空区间证据均留缺口。

[连接器](../src/connectors/github-releases.ts)复用阶段 1.2 的字段和采集流程。按 [GitHub Releases](https://docs.github.com/en/rest/releases/releases#list-releases) 每页最多 100 项，仅读 [Link 中的 next 关系](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api)，每次从固定主机和登记仓库构造下一页 URL，拒绝重定向。不执行发布正文指令。业务任务每次最多 10 页，整次请求预算默认 30 秒，单页解码后最多 8 MiB。按 [GitHub 限流说明](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) 区分 403、429 和等待提示。首个请求失败无可靠数据时返回 unavailable，后续页失败保留前页并标明 incomplete。

发布记录只包含创建了 GitHub Release 的版本。即使所有 API 页均已取得，`versionHistory=unverified` 仍表示没有 npm 完整发布史证明。真实文件脱离原采集记录单独回放时，标注 `unverified_collection`。合成夹具的 complete 仅指本次给定的发布集合。区间内所有发布都没有可验证变更时，报告明确保留 `insufficient / missing_change`，不会虚构一个符号来查询。

### 如何从源码得到位置

AST 即抽象语法树，把代码按声明、表达式等语法结构组织起来。字符串搜索和正则的启动成本低，难以可靠区分注释、字符串、别名和跨行导入。ts-morph 封装了项目管理和类型分析，本阶段只需语法树。根 TypeScript 7.0.2 通过实验性接口启动项目服务，见[仓库检查脚本](../../../scripts/check-ts-relative-imports.mjs)。应用用 5.9.3 的 `createSourceFile` 在内存解析，由封闭的 CompilerHost 提供语法诊断，不解析外部库、工程配置或模块。代价和版本取舍见 D-012。

[捕获器](../src/tools/project.ts)逐层检查路径和文件身份，拒绝目录逃逸、链接和多硬链接文件。排除 node_modules、.git、dist、build、coverage 等。默认最多检查 20,000 个目录项，取 1,000 个 TS、TSX、MTS、CTS 文件，单文件 1 MiB，总计 16 MiB，清单与锁各 16 MiB。超限保留缺口。捕获与索引默认各 10 秒。单次同步文件操作与单文件解析无法被 JS 定时器抢占，索引在文件间交还事件循环。源目录应在捕获期间保持稳定，首版不提供并发改写下的文件系统一致性快照。

[索引](../src/analysis/import-index.ts)只把命名导入存为普通记录。以 `import { parse as parseLegacy } from "example-sdk/legacy"` 为例，`propertyName ?? name` 得到上游名 parse，`name` 得到本地名 parseLegacy。按路径片段识别包根，scoped 包取前两段。保留完整子路径，排除相对路径、内置模块和特殊协议。位置取上游名第一个字符，从 1 起算，列按 UTF-16 代码单元计数。第 1 行第 10 列指向 p。引用使用项目摘要、相对文件名和行列。

默认导入、命名空间、动态 import、require、类型导入与转导出不计作运行时命名导入。字面量已知时按包或具体路径过滤相关缺口，已知类型名还能按名字过滤。未知动态目标、语法错误、未解析的 tsconfig 别名和快照节选会影响整个查询范围。桶文件只识别其直接转导出，不跟踪跨文件链。未覆盖运行时可达性、JS 源码、类型推断或完整调用图。一次命名导入能证明代码引用了一个入口，无法证明该分支在生产环境执行过。

## 三、单步跟踪 B 的报告

```mermaid
flowchart TD
  A[用户请求和宿主授权] --> B[冻结项目及目标版本]
  B --> C[读取锁版本]
  C --> D[提交依赖证据和 load_releases]
  D --> E[筛选发布区间并发布快照]
  E --> F[提交区间证据和 extract_changes]
  F --> G[提取原文片段和路径等级]
  G --> H[提交变更和 find_usage]
  H --> I[查询同一索引或跳过未知符号]
  I --> J[提交用法与 assess_impact]
  J --> K[确定影响及缺口]
  K --> L[提交判断和 finalize]
  L --> M[校验引用并同时提交报告和终态]
```

以下每一行都可以设断点。检查点写的是下一步。每份证据的标识为 `任务 ID/阶段名`，阶段名也标明证据种类。工具名与调用耗时见 [observeTool](../src/tools/trace.ts) 及任务的 tool 事件。跨重启的事实来自文档，日志只用于观测。

| 断点 | 输入与输出 | 失败与提交 |
| --- | --- | --- |
| [freezeInput](../src/analysis/snapshots.ts) 与 [submitAnalysis](../src/analysis/requests.ts) | 项目 B、example-sdk、2.0.0 和登记发布文件，生成输入版本 2 | 版本不支持、快照缺失或同键不同输入时拒绝。按用户和请求 ID 在同次提交创建任务和映射。 |
| [readDependency](../src/tools/read-dependency.ts) | 锁文件根条目给出 1.0.0 | 缺条目或声明冲突停止。提交 read_dependency 证据。 |
| [fetchReleaseRange](../src/tools/fetch-release-range.ts) | 筛选 (1.0.0, 2.0.0]，保留 ID 200 与正文摘要引用 | 越权停止，分页缺口待核实。先发布文件，再提交 load_releases。 |
| [extractChanges](../src/extraction.ts) | 原文显式将 removal、parse、example-sdk/legacy 绑定，得到 path_verified | 仅有名称则 symbol_only，无法核实则 insufficient。提交 extract_changes。 |
| [findUsage](../src/analysis/impact.ts) 与 [findSymbolUsage](../src/tools/find-symbol-usage.ts) | 按完整路径和 parse 命中 B 的 parseLegacy。仅有符号时按包查候选，符号未知跳过 | 扫描缺口随 find_usage 一起提交，取消不发布半成品。 |
| [assessImpact](../src/analysis/impact.ts) | B 精确命中，移除为 high。A 只在包根导入，已扫描命名导入未命中 | 路径、版本、扫描证据不足则 uncertain。提交 assess_impact。 |
| [finalize 与 stage](../src/analysis/task.ts) | 重验摘要，生成含五项证据引用的报告 | 损坏时停止。报告和成功终态同次提交。即时分析不写提醒。 |

发布文件与 SQLite 无法共享事务。[save](../src/analysis/store.ts) 先写同目录唯一临时文件并刷新，再改名到 SHA-256 文件名。读取时重新计算摘要。进程在改名前退出只留临时文件，在改名后、提交前退出可能留孤立文件。提交后复用原引用，缺文件不联网补写。前两种情况下未提交的在线步骤可能重发、消耗配额且内容可能变化。这里验证进程退出，没有验证主机掉电、跨机器共享存储或长期配额去重。

## 四、面试自测

1. **为什么三个工具都要能独立执行？** 固定步骤可以直接测试和恢复，模型只决定何时请求某个能力。把证据规则写在工具和业务层，换模型不用重写取证逻辑。
2. **工具调用 ID 能防止重复分析吗？** 它只把当前调用和返回配对。持久去重靠用户、业务请求 ID 和冻结输入，阶段证据靠任务 ID 查询。
3. **为什么不能只用系统提示词限制读文件？** 提示词影响模型选择。只有宿主能在实际 I/O 前拒绝越权，并在恢复或复用缓存时看到权限已经撤销。
4. **为什么单独记录别名？** 上游删除的是 parse，开发者在项目里搜索的是 parseLegacy。路径决定入口，包名限定候选集合。两种查询用同一份索引，避免混淆别名与路径的作用。
5. **为什么 0 个命中可能仍是待核实？** 没有上游路径、只拿了一页、项目是节选或存在未解析的相关导入时，缺失的信息可能改变结论。
6. **如何避免重启重复请求 GitHub？** 把完整的区间结果和下一检查点一起提交。恢复从提取阶段读原文。请求已经发出但还没提交时仍可能重复，不能承诺外部请求只执行一次。
7. **怎么证明复用真的有效？** 统计读取和解析次数、比对每个查询的命中与覆盖范围，再用独立子进程强杀、重新开库和证据引用校验验证恢复。计时只适用于相同环境和样本。

优先亲读 [Pi 调用前检查](../../../packages/agent/src/agent-loop.ts#L708)、[索引构建](../src/analysis/import-index.ts)、[业务判定](../src/analysis/impact.ts) 和 [阶段提交](../src/analysis/task.ts)。下一阶段才处理真实模型、预算预留和模型层注入验证。
