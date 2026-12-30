# npm P0 第 3–5 天验收

2026-12-19，开发样本。**工程链路有条件通过，真实模型生成可信报告的验收未通过。** 可进入第 6–8 天静态分析开发。真实任务的正确演示是展示一次有据可查的拒绝。不能把它当成完成影响判断的成功案例。

| 验收项 | 观测与判定 |
| --- | --- |
| 真实输入 | 2 个固定提交完整项目，1 个 Pi 节选。2/2 完整项目读出根声明与锁版本。主例提交、清单摘要、锁摘要、旧版本、目标 Release ID 与上轮登记全部一致 |
| 在线模型 | 1 个任务，3 次 HTTP 200，3 条自主工具调用，5 条候选。支付接口无账单回执，按用量估算约 0.014234 元 |
| 证据核验 | 5 条行引用可定位，整份审阅不合法，0 条进入正式报告。没有可计算的逐条正确率。真实模型正式报告 0/1，下游影响未确认 |
| 断网复算 | 3 份 Faux 报告全字段相同。真实任务重算出相同的拒绝原因、查询结果和覆盖缺口。4/4 终态一致，不是 4 份成功报告 |
| 工程检查 | 根目录和应用检查退出码均为 0。工具 94、Agent 102、治理 42、上轮 8、本轮 8，共 254/254 通过。详见 [测试记录](tests.json) |

## 最短演示

在仓库根目录运行。第一条展示真实候选、逐行原文、查询和拒绝。第二条展示有完整报告可比较的替身路径。

~~~powershell
$entry = "apps/personal-agent/scripts/npm-p0/project.ts"
node --conditions=source $entry replay go-flash
node --conditions=source $entry replay go-public
~~~

[命令清单](commands.txt)区分实跑、原库恢复和新采集。运行环境、授权清单、模型配置和代码摘要见 [manifest.json](manifest.json)。[evidence.json](evidence.json)提供按任务的汇总、逐份 Release 快照引用、正文摘要、提交时间和复算结果。[trace.jsonl](trace.jsonl)按任务保留事件顺序。各任务 events.jsonl 另存分页字段投影。时间为 UTC。每个 ID 一个 SQLite 会话，taskId 只在该会话内唯一，跨会话用 analysisId 和 traceId 区分。

## 第 3 天　授权、采集与任务冻结

[项目授权](../../../scripts/npm-p0/projects.ts)固定仓库、完整提交、包、目标、两个文件摘要。GitHub codeload HTTPS 不跟随重定向，限制下载大小。Python 标准库[解包器](../../../scripts/npm-p0/source.py)检查 ZIP 注释中的 SHA、仓库根前缀、路径、普通文件类型、条目数和展开上限。全新临时目录逐文件独占写入，记录每个文件的 SHA-256，采集后删除临时树。保留现有 captureProject 所需的内容寻址快照，不打包工作区。未运行目标安装脚本、测试或业务代码。来源保证依赖 GitHub HTTPS、归档元数据及预登记摘要，未独立验签整个 Git 对象图。

