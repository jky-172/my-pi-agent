# npm P0 证据索引

本轮见[第三周混合绑定与导出变化报告](week-3/report.md)、[助手盲审依据](week-3/bindings/review.tsv)、[七版结果](week-3/bindings/metrics.json)、[历史回归](week-3/bindings/regression.json)和[复算命令](week-3/commands.txt)。12 个新下游包有 11 条原答结构通过。第七版对其中有据解释的误拦为 4/10，前六版均为 3/10。没有直接反证，漏检率无法估计。未进入独立评测。

上一轮见[第三周入口变化盲审报告](week-3/report-entries.md)、[助手复核依据](week-3/entries/review.tsv)、[六版分层结果](week-3/entries/metrics.json)、[历史回归](week-3/entries/regression.json)与[禁网复算命令](week-3/commands.txt)。12 个新下游共享 3 个上游，均有静态子路径变化。新候选与 context 判定相同，误拦 5/7，展示 4/5 条证据不足的解释。没有明确冲突，结构通过后漏检率为 null。本批仅用于第三周开发，独立样本数为零。

上轮见[第三周原指令盲审报告](week-3/report-context.md)、[助手复核依据](week-3/context/review.tsv)、[五版统计](week-3/context/metrics.json)、[历史回归](week-3/context/regression.json)和[禁网复算](week-3/commands.txt)。12 个新下游各运行一次原指令，五版均误拦 3/10。唯一明确冲突被结构规则拒收，文字校验均漏检。结构通过后漏检率为 null。助手复核单列，正式独立样本为 0。

上轮见[第三周字段校验报告](week-3/report-fields.md)、[人工签认依据](week-3/fields/review-notes.tsv)、[四版结果](week-3/fields/metrics.json)、[盲审题单](week-3/fields/review.html)和[命令索引](week-3/commands.txt)。冻结后 12 条真实原答中，fields 相对 claims 将结构通过后漏检从 3/4 降至 1/4，误拦从 0/7 增至 1/7。四条有效冲突均来自追加字段说明要求的回答。6 条定向改写与[已见样本事后复算](week-3/fields/regression.json)另计。全部为第三周开发材料，独立样本为零。

上轮见[第三周解释校验修复与盲审](week-3/report-claims.md)、[人工签认依据](week-3/claims/review-notes.md)、[三版统计](week-3/claims/metrics.json)和[复算命令](week-3/commands.txt)。新候选在[事后回归](week-3/claims/regression.json)中恢复 6 条。冻结后 12 条真实原答中，误拦从两版对照的 5/9 降至 4/9，结构通过后漏检均为 1/2。6 条定向改写另计。独立样本为零，未进入第四周。

上批[冻结后开发验证](week-3/report-transfer.md)、[整单签认](week-3/transfer/ballot.md)和[对照统计](week-3/transfer/metrics.json)保留原结论。6 个下游的 12 条真实回答均通过结构核验且获签认支持。首次修正版误拦 5 条，当时的冻结候选误拦 6 条。自然冲突分母为零，漏检率无法计算。行号改写另计。12 次请求用量估算 0.035827 元，签认复算无新增费用。

上轮[解释误拦修复报告](week-3/report-scope.md)、[逐条展示与理由](week-3/scope/decisions.jsonl)和[分层统计](week-3/scope/metrics.json)仅反映旧开发集。相对首次修正版，新候选在已见开发回答中恢复 1 条原文，误拦从 1/22 降为 0/22。原合成挑战同题回归 12/14 对。结构通过子集没有已知冲突，漏检率无法计算。未更改默认策略。[独立候选](week-3/screen/README.md)待核 11/24，签认 0，未进入第四周。

在仓库根目录运行 `node --permission '--allow-fs-read=*' --conditions=source apps/personal-agent/scripts/npm-p0/week3-scope/replay.ts`，可禁网只读复算历史批次、签认、三版对照和两组合成回归。[全部命令](week-3/commands.txt)

保留[项目所有者复核报告](week-3/report-owner.md)、[签认原文](week-3/owner/ballot.md)、[逐条出处](week-3/owner/references.jsonl)和[原四版对照](week-3/owner/metrics.json)。所有者对 8 条歧义解释均签认支持。其余 16 条沿用开发助手的判断。原挑战后修订版误拦 8/22。

