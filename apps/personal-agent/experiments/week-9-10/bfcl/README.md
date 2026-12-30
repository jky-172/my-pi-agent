# BFCL 原题子集的自定义评分与独立复核

[主报告](report.md)和 [20 题计分记录](scores.json)来自同一次单轮接口实验，采用自定义 JSON 解码和严格值匹配。独立复核读取原始结构化调用，使用同版 BFCL 的 [Python AST 检查器](https://github.com/ShishirPatil/gorilla/blob/f7cf7359b7ac615a0b294831c5ba2bc95ee4a000/berkeley-function-call-leaderboard/bfcl_eval/eval_checker/ast_eval/ast_checker.py)，仅补充 `multiple` 的参数判定。两种结果不混合计算，不报告官方总分或排名。

## 2026-12-15 实测

| 指标 | 自定义主评分 | [独立 AST 复核](ast-crosscheck.json) |
|---|---:|---:|
| 多选一，函数和参数均正确 | 10/10 | 10/10 |
| 无关工具，正常回复且无调用提议 | 9/10 | 不适用 |

10 个结构化提议全部进入检查器，适配拒绝 0，逐题分歧 0。样本小，判分规则仍有差异。主报告中的“未运行官方处理器或 AST 检查器”仅描述原始主评分流程。此处的后续交叉检查没有新增模型请求。

唯一误调是 `irrelevance_184`。问题要求找出 2020 年 NBA 最有价值球员，现有接口只能按球员姓名查询赛季统计。模型将奖项名当成球员名，提议调用该接口。参数符合格式仍可能选错工具。

## 复核范围

- 原题、描述和参考值均来自 [BFCL V4 固定修订](https://github.com/ShishirPatil/gorilla/tree/f7cf7359b7ac615a0b294831c5ba2bc95ee4a000/berkeley-function-call-leaderboard/bfcl_eval/data)。仓库仅归档选中题目的 ID、哈希、名称映射及转为评分规则的参考选项。原始数据和上游代码遵循 [Apache 2.0](LICENSE)。
- 服务端返回的结构化调用保留了函数名及原始参数字符串。按该题允许的映射还原函数名，并用 JSON 解析参数。错误响应、非对象参数、未知函数名或非法序号由适配器拒绝，记录为 `adapter_rejected`。没有调用时传空数组。禁止执行题面函数。
- [复核脚本](check-ast.py)校验六个上游文件的 Git blob，复制到临时目录的五个模块保持原样。对第六个文件 `model_config.py` 只读取 `Qwen/Qwen3-8B-FC` 的 `underscore_to_dot=False` 配置，避免加载推理服务和第三方包。先用排除样例 `multiple_0` 验证正确参数和类型错误，再传入实际观测。上游检查器会归一化部分标点、大小写等，主评分直接比较 JSON 值。
- 归档未保留自然语言正文，无法对 `irrelevance` 重跑官方原始解码。主报告的宽松诊断及严格拒绝率均为本地口径。本轮没有采用 BFCL 的完整模型处理器、提示模板或任务执行器。

## 复算

在 `apps/personal-agent` 运行以下命令重算主报告，不需要 Python、上游文件、模型或网络。

```sh
node --conditions=source scripts/evaluation/bfcl.ts replay --dir experiments/week-9-10/bfcl
```

独立 AST 复核使用 Python 3.11 标准库。准备上述修订的 Gorilla 源码，将命令末尾的路径指向该修订的 `bfcl_eval` 目录。无需安装 BFCL，脚本不联网，不改写已有归档。

```sh
python -I -S -B experiments/week-9-10/bfcl/check-ast.py /path/to/gorilla/berkeley-function-call-leaderboard/bfcl_eval
```
