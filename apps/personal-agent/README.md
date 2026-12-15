# Personal Agent

## 第 6–7 周 · 崩溃恢复

先按 [Windows PowerShell 说明](#在-windows-powershell-运行)准备工作区。在仓库根目录执行。第一条命令用全新临时库演示项目 B 的发布 200，在报告草稿处强杀后重开原库。无头 Chrome 检查一条提醒、一份报告、恢复轨迹与用户反馈，截图保存在打印的实验目录。

```powershell
npm run demo:reliability --workspace apps/personal-agent -- --group walkthrough
npm run test:reliability:core --workspace apps/personal-agent
npm run demo:reliability --workspace apps/personal-agent
npm run report:reliability --workspace apps/personal-agent
```

后三条分别运行核心五处、完整矩阵、复算封存的回归数据。各命令独立执行。只使用本地固定数据和 Faux。详见[完整报告](experiments/reliability/report.md)、[原始记录](experiments/reliability/README.md)、[指定断点与复现方法](docs/fault-injection.md)、[事务边界](docs/reliability.md)及[工程复盘](docs/week-6-7-retrospective.md)。

## 第 5 周 · Web 工作台与用户反馈

首次运行先按 [Windows PowerShell 说明](#在-windows-powershell-运行)构建工作区。在仓库根目录启动本地演示。

```powershell
npm run demo:workbench --workspace apps/personal-agent
```

打开 [本地工作台](http://127.0.0.1:4317)。使用本地开发样例、Faux 模型和独立的 `apps/personal-agent/.artifacts/workbench`。无需密钥。建议按这条路径演示。

1. 选择项目 B，发送「帮我分析 example-sdk 升级到 2.0.0 的影响」。运行中刷新，查看同一任务的报告和运行详情。切换到项目 A 对比同名导出的不同入口。
2. 回到项目 B，选择「持续关注依赖」，发送并确认只提醒 API 移除。关闭网页，保留终端服务，在终端输入 `release` 并回车。等待一次检查后重开收件箱。
3. 查看报告，输入「这条提醒误报了」，核对后提交一条演示反馈。原判断和订阅保持不变。需要调整规则时在长期订阅中单独确认。
4. 在终端依次输入 `breaking` 和 `review`，每次等上个任务完成。前者已确认影响但不符合移除规则，后者进入待核实。输入 `stop` 正常退出。重开同一目录可读取历史数据。

模拟发布在本进程内有效，已接收的发布按订阅和发布 ID 去重。想从空库重新演示，在启动命令末尾加 `-- .artifacts/workbench-fresh 4318`，使用新的目录和端口。仅限可信本机，不要转发端口。订阅采用本地规则分析，即时分析走 Pi Agent Core。

详见[架构、接口与验证方法](docs/web-workbench.md)、[反馈的保存与复核](docs/feedback.md)、[第 5 周验收与截图](experiments/workbench/report.md)和[实际数据](experiments/workbench/results.json)。

```powershell
npm run test:web --workspace apps/personal-agent
npm run test:feedback --workspace apps/personal-agent
npm run test:workbench --workspace apps/personal-agent
```

最后一条会构建页面并启动全新临时配置的无头 Chrome。若未安装在默认位置，先将 `CHROMIUM_BIN` 设为本机 Chromium 可执行文件路径。

## 第 4 周 · 从长期委托到站内提醒

用户确认一次「持续关注 example-sdk，只有移除我正在使用的 API 才提醒」。服务定时检查，发现新发布后创建持久任务，按入队时的偏好决定是否提醒。先看[订阅、确认与偏好](docs/subscriptions.md)、[检查、入队与恢复](docs/proactive-execution.md)、[验收报告](experiments/proactive/report.md)和[逐项数据](experiments/proactive/results.json)。

在仓库根目录运行以下命令。首次安装和构建见下方 [Windows PowerShell 说明](#在-windows-powershell-运行)。演示用临时 SQLite 库、公开开发夹具、本地 Release 响应和 Faux 模型，无需密钥或网络。

```powershell
npm run demo:proactive --workspace apps/personal-agent
npm run test:subscriptions --workspace apps/personal-agent
npm run test:scheduler --workspace apps/personal-agent
npm run test:inbox --workspace apps/personal-agent
npm run test:proactive --workspace apps/personal-agent
```

演示跑完 A–J 后打印项目 B 的实际提醒和汇总。实验 B 在 [runService](src/runtime/startup.ts) 中模拟用户明确确认，再由真实定时器触发后台工作。第一次查询收件箱发生在终态提交后。要另存本次数据，可以在演示命令末尾追加 `-- experiments/proactive-rerun`。相对路径从应用目录算起，已有的 `results.json` 不会被覆盖。

宿主负责认证、提供授权项目快照和获取发布的函数。确认操作要由用户发起，离线脚本模拟了这个步骤。普通 `start` 不注入网络请求函数。真实 GitHub 来源保留原鉴权，尚未开放自动确认影响或外部投递。

阶段 4.6 的[回归与复验记录](experiments/proactive/revalidation-4.6.md)覆盖在途撤权、混合会话恢复、失败批次写盘、撤权后取消委托、重复事件游标、异常终态和同秒发布。有过已确认订阅的目录须由显式提供 `tools.authorize` 的 `runService` 恢复。默认 `start` 和手动演示命令无法接管该目录的待执行任务。旧快照已撤权时，宿主可按[本人取消流程](docs/subscriptions.md#旧快照撤权后怎样终止委托)终止旧委托，再对新快照申请订阅。

学习时从[第 4 周技术复盘](docs/week-4-retrospective.md)开始。跟着 Release 200 判断改偏好、暂停、撤权和重启各会留下什么，再用两个提交断点和三道面试题自测。

## 前期阶段

阶段 3.4 修复旧任务扩权，分开统计规则、模型原始候选及宿主校验。先看[第三周 Review](docs/week-3-review.md)、[修复与验收报告](experiments/quality/report.md)、[上游复核清单](experiments/quality/review-v1.json)与[逐项结果](experiments/quality/results.json)。在仓库根目录执行以下离线命令，不需要密钥。

```powershell
npm run quality:score --workspace apps/personal-agent
npm run test:quality --workspace apps/personal-agent
```

第一条重写 `experiments/quality/results.json`，只读首周公开快照、独立复核清单和两份历史响应。第二条验证授权变化、强杀恢复、计分、行为证据及两种调用链的 Faux 边界。新分析使用 `rules-2` 与 `upgrade-4`，五条公开发布的单请求对照使用 `execa-3`。没有权限快照的在途任务会停止，保留原库，核准后用新请求 ID 重建。真实模型改善尚未复测。

阶段 3.3 为依赖分析增加实时授权、持久化执行预算和可查询的运行轨迹。先看[设计、断点和复现步骤](docs/governance.md)、[Pi 源码 15 问](docs/pi-governance.md)、[教学与面试问答](docs/governance-study.md)及[治理实测](experiments/governance/report.md)。在仓库根目录运行 `npm run test:governance --workspace apps/personal-agent`。运行 `npm run demo:governance --workspace apps/personal-agent` 重新生成报告。两者都不需要密钥。新实验请使用独立目录。

阶段 3.2 已接入 Pi Agent Core。先看[从自然语言到报告的开发指南](docs/agent.md)、[Agent Loop 源码导读](docs/agent-core.md)和[真实模型、离线与强杀实验](experiments/agent/report.md)。在仓库根目录运行 `npm run test:agent --workspace apps/personal-agent` 复验，不需要密钥。真实调用必须显式选择 `siliconflow`。

阶段 3.1 实现三个只读工具。先看[工具设计与 PowerShell 命令](docs/tools.md)、[Pi Tool Calling 源码导读](docs/pi-tool-calling.md)和[实测报告](experiments/tools/report.md)。从仓库根目录运行 `npm run tools --workspace apps/personal-agent -- ab` 查看 A/B 的实际证据。在线验证使用单独的 `github` 子命令。应用输入已更新为版本 2，请使用新的实验目录。

阶段 2.2 的[单任务持久化分析](experiments/analysis/README.md)包含 PowerShell 分步操作、状态图、源码断点、故障恢复实测和四组成对对照。运行 `npm run test:analysis --workspace apps/personal-agent` 验证冻结输入、原子提交、重复请求和真实进程重启。

阶段 2.1 的[单实例守卫与强杀接管](experiments/guard/README.md)包含 PowerShell 启动命令、原理图、测试和两批实测报告。常驻服务与下方恢复实验都接收数据目录，先持有 `owner.sqlite` 的写事务，再打开同目录中的 `session.sqlite`。

阶段 1.3 的 [A/B 夹具与开发集](dataset/README.md)包含离线数据校验和人工复核入口。运行 `npm run check:dataset --workspace apps/personal-agent` 查看准备情况。

阶段 1.2 的 [Release 提取实验](experiments/releases/README.md)保留 `rules-1` 基线。可直接查看[实测报告](experiments/releases/report.md)和[人工复核清单](experiments/releases/review.md)。

## 阶段 1.1 恢复实验

模拟订阅 `demo` 收到 `example-sdk@2.0.0`。固定发布说明为「从 example-sdk/legacy 移除 parse」，假设项目确实用到了这个入口，分析阶段固定返回高影响。实验只验证进程退出时的持久化行为，不评估分析准确性。

## 在 Windows PowerShell 运行

从仓库根目录执行。需要 Git 和 Node.js 22.19.0 及以上，本地验证使用 Node.js 24.23.0。首次安装和构建执行以下命令。

```powershell
npm install --ignore-scripts
npm run build
```

Durable 使用工作区源码，但它依赖的 `pi-ai/utils/*` 仍从构建产物加载。完整构建会下载公开模型目录。已有有效目录数据时可执行 `npm run build:offline`。实验不需要密钥，不调用模型或 GitHub API。

如果完整构建后根目录的类型检查提示缺少 `gemini-4-argon` 或 `balanced`，可按仓库 [Nix 构建](../../nix/package.nix) 的方式使用[固定目录](../../nix/model-catalog.json)。这会替换本地生成的模型数据，不改源码。

```powershell
$revision = (Get-Content -Raw nix/model-catalog.json | ConvertFrom-Json).revision
$catalog = New-TemporaryFile
try {
    curl.exe --fail --silent --show-error "https://pi.dev/api/models/revisions/${revision}?types=chat,image,classifier" --output $catalog.FullName
    if ("sha256-" + (Get-FileHash $catalog.FullName -Algorithm SHA256).Hash -ne $revision) { throw "目录校验失败" }
    node packages/ai/scripts/hydrate-model-catalog.ts $catalog.FullName
    if ($LASTEXITCODE -ne 0) { throw "目录加载失败" }
    npm run build:offline
} finally {
    Remove-Item -LiteralPath $catalog.FullName
}
```

```powershell
npm run check --workspace apps/personal-agent
npm run demo:recovery --workspace apps/personal-agent
npm run test:recovery --workspace apps/personal-agent
```

三个命令都执行 [D-008 基线检查](scripts/check-durable-baseline.ts)。它输出当前提交、Node 版本、Durable 版本、入口和源码树，核对 `1.8.0`、工作区 `packages/durable/src/index.ts`、源码树 `b20f3f2b9571f2aeadb931a5757940ab31f26b45` 以及该目录的未提交改动。基准提交为 `ec9b917483419b56818a044cad5e25eb4a86ef79`。其他目录的提交可以继续变化。

## 观察一次提交前退出

1. [子进程](scripts/attempt.ts)通过[统一入口](src/runtime/startup.ts)取得守卫，注册任务定义，打开临时 SQLite 库。在一次 `root.commit` 中按订阅 ID 和 Release ID 查找旧任务。首次收到事件时创建任务并保存对应 ID。重复收到时返回原 ID。
2. [任务](src/reminder.ts)从 `read` 开始。第一次提交保存 `{ phase: "analyze", release }`，第二次提交保存 `{ phase: "publish", analysis }`。检查点里的阶段表示下一次要执行的代码。
3. `publish` 在一次 `runtime.commit` 中修改两个文档草稿并返回任务终态。故障点 71 在两次修改之后、回调返回之前。此时草稿还没有交给 SQLite。故障点 72 在整个提交成功返回后。两处都直接退出，跳过正常关闭。
4. [父进程](scripts/recovery.ts)等待子进程退出，重新注册相同定义，打开同一个库。先用 `tx.scanTasks` 和 `harness.snapshot` 读取已保存的任务和文档，再重复提交事件并启用调度。最后关闭并再次打开库，[测试](test/recovery.test.ts)核对任务数量、ID、输入、状态、文档内容及实际执行的阶段。每个场景结束后删除自己的临时目录。

| 子进程退出点 | 重开后、调度前 | 报告 / 提醒 | 恢复执行的阶段 | 再次重开 |
| --- | --- | --- | --- | --- |
| 正常关闭，0 | terminal / completed | 1 / 1 | 无 | 1 / 1 |
| 最终提交前，71 | pending / publish，含分析结果 | 0 / 0 | publish | 1 / 1 |
| 最终提交后，72 | terminal / completed | 1 / 1 | 无 | 1 / 1 |

每个场景使用单独的数据库。跨库任务 ID 可能相同，去重只在同一库内验证。子进程超时 30 秒或退出码不符会使实验失败。

## 对照 Pi 源码

| 概念 | 在实验中的作用 |
| --- | --- |
| [Harness](../../packages/durable/src/harness/harness.ts#L304) | 管理一个已打开的存储、任务注册表和调度器。每个进程都要重新注册代码。 |
| [Task](../../packages/durable/src/types.ts#L372) | `defineTask` 定义任务类型和版本，`tx.createTask` 才产生带 ID、输入和状态的任务记录。 |
| [Phase](../../packages/durable/src/types.ts#L245) | 一个阶段函数。调度器按检查点的 `phase` 选择函数，函数必须提交进度或结果。 |
| [Checkpoint](../../packages/durable/src/types.ts#L686) | 下次运行所需的数据。中断后从该阶段入口重跑，函数局部变量不会恢复。 |
| [Document](../../packages/durable/src/types.ts#L85) | 通过 `defineDoc` 定义的 JSON 数据。三个 session 级文档分别保留任务映射、报告、站内提醒，任务结束后仍可读。文档的 `checkpointWhen` 控制增量存储，与任务的阶段选择无关。 |
| [runtime.commit()](../../packages/durable/src/harness/scheduler.ts#L2849) | 回调使用 `tx.doc` 修改草稿，返回值指定下一检查点或终态。两者同一次提交生效。回调内只通过 `tx` 读写，避免排队等待自己。 |
| [harness.resume()](../../packages/durable/src/harness/scheduler.ts#L529) | 启用调度，返回时任务可能还没完成。`waitForTask` 也会启用调度，并等待指定任务结束。 |

后续接入 Agent Core 时，模型和工具调用放在分析阶段的提交外，再将结果保存到检查点。业务收件箱与 Pi 用于排队对话输入的 `pi.inbox` 分开。这个实验覆盖单个固定事件和顺序打开的进程，不覆盖多实例竞争、主机断电、模型计费或外部消息去重。

## 断点顺序

在支持 Node.js 子进程自动附加的调试器中运行演示。要逐步调试子进程且避开父进程的 30 秒超时，可以在仓库根目录单独运行下列命令。第二次运行沿用同一个临时目录。

```powershell
$data = Join-Path $env:TEMP ("personal-" + [guid]::NewGuid())
node --conditions=source --inspect-brk apps/personal-agent/scripts/attempt.ts $data before-commit
$LASTEXITCODE  # 预期 71
node --conditions=source --inspect-brk apps/personal-agent/scripts/attempt.ts $data normal
```

1. 在 [enqueue](src/reminder.ts#L76) 看第一次创建的 `taskId`，第二次是否命中 `existing`。
2. 在 [阶段分派](../../packages/durable/src/harness/scheduler.ts#L2344) 看 `checkpoint.phase` 依次变为 `read → analyze → publish`。
3. 在 [最终回调](src/reminder.ts#L63) 看两个草稿，在下一行返回前进程退出。第二次启动在 [open](../../packages/durable/src/harness/scheduler.ts#L509) 观察 `running → pending` 和 `restarts` 增加，检查点仍含 `analysis`。
4. 第二次只应进入 `publish`。在 [提交返回后](src/reminder.ts#L66) 停下，再看 [等待结果](scripts/attempt.ts#L16) 的 `task.state.outcome.status`。若要单步观察提交后退出，换一个新的临时目录，把第一条 Node 命令的场景换成 `after-commit`，预期退出码为 72。

手动调试保留临时目录。重启时直接复用原目录，不要删除或替换守卫文件。