保留[原开发复核报告](week-3/report-consistency.md)、[24 条开发初判](week-3/consistency/review.md)、[口径与分母](week-3/consistency/metrics.json)、[合成首次挑战 7/14](week-3/consistency/first.json)和[同题重测 12/14](week-3/consistency/retested.json)。所有者对已见解释的签认仅用于开发复核，不增加独立覆盖。

保留[第三周双模型实测](week-3/report-explain.md)、[同答解释对照](week-3/explain/effects.json)、[位置配对](week-3/explain/paired.json)、[逐次费用](week-3/explain/costs.json)和[首版事后复核](week-3/explain-review/review.json)。原六题 24 次请求，估算 0.456182 元。GLM-5.3 的静态风险主张比 Flash 少两次结构拒收，双方均命中 2/2 个完整调用正例和 1/1 个公开故障行。

保留[上次修复复测](week-3/report-repair.md)、[工程反例](week-3/repair/engineering.json)、[等轮数对照](week-3/repair/pairs.json)、[费用](week-3/repair/costs.json)、[首轮真实模型批次](week-3/report-live.md)和[原离线批次](week-3/report-offline.md)。修复批次六题 A–E 完成 25/30 格，另 5 格 A 不支持。C 和 E 均恢复至 6/6。四道实查题中一题排序变化，池外新增 0。22 次请求估算 0.079070 元。

[前两周逐项验收](acceptance/report.md)和[第 1–10 天清单](acceptance/week-1-2-recheck.md)仍保留原口径。三个主演示都完成了 A/B 各两轮。js-wacz 复现加载回归，setup-go 和新增的 [setup-python](acceptance/proof-setup-python/report.md) 在已测范围内未复现。保留 [checkout](acceptance/proof-checkout/report.md) 展示证据不足。原[登记](registration/README.md)留作历史记录。

在仓库根目录执行 `node --permission --allow-fs-read=* --conditions=source apps/personal-agent/scripts/npm-p0/project.ts replay proof-v1` 可一次复算三个主演示。将末尾的 `proof-v1` 改为 `proof-checkout` 可单独核对补充案例。四个项目均有报告、证据、轨迹和校验值。

上次[剩余 15 项争议复核](semantic-disputes/report.md)中，3 项为勘误候选，2 项存在可观察性争议，10 项缺少完整主张的证据。未改原标。候选 clauses-13 在 400 项历史复算中额外丢失 2 个原标命中，误拒 15 → 17，误收 0 → 0，召回率 83.39% → 82.75%。保留旧命中的条件未通过。两轮 setup-go 仍为 1/6 和 0/9，未切换默认版本。

上次[跨行证据与符号绑定核验](semantic-binding/report.md)在相同的 400 个上游项目上，clauses-12 找回 1 个带限定的破坏性变更，拦截 4 条缺行为主体的提案。双评共识下的误拒 16 → 15，误收 4 → 0，召回率 83.07% → 83.39%。仍有 52 个漏检，包含模型漏报的 5 个具名目标。默认版本未切换。

上次[历史 58 个误拒目标复核](semantic-coverage/report.md)保留了原始归因。显式选择 clauses-11 后，相对原提案的误拒从 58 降到 16，误收从 16 降到 4，共识召回率从 69.65% 提至 83.07%。新增 42 项均为弱证据。历史样本已用于开发，不能据此宣称独立评测通过。

[9 条候选复查](semantic-recheck/report.md)的结论保持。收尾提案仍为 0/9，程序独立恢复 1 条符号级行为事实，影响仍为 uncertain。历史 6 条提案保留 1 条接纳。新提示词尚无在线效果数据。

[前两周收尾](closeout/report.md)记录完整运行。js-wacz 复现加载回归，并两次实测 Agent 中断恢复。setup-go 单任务在线审阅 7 份 Release，9 条候选均未核实，4 轮指定断言通过。checkout 补齐离线缓存后，两次因同伴版本冲突安装失败，仍属证据不足。保留[第 9–10 天原始验收](days-9-10/report.md)与全部失败记录。

