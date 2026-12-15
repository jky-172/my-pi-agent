# 第 8 周复核 · 哪些数字能写入简历

**结论**　在第 7 周同一批 61 个单机案例中，45 个可恢复案例均在重启后自动达到预期。另有 11 个安全停止或拒绝、4 个对照和 1 个正常基线。第 8 周按原始记录复算，未将任何新运行加入该批。

## 从原始记录复算

在仓库根目录运行。命令读取[预先写入的清单](../reliability/regression/manifest.json)与[实验原始记录](../reliability/regression/results.json)，默认只打印结果。

```powershell
npm run report:reliability --workspace apps/personal-agent
```

[复算程序](../../scripts/reliability/report.ts)核对批次、计划、运行 ID 顺序和分母，从进程记录与主线数据库观测汇总结果。本次将 107 行输出与[封存汇总](../reliability/regression/measurements.md)按行比较，无差异。另将 61 个案例的场景、输入、断点、分类、预期与清单逐项比较，核对[逐例表](../reliability/regression/cases.md)的运行 ID 前缀、预期与实得条数、强杀、工具、请求、取页及可用的恢复时间，均一致。

| 指标 | 核对结果 | 如何复核 |
|---|---|---|
| 故障场景与计划分母 | F01–F15 共 15 类，61/61 通过 | [计划](../reliability/plan.json)中 1 例基线、15 例核心 B、9 例补充结算、36 例 F06–F15。`failed`、`not_triggered`、`timeout`、`blocked`、`not_run` 和人工补偿均为 0 |
| 核心注入 | 5 个位置，15/15 | [第 2–16 例](../reliability/regression/cases.md)只算输入 B。每处连续命中并通过 3 次。另 9 个结算输入不进这个分母 |
| 精确强杀 | 53 次 | 132 条 `attempts` 中，53 条同时满足命中、退出信号 `SIGKILL`、退出码为空、无超时。分布为恢复组 45、安全组 7、对照 1。F09 同个任务强杀 4 次 |
| 自动恢复 | 45/45 | `category = recovery`，包含未提交任务的补查、检查点续跑及 F05 等已提交结果的重查。实验父进程拉起替代服务，无人工修库 |
| 安全、对照和基线 | 11/11、4/4、1/1 | 停止组含 F09 预算耗尽、F10 八处撤权、F13 两处快照无效。对照含 F12 三次扫描失败和 F14 会话隔离。基线无故障 |
| 原库业务结果 | 71 个任务，63 份报告，46 条确认提醒，3 条待核实，10 次跳过 | 59 份订阅报告、4 份即时报告。按[业务断言](../../scripts/reliability/assertions.ts)与主线快照核对，未观察到部分提交、重复报告、重复确认提醒、漏发或误发。副本与隔离新库不累计 |
| 检查点收益 | F07 六组成对对照，已提交步骤的重复读取 13 → 0 | [第 27–32 例](../reliability/regression/cases.md)，[检查点计数方法](../../docs/reliability-checkpoint.md)。见下文 |
| 重启至可查 | 45 个值的中位数为 2404.91 ms，约 2.405 秒 | 仅取通过的恢复组 `details.timing.total`，即 [T5−T1](../../docs/fault-injection.md)，升序第 23 个值。含子进程冷启动和正式查询，不含后续页面绘制 |
| 自动化测试 | 历史 14 组，417/417 | [第 7 周命令记录](../reliability/checks.md)逐行求和，失败、跳过、取消均为 0。历史批仅保留命令汇总和部分日志，无法独立复算全部单项断言。这些测试不属于 61 例。[本周另行重跑的日志](commands.txt)包含原 14 组及新增交付测试 |

**如何解释 13 → 0。** [F07](../../scripts/reliability/checkpoint.ts)在强杀后、开库前复制原目录。先在原库 B 从下一步继续，再在副本 A 额外重做已提交的业务读取并核对事实。六对报告、收件箱与中断状态分别相同。按每个样例已完成的工具查询重计，A 重复了 1、2、2、3、2、3 次，B 均为 0。重启后业务工具总数 A 为 18、B 为 5，双方各有 2 次必要的 Faux 收件。三组 B 总耗时更长，无法据此声称端到端提速或模型费用下降。

