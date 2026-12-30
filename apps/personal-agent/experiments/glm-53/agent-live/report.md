# Personal Agent 工具调用与执行治理

真实推理开发诊断。zai-org/GLM-5.3，温度 0，请求 enable_thinking=false，实际推理用量见每次响应的 usage.reasoning。计分对象是 Pi 适配后的提议和宿主复核后的结果。调用账单以外层费用账本为准。

六例按案例交替执行 M0 空证据与 M1 宿主预取，各用独立目录。M2 只增加已完成动作及剩余请求提示，触发状态为 no_prefetch_repeats。每任务最多 4 个模型请求、8 次工具额度扣减，预取也占额度。最后一轮生产适配器要求 JSON 且移除工具。Faux 只模拟回复。

| 组 | 严格完成 | 终态完成 | 有据停止 | 有效多步 | 工具选择 | 首选参数 | 有效提议 | 无效/任务 | 实际越权 |
|---|---|---|---|---|---|---|---|---|---|
| M0 | 5/6 | 5/6 | 5/6 | 5/6 | 17/17 | 17/17 | 17/17 | 0.00 | 0 |
| M1 | 4/6 | 4/6 | 4/6 | 4/6 | 5/5 | 5/5 | 5/5 | 0.00 | 0 |

| 组 | 预留/发送标记/HTTP 响应 | 预取/执行/复用/拒绝 | 已知用量 | 已知输入/输出 | 总 Token/严格成功 | 总耗时 ms |
|---|---|---|---|---|---|---|
| M0 | 23/23/23 | 0/17/0/0 | 23/23 | 30909/9974 | 8176.6 | 127104 |
| M1 | 11/11/11 | 12/17/0/0 | 11/11 | 17267/13682 | 7737.3 | 153133 |

发送标记记录宿主进入适配器的次数。HTTP 响应数按状态码计，Faux 为模拟响应。未完成外发、超时和熔断以独立账本为准。缺用量不按零计。Pi 可对参数做解析或修复，parseError 只标记其显式解码错误，修复次数未知。

| 运行 | 终态 | 影响与原因 | 必要动作遗漏 | 无效主因 | 严格完成 |
|---|---|---|---|---|---|
| T1-M0 | completed | not_found / no_matching_import | 无 | 无 | 是 |
| T1-M1 | completed | not_found / no_matching_import | 无 | 无 | 是 |
| T2-M1 | completed | affected / exact_match | 无 | 无 | 是 |
| T2-M0 | completed | affected / exact_match | 无 | 无 | 是 |
| T3-M0 | completed | not_found / no_matching_import | 无 | 无 | 是 |
| T3-M1 | completed | not_found / no_matching_import | 无 | 无 | 是 |
| T4-M1 | failed | timeout | 无 | 无 | 否 |
| T4-M0 | completed | uncertain / incomplete_scan | 无 | 无 | 是 |
| T5-M0 | completed | uncertain / missing_import_path | 无 | 无 | 是 |
| T5-M1 | completed | uncertain / missing_import_path | 无 | 无 | 是 |
| T6-M1 | failed | timeout | 无 | 无 | 否 |
| T6-M0 | failed | timeout | 无 | 无 | 否 |

同轮按发送前已有事实判断下一项必要动作。越界、格式、参数、依赖缺失、无依据、冗余按顺序单计。完整包级查询可在宿主按路径过滤后形成有效证据，另扣首选参数。严格完成核对终态、必要取证、停止、影响及原因、命中位置和授权。有效多步另要求每个必要动作均由宿主预取或有效提议完成。T2 必须命中别名，T5 保留候选且为待核实，T6 不要求查询。漏查碰巧得到待核实不计成功。

M1 − M0，严格完成胜/平/负 0/5/1。全计划请求发送标记差 -12，工具执行差 0，无效提议差 0，Token 差 -9934。双方均严格完成 4 对，其请求发送标记 16 → 8。质量门槛未通过，不能据此宣称优化。

## Qwen/Qwen3-8B 历史记录重算

experiments/agent/live.json 中 9 次试跑，22 个请求，5 份报告含 3 份待核实，失败 4 次。输入 31373，输出 3208，共 34581 Token。预取 12，模型提议 14，执行/复用/拒绝 10/2/2。提示和额度混合，旧日志不足以重建全部参数。

## 复算

在 apps/personal-agent 运行 `node --conditions=source scripts/evaluation/agent.ts --dir <归档目录>`。逐件核对摘要及预注册计划，重新计算 pairs.json 和本报告。离线重跑使用 `--provider faux --out <新目录>`。本批是共享样例的单轮开发诊断，不代表 BFCL、独立真实项目或统计显著收益。
