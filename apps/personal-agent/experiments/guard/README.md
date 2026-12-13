# 2.1 单实例守卫与强制终止接管

**一份本地数据目录，同一时刻只允许一个活动写入服务。** 进程互斥就是让多个进程竞争同一资源，获胜者退出临界区前其他进程不能进入。这里的临界区覆盖从打开业务库到关闭业务库的全过程。架构沿用 [D-006 和 D-008](../../../../docs/DECISION_LOG.md)。

## 先看一轮真实接管

[30 轮原始记录](2026-12-13T08-51-11.231Z/results.json) 中的 D-1 在 Windows 上这样执行。序号是父进程观察顺序，跨进程 IPC 消息可能交错。

1. A（PID 34340）在序号 3 取得守卫。它打开业务库，提交 `D-1-A` 对应的任务和文档，在序号 6 通知父进程。父进程强杀 A，在序号 8 收到真实退出事件。A 没有报告正常清理。
2. B（21008）和 C（10540）都报告就绪后，父进程向双方发出 `go`。B 的拒绝消息先到，C 的获锁消息稍后到。两者的消息到达顺序不能用来推断 SQLite 内部授锁顺序。
3. B 以 2 退出，全程没有开业务库。C 读到 `D-1-A`，只新增 `D-1-C`。从父进程看到 A 退出到收到 C 的守卫、Harness 就绪消息分别为 1050.145 和 1076.792 毫秒。
4. C 按序关闭 Harness、释放守卫、以 0 退出。父进程重新取得守卫，从新 Harness 读到原记录和新增记录，核对两份输入、事件映射、任务终态、报告及提醒。

## PowerShell 复现

从仓库根目录运行。使用已安装、已构建的工作区，首次准备参考[应用说明](../../README.md)。演示只使用自己的本地目录。正式实验每轮自动创建独立临时目录，不接受业务库路径，不需要密钥。

在终端 A 启动，等到 `Personal Agent ready`。在终端 B 执行相同命令，然后查看 `$LASTEXITCODE`，预期为 2。回到 A 输入 `stop` 并回车或按 Ctrl+C，预期先出现 `harness_closed` 再出现 `guard_released`，退出码为 0。直接重跑即可接管。常驻入口只恢复已有工作，不自动创建演示任务。

```powershell
node --conditions=source apps/personal-agent/scripts/start.ts ".artifacts/守卫 演示-2.1"
$LASTEXITCODE
```

运行检查和测试。目录别名测试会在工作区的临时目录中创建 Windows 目录联接，需要当前环境允许此操作。

```powershell
npm run check --workspace apps/personal-agent
npm run test:guard --workspace apps/personal-agent
npm run test:recovery --workspace apps/personal-agent
npm run check
```

手动触发竞争用第一条命令，查看 D-1 即可。第二条为额外的 30 轮实验。两条都含 A–G，参数只改变 D 的轮数。30 轮不加入日常测试。每次在独立 UTC 时间目录保存计划，逐例更新，不覆盖旧批次。

```powershell
npm run demo:guard --workspace apps/personal-agent -- 3
npm run demo:guard --workspace apps/personal-agent -- 30
```

查看最新报告与第一轮进程轨迹。复现靠父进程同步启动竞争者，无需人工寻找或终止 Node 进程。

```powershell
$latest = Get-ChildItem apps/personal-agent/experiments/guard -Directory | Sort-Object Name -Descending | Select-Object -First 1
Get-Content (Join-Path $latest.FullName 'report.md') -Encoding UTF8
$run = Get-Content (Join-Path $latest.FullName 'results.json') -Raw -Encoding UTF8 | ConvertFrom-Json
($run.trials | Where-Object id -eq 'D-1').events | Format-Table seq,pid,releaseId,kind,ms,code,signal
```

## 为什么必须早于 Storage

A 正在做分析，请求已经发出。B 若直接打开同一个库，会把 A 的 `running` 任务当作上次崩溃遗留的工作。即使 SQL 事务轮流成功，B 仍可能再发一次请求。Pi 内部有三处边界值得对照。

