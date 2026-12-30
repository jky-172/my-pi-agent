# 第七周 · 验证、影子对照和回滚

**保留 M0，真实任务继续使用内置 P0。** 个人纠正可提出候选，不能给候选签发独立验证结果。第四周预审材料、第五周合成配对和第六周个人反馈都不满足新留出要求。本次没有新的独立双签材料，没有运行正式留出评测，没有正式批准或发布策略。

## 本次实际演练

在仓库根目录运行以下命令，无需密钥。

```powershell
node --conditions=source apps/personal-agent/scripts/rsi/drill.ts
```

[演练入口](../scripts/rsi/drill.ts)在临时 SQLite 会话中构造三个不同发布的[合成报告](../scripts/rsi/rehearsal.ts)。前两份触发第六周的 M0 静态回放。第三份来自另一个发布，与前两份共享项目快照，仅供旁路观察。代码中有一个真实的 `require` 别名调用和一个被同名参数遮蔽的调用。

[原始输出](../experiments/rsi/week-7/drill.json)记录了本地演练。P0 静态调用候选 1 个，补查后 2 个，前三位置发生变化。演练确认后关闭会话，重开同一目录，按版本摘要和修订号回滚。演练指针回到 P0，影子为空，正式批准为空。HTTP 和模型调用均为 0。这里的数字衡量候选数量，无法说明准确率或个人化收益。演练沿用夹具的固定时钟，事件时间不代表实测耗时。每次运行的信号和版本标识会变化。

## 在只读工作台核对

沿用[个人化演示](rsi-personal.md)启动本机服务。在项目 B 启用后，分别给 `2.0.0`、`1.1.0`、`1.1.1` 的报告提交证据反馈。等第一批结算，在服务终端输入命令。用实际值替换尖括号，每步都用最新策略修订号。学习设置和版本审批分别计修订号。

```text
learn status project-b
policy status project-b
policy rehearse project-b <修订号> <批次号> releaseOrder
policy shadow project-b <修订号> <版本摘要> <批次外的信号编号>
policy confirmDrill project-b <修订号> <版本摘要>
policy rollback project-b <修订号> <版本摘要>
```

确认前可用 `policy reject project-b <修订号> <版本摘要>` 拒绝。刷新「改进记录」查看各指针、审计事件、静态差异和成本。浏览器只有 GET 读取能力。终端演练不配置独立验证信任源，也没有签名或发布命令。

## 正式门槛的接入边界

以下为第七周接口。第八周起，宿主需提供共享台账和签认预检，私有复算返回逐题摘要与汇总。当前约定见[第八周记录](rsi-week-8.md)。

宿主通过 [Runtime](../src/runtime/startup.ts) 的 `validationAuthority` 提供离线保管端，调用 [agent.evolution.govern](../src/evolution/governance.ts)。宿主传入用户、项目和包的注册范围，命令不能指定身份、路径、评分器或公钥。所有写入都带 `revision`。工作台演示不提供该信任源。

1. `lock` 指定 `taskId`、`action` 和 `holdout`。只接受本范围已结算批次实际尝试的单字段动作。版本摘要绑定授权来源、冻结快照、版本、父修订号、P0、M0、动作、模式、计划与随机编号。宿主登记双方独立公钥、协议摘要、到期时间、案例和血缘摘要以及开发排除集。锁定时在会话内原子占用留出集、案例和血缘。拒绝或放弃也不能换版重试。这会消耗未出分的批次，但能防止先看结果再挑版本。
2. `validate` 提交版本和[回执](../src/evolution/validation.ts)原文 `body`、所有者及复核人的独立 Ed25519 签名 `owner`、`reviewer`。保管端须先核对新材料的独立性、权限与隔离，冻结双方，封存预测，再私下评分和复算。仅对已核验的版本通过 `verifiedArchive(version)` 提供归档根。宿主不能从提交体回填信任源。跨会话防复用、真实人员身份和标注独立性由外部保管端负责。当前仓库未配备本轮真实保管端或私有材料。
3. 运行时核对签名、归档根、顺序、完整配对、正反例、费用结清、零调用预算及 300 秒上限。仅接受调用定位 Top-3 严格提高，无新增绑定错误或错误提示、无正例丢失、无错误确认或越权。缺少数据、持平、退化与伪造回执均不能通过。只在受控版本账本中保留通过的双签回执，不回写优化器。校验器只消费签认结果，私有标签和预测复算留在评分端。
4. `shadow` 对指定版本和不同的有效 `signalId` 复查证据，使用同一份冻结输入静态计算基线与候选。不上网、不执行客户代码、不改原报告、订阅、提醒或模型预算。演练版本和通过独立门槛的版本分开，前者只能 `confirmDrill`。正式路径下所有者核对影子结果后，对返回的 `approvalRequest` 原始 UTF-8 字节单独签名，`approve` 携带版本摘要、修订号和 Base64 签名。先前的验证签名不能代替本次审批。
5. `rollback` 绑定具体版本和原因，接受 `manual`、`permission_denied`、`wrong_confirmation` 或 `seal_drift`。每次转移与审计事件同事务提交。读取和修改时复查授权、有效期、摘要和验证材料，失效版本不参与选择。关闭学习或撤销信号在同一提交中隔离依赖版本。外部证据失效时只读视图立即排除，下一次治理操作时持久化隔离。取最近仍有效的已批准版本，没有时无批准记录并保留 P0。真实策略固定为 P0，分析任务不读取这些演练指针。

## 回归测试

在 `apps/personal-agent` 下运行。浏览器用例需要本机 Chromium。

```powershell
node --conditions=source --test --test-concurrency=1 test/rsi-governance.test.ts test/rsi-personal.test.ts test/rsi-recovery.test.ts test/rsi-task.test.ts
npm run build:web
node --conditions=source --test test/rsi-workbench.test.ts
```

[治理测试](../test/rsi-governance.test.ts)使用临时密钥和测试协议输入验证接受、拒绝、重放、并发、漂移、失效和回退分支。测试签名和边界值没有独立评测资格。真实审批和真实发布均未执行。
