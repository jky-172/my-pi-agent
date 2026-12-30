# 恢复实验与复算

## 范围

使用项目 B 和离线发布样例，单机启动真实 Node 子进程。旧进程在指定事件暂停，父进程核对 PID、命中消息、退出信号、退出码和超时，再拉起新进程。重开可写库后，先在调度暂停时读取业务状态。Pi Durable 负责遗留任务恢复、阶段调度和文档与任务状态的原子提交。应用负责单写者守卫、业务键、证据与阶段的对应、报告与站内提醒的提交边界、模型预留及撤权。

本批实测环境为 Windows x64 10.0.26300，Node v24.23.0，SQLite 3.54.1，Pi Durable 1.8.0，源码树 `b20f3f2b9571f2aeadb931a5757940ab31f26b45`。模型路径使用脚本化 Faux，启动方式为 prepared，提示版本为 upgrade-4。每任务上限 4 次模型尝试、8 次工具和 300 秒。每个实验子进程有独立的 30 秒看门狗。付费请求为 0，实际 Token 用量不可测。规则路径不调用模型。

## R0　原矩阵

| 最终批次 | 计划通过 | 命中强杀 | 可恢复组 | 重启至可查 P50 / P95，ms | F07 六对重复读取 |
|---|---:|---:|---:|---:|---:|
| [第七周历史](../../reliability/regression/results.json) | 61/61 | 53 | 45/45 | 2404.910 / 3094.197 | 13 → 0 |
| [第八周历史](../../delivery/regression/results.json) | 61/61 | 53 | 45/45 | 2046.360 / 2791.908 | 13 → 0 |
| [本次 R0](r0/results.json) | 61/61 | 53 | 45/45 | 1613.646 / 2108.092 | 13 → 0 |

[本次清单](r0/manifest.json)与[复算表](r0/measurements.md)对应 7122cbbd。各批次单独计算，不合并。45 个恢复例包含重新扫描、从检查点继续与重查终态，另有 11 个安全停止或拒绝、4 个对照和 1 个正常基线。F09 的一个任务经历 4 次强杀。无人工修库、超时或未命中。未观察到重复任务、重复或遗漏报告、重复或遗漏确认提醒、误发、部分提交和预算超限。主线恢复组 Faux 实收 73 次，超过 35 个模型任务的无故障基线 70 次，额外请求来自 F08 两个窗口和 F14 轮询中断。

计时使用同机单调时钟。T1 为父进程启动替代进程之前，T5 为首次从正式接口取得期望结果，包含冷启动和轮询，不包含页面绘制。按成功恢复组 T5−T1 升序取第 23 和 43 项。R0 使用本机授权环境，运行期间有其他测试。旧版矩阵中 F07 固定先续跑后重读，本次 2/6 对续跑更慢。各批机器负载、工作区摘要和启动成本有差异，不能用跨批耗时证明提速。

**单独 F03 演示。** [运行记录](f03/results.json)中任务 12 已有五项证据，`report_drafted` 时被强杀。新进程恢复调度前看到 `pending / finalize`，正式报告和提醒均为 0。仅补做 finalize，首次可查 1273.0 ms。补查 1 页命中原事件，没有新任务、业务读取或模型收件。最终有 1 份[报告](f03/report.png)和 1 条[提醒](f03/inbox.png)，[轨迹](f03/trace.png)可查。该演示与守卫测试均不计入 61 例。

## R1　交换顺序的检查点对照

[执行计划](supplement/manifest.json)中每个断点按 AB、BA、BA、AB 跑四轮，六个断点共 24 对。每对先强杀一次，关闭后将原目录连同写前日志和快照复制为两个独立副本。复制不计入各臂重启时间。A 调用[原重读对照](../../../scripts/reliability/checkpoint.ts)重做已提交读取，校验后丢弃重读结果。B 从原检查点继续。两臂均保留 Pi Durable、已核验模型提案、原预算和期限。

[原始记录](supplement/observations.jsonl)每行一个计划 ID，包含每个进程的 PID 和退出信息、命中事件、调度前后快照、Faux 收件、查询和资源采样。[评分器](../../../scripts/reliability/metrics.ts)按角色关联，核对任务、事件、触发规则、权限、证据、报告、提醒、预算和终态。对比事实只忽略新读取导致的依赖及符号查询采集时刻。重复查询按同一任务、项目与发布快照、工具和完整参数匹配。原始工具轨迹不携带明文参数，本样例各工具只有一个查询，重读时校验事实，离线用持久化证据恢复查询参数。多符号和多查询工作负载不在本批范围。

**本次实测 24/24 对一致。** 每臂都恢复了 24 个任务，逐例核对后未出现重复报告、重复提醒、漏发、部分提交或超限。A 的三类业务读取共 72 次，B 共 20 次。两边各有 20 次必要读取、8 次重启后 Faux 收件、24 页调度补查。按计划顺序，六个断点每轮分别有 1、2、2、3、2、3 个已提交读取，四轮合计重复读取从 52 次降至 0 次。重读对照只衡量复用这些查询的收益，未比较完全关闭持久化或重新推理的成本。

