# 可靠性实验档案

[完整报告](report.md) · [复现步骤](../../docs/fault-injection.md) · [最终逐例结果](regression/cases.md) · [命令检查记录](checks.md) · [复盘](../../docs/week-6-7-retrospective.md)

## 如何读数据

本轮在 Windows 10.0.26300 x64、Node v24.23.0、Pi Durable 1.8.0 下执行。操作系统字段为 Node 返回的内核版本。Git 基线为 `a998ecc60454d0a2c4ae496ab422e1e2d7c9b315`，Durable 源码树为 `b20f3f2b9571f2aeadb931a5757940ab31f26b45`。D-008 的[启动检查](../../scripts/check-durable-baseline.ts)同时要求工作区内核无未提交变更。

代码未经 Git 提交。每批 manifest.json 的 environment 保存工作区状态、源码摘要和各固定输入的 SHA-256。sourceHash 由排序后的相对路径、空字符和文件字节摘要依次计算，覆盖应用 src、scripts、test、web/src、package.json、计划以及离线宿主实际使用的开发夹具。根目录文档和归档不参与计算。摘要标识当批工作区，不等价于独立的源码备份。初测分模块实现，各批摘要可不同。以最终统一回归为量化依据。

| 目录 | 计划 | 用途 |
|---|---:|---|
| [baseline](baseline/results.json) | 1 | 正常订阅分析 |
| [initial](initial/results.json) | 15 | 第 6 周核心检查 |
| [initial-settlement](initial-settlement/results.json) | 9 | 补充结算输入 |
| [initial-subscriptions](initial-subscriptions/results.json) | 9 | 重投、换规则、批处理和快照 |
| [initial-checkpoint](initial-checkpoint/results.json) | 6 | 原库续跑与副本重读 |
| [initial-governance](initial-governance/results.json) | 13 | 模型和权限 |
| [initial-web](initial-web/results.json) | 8 | 工作台断连、隔离和接管 |
| [fixed](fixed/results.json) | 0 | 未发现需修复的业务缺陷，记录空批次原因 |
| [regression](regression/results.json) | 61 | 同一源码下完整重复基线和上述 60 项 |
| [walkthrough](walkthrough/results.json) | 1 | 单独演示，不加入分母 |

基线和初测的普通服务批次在受限环境中运行。需要启动浏览器的初测和整批最终回归在本机授权环境运行。禁止把两批冷启动耗时的差解释为代码提速。守卫前置测试的首次环境失败及原命令复跑见 [ENV-01](failures/guard.md)。所有业务数据库、守卫和浏览器配置都只存在于运行时临时目录。

## 复算

```powershell
npm run report:reliability --workspace apps/personal-agent
npm run report:reliability --workspace apps/personal-agent -- --dir experiments/reliability/initial
npm run report:reliability --workspace apps/personal-agent -- --dir experiments/reliability/initial-web
```

[计划](plan.json)记录退出点、固定输入、业务时钟和预期。每个实际批次的 manifest.json 先于运行写入，results.json 在该批结束后写入。报告核对两个文件中的实验 ID、计划、运行 ID 列表及分母。初测以运行 ID 关联明细，最终清单还包含每行的场景、位置和类别。文件独占创建，不能复用已写入的批次。fixed 仅为无业务修复的说明，不能拿来计算通过率。

- 每行 `attempts` 保存进程角色、PID、信号、超时、时钟和采样。旧进程只留下退出点之前的信息。重开进程的 `sample.before` 先于恢复调度。若要追查失败，应先看 `difference`、`stderr` 和 `boundary`。
- `details.timing` 的五个差值见[时间定义](../../docs/fault-injection.md)。F09 连续四次强杀但只算一个停止案例。通过率按计划案例，强杀按命中进程。F10 仅重启前撤权需要强杀。隔离对照也有一次实际强杀。
- [汇总](regression/measurements.md)由 report:reliability 生成。[逐例表](regression/cases.md)用同批原始状态逐行检查预期条数。业务工具只统计分析任务内的三类读取，宿主按阶段事件，模型按最终日志中实际执行的工具计数。扫描取页、入队前的依赖检查和文件摘要校验分开解释。
- [F07](../../docs/reliability-checkpoint.md) 的 replay 只作配对对照。[F14](../../docs/reliability-web.md) 另一个数据库产生的任务、报告与两次模型请求不属于原任务，不混入主线。会话只记录摘要，不归档会话凭据。

## 从一条报告回到原任务

[收件箱截图](walkthrough/inbox.png) · [受影响位置](walkthrough/report.png) · [预算与轨迹](walkthrough/trace.png)

演示的原库中，重开时任务 12 正等待 finalize。截图摄于恢复后，因此运行详情显示终态与一次恢复。反馈在截图后由浏览器提交，在同一条记录的 details 中核对反馈编号。
