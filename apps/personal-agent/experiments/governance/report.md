# 3.3 单机执行治理实验

生成于 2026-12-14T08:21:04.293Z。Git HEAD 4f481ce943d56ebe7c68eafe81f5358cd768e5ff，含未提交的应用改动。Node v24.23.0，win32 10.0.26300 x64，Pi Agent Core 1.8.0，Pi Durable 1.8.0。

每个业务场景运行 1 次。实际运行 Pi Agent、Durable、SQLite 和子进程。模型为 faux/faux-1，HTTP 使用本地替身。无真实账单，未知用量为 null。默认模型 / 工具上限 4 / 8，每次最多 2048 输出 Token，模型 / 工具 / 任务超时为 45000 / 30000 / 300000 ms。白名单为 read_dependency、fetch_release_range、find_symbol_usage，再按用户、项目、快照、仓库和任务收窄。每例实参见 [JSON](results.json)。

## 权限与预算

- 权限 A–E 共 5 类。拒绝 9/9 个越权请求，含 2 个跨用户查询。D 单列，撤权恢复以 scope_denied 停止。未授权文件读取 0，HTTP 0，跨用户误用 0。敏感内容检查 233 次，泄漏 0 次。
- 模型上限 4，循环场景独立观测到 4 次 Faux 请求，下一次请求被阻止 1 次。受控 Durable 竞争 10 轮、100 个提交、10 个成功。重复结算 30 次，每轮还拒绝了冲突用量和错误 ID。竞争、轨迹及强杀场景超额 0 次。
- 单批请求 5 个工具，执行 2，拒绝 3，配对结果 5。Pi 逐个执行，未测试并行 Agent。
- 强杀 8 次，扣额 14 次，Faux 实收 13 次。结算未知 7 次，全部 14 次都没有可信 Token。重启预算重置 0 次。

| 断点 | 各进程实收 | 接管时剩余 | 尝试结果 | 终态 |
|---|---|---|---|---|
| D · agent_start | 0 → 0 | 4 | 无 | scope_denied |
| E · reserved | 0 → 2 | 3 | unknown / toolUse / stop | completed |
| F · third_request | 3 → 1 | 1 | toolUse / toolUse / unknown / stop | completed |
| F2 · response_received | 2 → 1 | 2 | toolUse / unknown / stop | completed |
| H · provider_received | 1 → 1 → 1 → 1 → 0 | 3 → 2 → 1 → 0 | unknown / unknown / unknown / unknown | model_budget_exhausted |

## 轨迹与工具

14 个独立轨迹场景中模型发起 12 次工具请求，另有宿主准备 24 次。授权通过 32，可确认执行 28，复用 3，重复 3，拒绝 4。执行失败 1 次，其中超时 1 次。另有 1 次 HTTP 工具被取消。独立 HTTP 探针实收 2 次。被取消且未结算的调用不算已确认执行。

| 场景 | 终态 / 原因 | Faux 实收 | 工具执行 / 复用 / 拒绝 | 缺少阶段记录 |
|---|---|---:|---|---:|
| normal | completed / exact_match | 2 | 3 / 0 / 0 | 0 |
| uncertain | completed / missing_usage_query | 1 | 2 / 0 / 0 | 0 |
| denied | completed / missing_usage_query | 2 | 2 / 0 / 1 | 0 |
| provider | failed / model_error | 1 | 2 / 0 / 0 | 0 |
| tool_timeout | failed / timeout | 0 | 2 / 0 / 0 | 0 |
| exhausted | failed / model_budget_exhausted | 4 | 1 / 3 / 0 | 0 |
| cancel | aborted / cancelled | 1 | 2 / 0 / 0 | 0 |
| bad_evidence | completed / missing_snippet | 1 | 2 / 0 / 0 | 0 |
| invalid | failed / invalid_json | 1 | 2 / 0 / 0 | 0 |
| model_timeout | failed / timeout | 1 | 2 / 0 / 0 | 0 |
| batch | failed / tool_budget_exhausted | 1 | 2 / 0 / 3 | 0 |
| no_store | completed / exact_match | 2 | 3 / 0 / 0 | 5 |
| setup_error | failed / model_error | 0 | 2 / 0 / 0 | 0 |
| tool_cancel | aborted / cancelled | 0 | 1 / 0 / 0 | 0 |

以上场景加 4 个允许查询的恢复任务，可追溯 18 个任务、31 次模型预留和 47 条工具记录。撤权 D 不计入。每条独立捕获的 phase_started 应匹配同一执行 ID 与阶段的结束 Span，共 69 条，缺 18 条。强杀会丢失未结束或未刷盘的 Span，另有故意破坏观测存储的场景。此项随刷盘时机变化。轨迹组脱敏检查 83 次，失败 0 次。

## 本机耗时

| 操作 | 样本数 | P50 ms | P95 ms |
|---|---:|---:|---:|
| authorization | 30 | 0.000121 | 0.000632 |
| record | 30 | 0.0088 | 0.0221 |
| query | 30 | 1.0182 | 1.4975 |
| reserve | 30 | 0.8001 | 1.2675 |
| settle | 30 | 0.7967 | 1.2074 |

按最近秩取分位数。authorization 每个样本平均 100 次检查，record 测单阶段入队，query 包含本地刷新和业务关联。reserve 与 settle 为相同输入每轮前 3 次即时事务，含排队与 SQLite 写入。仅测局部操作，不推算线上延迟或整套治理的净开销。

从应用目录执行 `npm run demo:governance`。参见[设计与验收说明](../../docs/governance.md)。