第 6–8 天的 [setup-go 补查修复与验收更新](tool-recovery/report.md)保留了[原始对照](days-6-8/report.md)中的失败。独立复测取得有效终答，补查前后前三名相同。拒绝后恢复由离线注入验证，本次真实模型没有提出被拒调用。

| 阶段 | 证据 |
| --- | --- |
| 前两周主演示 | [逐项验收](acceptance/report.md) · [js-wacz](acceptance/proof-js-wacz/report.md) · [setup-go](acceptance/proof-setup-go/report.md) · [setup-python](acceptance/proof-setup-python/report.md) |
| 补充与登记 | [checkout 缺证据案例](acceptance/proof-checkout/report.md) · [独立候选登记](registration/README.md) |
| 第 1–2 天 | [真实项目筛选与实验](days-1-2/report.md) |
| 第 3–5 天首次验收 | [原始任务与失败原因](days-3-5/report.md) |
| 上下文修复 | [真实输入、模拟模型的离线回归](release-review-fix/report.md) |
| 第 3–5 天验收更新 | [真实模型重测](release-review-retest/report.md) · [复算命令](release-review-retest/commands.txt) |
| 语义核验修复 | [验收与逐条归因](semantic-fix/report.md) · [新旧决策](semantic-fix/comparison.json) · [复算命令](semantic-fix/commands.txt) |
| 第 6–8 天 | [验收报告](days-6-8/report.md) · [发布包](days-6-8/package-diff.json) · [定位](days-6-8/locations.json) · [对照](days-6-8/comparison.json) · [断网复算](days-6-8/commands.txt) |
| 第 6–8 天补查修复 | [验收更新](tool-recovery/report.md) · [离线注入](tool-recovery/offline.json) · [真实复测](tool-recovery/api-setup-go-review-2.json) · [前后对照](tool-recovery/comparison.json) · [复算命令](tool-recovery/commands.txt) |
| 第 9–10 天 | [报告](days-9-10/report.md) · [冻结清单](days-9-10/manifest.json) · [执行证据](days-9-10/evidence.json) · [恢复](days-9-10/recovery.json) · [成本](days-9-10/costs.json) · [复算命令](days-9-10/commands.txt) |
| 前两周收尾 | [逐项验收](closeout/report.md) · [缓存诊断](closeout/cache/report.md) · [在线与执行证据](closeout/evidence.json) · [中断实测](closeout/flight.jsonl) · [成本](closeout/costs.json) · [复算命令](closeout/commands.txt) |
| 模型语义复查 | [逐条归因和验收](semantic-recheck/report.md) · [三版对照](semantic-recheck/comparison.json) · [历史回归](semantic-recheck/history.json) · [命令](semantic-recheck/commands.txt) · [测试](semantic-recheck/validation.json) |
| 通用语义覆盖 | [验收更新](semantic-coverage/report.md) · [逐条复核](semantic-coverage/cases.md) · [原文与双评](semantic-coverage/audit.json) · [400 项对照](semantic-coverage/rows.json) · [两轮提案](semantic-coverage/setup-go.json) · [复算命令](semantic-coverage/commands.txt) |
| 跨行证据与符号绑定 | [逐项验收](semantic-binding/report.md) · [原文、提案与双评](semantic-binding/audit.json) · [400 项对照](semantic-binding/rows.json) · [两轮提案](semantic-binding/setup-go.json) · [测试和失败记录](semantic-binding/validation.json) · [复算命令](semantic-binding/commands.txt) |
| 15 项争议复核 | [验收更新](semantic-disputes/report.md) · [原证据及复读](semantic-disputes/audit.json) · [两条新增损失](semantic-disputes/regressions.json) · [原标与候选勘误](semantic-disputes/summary.json) · [两轮提案](semantic-disputes/setup-go.json) · [验证](semantic-disputes/validation.json) · [复算命令](semantic-disputes/commands.txt) |

第 3–5 天 setup-go 的 7 份正文完整提供，审阅引用核验通过。同一份真实模型提案在 clauses-8 下接受 0/6，在 clauses-9 下离线核验接受 1/6。只有符号级证据，影响仍为 uncertain。第 6–8 天独立核对发布包与旧源码，不改写这份判断。
