# F07 如何区分重复读取与必要校验

假设 Release 200 移除了 `example-sdk/legacy` 的 `parse`。项目 B 已查出这个导入，分析刚提交 `find_usage` 就退出。两次跑出相同的报告，仍可能有一次从头重读了整个项目。F07 同时检查重开时的证据、续跑入口和实际工具调用。

## 在哪一行中断

[分析任务](../src/analysis/task.ts)在一次 `runtime.commit` 里写入证据并返回下一阶段。等它成功返回，[子进程](../scripts/reliability/child.ts)在相应的 `committed` 事件上暂停。以下是[计划](../experiments/reliability/plan.json)要求的恢复入口，实际命中见[分批报告](../experiments/reliability/report.md)。

| 路径 | 故障点 | 已提交内容 | 应恢复的阶段 |
|---|---|---|---|
| 规则 | `read_dependency` | 锁定版本 | `load_releases` |
| 规则 | `load_releases` | 再加发布区间 | `extract_changes` |
| 规则 | `extract_changes` | 再加变更条目 | `find_usage` |
| 规则 | `find_usage` | 再加导入查询 | `assess_impact` |
| Faux | `prepared` | 锁定版本和发布区间，刚提交 `load_releases` | `agent_analysis` |
| Faux | `agent_analysis` | 已核验的变更、导入查询和模型账本 | `assess_impact` |

Agent 的候选核验和导入证据一起提交。模型账本中的 `settled` 只能证明一次尝试已结算，不能证明 `agent_analysis` 已提交。中途丢失响应或尚未完成核验的情况由 F08 单独验证。

## 成对实验只改变是否重做已完成的读取

每个故障点强杀一次。[父进程](../scripts/reliability/checkpoint.ts)确认子进程退出后，开库前复制整个实验目录，连同 SQLite 写前日志和冻结快照一起保留。两个分支按 B、A 顺序独立启动并走正式宿主校验。

```mermaid
flowchart TD
  S[项目 B 的同一订阅任务] --> K[证据与下一阶段已提交后强杀]
  K --> C[确认退出，复制未重开的实验目录]
  C --> B[原库 B，核对检查点与证据]
  B --> X[从下一阶段续跑]
  C --> A[副本 A，核对同一检查点与证据]
  A --> R[从头重做已完成的业务读取，核对事实后丢弃重读结果]
  R --> Y[从同一下一阶段续跑]
  X --> V[核对最终报告、证据、提醒和调用数]
  Y --> V
```

- **B 主实验**。在 `beforeResume` 读取原库。此时 [Pi 调度器](../../../packages/durable/src/harness/scheduler.ts)已将中断的任务转为 `pending` 并累计重启次数。任务尚未重新执行，`snapshot` 可读取已有证据而不会创建缺失文档。
- **A 重读对照**。在副本的 `beforeResume` 额外运行真实工具。依据冻结输入从锁文件开始读取，只重做到已提交位置。规则路径重新计算已提交的提取结果。Agent 路径沿用已核验的变更来重查符号，核对查询参数、覆盖和命中位置。实验不重发已经结算的模型请求，不写回重读结果，不变更任务的预算、证据或阶段。
- **共同约束**。两支调度前状态必须一致，包括任务 ID、触发事件、用户规则、模型配置、尝试记录、工具授权和快照引用。两支都用同一脚本提供 Faux 响应。各自的已提交证据直到终态必须原样保留。跨分支比较忽略新读取产生的依赖及符号采集时刻，仍逐项核对业务事实、完整报告和收件箱。

## 如何复核一条记录

在某批 `results.json` 找 `scenario = F07`，再选 `faultPoint = find_usage`。

1. 核对 `attempts[0]` 的最后一次阶段提交和退出信号。用 `attempts[1].sample.before` 核对重开后的检查点、证据与任务 ID。
2. 对照 `details.phases` 和 `details.reused`。核对 `attempts[2].sample.extra.reads`，这里逐项记录了对照组实际重做的业务读取。
3. `details.before` 是共同中断前的成本。`details.pair.A` 与 `details.pair.B` 分别记录重启后依赖读取、发布区间读取、符号查询、模型请求及重复次数。各分支全程成本等于共同成本加该分支成本。模型选用的工具按账本中新增的 `source = executed` 计算，宿主的确定性读取按 `AnalysisTrace.tool` 计算，两者各计一次。摘要校验、调度器重新扫描上游和规则变更提取都不算这三种工具调用。
4. 同一固定任务每种工具只有一种查询。重复读取指重启后再次执行中断前已完成的业务查询。减少比例为 `(A.repeated - B.repeated) / A.repeated`，分母为零时记 `null`。跨样本汇总先加总次数再计算比例。多符号场景需同时区分参数，不能沿用这个按工具名计数的假设。

耗时按各自进程启动到正式查询首次读出结果的单调时钟差 `timing.total` 比较。A 的额外读取发生在调度前，已计入总耗时。B 的退出至启动间隔包含复制目录，A 还多等待了 B 完成。A 的停机时间不代表服务停机时间。固定顺序、文件缓存、进程冷启动和样本量都会影响耗时。此实验衡量确定性读取的重复成本，不能推算整体提速、模型账单节省或策略准确率。
