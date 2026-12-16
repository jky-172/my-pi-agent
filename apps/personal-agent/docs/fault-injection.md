# 如何复现一次真正的进程崩溃

正常退出能执行清理，普通异常还可能触发重试。要知道事务草稿突然消失会留下什么，必须让进程来不及清理，并在调度器有机会补做之前查看原库。以下用 F03 说明。

## 从仓库根目录启动

按[应用启动说明](../README.md#在-windows-powershell-运行)安装固定依赖并构建工作区。使用本地 Node、SQLite、仓库内 Pi Durable 1.8.0 和合成发布，无需登录或模型密钥。工作台组需要本机 Chrome、Edge 或 `CHROMIUM_BIN`。测试只使用新建的临时数据目录。每个命令跑完再启动下一个。

```powershell
npm run demo:reliability --workspace apps/personal-agent -- --group walkthrough
npm run demo:reliability --workspace apps/personal-agent -- --group F03 --repeat 3
npm run demo:reliability --workspace apps/personal-agent -- --group F08 --point response_received
npm run test:reliability:core --workspace apps/personal-agent
npm run test:reliability:checkpoint --workspace apps/personal-agent
npm run test:reliability:governance --workspace apps/personal-agent
npm run test:reliability:subscriptions --workspace apps/personal-agent
npm run test:reliability:web --workspace apps/personal-agent
npm run demo:reliability --workspace apps/personal-agent
npm run report:reliability --workspace apps/personal-agent
```

- `walkthrough` 在新临时库实际运行一次 F03。终端的前五步在强杀、重开和续跑结束后，按顺序展示**本次进程采样**。第六步由工作台再次打开原库，无头 Chromium 点击提醒、查看轨迹并保存反馈，实验脚本从 HTTP 查回反馈 ID。浏览器操作不计入恢复耗时。打印目录下有 `manifest.json`、`results.json` 和 `inbox.png`、`report.png`、`trace.png`。运行结束后，临时工作台已关闭。
- `core` 跑 B 的五个退出点各三次。`settlement` 跑另外三种输入与 F03、F04、F05 的组合。`subscriptions` 覆盖 F06、F11–F13。`checkpoint` 对应 F07。`governance` 对应 F08–F10。`web` 对应 F14–F15。也支持单个编号。指定 `--repeat` 覆盖默认轮数，不能把缩减后的子集当作完整验收。
- 无参数的 `demo:reliability` 含一例基线和 60 例故障或对照。无参数的 `report:reliability` 复算本仓库封存的 regression。重算自己的一批时传 `-- --dir .artifacts/reliability/实际打印的实验编号`。路径相对应用目录，另加 `--save` 可独占创建 `measurements.md`。
- 需要留档时可指定全新路径，如 `--batch local --out .artifacts/reliability/local-01`。这个路径只存观察结果。没有指定业务库、端口、进程号或模型的选项。请勿重用已有目录。单实例路径别名测试需要创建目录链接的权限。

## 谁可以终止谁

```mermaid
flowchart TD
  P[runner 先保存本轮计划] --> D[isolated 创建私有目录]
  D --> A[子进程 A 取得实例守卫]
  F[固定项目及 Release 文件] --> A
  A --> K[选定事件与阶段命中后暂停]
  K -->|私有 IPC 和 PID| P1[父进程核实并强制终止 A]
  P1 --> W[等待 exit 和 close]
  W --> B[子进程 B 重开同一目录]
  F --> B
  B --> C[核验宿主并读取暂停状态]
  C --> R[恢复调度和到期扫描]
  R --> Q[正式查询与终态快照]
  Q --> V[父进程独立比对并归档]
```

[runner.ts](../scripts/reliability/runner.ts)复用 [isolated](../scripts/proactive-fixtures.ts) 和 [spawnExperiment](../scripts/experiment-child.ts)。一个运行编号对应一个临时目录。父进程只向自己 fork 出来的子进程句柄发信号。子进程只接受私有 IPC。程序不会搜索已有 Node 进程、删除守卫或给 Web 添加故障接口。全轮结束后清理临时数据库和快照。

[普通子进程](../scripts/reliability/child.ts)按订阅 ID、Release ID、analysisId、taskId 和阶段选择事件。F03 还要求处于 finalize 且收到 report_drafted。命中时先同步保存小份观测，再通过 IPC 通知父进程，使用 Atomics.wait 暂停当前线程。父进程核对 PID 和命中消息，从实际退出事件读取信号，最后核对边界记录。Web 写操作按原请求或操作核对，订阅确认时还没有分析任务。详见 [Web 专项](reliability-web.md)。

每个子进程从创建起有 30 秒观察窗口。暂停兜底为 45 秒，不能先于父进程超时。看门狗清理时即使产生同样的信号也不计命中。HTTP 超时和浏览器等待有单独上限。父进程记录 `not_triggered`、`timeout`、`blocked`、`failed` 或 `not_run`。任何失败都返回非零退出码。基线或核心 B 出错会停止后续用例，保留原计划分母。

## 为什么要在重启中间取样

```mermaid
sequenceDiagram
    participant A as 旧服务
    participant DB as 业务库
    participant P as 父进程
    participant B as 恢复服务
    A->>DB: 证据和下一阶段 finalize 提交
    A->>A: 事务内构造报告草稿
    A-->>P: F03 命中并暂停
    P->>A: SIGKILL
    A-->>P: T0 已退出
    P->>B: T1 启动
    B->>B: T2 取得独占写入权
    B->>DB: T3 打开存储
    B->>DB: 可写打开并执行宿主校验
    B->>DB: beforeResume 只读检查原任务与空收件箱
    B->>B: T4 启用调度
    B->>DB: 原任务仅重做 finalize
    B->>DB: 查询历史结果
    DB-->>B: T5 原报告与正确决策可读
```

[runService](../src/runtime/startup.ts)取得守卫后打开存储。此时 Pi 可写打开会把遗留 running 恢复为 pending。这里观察的是**调度前的应用状态**，并非崩溃瞬间的原始 SQLite 文件。先执行 [offlineHost.beforeResume](../src/web/offline.ts) 验证目录和注册，再用 [inspectState](../scripts/reliability/state.ts) 检查调度处于 paused，通过 snapshot 和只读 scanTasks 查看文档及实际任务。检查不调用 waitForTask、resume 或能创建文档的 tx.doc。若先恢复再查，看到一份报告就无法判定 F03 时报告是否已经部分落库。

旧的 onCheck 只能说明扫描结束。F01、F02 在暂停调度时主动运行正式 tick，分别观察 [commitBatch](../src/scheduler/scheduler.ts) 内的最后草稿和 root.commit 成功返回。F12 在第一个新映射草稿处退出。新增的 onAdmission 只发送标识符副本，授权在所有草稿观察后再次核对，异常监听器不能替任务提交或取消事务。[回归测试](../test/scheduler-admission.test.ts)以真实 Durable 发布事件为顺序参照。

重开时从[固定开发数据](../scripts/proactive-fixtures.ts)重建上游可见性。发布时间取计划中的业务时钟，原始内容、版本、ID 来自相同输入。补查由调度器决定是否入队。快照采集时间可以改变，业务事件键不变。F11 加入用户新确认的规则和下一发布，F12 补齐同批事件。F13 只在专属临时目录破坏本轮刚生成且已引用的一份发布文件。不会直接修补数据库。

## 读一条记录

在本次输出的 `results.json` 查 `runs[0]`，按终端的 `runId` 确认批次。下面以[第 7 周独立 F03 记录](../experiments/reliability/walkthrough/results.json)为例。不同空库可能恰好分配相同的任务号，PID、订阅、用时和反馈编号以当次输出为准。

1. `attempts[0].sample.boundary` 是最后一次内存观测，`signal` 和 `code` 来自操作系统。阶段日志不能代替持久化证据。
2. `attempts[1].sample.before` 中任务 12 的下一阶段为 finalize，已有五项证据和两次模型尝试。没有正式报告、决策或站内记录。
3. 同一进程的 `phases` 仅进入 finalize。`after` 中有 report-12 和 notification-12。模型收件增量为 0，补查取页另计。反馈 ID 在 `details.feedbackId`。
4. `details.timing` 保存 T0 至 T5，使用同机 process.hrtime.bigint 换算为毫秒。UTC 时间用于定位事件。T1 在父进程创建子进程前取样，T4 在 beforeResume 返回前取样，T5 在正式接口首次读到期望结果时取样，包含轮询间隔和必要查询。不同用例的接口不同，批量用例要等全部结果可读。浏览器页面真正绘制完成时间另记。

F03 使用预取加 Faux，`agent_analysis` 一步同时提交变更与用法，所以强杀前有四个已提交阶段、五项证据。恢复阶段的额外工具调用按宿主的 `tools` 事件和账本里新增的 `source = executed` 模型工具合计。额外模型请求取恢复进程的 `requests`。调度器补查上游单列为 `pages`。正式 Web 轨迹的[恢复次数](../src/analysis/trace.ts)来自持久化执行记录，等于执行段数减一。进入终态后 Durable 的连续重启计数可能已经归零。强杀也可能丢失尚未刷盘的阶段观测，恢复只依赖持久化业务状态。

| 统计项 | 公式 | 包含内容 |
|---|---|---|
| takeover | T2 − T1 | Node 冷启动、模块加载、竞争屏障和实例守卫 |
| storage | T3 − T2 | 打开业务存储 |
| scheduling | T5 − T4 | 从即将恢复调度到结果可读 |
| total | T5 − T1 | 还包含 T3 到 T4 的打开、注册校验和原库观测 |
| downtime | T5 − T0 | 还包含父进程等待、必要的副本准备或观察客户端断连 |

“自动恢复”指另一个进程启动后无需手工修库即可达到预期结果。重启由实验父进程负责。此次没有测生产环境的进程托管、自动拉起或服务可用性承诺。