| 实测指标 | A 中位数 / P95 | B 中位数 / P95 | 逐对 B−A 中位数 | 差值负 / 零 / 正 |
|---|---:|---:|---:|---:|
| 重启至可查 T5−T1，ms | 2299.83 / 2775.05 | 2292.13 / 2965.72 | −72.39 | 15 / 0 / 9 |
| 启动至取得守卫 T2−T1，ms | 2168.04 / 2624.55 | 2163.34 / 2784.61 | −50.40 | 14 / 0 / 10 |
| 启用调度至可查 T5−T4，ms | 54.16 / 104.14 | 64.77 / 108.20 | +7.77 | 5 / 0 / 19 |
| 额外重读及核对区间，ms | 13.46 / 32.20 | 0 / 0 | −13.46 | 24 / 0 / 0 |
| 进程 CPU，ms | 2538.5 / 2983 | 2452.5 / 3187 | −70.5 | 13 / 1 / 10 |
| 峰值常驻内存，KiB | 140762 / 147016 | 144852 / 147468 | +272 | 10 / 0 / 14 |
| 业务库写前日志增量，字节 | 263680 / 453200 | 263680 / 453200 | 0 | 0 / 24 / 0 |
| 业务库主文件、快照、遥测，各自增量，字节 | 0 / 0 | 0 / 0 | 0 | 各 0 / 24 / 0 |

各臂 n=24，P95 取升序第 23 项。逐对差值取中位与两臂中位数相减是两种统计量。B 有 9 对更慢且 P95 更长。分执行顺序看，AB 的 12 对里 B 快 6 对，BA 里快 9 对。启动和加载成本远大于重读区间。此处只能确认减少了特定查询的重复执行，无法确认端到端提速、内存节省或模型账单下降。

[采样程序](../../../scripts/reliability/metrics-child.ts)在 T5 读进程自启动以来的 `process.resourceUsage()`，用户及内核 CPU 微秒数加总换算为毫秒，内存取 `maxRSS`。CPU 包含各线程，可超过墙钟时间。磁盘按首次可查减去重开前的文件尺寸，遥测为 trace.sqlite 与其写前日志之和。只观察该时点的字节变化，不测累计写入量，遥测也可能尚未刷盘。A 的区间包围整个重读函数，包含加载前缀、取证及校验，B 无额外重读。实验串行执行，系统后台负载和文件缓存无法完全控制。

## R2　结算与核验证据间的中断

**本次实测 9/9。** 每个窗口独立运行三次，表中收件数按旧进程、新进程排列，三轮结果相同。每次重开沿用同一分析 ID、预留历史和绝对期限，均只产生一份报告和一条提醒，重启后没有重新执行三类业务读取。

| 窗口 | 每次 Faux 实收 | 终态未知预留数 | 重试原因 |
|---|---|---:|---|
| 第二次响应收到，尚未结算 | 2、1 | 1 | interrupted_request |
| 第二次 settled 已提交，尚未提交核验证据 | 2、1 | 0 | interrupted_phase |
| agent_analysis 证据与下一阶段已提交 | 2、0 | 0 | 无需再请求 |

第二行展示了额外请求的另一种来源。模型账本能证明第二轮已结算，但未保存可继续核验的候选正文。重开后有已完成的符号查询，可以复用查询并重新请求候选。第三行已原子提交核验证据，直接进入影响判定。站内写入唯一不能保证外部恰好收件一次。无生产进程拉起、掉电、磁盘损坏、多机接管或真实供应商计费结论。

## 复现

从完整 Git 克隆按[运行手册](../../../README.md)构建，在 `apps/personal-agent` 中运行。只读复算无需浏览器、密钥或新的模型请求。[历史复算脚本](../../../scripts/reliability/history.ts)校验第七周、第八周、R0 和单独的 F03 四批原始结果 SHA-256，逐一核对清单与进程记录，重算恢复时间、重复读取和模型收件。

```powershell
node --conditions=source scripts/reliability/history.ts
node --conditions=source scripts/reliability/report.ts --dir experiments/reliability/regression
node --conditions=source scripts/reliability/report.ts --dir experiments/delivery/regression
node --conditions=source scripts/reliability/report.ts --dir experiments/week-9-10/recovery/r0
node --conditions=source scripts/reliability/metrics.ts --dir experiments/week-9-10/recovery/supplement
```

重新注入故障时使用新目录。守卫首次在受限环境中因创建目录链接被拒而通过 13/14，退出码 1。本机原命令复跑通过 14/14，退出码 0。F03 和原矩阵需要本地 Chromium，补充批次不需要浏览器。子进程只操作本批独立临时目录，结束后清理数据库，保留观测档案。建议单独串行运行，不同时构建或跑长测试。

```powershell
$base = ".artifacts/reliability/$([guid]::NewGuid())"
npm run test:guard
node --conditions=source --test test/reliability-metrics.test.ts
npm run demo:reliability -- --group walkthrough --batch w9-f03 --out "$base/f03"
npm run demo:reliability -- --batch w10-regression --out "$base/r0"
node --conditions=source scripts/reliability/report.ts --dir "$base/r0"
node --conditions=source scripts/reliability/supplement.ts --out "$base/supplement"
node --conditions=source scripts/reliability/metrics.ts --dir "$base/supplement"
```

[原矩阵](r0/manifest.json)保存运行时工作区摘要，包含当时未提交且无关的评测脚本。原始结果 SHA-256 为 `4118132c15f27dd493e95b6fd2a0b3b21f09c1ed523ec758b76d7a86ab093f7f`。补充清单单列相关源文件、固定夹具和锁文件的 SHA-256，原始观测摘要为 `fd0dbe8ecfe9c02a447472d433c3cdf6299e489fe6ab4c50583f1a1d8c562f5d`。复算检查固定计划、原始观测与[逐对汇总](supplement/pairs.json)的一致性，保留未执行、缺失和失败行的原计划分母。退出非零时先定位对应 ID，禁止替换个别样本或合并不同批次。文件摘要用于发现内容变化，不能证明归档来源。
