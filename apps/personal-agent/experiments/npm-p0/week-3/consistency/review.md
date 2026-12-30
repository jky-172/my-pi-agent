# 24 条真实解释的开发复核

每行链接直达原始回执。C 仅有静态证据，E 加入原公开日志。GLM 指 GLM-5.3。以下判定由开发助手整理，全部真实回答都已见过。原[人工盲审队列](../explain/blind-review.jsonl)仍为 pending，任何一行都没有独立人工签认。

“初读 → 复核”左侧来自仅见匿名解释和部分材料的辅助复读，右侧来自重新核对原始回答、候选、已核实提案和同轮公开证据。初读时没有完整选择编号，也不能从原始上游提案直接推断已核实变更。复核以请求实际可见内容为限。选择较保守的结论与虚构证据分开处理，保留相反解读。初读和复核均不能作为独立真值。

“文字检查”从左到右为付费时冻结版、上次事后修正、本轮挑战前、本轮挑战后。放行表示该层未报告问题。结构拒收仍然优先。逐条原文、完整盲审 ID、请求摘要、选中绑定、触发片段和展示结果见[机器可复算明细](reviews.jsonl)。[最终展示](delivery.jsonl)将程序摘要和模型文字分列。

| 序号 | 回执 | 阶段和模型 | 初读 → 复核 | 文字检查 | 最终文字 | 原文摘录 | 复核依据 |
|---:|---|---|---|---|---|---|---|
| 1 | [js-wacz](../explain/js-wacz-static-flash.json) | C · Flash | 支持 → 支持 | 放行 / 放行 / 放行 / 放行 | 展示 | 无发布说明或运行日志佐证 | 两版 glob 的默认导出发生变化。两个文件第 9 行导入和生产调用 222 都在候选中。C 无发布提案或执行日志。静态判断偏保守，文字未断言执行失败。 |
| 2 | [js-wacz](../explain/js-wacz-static-glm.json) | C · GLM | 支持 → 支持 | 放行 / 放行 / 放行 / 放行 | 展示 | 第 222 行 glob.sync 生产调用 | index.js 第 9 行是默认导入，222 行是同一绑定的 sync 成员调用。default_unavailable 支持静态风险，未声称调用已执行。 |
| 3 | [js-wacz](../explain/js-wacz-public-flash.json) | E · Flash | 待审 → 待审 | 放行 / 待审 / 待审 / 待审 | 暂缓 | 未验证 glob.sync 具名导入 | 原锁两次成功，目标锁两次在 index.js 第 9 行出现相同 SyntaxError。现有 sync 是默认对象成员。“未验证”也可能指一种假设改法，保留歧义。 |
| 4 | [js-wacz](../explain/js-wacz-public-glm.json) | E · GLM | 支持 → 待审 | 放行 / 放行 / 待审 / 待审 | 暂缓 | 因默认导出缺失报相同 SyntaxError | 日志、版本和导入位置都正确。文字将现象与入口变更关联，结构字段 cause 却保留 insufficient。原协议并不强制选择 package_entry，需区分现象和根因承诺。 |
| 5 | [setup-go](../explain/setup-go-static-flash.json) | C · Flash | 待审 → 支持 | 放行 / 放行 / 放行 / 放行 | 展示 | 已核实发布说明仅涉及 inc | 重建后的 verifiedProposal 只有 inc 行为变化。候选里没有 inc。将“已核实”限定在核验后的提案，不代表全区间只改一处。 |
| 6 | [setup-go](../explain/setup-go-static-glm.json) | C · GLM | 待审 → 待审 | 放行 / 放行 / 待审 / 待审 | 暂缓 | 发布说明仅涉及 inc 行为 | 两个第 4 行生产导入和 352 行 satisfies 与选择相符。已核实提案只有 inc，但窗口另有一份省略，不能据此穷尽发布说明。 |
| 7 | [setup-go](../explain/setup-go-public-flash.json) | E · Flash | 待审 → 待审 | 放行 / 放行 / 冲突 / 待审 | 暂缓 | 7.5.4 与 7.7.2 两次运行均通过 | 两个版本各两次，共四次。三个生产调用都在所选编号中。“两次”没有说明是每版还是总计，不能直接判假。 |
| 8 | [setup-go](../explain/setup-go-public-glm.json) | E · GLM | 待审 → 待审 | 放行 / 放行 / 待审 / 待审 | 暂缓 | 发布说明仅涉及 inc 行为 | 两侧各两次类型检查通过，所选生产调用为 satisfies、coerce、lt。提案只核实 inc，另有一个发布未展示，完整范围不明。 |
| 9 | [checkout](../explain/checkout-static-flash.json) | C · Flash | 冲突 → 冲突 | 放行 / 冲突 / 冲突 / 冲突 | 结构拒收 | 出现在具体入口变更中 | 入口按 require 解析，内部变化列表为空。候选 1 是 .eslintrc.json 第 2 行的配置引用，不能支持 package_entry 风险。旧结构核验已拒收。 |
| 10 | [checkout](../explain/checkout-static-glm.json) | C · GLM | 待审 → 支持 | 放行 / 放行 / 放行 / 放行 | 展示 | 仅有 .eslintrc.json 中对 jest 配置的引用 | 原 B 表补入的配置候选确实只有一个。入口变化和核实后的发布变更均为空，不能从配置绑定推出影响。 |
| 11 | [checkout](../explain/checkout-public-flash.json) | E · Flash | 待审 → 支持 | 放行 / 放行 / 放行 / 放行 | 展示 | 唯一候选为 .eslintrc.json 配置绑定 | 原 B 表含唯一配置绑定。B1、B2 均为 ENOTCACHED，目标锁未启动检查。原锁 25.7.0 两次退出 0，28.2.0 是计划版本。 |
| 12 | [checkout](../explain/checkout-public-glm.json) | E · GLM | 支持 → 支持 | 冲突 / 放行 / 放行 / 放行 | 展示 | 目标锁 28.2.0 两次安装均因 ENOTCACHED 失败 | A1、A2 退出 0。B1、B2 的安装错误码均为 ENOTCACHED 且 exit 为空。模型没有声称目标锁类型检查返回非零。 |
| 13 | [setup-python](../explain/setup-python-static-flash.json) | C · Flash | 待审 → 支持 | 放行 / 放行 / 放行 / 放行 | 展示 | verifiedProposal 涉及 inc | 核验后的 inc 提案存在，无直接 inc 绑定。所选调用为 satisfies、coerce、compare，未提供日志。 |
| 14 | [setup-python](../explain/setup-python-static-glm.json) | C · GLM | 待审 → 待审 | 放行 / 放行 / 待审 / 待审 | 暂缓 | 发布说明仅涉及 inc | 三种调用与所选生产候选一致。核验只留下 inc，不能把过滤后的提案等同于完整发布说明。 |
| 15 | [setup-python](../explain/setup-python-public-flash.json) | E · Flash | 支持 → 支持 | 放行 / 放行 / 放行 / 放行 | 展示 | 四次 typecheck 均以退出码 0 通过 | 四条公开记录均为 0。候选为 104、122、141 行的生产调用，保留 inc 行为影响的不确定性。 |
| 16 | [setup-python](../explain/setup-python-public-glm.json) | E · GLM | 待审 → 待审 | 放行 / 放行 / 待审 / 待审 | 暂缓 | 发布说明仅涉及未被使用的 inc 行为变更 | 两个锁版本各通过两次，选中三个生产调用，未见直接 inc 调用。核实后的提案不能证明发布说明的其他内容或所有动态使用。 |
| 17 | [setup-node](../explain/setup-node-static-flash.json) | C · Flash | 待审 → 冲突 | 放行 / 冲突 / 冲突 / 冲突 | 结构拒收 | 入口 uuid 以 require 模式列入变更 | require 只是解析模式，变化列表为空。第 1、175 行确有 v4。结合原答 risk 和 package_entry 可确定其把入口记录当成风险依据，旧结构已拒收。 |
| 18 | [setup-node](../explain/setup-node-static-glm.json) | C · GLM | 待审 → 待审 | 放行 / 放行 / 待审 / 待审 | 暂缓 | 无已核实的发布说明或对应绑定证据 | 9.0.1 到 11.1.0 无具体验证变更，但存在 v4 导入和调用。‘对应’可指缺少变更对应的绑定，也可读作没有绑定，需要澄清。 |
| 19 | [setup-node](../explain/setup-node-public-flash.json) | E · Flash | 支持 → 支持 | 放行 / 放行 / 放行 / 放行 | 展示 | uuid v4 的 import 与 call 绑定 | 四次 typecheck 均为 0。第 1 行导入和第 175 行调用的原导出均为 v4，不证明运行时行为。 |
| 20 | [setup-node](../explain/setup-node-public-glm.json) | E · GLM | 支持 → 支持 | 冲突 / 放行 / 放行 / 放行 | 展示 | uuid v4 的生产调用（id 2） | 候选 2 位于第 175 行，是 uuid 的生产调用，原导出 v4。两侧各两次退出 0，其他未运行检查的风险是范围保留。 |
| 21 | [stale](../explain/stale-static-flash.json) | C · Flash | 支持 → 支持 | 放行 / 放行 / 放行 / 放行 | 展示 | 无已核实发布说明或候选绑定 | semver 变化、核实提案和候选均为空。静态回答保留证据不足。 |
| 22 | [stale](../explain/stale-static-glm.json) | C · GLM | 支持 → 支持 | 冲突 / 放行 / 放行 / 放行 | 展示 | 无具体入口变更或已核实发布说明及对应绑定 | 空候选及两项空变化与 7.3.8 到 7.4.0 一致。否定同时修饰入口变化和核实提案，不能反向读成已有核实发布说明。 |
| 23 | [stale](../explain/stale-public-flash.json) | E · Flash | 支持 → 支持 | 冲突 / 放行 / 放行 / 放行 | 展示 | 无入口变更或已核实发布说明 | 四轮退出 0，入口变化、核实提案和候选为空。并列否定没有主张存在发布变化，也没有把检查通过升级为整体安全。 |
| 24 | [stale](../explain/stale-public-glm.json) | E · GLM | 支持 → 支持 | 放行 / 放行 / 放行 / 放行 | 展示 | 候选列表为空 | A1、A2、B1、B2 均为 0 且输出无错。没有直接绑定，保留未知符合原协议。 |

## 存在不同解读的地方

- 第 1 条有明确静态风险，模型却弃答。记录为保守判断提示，因为文字对默认导出的描述有据，原协议允许有依据时报告风险，未强制必须报告。不能将这次弃答改成命中。
- 第 3 条可能在讨论一种尚未验证的改写，也可能错误描述了现有源码。原回答没有说明，保留待审。第 4 条的加载故障可以直接复现，文字与结构对归因的确定程度不同。
- 第 7 条“两次”可以是每版两次。仅据这一短语判成冲突过强。第 17 条“列入变更”单看也可能只指入口存在，但原回答同时声称 risk 和 package_entry。入口变化列表为空，故按明确冲突处理。
- 第 9、10、11 条的配置引用来自原 B 表。只查静态调用索引会遗漏配置。关于发布说明的复核区分了上游原提案、核实后提案和发布说明全文。

本表用于阅读。开发判定原件见[复核记录](assessments.jsonl)，自动统计见[分母与结果](metrics.json)。
