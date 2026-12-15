# 从升级分析到进程恢复

两条路径可以独立运行。先按[首次构建](../README.md#在-windows-powershell-运行)准备完整工作区。所有命令在仓库根目录的 PowerShell 执行。使用本地开发样例，无需模型密钥或 GitHub API。现场讲解可直接用[三分钟和五分钟脚本](interview.md)。

## 路径 A：产品功能

每次用一个新目录。服务会自动准备本地 SQLite、项目与发布快照。用终端给出的 `127.0.0.1` 地址访问，保留终端用于模拟发布。需要重开原库时，只重复第二行。

```powershell
$data = ".artifacts/workbench-$([guid]::NewGuid())"
npm run demo:workbench --workspace apps/personal-agent -- $data 0
```

以下编号来自[本轮浏览器记录](../experiments/delivery/product.json)，重跑时以自己的页面为准。截图中 `example.invalid` 表示固定的合成发布，上游原句直接显示在报告内。

### A. 先看一行真正会受影响的代码

选「项目 B」，在「新建分析」发送这句话。

> 帮我分析 example-sdk 升级到 2.0.0 的影响。

![项目 B 首次发送前的工作台](../experiments/delivery/screenshots/request.png)

任务 #10 从锁文件读到 1.0.0，检查 (1.0.0, 2.0.0]。左侧 [Release 200](../fixtures/releases/legacy-2.json) 的原句是 ``Removed `parse` from `example-sdk/legacy`.``，右侧 [src/index.ts](../fixtures/projects/project-b/src/index.ts#L1) 第 1 行第 10 列导入的正是这个入口和导出名。项目把它重命名成 `parseLegacy`，仍确认受影响。

![报告中的上游原句、导入入口、别名、行号与覆盖范围](../experiments/delivery/screenshots/report.png)

点「运行详情」。宿主先执行 `read_dependency` 和 `fetch_release_range`，Pi Agent Core 在模型阶段调用 `find_symbol_usage`。宿主核对候选、评估影响、提交结果。本次工具实际执行 3 次，Faux 尝试 2 次。页面刷新后可在「最近任务」按原编号重开。

[查看本轮完整执行轨迹](../experiments/delivery/screenshots/trace.png)

### B. 换一个入口

切换「项目 A」，重发同一句话。任务 #13 使用相同的发布原文。[项目 A](../fixtures/projects/project-a/src/index.ts#L1) 的 `import { parse } from "example-sdk"` 来自主入口，报告指出「同名但路径不同」。结论限于已扫描的静态命名导入，升级仍需项目测试。

[对照项目 A 的报告](../experiments/delivery/screenshots/different-path.png)。两个项目运行的都是 `static-imports-2`。这一步只比较输入，正式 V1/V2 策略评测尚未执行。

### C. 把一次分析变成长期委托

切回「项目 B」，在「新建分析」发送以下内容。

> 以后帮我持续关注 example-sdk，只有新版移除了我正在使用的 API 时才提醒我。

核对项目、锁定版本、依赖和「高影响及以上 · API 移除」。预览时还没有生效的订阅。点击「确认创建订阅」，在「长期订阅」查看「关注中」。这里 V1 表示用户确认的第一版规则，后续修改需要再次确认。已入队任务保留原版本。

![确认长期委托时可核对项目、依赖、提醒范围和检查间隔](../experiments/delivery/screenshots/confirm.png)

### D. 关闭页面，让服务自己发现发布

1. 关闭工作台页面，保留服务进程。在启动工作台的终端输入 `release` 并回车。该命令只向模拟上游加入一条发布。
2. 订阅每 5 秒检查一次。等终端打印**新任务**「已提交报告」，再重开页面。若有多个订阅，按项目、发布编号和任务核对。
3. 点「收件箱」→「查看报告」。本轮 #19 的触发发布为 200，命中移除规则 V1，生成一条 `notification-19`。对照即时分析 #10，只有订阅任务带有提醒决策。

![收件箱内只有一条待查看的高影响提醒](../experiments/delivery/screenshots/inbox.png)

[查看带有触发发布和规则的报告](../experiments/delivery/screenshots/notification.png)。若关闭了服务，需用原目录重启才会补查。模拟源只在本次进程中存在，尚未接收的模拟发布需再次输入。相同订阅已接收的发布按原 ID 去重。

### E. 看懂为什么没提醒

在原终端逐个输入下列命令。每次看到「已提交报告」再继续。该提示表示任务已结算，是否通知由另一项决策决定。

| 输入 | 本批结果 | 应打开的页面 |
| --- | --- | --- |
| `breaking` | #23，2.1.0 确认受影响，但触发发布 210 是破坏性变更。更早的 200 在升级区间内，也不会被拿来再提醒一次 | 「最近任务」→ [未发送提醒](../experiments/delivery/screenshots/filtered.png)，原因 `rule_not_matched` |
| `review` | #26，1.1.0 发布 110 只提到移除了 `parse`，缺少上游入口。保留报告，影响不确定 | 「待核实」→ [缺口与原句](../experiments/delivery/screenshots/pending.png)，原因 `missing_import_path` |

至此应能查到 5 份报告、1 条确认提醒和 1 条待核实。即时分析不通知。工作台的订阅默认执行规则分析。

### F. 记录一次模拟纠正

回到「收件箱」，打开 **2.0.0 的订阅报告**，输入以下原话。

> 这条提醒误报了，我们使用的是另一个入口。

核对 `report-19` 及证据。若从空白页发起，按提示先选原报告。选择「误报」「未发现影响」「跳过提醒」，补充「演示反馈，待人工核实。」和原话，点「确认保存反馈」。[查看纠正表单](../experiments/delivery/screenshots/correction.png)和[已保存记录](../experiments/delivery/screenshots/saved.png)。

项目 B 实际命中该导入，**此意见只模拟用户纠正**，不能计为已核实的真实误报。回看原判断仍为「确认受影响」，原提醒、订阅和策略未变。记录中的 `taskId`、`reportId`、`ruleVersion`、`skillVersion`、`extractorVersion` 与回放状态 `complete` 关联到原证据。反馈不会自动改写偏好或训练策略。

输入 `stop` 后仅重跑启动命令，用相同 `$data` 查看原结果。要独立复验 A–F，可直接执行以下命令。它新建自己的目录，浏览器关闭后从模拟发布到每次结算之间不发 HTTP 查询。查看打印目录内的 `product.json`，比对 `beforeStop`、`afterRestart` 和第二个空目录 `fresh`。定时器的下次运行时间不参与偏好比较。

```powershell
npm run verify:delivery --workspace apps/personal-agent
```

## 路径 B：进程强杀与恢复

准备好 [Chromium](../README.md#环境与构建依赖)，无需先启动路径 A。实验创建独立临时目录和子进程，只允许父进程终止自己创建的实验进程。它在项目 B 订阅分析中启用 Faux，方便核对模型账本。

```powershell
npm run demo:reliability --workspace apps/personal-agent -- --group walkthrough
```

终端先按顺序回放本轮进程采样，再报告无头浏览器的核对结果。请用本轮 `runId` 对齐 [results.json](../experiments/delivery/walkthrough/results.json) 的 `runs[0]`。重新运行时打开终端打印目录中的同名文件。

| 步骤 | 看哪里 | 需要核对的事实 |
| --- | --- | --- |
| 1 创建 | `[1/6]` | 订阅 ID、发布 200、任务编号和冻结的规则 V1 |
| 2 取证 | `attempts[0].sample.phases` | 读取依赖、发布区间、Agent 分析、影响评估已提交。Agent 阶段同时提交变更与导入，合计五项证据，下一步 `finalize` |
| 3 强杀 | `attempts[0]` | [结算回调](../src/analysis/task.ts)内命中 `report_drafted`，报告还在事务草稿中。核对 PID、命中、退出信号 `SIGKILL` 和未超时 |
| 4 重开 | `attempts[1].sample.before` | 新进程可写打开同一个库，调度仍暂停。原任务 `pending / finalize`，无成功终态，报告与确认提醒各 0。先查这一刻，才能排除部分提交 |
| 5 续跑 | `attempts[1].sample` | 只进入 `finalize`。额外业务工具和模型请求均为 0，调度补查 1 页另计。报告、站内决策和成功终态一起生效 |
| 6 读回 | `[6/6]`、`details` | 同一任务 1 份报告、1 条提醒、恢复 1 次。浏览器通过工作台打开提醒、原报告和轨迹并保存反馈。模型原有 2 次尝试，剩余 2 次 |

[恢复后的收件箱](../experiments/delivery/walkthrough/inbox.png) · [恢复后的报告](../experiments/delivery/walkthrough/report.png) · [本轮批次、PID 和用时](../experiments/delivery/report.md)

![恢复后运行详情，查看执行阶段、工具预算和恢复次数](../experiments/delivery/walkthrough/trace.png)

脚本结束时关闭实验服务并清理临时业务库，观察记录和截图保留。恢复用时从启动新进程到结果首次可查，浏览器操作在计时之后。进程由实验父进程拉起。强杀不能验证整机断电或外部模型只计费一次。

继续看 [F07 六组对照](../experiments/reliability/regression/measurements.md#检查点成对实验)。副本重做已提交业务读取，原库从检查点续跑，六组结果相同，重复读取合计 13 → 0。重启还包括进程启动和存储打开，不能据此推算整体提速。详见[故障位置、原库观察与时间口径](fault-injection.md)。
