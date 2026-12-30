# 第八周 · 独立验证预检、私有复算与恢复

**验证与恢复链路已通过合成演练。正式独立验证为 `not_run`。** 保留 M0，真实任务始终使用 P0，正式批准为空，发布关闭。未使用正式留出集。下列结果只涉及[本周新建的四个合成案例](../scripts/rsi/week8/material.ts)，不能据此推断实际项目收益。

## 工程验收

[演练入口](../scripts/rsi/week8/main.ts)在临时会话中复用第七周的候选生成与影子对照。从 M0 试过的动作中预先指定一项，在 P0 上增加 CommonJS 调用补查。预测只做静态分析。每侧运行一次，不重试，两侧合计预算 300 秒。

| 检查 | 实际观察 |
| --- | --- |
| 调用定位 Top-3 | 预登记 2 个正例、2 个反例。只在正例上计命中，P0 为 1/2，候选为 2/2。新增命中来自 `w8-forward` 中的 `unpack(envelope.payload)`，原有 ESM 命中保留 |
| 保护项 | 遮蔽参数和仅传递函数引用的反例均未新增错误调用。新增错误、丢失命中、Top-3 退化、新增误警及丢失告警均为 0。没有格式风险正例，不能评价格式风险召回 |
| 成本 | 归档记录两次本地静态预测，合计 1904.5791 毫秒，签名汇总向上取整为 1905 毫秒。模型、HTTP、令牌、外部客户代码执行和费用均为 0 |
| 中断与恢复 | 两侧封存后强杀预测子进程。重开 Durable 会话，复核原版本和预测根，从原始预测复算，台账只接受一次结算。再次只读复算无需启动预测进程 |
| 影子与回滚 | 旁路报告的静态调用候选从 1 个变为 2 个。演练确认后再次重开会话，修订 4 手动回滚。无有效前版，演练及离线指针均回到 P0。三份历史分析记录一致，订阅与收件箱保持为空 |

[审计记录](../experiments/rsi/week-8/audit.json)包含版本、操作编号、三份封存根、结算回执摘要和四次转移。事件采用夹具时钟，实测耗时来自静态工作进程。演练的两个临时密钥由同一程序生成，仅验证协议，私钥未入包。

## 按计划核对

1. **预检。** 宿主用 `validationAuthority.lookup(scope, holdout)` 提供冻结计划及角色公钥。[preflight](../src/evolution/validation.ts)只读检查双签、有效期、用户、项目、包、动作、固定协议、正反例分母、材料摘要及开发排除集。宿主的 `reopen()` 负责从可信来源重新取得材料摘要。缺项返回 `not_run`，齐备只返回 `ready` 和摘要。工作台没有配置正式保管端。
2. **占用。** 宿主在会话外一次性创建[共享台账](../src/evolution/holdouts.ts)，固定文件位置和身份。先查本地授权与计划，再原子占用批次、案例、仓库、发布对、源码和模板血缘。两个会话申请重叠材料时仅一个成功。外部提交后、本地提交前强杀，原目录重提同一操作可恢复原时间与版本。换目录、已确认的旧备份或冲突状态无法重新占用。台账不可用时不自动释放或重建，详见 [D-068](../../../docs/DECISION_LOG.md#d-068-在会话外登记-rsi-留出集占用并按原操作恢复)。
3. **复算。** `public/plan.json` 固定公开输入、实现、环境、预算及标签封存根。`predictions/` 分别保存两侧预留、预测和成本。[保管端](../scripts/rsi/week8/custodian.ts)先核验两侧再读 `private/labels.json`，复用[逐题评分器](../scripts/rsi/judge.ts)，核对 `score.json`、双签 `receipt.json`、行序与归档根。`verifiedArchive(version)` 仅返回版本、计划及核验汇总。演练签名有独立用途标识，正式门槛拒绝 `synthetic-drill`。
4. **拒绝路径。** [治理测试](../test/rsi-governance.test.ts)覆盖旧修订、跨范围签名、撤销、过期、同源冲突、恢复旧备份及回滚。[恢复测试](../test/rsi-recovery.test.ts)覆盖强杀、缺格、重复 ID、成本未知、签名重放、预测与标签篡改。主指标持平或任一保护项退化均阻断通过。
5. **只读查看。** [改进记录](../web/src/improvements.ts)分别显示最近一次独立验证和演练。未运行、拒绝、通过、隔离、回滚分开呈现，确认演练不改变独立验证状态。浏览器没有审批或发布入口。

## 从干净目录只读复算

在 `apps/personal-agent` 下使用 Node 24.23.0 和已安装的工作区依赖。使用[合成归档](../experiments/rsi/week-8/synthetic-08.zip)和下列固定的封存根，无需私钥。已在禁用 Node 文件写入和子进程的条件下复算，决议及分母一致，解压后的审计文件与仓库副本摘要相同。

```powershell
$dir = Join-Path $env:TEMP ("rsi-replay-" + [guid]::NewGuid())
Expand-Archive -LiteralPath experiments/rsi/week-8/synthetic-08.zip -DestinationPath $dir
$pin = "c20b3930b7cbe63bc82c979fbba38daca2c25db68e7a8257be2ede3d5d517eca"
node --conditions=source --permission "--allow-fs-read=*" scripts/rsi/week8/main.ts replay "$dir/synthetic-08" $pin
```

压缩包 SHA-256 为 `36fdb845dea8294ad91dbfce1a36faf3ae3e88166580f6ed4fde1b052ff55f73`。复算核对的是解压后封存根、嵌套清单与实现摘要。若需重新演练，使用新目录。每次会生成不同的版本、密钥、耗时与封存根。

```powershell
node --conditions=source scripts/rsi/week8/main.ts run (Join-Path $env:TEMP ("rsi-new-" + [guid]::NewGuid()))
node --conditions=source --test --test-concurrency=1 test/rsi-governance.test.ts test/rsi-personal.test.ts test/rsi-recovery.test.ts test/rsi-task.test.ts test/rsi.test.ts
npm run build:web
node --conditions=source --test test/rsi-workbench.test.ts
```

以上定向回归包含 20 项本地测试和 1 项浏览器测试，全部通过。浏览器覆盖桌面与窄屏、项目切换、只读展示及撤销。

## 正式材料缺项

| 必需材料 | 本次状态 |
| --- | --- |
| 可核验的独立所有者与复核人、双方签认的预登记计划 | 缺失。临时签名不具备人员身份效力 |
| 新留出清单、开发排除集、仓库与血缘证明、冻结的正反例分母及私有标签 | 缺失。包内公开的是合成夹具标签 |
| 正式隔离证明、实现和环境摘要、协议签认 | 缺失。Node 文件权限限制不能证明完整网络隔离 |
| 真实保管方与受控共享台账 | 缺失。本地演练使用一次性临时库 |

本周只验证同一可信台账下的本机会话。台账自身被回退、多机分叉、保管端整体丢失、真实发布切换均未验证。保管端不可用时仍允许本地撤销，外部状态需另行对账。即使将来预检齐备，也需另行决定是否开展正式验证。
