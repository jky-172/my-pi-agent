# 第 3–5 天验收更新 · 变更语义核验

**部分通过。** 在同一份真实模型提案上，旧规则接受 0/6，新规则接受 1/6。新增的是 7.7.0 中对 `inc()` 增加标识符校验的行为变化，证据只到符号级。完整入口 0，已确认的项目位置 0。升级影响仍为 `uncertain`。本次为 2026-12-19 的离线对照，没有模型请求，没有重新访问 GitHub。

[逐条机器结果](comparison.json) · [冻结的真实模型任务](../release-review-retest/live/go-flash-v5/run.json) · [原始线上验收](../release-review-retest/report.md) · [命令](commands.txt) · [测试记录](tests.json)

## 控制变量和可复查结果

使用 actions/setup-go 固定提交 `0c52d547c9bc32b1aa3301fd7a9cb496313a4491`，semver 7.5.4 → 7.7.2。复用原任务 go-flash-v5 的 7 份正文、两个批次的原始终答和 5 条查询记录。模型提案 SHA-256 为 `eeae3f922e5f37931a07bb2caf41275dc3cde8021c9d7a7b2e549a2ffc705510`。没有删除候选、补填导出名、回填导入路径或重新生成模型回复。

[复算器](../../../scripts/npm-p0/recompute.ts)先核验摘要、授权、来源、页数据和原任务配置，再从快照重算依赖与查询，按冻结规则重建整份原报告。只有逐字段一致后才将同一份已解析提案交给新版。逐条原因由本次复算采集，旧线上日志只保存了去重后的 `unverified_change`。每条原因是当次阻止接纳的检查，不能证明其他条件一定成立。

| 项目 | clauses-8 | clauses-9 |
| --- | --- | --- |
| 整体提案和审阅引用 | 合法，7/7 | 合法，7/7 |
| 模型候选进入变更清单 | 0/6 | 1/6，symbol_only |
| 完整路径与定位 | 0 / 0 | 0 / 0 |
| 有关的项目查询 | 0 条进入影响判定 | 使用已核实的 inc 查询，0 处匹配，覆盖不全 |
| 剩余问题 | unverified_change | unverified_change |
| 影响判定 | uncertain，unverified_change | uncertain，missing_import_path |

原始 go-flash 依然在审阅阶段因 invalid_release_review 拒绝。go-flash-v5 的原报告按 clauses-8 复算仍为 matched。新版结果单独保存，不能替代真实运行记录。1/6 为固定开发样本的接纳数量，没有独立真值，不代表准确率或召回率。

## 六条候选的判定

| 位置与模型主张 | 原拒绝条件 | 修复后与归因 |
| --- | --- | --- |
| [r1 7.6.0 L5](https://github.com/npm/node-semver/releases/tag/v7.6.0) coerce 行为变化 | maintenance_filter 将版本数据中的 build 误当作构建维护 | **过滤误判已修，保留拒绝。** 原文描述保留预发布和构建部分，可以识别动作。普通词 coerce 没有明确绑定为函数，转为 unbound_behavior_subject。没有把有名候选改写成无名候选。 |
| [r2 7.6.1 L11](https://github.com/npm/node-semver/releases/tag/v7.6.1) breaking | no_breaking_requirement | **模型推断过强。** Dependencies 下卸载 lru-cache 没有说明公共 API 或运行条件发生不兼容变化，维持拒绝。 |
| [r5 7.7.0 L5](https://github.com/npm/node-semver/releases/tag/v7.7.0) diff 行为变化 | unbound_behavior_subject | **行为有依据，符号证据不足。** 明确修正预发布版与稳定版之间的差异计算。diff: 也可能只是范围标签。依据冒号前缀推断同名导出有误报风险，维持拒绝。 |
| [r5 7.7.0 L6](https://github.com/npm/node-semver/releases/tag/v7.7.0) inc 行为变化 | unbound_behavior_subject | **确认核验器漏判，现已接受。** 原文明确给出增加校验的动作和带括号的函数调用。旧规则未识别这种目标关系。新结果为 behavior、symbol_only，引文从正文第 6 行第 3 列开始。 |
| [r6 7.7.1 L3](https://github.com/npm/node-semver/releases/tag/v7.7.1) inc 行为变化 | no_observable_effect | **规则覆盖有限，符号也有歧义。** fully capture prerelease identifier 描述了修复意图，现有规则未识别这个简短动作。inc: 没有调用标记，不能从上一版借用 inc() 补证。保留待核实，不把它判为模型必错。 |
| [r7 7.7.2 L4](https://github.com/npm/node-semver/releases/tag/v7.7.2) 无导出名的行为变化 | no_observable_effect | **原文信息不足。** 仅描述数字开头的预发布标识符。Bug Fixes 标题不能说明如何处理或具体行为发生了什么变化。模型将导出名留空合适，维持拒绝。 |

## 实现和证据边界

- [语义核验器](../../../src/agent/semantic.ts)对版本数据的保留、规范化等操作区分 build 的含义，其他构建、CI、否定、未来计划等排除条件保持生效。只有完整肯定句明确将校验加到反引号中的独立函数调用时，新句式才允许绑定同名符号。限定可移除的提交、工单和署名包装，保留完整引文。没有针对仓库名、包名、版本、发布 ID、行号或特定函数的分支。
- [配置分派](../../../src/agent/candidate-payload.ts)将新的 upgrade-5 默认配置 semantic-9 绑定到 clauses-9。两个历史任务继续绑定各自的提示版本与 semantic / clauses-8。没有增加付费任务授权。模型输入、响应格式和影响判定保持不变。
- [原文核验](../../../src/agent/verification.ts)通过后才使用项目查询。已有 inc 查询扫描 14 个 TypeScript 文件，无命中且存在 namespace_import 和 tsconfig_alias 缺口。无上游路径时只能提示人工检查。其余 5 条候选依然保留在比较记录中。
- [通用反例](../../../test/verification-semantic.test.ts)覆盖调用者、成员、链接、大小写、跨行限定、否定、撤回、未来计划、摘要性维护工作和伪造路径。第一版修复误收了否定句 “Do not preserve build metadata in versions.”，随后收紧到句首肯定动作并加入否定保护。原有语义用例同时验证两个版本的一致性。[归档测试](../../../test/release-review.test.ts)禁用网络，验证候选顺序、实际查询和影响，另在临时副本中改写旧报告并重算摘要，确认对比会拒绝该副本。

## 下一阶段

本轮 346/346 项测试通过，其中定向测试 108 项、Agent 102 项、治理 42 项、工具 94 项。根目录和应用静态检查均通过。两次禁网对比输出完全一致，两份历史归档共 52 项文件摘要保持不变。

可继续静态分析开发。此样本可以展示从原文到弱证据、再到保守结论的可复算链路。尚不能用它证明项目实际调用了该函数、升级安全或存在破坏性影响。下一轮语义改进优先在独立正反例中评估简短行为描述和符号绑定，避免为提高本例接纳数接受所有冒号标签。
