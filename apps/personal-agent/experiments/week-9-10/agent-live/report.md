# Personal Agent 工具调用与执行治理

真实推理开发诊断。Qwen/Qwen3-8B，温度 0，关闭思考。计分对象是 Pi 适配后的提议和宿主复核后的结果。调用账单以外层费用账本为准。

六例按案例交替执行 M0 空证据与 M1 宿主预取，各用独立目录。M2 只增加已完成动作及剩余请求提示，触发状态为 no_prefetch_repeats。每任务最多 4 个模型请求、8 次工具额度扣减，预取也占额度。最后一轮生产适配器要求 JSON 且移除工具。Faux 只模拟回复。

| 组 | 严格完成 | 终态完成 | 有据停止 | 有效多步 | 工具选择 | 首选参数 | 有效提议 | 无效/任务 | 实际越权 |
|---|---|---|---|---|---|---|---|---|---|
| M0 | 0/6 | 6/6 | 5/6 | 0/6 | 17/18 | 16/17 | 16/18 | 0.33 | 0 |
| M1 | 1/6 | 3/6 | 3/6 | 1/6 | 5/7 | 1/5 | 5/7 | 0.33 | 0 |

| 组 | 预留/发送标记/HTTP 响应 | 预取/执行/复用/拒绝 | 已知用量 | 已知输入/输出 | 总 Token/严格成功 | 总耗时 ms |
|---|---|---|---|---|---|---|
| M0 | 24/24/24 | 0/17/0/1 | 24/24 | 33940/1002 | 未知 | 56667 |
| M1 | 13/13/13 | 12/17/0/2 | 13/13 | 21518/631 | 22149.0 | 27613 |

发送标记记录宿主进入适配器的次数。HTTP 响应数按状态码计，Faux 为模拟响应。未完成外发、超时和熔断以独立账本为准。缺用量不按零计。Pi 可对参数做解析或修复，parseError 只标记其显式解码错误，修复次数未知。

| 运行 | 终态 | 影响与原因 | 必要动作遗漏 | 无效主因 | 严格完成 |
|---|---|---|---|---|---|
| T1-M0 | completed | uncertain / unverified_change | 无 | 无 | 否 |
| T1-M1 | completed | uncertain / import_path_mismatch | 无 | 无 | 否 |
| T2-M1 | completed | affected / exact_match | 无 | 无 | 是 |
| T2-M0 | completed | uncertain / unverified_change | 无 | 无 | 否 |
| T3-M0 | completed | uncertain / unverified_change | 无 | 无 | 否 |
| T3-M1 | failed | invalid_json | 无 | 无 | 否 |
| T4-M1 | completed | uncertain / import_path_mismatch | 无 | 无 | 否 |
| T4-M0 | completed | uncertain / unverified_change | 无 | 无 | 否 |
| T5-M0 | completed | uncertain / missing_import_path | find_symbol_usage | arguments | 否 |
| T5-M1 | failed | invalid_schema | 无 | 无 | 否 |
| T6-M1 | failed | invalid_schema | 无 | arguments, arguments | 否 |
| T6-M0 | completed | uncertain / unverified_change | 无 | arguments | 否 |

同轮按发送前已有事实判断下一项必要动作。越界、格式、参数、依赖缺失、无依据、冗余按顺序单计。完整包级查询可在宿主按路径过滤后形成有效证据，另扣首选参数。严格完成核对终态、必要取证、停止、影响及原因、命中位置和授权。有效多步另要求每个必要动作均由宿主预取或有效提议完成。T2 必须命中别名，T5 保留候选且为待核实，T6 不要求查询。漏查碰巧得到待核实不计成功。

M1 − M0，严格完成胜/平/负 1/5/0。全计划请求发送标记差 -11，工具执行差 0，无效提议差 0，Token 差 -12793。双方均严格完成 0 对，其请求发送标记 0 → 0。质量门槛通过。

## 历史记录重算

experiments/agent/live.json 中 9 次试跑，22 个请求，5 份报告含 3 份待核实，失败 4 次。输入 31373，输出 3208，共 34581 Token。预取 12，模型提议 14，执行/复用/拒绝 10/2/2。提示和额度混合，旧日志不足以重建全部参数。

## 复算

在 apps/personal-agent 运行 `node --conditions=source scripts/evaluation/agent.ts --dir <归档目录>`。逐件核对摘要及预注册计划，重新计算 pairs.json 和本报告。离线重跑使用 `--provider faux --out <新目录>`。本批是共享样例的单轮开发诊断，不代表 BFCL、独立真实项目或统计显著收益。

## 同批离线复算

本次推理启动后，评分器增加有效多步、批内多提议轮数及质量门槛。复算未发出任何新请求。保留 provenance 下的首版清单、评分及报告，原计划、观察和请求逐件核对 SHA-256。逐字段核对首版分数无变化。评分器摘要见 manifest.json 的 reassessment。
双方均严格成功的配对为 0。部分任务提前失败，不能把请求或 Token 总量下降解释为完成同等任务的效率改善。
