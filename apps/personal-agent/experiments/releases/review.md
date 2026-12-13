# Execa 开发样本复核记录

2026-12-13，项目所有者提供人工复核意见。AI 初审和人工结论分列记录。**复核后纳入 10 项，另有 1 处待定，暂不计入。** 本记录独立于 [rules-1 报告](report.md) 和 [机器输出](changes.json)，重跑不会覆盖人工意见。

| 来源 | 候选数 | path_verified | symbol_only | insufficient | 零候选发布 |
| --- | ---: | ---: | ---: | ---: | ---: |
| rules-1 原始输出 | 10 | 0 | 0 | 10 | 3 |
| 本轮人工复核 | 10 | 0 | 2 | 8 | 3 |

AI 初审标出的 3 处疑似漏提中，人工确认 1 处，排除 2 处。另确认误提 1 处、改级 1 处。候选总数相同，具体条目有变化。两组均无路径确认项，观察到的错误路径升级为 0，尚无法验证识别错误路径的能力。

## 复核口径

按[快照](snapshot.json)中每条 `rawBody` 的行号定位，从 1 起算，包含空行。只依据原文，不展开链接、PR 或提交，也不用下游项目的导入补全路径。

1. **先决定是否纳入。** 本批保留选项、输入输出及同步方法的明确行为变化。两条 Windows 参数转义修复按平台修复排除。是否位于行为变化小节不能单独决定取舍。
2. **再判断证据。** 原文将具体变化、顶层导出名和完整导入路径明确关联，才能判为 `path_verified`。明确点名变化的导出但缺路径，记为 `symbol_only / missing_import_path`。已纳入的变化若缺导出名，记为 `insufficient / missing_export_name`。选项、实例方法、文件名及运行时上下文不能充当顶层导出。

## 逐项核对与补录

原始 10 项均为 `other / insufficient / missing_export_name`。下表的“保留”沿用原等级和原因。两项 `symbol_only` 都缺导入路径。

| 原文位置 | AI 初审 | 人工结论 | 原文依据 |
| --- | --- | --- | --- |
| [v10.2.0](https://github.com/sindresorhus/execa/releases/tag/v10.2.0) L5 | 选项变化 | 保留 | 超出 `maxBuffer` 后以 `killSignal` 终止进程。两者都是选项，`docs/api.md` 是文档。 |
| v10.2.0 L6 | 同步输出限制 | 保留 | `maxBuffer: 0` 开始限制同步输出，未指明具体方法。 |
| v10.2.0 L7 | 分级边界 | 改级为 `symbol_only` | `$` 是原文明确点名的调用对象。显式设为 `undefined` 的选项改用其默认值。 |
| v10.2.0 L16 | 疑似漏提 1 | 补录为 `symbol_only` | 当前进程使用 `--print` 时，`execaNode()` 原先没有运行文件。导出名记为 `execaNode`。 |
| [v10.1.0](https://github.com/sindresorhus/execa/releases/tag/v10.1.0) L5 | 环境继承变化 | 保留 | `extendEnv: false` 且未传 `env` 时不再继承 `process.env`，没有点名导出。 |
| v10.1.0 L6 | 疑似误提 | 删除 | Windows 批处理参数转义属于平台修复，`.cmd`、`.bat` 和 PR 编号均不能证明导出。 |
| v10.1.0 L7 | 参数校验 | 保留 | 非法 `stdio` 开始抛错，只描述传入值。 |
| v10.1.0 L8 | 文件输入输出 | 保留 | 同一文件作输入输出时抛错，未点名导出。文件路径与导入路径无关。 |
| v10.1.0 L9 | 同步方法限制 | 保留 | 按文件描述符限制 `maxBuffer`，缺具体方法名。 |
| v10.1.0 L10 | 同步方法抛错 | 保留 | `signal` 是选项，未指明收到选项时抛错的具体方法。 |
| v10.1.0 L11 | 同步写入变化 | 保留 | 写入原始字节，未点名具体方法。 |

## 反向核对与未决项

- [v10.2.1](https://github.com/sindresorhus/execa/releases/tag/v10.2.1) 零候选。L1 为 `exactOptionalPropertyTypes` 兼容修复，不补录。
- v10.2.0 L11–15 的异常和流处理修复、L20–24 的类型修复维持不入选。L16 已单列补录。
- [v10.1.1](https://github.com/sindresorhus/execa/releases/tag/v10.1.1) 当前零候选。疑似漏提 2（L3）不成立，错误类型参数被忽略或转换的描述未点名具体导出。
- **待定，暂不补录**。v10.1.1 L8 点名 `parseCommandString()` 和 `execaNode()`，只提到边界情况，没有说明具体改变了什么。该行不计入已确认的漏提或排除项。
- v10.1.0 L15–27 保持不入选。L15 的 `subprocess.kill()` 是实例方法，L24 未说明 `killDescendants` 的导出关系。
- [v10.0.1](https://github.com/sindresorhus/execa/releases/tag/v10.0.1) 零候选。疑似漏提 3（L1）不成立，`preferLocal` 是选项，Windows 转义修复与 v10.1.0 L6 同样排除。

**原文核对补注（AI）**。v10.2.0 L21、L24 分别出现 `execa(options)` 和 `execaNode()`，v10.1.1 L1 也出现 `execaNode()`。这三条类型修复本轮未纳入，不能概括为“没有点名函数”。本次取舍不自动扩展为排除所有类型变化的规则。

## 使用限制

未发现将文档、选项、文件名、跨段文字或下游用法当作路径证据的情况。`$` 和 `execaNode` 只能用于查询同名候选位置，项目影响仍为 `uncertain`。本记录只复核上游文本，未核实下游升级区间和项目导入，不能作为[正式项目影响标签](../../../../docs/annotation-spec.md)。