| 任务及来源 | 完整归档 → 业务快照 | 根依赖与目标 | Release 观测 |
| --- | --- | --- | --- |
| [go-public](faux/go-public/run.json) 和 [go-flash](live/go-flash/run.json) | 108 文件 → 清单、锁、14 TS。未写入快照的 92 个为 JS 5、只查配置 1、其他 86 | dependencies.semver 声明 ^7.5.4，v3 锁 packages["node_modules/semver"].version = 7.5.4，拟升级 7.7.2 | 各 1 页 29 条，排除区间外 22，入选 7，非空 7，无下一页 |
| [js-public](faux/js-public/run.json) | 32 文件 → 清单与锁。跳过 JS 10、其他 20。TS 0 | dependencies.glob 声明 ^8.1.0，v3 锁 packages["node_modules/glob"].version = 8.1.0，目标 10.3.3 | 1 页 10 条全部区间外。存在 [v10.3.3 标签](https://api.github.com/repos/isaacs/node-glob/git/ref/tags/v10.3.3)，没有目标 Release，记录 no_release_evidence 和 missing_target |
| [pi-offline，D09](faux/pi-offline/run.json) | 原节选，1 TS、v3 锁节选与元数据，完整文件总数未知 | yaml 2.9.0 → 2.9.1，无法从节选证明根声明 | 1 份离线正文，unverified_collection，不计线上采集 |

[setup-go 固定提交](https://github.com/actions/setup-go/tree/0c52d547c9bc32b1aa3301fd7a9cb496313a4491)两次采集 ZIP 摘要均为 6bd2285fc55fc0ed9f9cc187a7d3a9d98563f05e1f8e6023b97519c2b6629205，项目快照均为 [76f89cca…](live/go-flash/snapshots/76f89cca4c25ab63e8d4533b5296a82d09fc103907042e34901244819675441a.json)。[js-wacz 旧提交](https://github.com/harvard-lil/js-wacz/tree/167febc84b6183c4c971e5aec743e79406a4f847)的快照为 [1622c7f7…](faux/js-public/snapshots/1622c7f70a745a68471792d9fed51ec6f2eae62e780d27d773915e49c8319064.json)。旧版本由 readDependency 从快照读取，再与[候选登记](../days-1-2/candidates.jsonl)对照。

[上游登记](../../../src/tools/protocol.ts)采用 npm 元数据中的 npm/node-semver 与 isaacs/node-glob，version 标签支持 v 前缀或裸稳定版。githubReleases 和 fetchReleaseRange 按 (锁定版本, 目标版本] 过滤。两次 semver 分页响应摘要相同。所有真实输入均保留 versionHistory=unverified，分页走完不能排除未创建或已删除的 Release。

| 引用 | 版本与发布 ID | 完整字符 → 模型可见字符 | 真实任务快照前缀 |
| --- | --- | --- | --- |
| r1 | [7.6.0](https://github.com/npm/node-semver/releases/tag/v7.6.0) 139960696 | 3109 → 1170 | 0e3f29b7c3 |
| r2 | [7.6.1](https://github.com/npm/node-semver/releases/tag/v7.6.1) 154614816 | 2286 → 1170 | d8505eec5e |
| r3 | [7.6.2](https://github.com/npm/node-semver/releases/tag/v7.6.2) 154971053 | 311 → 311 | 56c4262d9e |
| r4 | [7.6.3](https://github.com/npm/node-semver/releases/tag/v7.6.3) 165737023 | 516 → 516 | d6bea1ee9d |
| r5 | [7.7.0](https://github.com/npm/node-semver/releases/tag/v7.7.0) 197413072 | 1868 → 1170 | 6ca9e4f7c6 |
| r6 | [7.7.1](https://github.com/npm/node-semver/releases/tag/v7.7.1) 198201386 | 308 → 308 | 54334102f7 |
| r7 | [7.7.2](https://github.com/npm/node-semver/releases/tag/v7.7.2) 218049589 | 976 → 976 | fbe006bb5f |

加入授权项目只需在 grants 添加下列结构并在 upstreams 登记经核实的上游。示例为占位，不授予付费权限。

~~~ts
{ kind: "project", projectId: "sample", repo: "org/sample", sha: "<40位提交>",
  packageName: "lib", targetVersion: "2.0.0", manifest: "<清单SHA256>", lock: "<锁SHA256>" }
{ packageName: "lib", repository: "org/lib", tag: "version" }
~~~

## 第 4 天　谁做了什么

[会话入口](../../../scripts/npm-p0/session.ts)通过 withAgent、requireManualSession、submitAnalysis 和原恢复接口使用 Pi Durable。prepared 模式把必需且确定的两项读取交给宿主，避免模型猜旧版本或消耗两轮发现输入。Pi Agent Core 负责模型循环、工具校验、调用及终答。模型可选择符号和有原文依据的入口，无法指定目录、URL、身份、模型、授权或预算。模型仅见公开摘录及受限摘要，终答轮不带工具声明或下游定位。密钥仅由 siliconFlow 适配器读取。归档无本机路径、凭据、请求头或完整请求体。冻结的公开 TS 测试源码原样保留了上游自己的虚拟路径字面量。

| ID | 宿主预取 / 模型工具 / 工具结果复用 | 模型轮次 / 真实 POST | 源码 GET / 发布 GET / 核价 GET | Token | 任务耗时 | 终态 |
| --- | --- | --- | --- | --- | --- | --- |
| go-public | 2 / 0 / 0 | 1 / 0 | 14 / 1 / 0 | 不适用 | 1.196 s | uncertain，missing_release_review |
| js-public | 2 / 0 / 0 | 1 / 0 | 6 / 1 / 0 | 不适用 | 0.723 s | uncertain，no_release_evidence |
| pi-offline | 2 / 0 / 0 | 1 / 0 | 0 / 0 / 0 | 不适用 | 0.313 s | uncertain，missing_change |
| go-flash | 2 / 3 / 0 | 3 / 3 | 1 / 1 / 1 | 12,484 | 60.760 s | failed，invalid_release_review，没有影响报告 |

耗时从 Durable 创建时间至最终 committed 或 failed 事件，不含下载、核价和导出。GET 按入口实际尝试累计，包含握手失败，不代表每次都到达远端，排查工具和独立预检不计入任务。Faux 只回报完整可见的 ref 和空提案，仅验证装配、核验及恢复。另做的索引诊断不计模型查询。真实任务第三方 HTTP 回执和供应商用量可在 [events.jsonl](live/go-flash/events.jsonl) 与 [journal](live/go-flash/run.json) 交叉核对。

1. 07:48:23 UTC 完成[费率复核](https://www.siliconflow.cn/pricing)，冻结 SiliconFlow zai-org/GLM-5.3-Flash、optimized、upgrade-4、semantic、clauses-8。上限 4 次模型、8 次工具含预取、单次输出 2048、任务 300 秒。模型请求不自动重试，不回退 Faux。
2. 07:48:24 第一轮发送，模型自主选择 coerce、diff、inc。3 次 find_symbol_usage 均有授权与参数摘要，对应 queries/0 至 queries/2。每次结果为 0 命中，覆盖均为 incomplete，原因是 namespace_import 和 tsconfig_alias。同一索引复用，3 个不同查询没有复用同一条结果。人工查见 [installer.ts 第 4 行](https://github.com/actions/setup-go/blob/0c52d547c9bc32b1aa3301fd7a9cb496313a4491/src/installer.ts#L4) 和 [main.ts 第 4 行](https://github.com/actions/setup-go/blob/0c52d547c9bc32b1aa3301fd7a9cb496313a4491/src/main.ts#L4) 使用命名空间导入。不能据此断言调用了某个成员，也不能说无影响。
3. 07:48:47 第二轮没有追加查询。07:48:56 宿主切换到结构化终答。07:49:24 保存候选并拒绝。9374 字符超过 8192 总预算，[摘录逻辑](../../../src/agent/context.ts)给每份最多 1170 字符，实际展示 5621。模型把全部 7 个 ref 填入 reviewed，r1、r2、r5 只有前缀。[行证据核验](../../../src/agent/line-evidence.ts)在整份审阅校验时停止，未进入 clauses-8 逐条接受或影响判定。没有删除错误 ref 再算一次。

| 候选与原文行 | 人工回看，可用 replay 查看完整行 | 限制 |
| --- | --- | --- |
| coerce，r1 L5 | 保留预发布和构建部分，原文归在 Features | 未证明破坏性，正文截断 |
| diff，r5 L5 | 修正预发布到稳定版的差异计算 | 正文截断，无导入路径 |
| inc，r5 L6 | 增加标识符检查 | 正文截断，无导入路径 |
| inc，r6 L3 | 完整捕获预发布标识符 | 可定位行为修复，无导入路径 |
| prerelease，r7 L4 | 说明以数字开头的预发布标识符 | 未明确同名导出，模型未查该名称 |

5 条均标为 behavior，importPath 均为空。未给候选单独判真。D09 的定向测试另查 parse 命中 1 处，原文仅提递归合并和引号解析，不能靠下游同名导入补出上游路径。js-wacz 没有模型查询，定向扫描器诊断为 no_typescript_sources。三种情形与完整扫描没有命中应分别展示。

三轮输入/输出依次为 3633/601、3789/336、2939/1186。合计输入 10361，缓存 0，输出 2123 已含推理 1904。每百万 Token 输入 0.8 元、缓存输入 0.23 元、输出 2.8 元，逐轮向上取整至微元共 14234 微元。真实扣款未知。每次保守预留 149914 微元，4 次不超过 0.599656 元。本次 3 个用量回执，未知占额 0。授权限一个任务，剩余请求上限不构成新任务授权。

## 第 5 天　恢复与复算

- 原库位于应用的 .artifacts/npm-p0/task-请求ID，保留 SQLite、binding 和快照。先核对当前清单，再校验原输入、模型、工具上限、文件及发布摘要。重复 go-public 未新增任务，4 次 resume 返回原终态。发布提交后和模型预留后分别让子进程直接退出，再打开真实 SQLite。两个恢复分支均未再次拉取，原截止时间不变。预留中断的轨迹为 unknown → stop，旧占额保留。撤权后阻断恢复。外部计费没有恰好一次保证。
- [复算器](../../../scripts/npm-p0/recompute.ts)先验证任务摘要、授权、版本、快照来源，从清单和锁重算依赖。在线任务保持 maxPages=10，从归档页字段重筛稳定版本、覆盖和原文，节选才走离线分支。按已授权查询重新构建索引、比较覆盖与位置，再解析模型响应。合法提案走原 verifyCandidate、verifyUsage 和 assessImpact，重建报告逐字段比较。失败实录复算到同一停止点，展示拒绝行及工具事实，保留 report=null。
- [新增测试](../../../test/npm-p0-live.test.ts)拦截全局 fetch，读取真实归档时 GitHub 和供应商调用均为 0。另用 Node 文件只读权限跑完 4 份。副本篡改正文、候选引用、判定均遭拒绝，更新摘要后错误判定仍触发 semantic_mismatch，错误校验器版本也被拒绝。缺目标、空正文、限流、分页不全、模型超时、非法结构和越权参数有定向覆盖。没有把合成输入计入真实样本。
- 不可复算的部分包括原站当时是否返回了其他数据、原始 HTTP 字节与完整 ZIP 的再生成、采集时刻、模型随机选择、Token 与账单。摘要可发现损坏，不能抵抗整体替换归档与校验清单。重新采集会改变时间戳与快照引用。回放需保留原件。

## 失败记录与工程评价

早期下载发生 TLS 重置，入口记录主例 12 次、对照 4 次传输失败。连通恢复后两个 ZIP 首次均被严格模式校验拦截。排查发现 GitHub 对普通文件使用 DOS 元数据、Unix mode 为 0。增加这一明确格式后重取通过，仍拒绝链接和来源不符。初始合成 ZIP 在 Windows 管道直接写入时偏移错误，改用内存缓冲。恢复测试最初误把终态连续重启次数当作历史重启数，改为核对恢复时记录、跨进程执行 ID 和保留的预算。工具测试初次受沙箱 EPERM 限制，改在沙箱外用相同测试验证链接拒绝。只读试验初次仅允许当前目录，祖先目录检查被阻止，放开读取、继续禁写后通过。

[上一阶段](../days-1-2/report.md)独立执行的 js-wacz 旧版 4 次通过、升级版 4 次加载失败、参考修复 2 次恢复。两批合计仍只有一个已知案例。B/C 提交、PR、失败位置与修复未提供给本轮模型。setup-go 是拟议升级，没有执行升级后验证。未读取正式留出集，不报告准确率。

**交付评价。** 可追溯性和恢复验证达到本阶段目标，真实长发布区间的模型输出可靠性未达标。最先要修的是摘录与审阅契约不一致，可以离线验证在终答时明确标识可完整审阅的引用、按剩余容量分配正文。保持截断不可算完整审阅的规则。若需验证真实模型改进，须另开实验、重新授权。未改工作台、提醒策略或开发后续功能。

**第 6–8 天。** 可复用 setup-go 固定 SHA、清单、锁、7 份发布、3 次查询和命名空间缺口，js-wacz 的旧提交、锁和 JS 覆盖缺口，以及 D09 缺路径对照。JS 文件须从固定提交重新取得，现有快照不包含它们。模型拒绝样本可作回归，不能充当已验证变更标签。

## 90 秒面试讲解

我做的是一个 npm 直接依赖升级分析助手。比如有人想把 setup-go 的 semver 升到 7.7.2，我先让宿主从固定提交的锁文件读到 7.5.4，再按区间找到 7 份真实发布说明。这两步每次都需要，预取能省下模型探索轮次，也让旧版本和来源可查。Pi Agent Core 负责模型和工具循环，Pi Durable 负责 SQLite 检查点。我实现了项目授权、固定提交采集、受限接入、证据归档和断网复算。

这次模型自己查了 coerce、diff 和 inc。三个查询都没命中，但项目用了命名空间导入，扫描不完整，所以不能说升级安全。模型还提交了 5 条候选，把 3 份只读到前半段的说明标成了完整审阅。程序拒绝了整份输出。我保留这次失败，断网后从锁文件、发布原文、提案和查询重新计算，复现了同一拒绝。为证明复算确实有用，我还在副本中改了结论并重算文件摘要，业务校验仍能发现错误。这个实验说明了什么时候证据足够，什么时候系统必须停下来。

## 简历表述

基于 Pi Agent Core 与 Pi Durable 实现 npm 升级分析 CLI，接入 2 个固定提交的真实项目，完成 Release 取证、SQLite 中断恢复与离线证据复算，复现 3 份替身报告和 1 次真实模型审阅失败，通过篡改测试验证结论可核查。
