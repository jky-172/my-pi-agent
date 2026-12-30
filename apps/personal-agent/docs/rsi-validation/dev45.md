# RSI 开发验收 · 45 条真实 CommonJS 升级用例

**调用定位有明显改善，独立验收仍未完成。** 2026-12-25 在相同输入上固定 M0，对比 P0 和只增加 commonJsCalls 的版本。30 条正例中，前三个不同源码行里出现已知调用的题数由 1 增到 25，新增 24，未丢失原命中。全部 15 条反例均无错误调用。结果只衡量补查动作，不能证明 M1、个人化学习、真实升级影响或递归优化有效。

按 [D-071](../../../../docs/DECISION_LOG.md#d-071-第四轮-45-条真实候选转为-rsi-开发评测集)保留[第四轮](round-4.md)原件及原来的 60 个目标位置。45 条全部转为开发材料，不能再次作为独立候选。后续独立取样须另建全批，排除这些题及其同源材料。原盲包仅供追溯。

## 结果

| 静态定位指标 | P0 | P0 加 CommonJS |
| --- | ---: | ---: |
| 全部正例的已知调用前三命中 | 1/30 (3.3%) | 25/30 (83.3%) |
| 已知位置严格命中 | 1/147 | 126/147 |
| 调用清单完整的正例前三命中 | 1/28 (3.6%) | 23/28 (82.1%) |
| 43 条完整题中的严格真阳性 / 误报 / 漏报 | 1 / 0 / 138 | 119 / 0 / 20 |
| 完整范围内的位置召回率 | 0.7% | 85.6% |
| 普通反例误报题数 | 0/5 | 0/5 |
| 边界反例误报题数 | 0/10 | 0/10 |
| 实测墙钟时间（含隔离启动） | 51.46 秒 | 99.52 秒 |

- [标注规范 v1](call-review.md)和 D-070 下的 AI 静态复审，人工签认 0。两侧均在私有参考定位封存后执行，每侧一次，重试 0，共 150.97 秒，合计上限 300 秒。候选多耗时约 48 秒。两次 WSL 隔离探针均通过，未执行下游代码，模型调用、Token 和费用均为 0。
- 依据[原位置评分器](../../scripts/npm-p0/week3/score.ts)，前三按不同物理行排序，单纯加载不计命中。严格匹配还须对齐列、入口、导出及成员链。D021 的 preset 由运行时指定，D022 的 lib/index.js 第 298 行按动态成员名调用。两题保留在 45 题及已知命中统计内，合计命中 7/8 个已知位置。严格误报统计只对其余 43 题成立。
- 开发目标中的新增命中、完整题无新增错误及原命中保留均达到。普通反例仅 5 条，样本定向筛选，且复审与开发不独立。风险标签保留未知，两侧均关闭格式告警。未通过完整私有风险评分或正式验证，未占用正式留出集，未更改线上 P0，未发布策略。

## 漏掉的 21 个已知位置

[当前补查](../../src/evolution/static.ts)只追踪直接以字面量 require 初始化的同文件 const 绑定。下表保留本次结果，不据预测修改参考标签。

| 现象 | 用例 | 漏掉位置数 |
| --- | --- | ---: |
| var 声明 | D002 dateformat、D031 shelljs、D035 node-hid 均无前三命中，D022 另漏测试调用 | 5 |
| 直接调用 require 返回模块的成员 | D023 envinfo 的 TS 源码与 JS 生成物均无命中 | 2 |
| 对模块变量再次解构 | D042 从 utils 解构 I18n，两处均未命中 | 2 |
| 成员另赋别名 | D001 的 domUtils 来自 htmlParser.DomUtils，已命中其余 29 处 | 11 |
| 编译辅助函数 | D029 命中源码，漏掉经 __importDefault 的生成代码 | 1 |

下一步优先验证只写一次的同文件别名和二次解构，单独加入遮蔽与重赋值反例。用这批题回归时保留此次基线和分母。

## 本机复算

在 apps/personal-agent 下使用原工作区依赖及 Node 24.23.0。以下只读命令先核验两侧预测、预算和隔离记录，再读取私有参考位置。无需联网、WSL 或重新预测。

```powershell
node --conditions=source --permission "--allow-fs-read=*" scripts/rsi/validation/call-replay.ts .artifacts/rsi-dev45/run a26fe404a5b162b2c6fc0f07e3dc8b66b894bebb0ec3b394590ea14877308a4c 601603cdb8702dffd3e6f24e12fc977e9f44ca66eeb6193178b23a16fd0bf231
```

本机目录 `.artifacts/rsi-dev45/` 内的 summary.json 为汇总，run/private/details.csv 为逐题表，run/private/results.audit 为可复算明细。只在保管端为命令追加 private 参数输出明细。contacts 是本轮已接触材料，可作为 [contacts.py](../../scripts/rsi/validation/contacts.py) 的追加批次。后续排重须叠加 excluded/development-contacts.json、第四轮 history.json 和其他已接触来源。本地排除表仅为部分开发记录，未接入正式台账。

| 文件 | SHA-256 |
| --- | --- |
| run/private/seal.json | `105bf410eeeca086fee9d0068c532336cb6aaaf9f56398912006a5149a636c05` |
| excluded/development-contacts.json | `c4b738e200528cd02549f92f8ecf23477fce837c727c38822ce8833ecd3d708e` |
| summary.json | `184f403f8bbc6adf78c1d3e51fae769bf426d80f678611d15ba995fa9eb37948` |
| run/private/details.csv | `97c83dfa9def80227c476ab652508835d4cc73bc5779d694ab3d76d1ebf74627` |
| run/private/results.audit | `5f1f9e379237663e9532667537630293d30dfe2f9f5403b2acddd58617fb2972` |