- [Node 存储入口](../../../../packages/durable/src/storage/sqlite/node.ts)和 [SqliteStorage.open](../../../../packages/durable/src/storage/sqlite/storage.ts#L133) 在打开时就可能迁移数据库，还读取下一个 ID。[commit](../../../../packages/durable/src/storage/sqlite/storage.ts#L161) 在一笔 SQL 事务里按序写通过检查的批次，提交后才通知调用方。某批校验被拒时，先前通过的批次仍可保存。数据库操作异常会尝试回滚，调用者应重开核实结果。
- [Chord Node 适配器](../../../../packages/chord/src/sqlite/node.ts#L167) 排队范围为一个连接。读写事务在回调期间持有写权，结束后提交或回滚。[业务库配置](../../../../packages/chord/src/sqlite/node.ts#L212) 是 WAL、同步级别 NORMAL，支持进程崩溃恢复，主机掉电可能损失最近提交。[Durable 的存储约定](../../../../packages/durable/README.md#L1054)明确交由宿主保证单写入者。
- [每个 Harness 有自己的调度器](../../../../packages/durable/src/harness/harness.ts#L241)。[open](../../../../packages/durable/src/harness/harness.ts#L611) 调用[恢复逻辑](../../../../packages/durable/src/harness/scheduler.ts#L493)，将遗留的运行中任务改为待运行并增加重启计数。[resume](../../../../packages/durable/src/harness/scheduler.ts#L529) 启用调度，返回时工作可能仍在执行。[1.1 的恢复实验](../../scripts/recovery.ts)和 [Pi 示例](../../../../packages/durable/test/examples/12-recovery.ts)都利用这段调度前的观察窗口。

## 六种方案的取舍

失效锁（stale lock）指原持有者已经消失，遗留的占用标记仍让其他进程误以为资源被占。另一个方向的错误更危险，旧进程只是暂停，新进程却认为它已死亡。

| 方案 | 实现、平台和依赖 | 异常退出和误判 | 竞争与首版取舍 |
|---|---|---|---|
| PID 文件 | 简单，存活检测有平台差异 | 会残留，PID 可复用，权限也影响探测 | B、C 可同时通过检查再写入，单独使用不可靠 |
| 独占建文件 | 简单，本地系统有原子创建 | 强杀留文件，人工或按时间清理可能删掉活锁 | 首次只有一个创建者，残留清理需要额外协议 |
| proper-lockfile | 跨平台库，心跳和过期参数 | 强杀等过期，事件循环暂停可能被误判 | 原子建目录选赢家，旧进程醒来仍可能继续写 |
| 独立 SQLite | 一个内置连接及文件，本地跨平台 API | 系统回收锁，不靠心跳，卡住仍占用 | 单个写事务获胜，适合本机 MVP |
| Redis 租约 | 跨平台，额外服务、网络和续约逻辑 | 过期后可再领，网络隔离或长暂停会失去租约 | 同一租期竞争，写端还要拒绝过期持有者，超出范围 |
| 系统互斥或启动器 | 原生锁接口依平台，启动器需统一部署 | 内核锁通常随句柄释放，进程管理器依具体策略 | 正确共用锁可互斥，只限制启动器会被手动入口绕过 |

仓库已有 [Auth](../../../../packages/coding-agent/src/core/auth-storage.ts#L81)、[Settings](../../../../packages/coding-agent/src/core/settings-manager.ts#L199) 和 [OAuth](../../../../packages/coding-agent/src/extensions/mcp/oauth.ts#L97) 的局部互斥。这里需要长时间持有，不能接受超时后两个写入者重叠。参见 [Redis 租约有效期](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/)。

## 守卫如何工作

[acquireGuard](../../src/runtime/instance-guard.ts) 解析相对或绝对路径，递归建目录，用 `realpathSync.native` 解析目录别名。两个文件都从同一实际目录派生。相对路径以 Node 进程工作目录为准，跨启动器建议传绝对路径。

- `owner.sqlite` 只用于互斥，不建业务表。[Node SQLite](https://nodejs.org/api/sqlite.html) 的 `timeout: 0` 设置忙等待为零。普通 `BEGIN` 默认延迟到访问时才启动事务，两个进程都可能返回成功。`BEGIN IMMEDIATE` 当场争用唯一写事务，即使不插入记录也有效。`EXCLUSIVE` 在非 WAL 模式还会挡住读者，在 WAL 模式与 IMMEDIATE 相同。见 [SQLite 事务语义](https://www.sqlite.org/lang_transaction.html)。
- SQLite 在本地借助[系统文件锁](https://www.sqlite.org/lockingv3.html)实现事务协议。原生文件锁也可以随句柄释放，普通标记文件则可能残留。只在守卫取锁处识别 `ERR_SQLITE_ERROR` 和数字 `errcode` 低 8 位为 [SQLITE_BUSY = 5](https://www.sqlite.org/rescode.html#busy)。关闭竞争连接，报告占用并以 2 退出。目录、权限、损坏或业务库错误保留原因，启动失败以 1 退出。
- `session.sqlite` 沿用 1.1 的业务库。长期占用它的写事务会阻止 Durable 在独立连接上迁移、保存检查点和提交终态。[任务代码](../../src/reminder.ts#L55) 在一次提交里保存报告、提醒与终态，业务提交期间不等待网络。

```mermaid
flowchart TD
  A[解析并创建本地数据目录] --> B[打开 owner.sqlite 并立即争写权]
  B -->|SQLITE_BUSY| R[关闭竞争连接并以 2 退出]
  B -->|其他错误| X[保留原因并以 1 退出]
  B -->|获得| S[打开 session.sqlite]
  S --> H[Harness.open 核对存量任务]
  H --> U[resume 启用调度并运行服务]
  U --> T[停止接单和应用定时器]
  T --> C[等待 Harness.close 和存储关闭]
  H -->|打开失败| F[关闭已取得的 Storage]
  S -->|打开失败且已清理| L
  F -->|成功| L[回滚守卫事务并关闭连接]
  C -->|成功| L
  C -->|关闭失败| K[保留守卫并终止进程]
  F -->|关闭失败| K
  L --> Z[正常退出或报告启动错误]
```

[统一入口](../../src/runtime/startup.ts#L41) 将守卫包在异步回调外，`return await` 让清理等到回调结束。服务层先停止接收工作，清掉保活定时器。[Harness.beforeClose](../../../../packages/durable/src/harness/harness.ts#L441) 等待在途任务返回，[Session.close](../../../../packages/durable/src/session/session.ts#L779) 封住新提交、排空已接受工作并关闭存储。若关闭失败，进程同步报告后直接终止，避免提前交权。正常释放可重复调用，始终保留守卫文件。

```mermaid
sequenceDiagram
  participant P as 父进程
  participant A as 原进程 A
  participant O as owner.sqlite
  participant B as 竞争者 B
  participant C as 竞争者 C
  participant D as 业务库
  A->>O: BEGIN IMMEDIATE 成功
  A->>D: 提交原任务及文档
  A-->>P: business_committed
  P->>A: 强制终止
  Note over A,O: 操作系统回收进程持有的文件锁
  A-->>P: 父进程观察到 exit
  P->>B: 启动并等待就绪
  P->>C: 启动并等待就绪
  par 同一屏障放行
    P->>B: go
    B->>O: BEGIN IMMEDIATE
  and
    P->>C: go
    C->>O: BEGIN IMMEDIATE
  end
  O-->>C: 获得写权
  O-->>B: SQLITE_BUSY
  B-->>P: 退出码 2
  C->>D: 重开、读取原记录、新增一条
  C-->>P: business_committed
  P->>C: 败者已退出，允许关闭
  C->>D: 关闭 Harness
  C->>O: ROLLBACK 并关闭
  C-->>P: 退出码 0
  P->>O: 重新获取守卫
  P->>D: 重开核对持久化内容
```

强杀不执行 JS 清理。[Windows 会回收文件锁](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-lockfileex)，回收时延受系统影响。实验等待真实退出后直接发起下一次启动，没有租期、重试或删文件。若锁仍忙，宁可拒绝本次启动。G 中活进程暂时无法处理 JS，仍保有写权。代价是可用性降低，需要先确认旧进程退出。

## 实验与结果

[父进程](../../scripts/guard-experiment.ts) 通过 IPC 放行[实验子进程](../../scripts/guard-child.ts)，子进程和[常驻入口](../../scripts/start.ts)共用 `runService`。子进程 30 秒看门狗只限制测试时间。它不决定业务锁是否过期。退出由父进程观察，清理只针对本轮创建的子进程和临时目录。每条事件关联外层试验 ID 和 UTC 起点，`ms` 为父进程单调时钟相对值，`elapsedMs` 为子进程本地耗时。

| 场景 | 同步点与核对 |
|---|---|
| A | A 正常关闭，B 读取 A 的记录并追加。核对两次关闭顺序 |
| B | A 已提交且保持运行。B 收到忙错误，未打开 Storage，最终只有 A 的记录 |
| C | 看到 A 退出即启动 B。原 ID 与内容保留，新增一条 |
| D | 两个竞争者都就绪后放行，败者退出前不关闭胜者。每轮独立目录和不同事件 ID |
| E | 两个目录同时运行，各自只有一条记录 |
| F1 / F2 / F3 | 获锁后抛错、用取消的上下文让真实 Harness.open 拒绝、服务启动回调抛错。逐项核对清理、空业务状态和后续重启 |
| G | A 在提交后用 Atomics.wait 阻塞事件循环。B 被拒，强杀 A 后 C 才能接管 |

| 正式批次 | D 成功 / 计划 | 全批强杀 | 忙拒绝 | 完整性核对通过 | 双写 / 重复 / 遗漏 / 超时 |
|---|---:|---:|---:|---:|---:|
| [基础报告](2026-12-13T08-50-24.432Z/report.md) · [JSON](2026-12-13T08-50-24.432Z/results.json) | 3/3 | 5 | 5 | 15 | 0 / 0 / 0 / 0 |
| [重复报告](2026-12-13T08-51-11.231Z/report.md) · [JSON](2026-12-13T08-51-11.231Z/results.json) | 30/30 | 32 | 32 | 42 | 0 / 0 / 0 / 0 |

基础批次 26 个子进程、重复批次 107 个子进程均有父进程观察到的退出记录。最终专项测试通过 14/14，1.1 恢复测试通过 3/3，应用与根目录检查通过。

重复批次 D 的旧进程退出至 Harness 就绪 P50 为 1040.617 ms，P95 为 1071.611 ms，包括新进程启动、加载依赖与屏障等待。全批 75 次成功获锁的 P50 为 6.920 ms，包含 F 的三次获锁后初始化失败。32 次拒绝的 P50 为 5.899 ms。单机样本不能推断生产成功率或延迟承诺。

**开发期失败记录**。最初的 1.1 回归因漏导入存储函数失败 3 项。首轮守卫测试通过 6/13。C、D-1、D-2、D-3、G 共 5 项因错误预期 Windows 返回数字退出码而在强杀后停止，竞争未完成，D 当次为 0/3。另两项是沙箱拒绝创建联接、SQLite 打开目录返回扩展码 526。按实测改为核对 `code=null, signal=SIGKILL` 和 SQLite 主码 14，并在允许创建目录联接的环境复跑。上述开发运行发生在报告脚本完成前，保留在此处，与两批正式实验分别列示。终端首次 Ctrl+C 还出现过强制退出及等待回车，已改为交互式 readline 捕获，Windows 在资源清理完成后退出。

## 阅读、断点和面试

从 [取锁](../../src/runtime/instance-guard.ts#L16) 开始单步，在[打开与清理](../../src/runtime/startup.ts#L51)看守卫覆盖范围。在[业务提交](../../src/reminder.ts#L57)看文档与终态，在[父进程](../../scripts/guard-experiment.ts)的 `start`、`kill`、`verify` 看屏障、实际退出和重开。调试时停在常驻入口的取锁处，可避免实验看门狗干扰。

1. **SQLite 已经串行写，为什么还要守卫？** SQL 写锁只覆盖单笔事务，两个调度器仍可在事务之间各发一次请求。必须在存储初始化前排除第二个写入者。
2. **为什么不用 PID 或心跳？** 查询后创建有竞争窗口，PID 会复用。心跳过期也可能只是进程暂停。独立写事务由本机锁机制裁决。
3. **强杀后凭什么接管？** 系统回收进程持有的锁。只相信新连接的取锁结果，再由 Durable 从已提交的检查点继续。互斥决定谁能运行，检查点决定从哪里继续。
4. **单实例能否保证只提醒一次？** 同一进程也可能重试。业务幂等指重复输入仍得到同一业务结果，[enqueue](../../src/reminder.ts#L76)按订阅和 Release 复用任务。若外部请求已成功而保存结果前崩溃，重试仍可能重复计费，需要下游幂等键或核对机制。
5. **多个 Worker 怎么扩展？** 可先保留唯一 Durable 写入者，把无状态分析委派给 Worker，结果按业务键核对。多个主机都要写时，需重新设计任务领取、租约、写入端拒绝旧代次和业务幂等，不能给多个可写 Harness 共挂网络目录。

本批未观察到协议内的双持有窗口。假设所有入口共用稳定的本地目录和同一对文件。运行时替换守卫、用不同目录链接同一业务文件、绕过入口或网络文件系统锁失效均可能破坏互斥。未测 Linux、断电、磁盘损坏、外部投递恰好一次或长期无人值守。阶段 2.2 再验证固定输入单任务在业务检查点前后的恢复。
