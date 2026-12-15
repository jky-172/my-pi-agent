# Personal Agent 运行与开发

从**完整 Git 克隆的仓库根目录**执行以下命令。要看判断依据，走[产品演示](docs/demo-guide.md)。要看报告写到一半时会怎样，走 [F03](docs/demo-guide.md#路径-b进程强杀与恢复)。要核查数字，读[本周验收](experiments/delivery/report.md)和[历史指标](experiments/delivery/metrics.md)。

## 在 Windows PowerShell 运行

首次运行请在新克隆里逐行执行，确认每条命令退出码为 0 再继续。`npm ci` 会重建所在工作区的依赖目录。

```powershell
npm ci --ignore-scripts
node scripts/update-model-catalog-pin.mjs --hydrate-only
npm run build:offline
npm run check --workspace apps/personal-agent
npm run demo:workbench --workspace apps/personal-agent -- .artifacts/week8 4317
```

打开 [http://127.0.0.1:4317/](http://127.0.0.1:4317/)，选项目 B，发「帮我分析 example-sdk 升级到 2.0.0 的影响。」看到 `src/index.ts:1` 的 `parseLegacy` 后，发送「以后帮我持续关注 example-sdk，只有新版移除了我正在使用的 API 时才提醒我。」确认创建订阅，再关闭页面。回到终端输入 `release`，等「已提交报告」后重新打开收件箱。终端输入 `stop` 正常关闭。

### 环境与构建依赖

| 要求 | 说明 |
| --- | --- |
| 平台 | 实测 Windows x64、PowerShell 7.7.0、Git 2.32.0.windows.1、Node.js v24.23.0、npm 11.21.3。应用声明 Node ≥22.19.0，未实测最低版本或其他系统。 |
| 存储 | 本机可写目录，使用 Node 内置 `node:sqlite`，本轮 SQLite 3.54.1。无需数据库服务、Docker 或 SQLite 命令行。 |
| 网络 | 首次安装需要 npm 包，固定目录下载需要访问 `pi.dev`。构建完成后的开发样例只用本机文件、回环 HTTP、规则和脚本化模型 Faux。无需 GitHub 令牌、模型密钥或任何必填环境变量。 |
| 浏览器 | 手动演示打开终端给出的地址。自动验收使用独立临时配置的无头 Chromium，实测 Chrome 159.0.8154.59。Windows 默认检查 Chrome、Edge。其他安装位置可将 `$env:CHROMIUM_BIN` 设为浏览器可执行文件的完整路径。 |
| 权限 | 允许监听 `127.0.0.1`、启动子进程和写临时文件。链接别名相关测试需要创建目录链接的权限。仅限可信本机，勿代理到公网。 |

工作区依赖要从根目录按 [lockfile](../../package-lock.json) 安装。`--ignore-scripts` 禁止安装期生命周期脚本。应用通过 `--conditions=source` 使用 Durable 工作区源码，但 `pi-ai/utils/*` 仍需 [Pi AI](../../packages/ai) 的 `dist`。根构建还会编译 Coding Agent 等其他包，演示无需启动它们。安装时另一个工作区 p4 的 Node ≥26.3.1 警告见[实测记录](experiments/delivery/report.md)，本应用没有调用 p4。

使用[仓库脚本](../../scripts/update-model-catalog-pin.mjs)按[固定修订](../../nix/model-catalog.json)下载并核对 SHA-256，填充本地生成的模型目录。`--hydrate-only` 保持固定修订不变，会替换已生成的数据。目录有效后可直接执行 `npm run build:offline`。普通 `npm run build` 也经过独立验证，会访问多个上游并可能更新生成文件。若缺少模型数据或出现 `gemini-4-argon`、`balanced` 类型不符，先重新加载固定修订再离线构建。参见 [Nix 构建](../../nix/package.nix)。

应用检查含 [D-008 基线检查](scripts/check-durable-baseline.ts)，核对 Durable `1.8.0`、入口 `packages/durable/src/index.ts`、树 `b20f3f2b9571f2aeadb931a5757940ab31f26b45` 和该目录的未提交改动。基准提交为 `ec9b917483419b56818a044cad5e25eb4a86ef79`。其他目录的提交可变化。保留 Git 元数据，不用源码压缩包跳过校验。

## 启动、重开与重新演示

`demo:workbench` 每次执行 [Web 构建](package.json)再启动。前端从 `web/src/app.ts` 打包到 `apps/personal-agent/dist/app.js`。如需分别构建和启动，可执行以下两行。工作区内相对路径均从 `apps/personal-agent` 算起。

```powershell
npm run build:web --workspace apps/personal-agent
npm run start:web --workspace apps/personal-agent -- .artifacts/week8 4317
```

- 省略目录和端口时使用 `.artifacts/workbench`、`4317`。重启使用原命令和原目录，可查原任务、报告、订阅、站内记录和反馈。保留整个数据目录，包括 `session.sqlite` 和相关快照。`owner.sqlite` 用于单实例守卫。遥测库独立于业务提交。
- 关闭页面不会关闭服务。终端按 `release`、`breaking`、`review` 逐个模拟发布，每次等上一个任务完成。模拟源只在当前进程可见，重开时可再输入，已接收事件按订阅和发布编号去重。服务停止期间没有后台执行。
- 从空库演示可用下面两行。端口 `0` 让系统分配空闲端口。记下 `$data` 和终端给出的地址。每次重新生成变量都会换目录。

```powershell
$data = ".artifacts/workbench-$([guid]::NewGuid())"
npm run demo:workbench --workspace apps/personal-agent -- $data 0
```

### 常见问题

| 现象 | 处理 |
| --- | --- |
| `npm ci` 失败或目录下载失败 | 在仓库根目录核对 Node、npm、registry、网络代理和 TLS。使用支持当前工作区的配置。下载失败时先恢复访问，再重试固定修订加载。 |
| 模块未找到或无法加载页面脚本 | 检查 workspace 链接、`packages/ai/dist/utils` 与应用的 `dist/app.js`。补齐根构建和 `build:web` 后重启。 |
| 基线不符 | 用 `git status --short -- packages/durable/src` 和 `git rev-parse HEAD:packages/durable/src` 核对。保留本地修改，在正确基线的新克隆重试。 |
| 端口占用或已有实例 | 端口改为 `0`。同目录仍占用时，回到原服务正常 `stop` 或换新目录。切勿删除守卫文件。 |
| 目录含其他宿主数据 | 工作台只用自己的目录。普通 `start` 没有 Web 界面，未注入网络函数，也无法恢复已有确认委托的目录。使用原宿主及授权配置。 |
| 订阅没有提醒 | 查「长期订阅」是否已确认、是否关注项目 B。查「最近任务」的决策，未命中规则或弱证据均无确认提醒。同一订阅重复模拟同一发布不会新增任务。 |
| 确认提示冲突或 HTTP 409 | 重新读取当前会话、报告或最新规则，再预览和确认。不得沿用另一会话的操作。 |
| 不能启动浏览器 | 检查 `CHROMIUM_BIN`、子进程和本地回环权限，使用新配置目录。浏览器验证未完成时单独记录阻塞。 |

## 验收与回归

完成工作区构建后，依次运行。`verify:delivery` 使用新临时库和真实工作台命令入口，关闭浏览器后通过标准输入送入三次发布，再重启比对两份目录。它保留本轮 `.artifacts/delivery-*/product.json` 和截图，独立于手动工作台。

```powershell
npm run verify:delivery --workspace apps/personal-agent
npm run demo:reliability --workspace apps/personal-agent -- --group walkthrough
npm run test:reliability:core --workspace apps/personal-agent
npm run demo:reliability --workspace apps/personal-agent
npm run report:reliability --workspace apps/personal-agent
```

第 2–4 条命令依次覆盖一次 F03、核心五处各三次、完整 61 例。最后一条只读复算第 7 周归档。每个实验新建私有库，结束后在终端打印的 `.artifacts/reliability` 子目录核对本批记录。见[指定断点](docs/fault-injection.md)、[事务边界](docs/reliability.md)、[完整报告](experiments/reliability/report.md)、[原始记录](experiments/reliability/README.md)与[工程复盘](docs/week-6-7-retrospective.md)。

```powershell
npm run check
npm run check --workspace apps/personal-agent
npm run test:web --workspace apps/personal-agent
npm run test:feedback --workspace apps/personal-agent
npm run test:workbench --workspace apps/personal-agent
npm run test:guard --workspace apps/personal-agent
```

根检查可能执行格式修正。应用有独立的类型、浏览器和基线检查。更多定向测试见 [package.json](package.json) 和[历史命令表](experiments/reliability/checks.md)。根检查不运行这些测试。

## 源码与历史实验导航

先看[架构与 Pi 职责](docs/architecture.md)和[功能清单](experiments/delivery/inventory.md)，再按问题进入对应模块。下列报告保留各阶段的输入、版本和结论。

| 问题 | 设计与实现 | 记录 |
| --- | --- | --- |
| 如何绑定用户、刷新任务和提交纠正 | [工作台](docs/web-workbench.md) · [反馈](docs/feedback.md) | [第 5 周验收与截图](experiments/workbench/report.md) · [数据](experiments/workbench/results.json) |
| 何时检查和提醒 | [订阅](docs/subscriptions.md) · [调度](docs/proactive-execution.md) · [第 4 周复盘](docs/week-4-retrospective.md) | [主动执行](experiments/proactive/report.md) · [数据](experiments/proactive/results.json) · [4.6 复验](experiments/proactive/revalidation-4.6.md) |
| 如何限制工具和模型调用 | [预算与权限](docs/governance.md) · [Pi 源码 15 问](docs/pi-governance.md) · [教学问答](docs/governance-study.md) | [治理实测](experiments/governance/report.md) |
| 如何核验模型候选 | [分析任务](docs/agent.md) · [Agent Core](docs/agent-core.md) · [第 3 周复盘](docs/week-3-review.md) | [模型与强杀](experiments/agent/report.md) · [修复与验收](experiments/quality/report.md) · [复核清单](experiments/quality/review-v1.json) · [逐项结果](experiments/quality/results.json) |
| 如何查到导入位置 | [意图](docs/upgrade-intent.md) · [工具](docs/tools.md) · [Pi 工具调用](docs/pi-tool-calling.md) | [工具实测](experiments/tools/report.md) · [单任务实验](experiments/analysis/README.md) |
| 如何避免重复启动 | [统一入口](src/runtime/startup.ts) · [单实例守卫](src/runtime/instance-guard.ts) | [强杀与接管](experiments/guard/README.md) |
| 开发样例从哪里来 | [开发集](dataset/README.md) · [早期提取](experiments/releases/README.md) | [rules-1 实测](experiments/releases/report.md) · [人工复核](experiments/releases/review.md) |

### 单独复现早期实验

```powershell
npm run tools --workspace apps/personal-agent -- ab
npm run check:dataset --workspace apps/personal-agent
npm run demo:proactive --workspace apps/personal-agent
npm run demo:recovery --workspace apps/personal-agent
npm run test:recovery --workspace apps/personal-agent
```

- `ab` 比较两个开发项目的导入证据。在线 `github` 子命令和显式选择 `siliconflow` 的真实调用均不在交付流程内。`check:dataset` 只检查开发集准备情况。
- `demo:proactive` 运行 A–J，用 [runService](src/runtime/startup.ts) 模拟用户确认并由真实定时器执行。首次查询在终态提交后。追加 `-- .artifacts/proactive-rerun` 可另存，选不存在的目标。恢复订阅需要显式提供 `tools.authorize` 的宿主。撤权后可按[本人取消流程](docs/subscriptions.md#旧快照撤权后怎样终止委托)终止旧委托。缺少权限快照的在途任务停止后，保留原库，核准后用新请求 ID 重建。
- 旧脚本 `quality:score` 和 `demo:governance` 会写固定归档位置。要复现请在专用副本根目录运行 `npm run quality:score --workspace apps/personal-agent` 或 `npm run demo:governance --workspace apps/personal-agent`，保留原始档案。历史单请求对照使用 `execa-3`。工作台新分析使用 `rules-2`、`upgrade-4`，不推断真实模型改善。
- `demo:recovery` 是阶段 1.1 固定事件探针。它假设 `example-sdk@2.0.0` 移除的 `parse` 必然命中，以退出码 71、72 观察提交前后状态。要在真实分析链路上强杀，使用上面的 `walkthrough`。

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

现在的依赖分析已接入 Agent Core。模型和工具在事务外调用，宿主把核验结果写入业务文档，与指向下一阶段的检查点一起提交。业务收件箱与 Pi 用于排队对话输入的 `pi.inbox` 分开。这个早期实验覆盖单个固定事件和顺序打开的进程，不覆盖多实例竞争、主机断电、模型计费或外部消息去重。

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
4. 第二次只应进入 `publish`。在 [提交返回后](src/reminder.ts#L66) 停下，再看 [等待结果](scripts/attempt.ts#L17) 的 `task.state.outcome.status`。若要单步观察提交后退出，换一个新的临时目录，把第一条 Node 命令的场景换成 `after-commit`，预期退出码为 72。

手动调试保留临时目录。重启时直接复用原目录，不要删除或替换守卫文件。
