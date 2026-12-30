# 依赖升级路径匹配开发集对照

D01–D10 原始开发清单含 9 例合成、1 例真实节选。2026-12-15 所有者在会话中确认 D01、D02、D06、D09，原档及历史状态未改。没有独立双标。4 对留出均为 not_run，不做策略切换。

完整配对 10/10，V2 与当前宿主判定、位置和提醒建议一致 10/10。模型请求 0，未发送提醒。独立的 switch.json 仅演练实验清单的入队版本固定与回退。

| 样例 | 预期影响 / 建议 | V1 包名 | V2 完整入口 | V2 原因 |
|---|---|---|---|---|
| D01 | not_found / skip | affected / send | not_found / skip | no_matching_import |
| D02 | affected / send | affected / send | affected / send | exact_match |
| D03 | affected / send | affected / send | affected / send | exact_match |
| D04 | uncertain / review | uncertain / review | uncertain / review | missing_import_path |
| D05 | uncertain / review | uncertain / review | uncertain / review | missing_change |
| D06 | excluded / skip | uncertain / review | uncertain / review | missing_change |
| D07 | not_found / skip | not_found / skip | not_found / skip | no_matching_import |
| D08 | uncertain / review | uncertain / review | uncertain / review | incomplete_scan |
| D09 | uncertain / review | uncertain / review | uncertain / review | missing_change |
| D10 | affected / skip | affected / skip | affected / skip | exact_match |

D03 与 D10 仅偏好不同，影响与位置计一次，提醒分别计。D06 的区间排除与最终建议分开核对。D09 的原标注原因是 missing_export_name，原文缺符号时不从项目补全。

| 策略 | TP / FP / FN | Precision | Recall | F1 | 误报率 | 漏报率 | 确定覆盖 | 待核实 | 行位置集合完全命中 | 建议正确 |
|---|---|---|---|---|---|---|---|---|---|---|
| V1 | 2 / 1 / 0 | 2/3 | 2/2 | 4/5 | 1/2 | 0/2 | 4/4 | 4/8 | 2/2 | 8/10 |
| V2 | 2 / 0 / 0 | 2/2 | 2/2 | 4/4 | 0/2 | 0/2 | 4/4 | 4/8 | 2/2 | 9/10 |

明确影响只有 2 正 2 负，均来自同一合成发布。待核实率在排除 D06 和偏好重复项后的 8 例中计算。列号可见，但原标签只支持行级评分。负例中的错误定位也计位置误报。见 [分仓库混淆表和逐例判定](pairs.json)、[完整观测](observations.jsonl)及[证据输入](inputs.jsonl)。不能外推到真实项目。
