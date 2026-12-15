# Personal Agent 架构简版

**Pi 负责执行和恢复任务，应用负责理解委托、核验证据和判断是否提醒。** 当前交付单机版 [npm 依赖升级助手](../apps/personal-agent/README.md)。工作台用固定开发项目与本地发布样例，可以不接真实模型或 GitHub API 复现。

[运行演示](../apps/personal-agent/docs/demo-guide.md) · [四张架构图及逐模块分工](../apps/personal-agent/docs/architecture.md) · [交付证据](../apps/personal-agent/experiments/delivery/report.md)

## 谁决定要不要提醒

用户在项目 B 确认「以后只提醒移除我使用的 API」。服务在浏览器关闭后发现新版本。若上游只写了“移除 parse”，即使项目中存在这个名字，也无法确认删的是哪个入口。

1. [本地宿主](../apps/personal-agent/src/web/offline.ts)指定用户和授权项目。页面可以选项目，不能指定任意文件、模型或身份。[订阅服务](../apps/personal-agent/src/subscriptions/subscription.ts)保存拟议变更，用户确认时核对修订号。
2. [应用调度器](../apps/personal-agent/src/scheduler/scheduler.ts)检查到期订阅。以订阅和发布 ID 查重，将任务、事件映射与进度一起写入。排队任务沿用当时的规则、项目快照与工具上限，执行和查询仍受当前授权限制。
3. [业务任务](../apps/personal-agent/src/analysis/task.ts)读取锁定版本、获取发布区间、查找静态命名导入。即时分析阶段启动 Pi Agent Core，Faux 提供脚本化响应，模型候选经宿主核验。工作台订阅走确定性规则。只有已核实的完整入口与导出名都匹配，才能确认该用法受影响。
4. [提醒判定](../apps/personal-agent/src/inbox/decision.ts)单独检查触发本次任务的发布。证据不全进入待核实，确认影响但未命中规则只留报告。[反馈](../apps/personal-agent/src/feedback/feedback.ts)与原报告关联，修改订阅仍需另行确认。

## 哪些数据能一起恢复

| 窗口 | 失败风险 | 实现与核验 |
| --- | --- | --- |
| 先检查，再入队 | 游标已前进却没有任务 | 一次 `root.commit` 提交整批任务、索引与检查进度。[F01、F02、F12](../apps/personal-agent/experiments/reliability/regression/cases.md) |
| 模型请求在途 | 上游已处理，但服务来不及记账 | 发送前持久预留，每个 Agent 任务最多 4 次尝试。预留后即占额，未知结果不退款。[D-017](DECISION_LOG.md#d-017-预留即占用尝试按任务保存绝对截止时间) |
| 报告结算 | 草稿已写，收件箱和终态不同步 | 一次 `runtime.commit` 提交报告、站内决策和终态。重开后先查原库，再恢复调度。[F03、F04、F05](../apps/personal-agent/docs/fault-injection.md) |

[启动入口](../apps/personal-agent/src/runtime/startup.ts)先取得独立 `owner.sqlite` 的写事务，再打开 `session.sqlite`。Pi Durable 1.8.0 与源码树一同冻结。外部请求、遥测和快照文件不参与业务事务。恢复依赖原库和快照，无法保证外部只计费一次。[D-006 与 D-008](DECISION_LOG.md)说明取舍。

## 验证到了哪里

第 7 周最终回归中，45 个可恢复案例均在新进程中达到预期。另有 11 例安全停止或拒绝、4 个对照和 1 个正常基线。[指标复核](../apps/personal-agent/experiments/delivery/metrics.md)给出原始记录和复算方法。真实文本的[五条发布复核](../apps/personal-agent/experiments/quality/report.md)没有提供完整路径正例，因此保留真实来源无人值守确认提醒的限制。

[最初方案第 6 节](../personal-dependency-agent-mvp.md#6-810-周开发顺序)把正式路径策略对照排在第 9–10 周。现有 A/B 是开发演示，仍需独立复核、冻结评测输入并实施成对对照。没有据此估算误报率。