**如何解释请求次数。** 自动恢复组共 48 个分析任务，含 35 个 Faux 任务。任务内三项业务工具共调用 144 次。Faux 收件 73 次，比基线 70 多 3 次，见[第 34、35、57 例](../reliability/regression/cases.md)。本地提醒去重不涵盖外部模型计费。所有案例都使用固定证据和分析输入，未测语义准确率、可用性、断电或跨主机恢复。

## 独立核对命令

下列 PowerShell 读取同一份 JSON 和历史测试表，另用 [Node 入口](../../scripts/reliability/report.ts)消除 npm 脚本标题对逐行比较的影响。最后的 `Compare-Object` 没有输出表示两份报告逐行一致。

```powershell
$base = 'apps/personal-agent/experiments/reliability'
$runs = (Get-Content -Raw -Encoding UTF8 "$base/regression/results.json" | ConvertFrom-Json).runs
($runs | Where-Object scenario -ne normal | Group-Object scenario).Count
$runs | Group-Object category,status | Format-Table Name,Count
$runs.attempts | Group-Object hit,signal,timeout | Format-Table Name,Count
$rows = Get-Content "$base/checks.md" -Encoding UTF8 |
    Where-Object { $_ -match '^\| .npm run test:' } |
    ConvertFrom-Csv -Delimiter '|' -Header 'left','cmd','exit','tests','passed','failed','skipped','cancelled','ms','right'
$rows | Measure-Object -Sum -Property tests,passed,failed,skipped,cancelled | Format-Table Property,Count,Sum
(Get-FileHash -Algorithm SHA256 "$base/regression/results.json").Hash
$measured = node --conditions=source apps/personal-agent/scripts/reliability/report.ts --dir "$base/regression"
if ($LASTEXITCODE -ne 0) { throw '复算失败' }
Compare-Object (Get-Content "$base/regression/measurements.md" -Encoding UTF8) $measured -SyncWindow 0 -CaseSensitive
```

## 批次与源码

- **初测**　[正常基线及六个分批](../reliability/README.md)的计划数依次为 1、15、9、9、6、13、8，均按各自计划执行。期间脚本和环境有变化。[守卫前置检查](../reliability/failures/guard.md)首次因目录链接权限报错，13/14，调整运行环境后原命令通过。[修复批](../reliability/fixed/results.json)为空。初测、独立 [walkthrough](../reliability/walkthrough/results.json) 和第 8 周新实验均不计入最终回归分母。
- **最终回归**　`3edef9f7-de8a-48cf-81fb-e2b01d7f2d6c`，2026-12-15，Windows 内核 10.0.26300 x64，Node v24.23.0，Pi Durable 1.8.0，源码树 `b20f3f2b9571f2aeadb931a5757940ab31f26b45`。`regression/results.json` 的 SHA-256 为 `3a8f86e89cc95af743ff9183a0f3b5e700b5d96442a162e7c74f2cf66cea48a1`。
- **源码定位**　运行时 HEAD 是 `a998ecc60454d0a2c4ae496ab422e1e2d7c9b315`，还有未提交改动。本周按 [runner.environment](../../scripts/reliability/runner.ts) 的路径范围、排序和摘要算法，从随后提交 `c3ea9aba53823939cc6a2b389b1694b992969cd2` 读取 172 个 Git 文件对象，得到 `b354fef8b7eb9efad94f16765109a7456b03bf37c0e7861d86590715be7f8fff`，与归档 `sourceHash` 相同。这只标识摘要覆盖的文件，环境和整仓其他内容仍需分别记录。

若要在本机重新执行故障矩阵，按[实验手册](../../docs/fault-injection.md)运行 `npm run demo:reliability --workspace apps/personal-agent`。它将新建独立批次，另用 `report:reliability` 的 `--dir` 指向打印的目录。请按新批次记录耗时，不与上述结果相加。
