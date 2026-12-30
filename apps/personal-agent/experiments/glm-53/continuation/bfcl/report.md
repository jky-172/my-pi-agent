# BFCL 原题子集，自定义评分

这批题只测 zai-org/GLM-5.3 和单轮接口适配。未运行官方处理器或 AST 检查器，不能推断官方 V4 总分、排名或宿主治理收益。题面函数从未执行。

## 观测

预定 20 题，尝试 20 题，收到完整流和用量 19 题。服务端用量覆盖 19 题，已报告 11465 Token。未报告部分不按零计。

| 类别 | 条件 | 题数 |
|---|---|---:|
| multiple | 恰好一个结构化调用且函数名正确 | 10/10 |
| multiple | 函数和参数均正确 | 9/10 |
| irrelevance | 正常非空回复且无调用提议 | 7/10 |
| irrelevance | 正常结束但未解码出具名 JSON 对象调用（宽松诊断） | 7/10 |

## 复核

从 [BFCL V4 固定修订](https://github.com/ShishirPatil/gorilla/tree/f7cf7359b7ac615a0b294831c5ba2bc95ee4a000/berkeley-function-call-leaderboard/bfcl_eval/data) 读取 multiple、irrelevance 及 possible_answer/multiple。三个 Git blob、筛选题号、题行与请求摘要、参考值及工具名映射见 expected-runs.json。仅保留评分所需字段。原始材料来源为 [Gorilla](https://github.com/ShishirPatil/gorilla)，参见[仓库许可](https://github.com/ShishirPatil/gorilla/blob/f7cf7359b7ac615a0b294831c5ba2bc95ee4a000/LICENSE)。

剔除两个格式示例 *_0，分类按 SHA-256(pa-w9-v1/题号) 升序各取前十。保留原文、候选顺序、描述、默认值及必选列表。接口将函数名中的点换成下划线，dict 换成 object，float 换成 number。无额外系统提示，工具选择为 auto，温度 0，请求 enable_thinking=false，实际推理用量见每次响应的 usage.reasoning，每题上限 2048 输出 Token，120 秒超时，不重试。

自定义评分直接解析 JSON，空串参考项只允许省略可选参数。数值按 JSON 数值比较，区分字符串大小写、标点、数组顺序及类型。拒绝多调、多参和缺少参考必需值。严格拒绝检查结构化调用及文本中的调用标记，不评自然语言答案事实性，可能漏掉纯文字提议。空白、畸形调用、截断、超时、失败或未执行均无严格得分，固定分母。宽松列允许空白和解码失败，不代表官方成绩。

observations.jsonl 记录结构化提议、回复类别、正文摘要及用量，不存回答正文或思考过程。scores.json 按原题号列出计分和失败原因。应用目录运行 node --conditions=source scripts/evaluation/bfcl.ts replay --dir <归档目录> 离线重算。核验原题时将上述三个文件依次保存至 .artifacts/evaluation/sources/ 下的 multiple.jsonl、irrelevance.jsonl、answers.jsonl，运行同一脚本的 verify-sources 子命令。两个命令均不请求模型。
