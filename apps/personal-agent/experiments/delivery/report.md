# 第 8 周交付验收

2026-12-15 · Windows x64 · 本地单实例 MVP · [机器可读结果](results.json) · [命令输出](commands.txt) · [40 项能力](inventory.md) · [历史指标复核](metrics.md)

| 判断 | 结论 | 可独立核对的依据 |
| --- | --- | --- |
| 核心产品演示 | 通过 | [同一份产品记录](product.json)覆盖 A–F、同库重开与第二个空目录。证据来自真实业务任务和浏览器，本地模型响应与上游发布使用固定样例 |
| 工程可靠性演示 | 通过 | 单实例守卫 14/14，核心注入 15/15，F03 先查原库再恢复，最终矩阵 61/61。历史与本次各自复算 |
| 可复现交付 | 通过，限所测环境和完整候选文件 | 独立克隆安装、工作区构建、启动、浏览器验收、源码摘要与交付文档检查通过。第 8 周改动尚未提交，单独克隆旧 HEAD 只能得到旧入口 |

## 开发前审查

| 视角与问题 | 审查时的状态 | 影响 | 优先级 | 本周处理 |
| --- | --- | --- | --- | --- |
| 面试官看首页 | 还在介绍设计与早期探针 | 看不到完整产品、故障实验和应用贡献 | P0 | 用同名导入、真实报告、Pi 分工和可复算数字重写入口 |
| 初次安装 | 工作区已有依赖和构建，文档主要介绍动态目录 | 无法判断新克隆需要哪些网络资源与产物 | P0 | 分开验证普通构建与固定修订，推荐仓库现有的固定目录机制 |
| 关闭浏览器后操作 | 命令提示发布已加入，无法从终端判断任务是否结算 | 操作者可能在上一个任务完成前注入下一条发布 | P0 | 复用已提交事件打印任务号，补充端口冲突诊断和端到端测试 |
| 工程复核 | F03 有断言，输入、恢复前状态和成本分散 | 单看终态无法排除半提交，旧实验与新跑容易混算 | P0 | 输出六步实测结果，保留调度前取样、原始记录和分母 |
| 开发者复现实验 | 部分旧命令会写入固定归档，阶段文档分散 | 有覆盖历史记录的风险 | P1 | 区分只读复算与重新运行，重排[开发手册](../../README.md)，保留历史报告 |

除交付材料外，仅调整应用层终端输出、[F03 展示](../../scripts/reliability/walkthrough.ts)、[交付测试](../../test/delivery.test.ts)和 npm 入口。未调整任务、授权、预算、调度、数据结构、Pi 内核或依赖。最初方案与实际能力差异见[盘点](inventory.md)。

## 两次独立安装

两份 `git clone --no-hardlinks` 均来自提交 `c3ea9aba53823939cc6a2b389b1694b992969cd2`，路径含中文和空格。每份克隆都保留独立 Git 元数据，安装前无 `node_modules`、工作区构建、模型目录数据、工作台资产或业务库。两份均从根目录执行 `npm ci --ignore-scripts`，未复制开发目录的辅助文件。使用本机 npm 配置及可能已有的下载缓存，registry 为 `https://registry.npmmirror.com`。只验证新克隆，不声称在全新操作系统或空 npm 缓存验证过。

| 环境 | 文件与步骤 | 实际结果 |
| --- | --- | --- |
| A 已提交版 | 仅上述提交。`npm run build` → 应用检查 → `build:web` → 默认 `demo:workbench` | 缺少目录时在线获取 models.dev、NVIDIA、OpenRouter、Vercel、Radius 等数据，完成构建。默认目录新建，启动可访问，退出后 Git 工作区干净 |
| B 第 8 周候选 | 同一提交，显式加入下列文件。`node scripts/update-model-catalog-pin.mjs --hydrate-only` → `npm run build:offline` → 应用检查 → `build:web` → 指定新目录启动 | 修订哈希通过，两个克隆的工作区链接均指向各自本地包，`packages/ai/dist/utils` 各有 30 个 JS 产物。固定 4317 和自动分配均可用 |
| 同一主机 | Windows 内核 10.0.26300 x64，PowerShell 7.7.0，Git 2.32.0.windows.1，Node.js v24.23.0，npm 11.21.3，内置 SQLite 3.54.1 | 浏览器 Chrome 159.0.8154.59，独立配置。环境未要求模型或 GitHub 凭据。工作台只监听本机回环 |
| 一致性 | 根锁 SHA-256 `4129c729056b96f186594e3dd78a8e72356e7f224ac5d47ced044b5446f54aad` | 开发目录、A、B 一致。Durable 1.8.0，入口 `packages/durable/src/index.ts`，树 `b20f3f2b9571f2aeadb931a5757940ab31f26b45` |
| 模型目录 | [固定修订](../../../../nix/model-catalog.json) `sha256-b7931392251e02041c4bfcdd20ef30147a123104a3ec553a446a13f1b0c125a2` | 首次安装与准备目录需要网络，完成构建后产品和恢复演示只用固定数据与本地响应。未做物理断网测试 |

B 中的可执行改动只有 [package.json](../../package.json) 的脚本、[workbench.ts](../../scripts/workbench.ts)、[walkthrough.ts](../../scripts/reliability/walkthrough.ts)、[delivery.test.ts](../../test/delivery.test.ts)。依赖元数据与锁文件未变。安装前放入脚本入口和工作台，运行测试前补齐其余代码。最后加强了反馈字段断言及测试进程超时清理，再重跑交付、检查和可靠性。按 [runner](../../scripts/reliability/runner.ts) 的文件范围和顺序核对工作区与 B 的 173 个文件，最终摘要为 `d57853fd77e8947b5d24f4883e2a940b238b6e9a3dc7910c15feaff59a3bfd2f`。文档和截图另行复制核对，不影响此摘要。

### 环境异常与重试

- 第一次受限环境本地克隆在 Git 的 `sh.exe` 报 `NtCreateDirectoryObject`、`0xC0000022`，允许本地克隆所需的进程权限后成功。两次安装均出现 p4 要求 Node ≥26.3.1 的 `EBADENGINE` 警告，以及 `prebuild-install@7.1.3`、`node-domexception@1.0.0` 弃用提示。未降级依赖，未测试 p4。Personal Agent 声明的最低 Node 22.19.0 本轮也未实测。
- A 首次从另一个执行会话访问回环地址未成功，出现超时或拒绝连接，工作台 `stop` 退出 0。不能凭启动横幅判定 HTTP 已通过。改由同一父进程启动 npm 并请求页面、CSS、JS 和四个只读接口，A、B 的 7 项均为 200。另由独立浏览器验证 B。前两次异常仅留诊断摘要，成功重试记录见 [a-smoke 与 b-smoke](commands.txt)。
- B 另用监听中的端口验证 `start:web` 拒绝并给出端口提示，改传 0 后访问成功。占用期间同目录启动第二个进程，按预期退出 1。守卫、工具和无头浏览器测试在具备本地进程与目录链接权限的环境执行。未操作已有业务库。

## D01–D16 验收表

A、B 指上面的克隆，与开发夹具项目 A/B 分开。状态可为 `passed`、`failed`、`blocked`、`not_run`。本轮 16 项通过，其余各 0。每项的证据清单与未通过原因字段见 [results.json](results.json)。

| 编号 | 环境 | 操作 | 预期 | 实得 | 状态 | 证据 |
| --- | --- | --- | --- | --- | --- | --- |
| D01 干净安装 | A、B | 各从完整本地克隆按锁安装 | 独立依赖可用 | 各安装 339 包，锁文件一致，另有 p4 引擎警告 | passed | [证据](commands.txt) |
| D02 工作区构建 | A、B | A 普通构建，B 固定目录后离线构建。两边均单独构建 Web | 依赖、静态资源可用 | 工作区链接、Pi AI 工具产物、Web 脚本可加载 | passed | [证据](commands.txt) |
| D03 Durable 基线 | A、B | 应用检查及 check:baseline | 冻结版本、入口和 Git 树通过 | 1.8.0、本地源码入口、b20f3f2b…，Durable 无改动 | passed | [证据](commands.txt) · [对照](walkthrough/manifest.json) |
| D04 全新目录 | A、B | demo:workbench 启动，读取页面、资源和 API | 自动准备且无历史任务 | 7 个请求均 200，任务、订阅、提醒为空。stop 退出 0 | passed | [证据](commands.txt) · [对照](screenshots/request.png) |
| D05 即时分析 | B | 项目 B、A 先后提交相同升级请求 | 区分子路径与主入口 | #10 命中别名，#13 同名异路径，均有报告 | passed | [证据](screenshots/report.png) · [对照](screenshots/different-path.png) · [记录](product.json) |
| D06 证据展示 | B | 核对页面文本、接口与运行详情 | 能定位原句、文件及行号 | 发布 200，入口 example-sdk/legacy，parseLegacy 位于 src/index.ts 第 1 行第 10 列 | passed | [证据](screenshots/trace.png) · [对照](screenshots/report.png) |
| D07 订阅确认 | B | 发送长期委托，确认前后查订阅 | 仅确认后生效 | 0 → 1，B 仅提醒高影响移除，规则 V1 | passed | [证据](screenshots/confirm.png) · [对照](product.json) |
| D08 浏览器离线 | B | 关闭浏览器后从终端输入 release，等结算再读 | 服务独立推进 | #19 已提交报告，等待期没有 HTTP 查询 | passed | [证据](product.json) · [对照](../../test/delivery.test.ts) |
| D09 提醒与过滤 | B | 查看收件箱，比较 release 和 breaking | 仅规则匹配时提醒 | 200 通知 1 条。210 确认影响，规则不符，仅留报告 | passed | [证据](screenshots/inbox.png) · [对照](screenshots/filtered.png) |
| D10 待核实 | B | 输入 review 后从待核实打开任务 | 弱证据单列 | #26 缺完整路径，待核实 1 条，确认提醒总数仍为 1 | passed | [证据](screenshots/pending.png) · [对照](product.json) |
| D11 用户反馈 | B | 从 #19 发送模拟纠正，保存并回查 | 可追溯，原判断和偏好不变 | report-19、原话、任务、规则与策略版本一致，回放引用完整 | passed | [证据](screenshots/saved.png) · [对照](product.json) |
| D12 重启读回 | B | stop 后同目录重开，再换空目录 | 同库记录保持，新库隔离 | 5 任务、5 报告、1 订阅、1 提醒、1 待核实、1 反馈一致。新目录六类均空 | passed | [证据](product.json) |
| D13 强杀恢复 | B | F03 事务内强杀，重开后先查再续跑 | 原任务唯一且无半成品 | #12 仅重做 finalize，报告和提醒各 0 → 1，恢复 1 次 | passed | [证据](walkthrough/results.json) · [对照](walkthrough/trace.png) |
| D14 历史复算 | B | report:reliability 并对比封存汇总 | 计划、运行及指标一致 | 107 行一致。61/61，强杀 53 次，自动恢复 45/45 | passed | [证据](metrics.md) · [对照](../reliability/regression/measurements.md) · [记录](commands.txt) |
| D15 README 入口 | A、B | 运行快速启动、分步构建、演示、验收、只读复算及定向测试 | 主要入口可执行 | 固定与随机端口均可用。占用时提示换端口。同目录第二实例被拒绝 | passed | [证据](commands.txt) |
| D16 文档与图片 | B | 查交付文档的本地文件、锚点、行号和图片，渲染根图及架构四图 | 无断链、图片可读 | 11 篇文档的 591 处本地引用全部可解析，14 张浏览器截图可读，5 张 Mermaid 图本地渲染通过 | passed | [证据](links.json) · [对照](screenshots/trace.png) · [记录](walkthrough/trace.png) |

## 怎样复核

工作区准备好后，在仓库根目录逐条执行。前三条生成新批次。后三条只读核对指定记录。

```powershell
npm run verify:delivery --workspace apps/personal-agent
npm run demo:reliability --workspace apps/personal-agent -- --group walkthrough
npm run demo:reliability --workspace apps/personal-agent
npm run report:reliability --workspace apps/personal-agent
npm run report:reliability --workspace apps/personal-agent -- --dir experiments/delivery/core
npm run report:reliability --workspace apps/personal-agent -- --dir experiments/delivery/regression
```

[浏览器产品记录](product.json)原样保存。即时分析 #10、#13 之后，浏览器退出。测试在每次注入到对应结算之间不查询 HTTP，读取回执来自服务标准输出。后台 #19 提醒、#23 跳过、#26 待核实。重新开浏览器后提交一条模拟纠正，原报告判断仍为受影响。`beforeStop` 和 `afterRestart` 六类业务记录一致，订阅仅比较稳定配置，排除每次定时检查都会改变的时间与尝试字段。`fresh` 中所有数组为空。

[F03 独立演示](walkthrough/results.json)使用另一份库。任务 #12 对应订阅 `04f46380-c48e-4386-8af1-0e3f88449073`、发布 200、规则 V1。PID 33680 在 `report_drafted` 被 `SIGKILL` 终止。PID 33368 可写重开原库，调度仍暂停。原任务处于 `pending / finalize`，五项证据保留，正式报告与提醒均为 0。只续跑 `finalize` 后任务成功，生成 `report-12` 和 `notification-12` 各一份。新增业务工具和 Faux 请求均 0，调度另补查 1 页。从启动到可查 2061.5 ms。随后浏览器核对[恢复轨迹](walkthrough/trace.png)和反馈。旧进程未刷出的遥测可能缺失，恢复次数 1 来自业务执行记录。

### 按批次统计

| 批次 | 计划与结果 | 精确强杀 | 恢复组 | 重启至可查中位数 | F07 重复读取 |
| --- | --- | --- | --- | --- | --- |
| [第 7 周最终归档](../reliability/regression/results.json)，本周只读复算 | 61/61 | 53 | 45/45 | 2404.91 ms | 13 → 0 |
| [本周初跑](preliminary/results.json) · [计划](preliminary/manifest.json)，测试断言补强前 | 61/61 | 53 | 45/45 | 2111.22 ms | 13 → 0 |
| [本周最终矩阵](regression/results.json) · [计划](regression/manifest.json) · [汇总](regression/measurements.md) | 61/61 | 53 | 45/45 | 2046.36 ms | 13 → 0 |
| [本周独立核心](core/results.json) · [计划](core/manifest.json) | 15/15 | 15 | 15/15 | 3999.28 ms | 不适用 |
| [本周独立 F03](walkthrough/results.json) · [计划](walkthrough/manifest.json) | 1/1 | 1 | 1/1 | 单次 2061.5 ms | 不适用 |

两轮新矩阵是同一计划的重复运行。只用最终一轮作本周验收。初跑记录和终端输出单列，未与核心或演示相加。每个完整矩阵另含 11 个安全停止或拒绝、4 个对照、1 个正常基线。强杀按进程计，F09 同一任务有 4 次。F07 统计六组成对实验中重复执行的已提交业务读取。最终一轮有 2 对原库续跑总耗时更长。当前机器上另有构建或定向测试运行，各批用时只作观测，不作性能对照。详见[计数口径](metrics.md)。

本周归档保留初跑矩阵及最终三个批次的清单与合并结果，逐项比对了各自独立运行文件。仅将 `environment.entry` 的本机绝对路径改为仓库相对路径。终端输出按命令分组，入口路径同样相对化，统一换行并去除行末空白。截图由浏览器直接输出，未加工。`commands.txt` 中 `b-final-` 开头的是最终检查或批次，`b-port` 的退出码为验证流程的退出码，内部两次预期拒绝均为 1。

### 检查与测试

[本周命令输出](commands.txt)保留根检查及应用检查的完整输出。根检查 2891 个文件，应用检查 160 个文件，无自动修正。Web 构建成功。以下为本周重新执行的 Node 测试，失败、跳过、取消均为 0。

| 范围 | 实际通过 |
| --- | --- |
| 单实例、早期探针、持久分析 | 14/14、3/3、28/28 |
| 工具、Agent、治理、质量 | 94/94、85/85、42/42、37/37 |
| 订阅、调度、站内决策、主动执行 | 10/10、32/32、12/12、27/27 |
| Web、反馈、工作台 | 21/21、9/9、3/3。工作台中的 409 属于预期冲突验证 |
| 新增交付场景 | 1/1，包含完整产品路径、同库重开和新目录隔离 |
| 合计 | 原 14 组重新执行 417/417，新增一项，共 418/418 |

另跑 `tools -- ab`、`check:dataset`、`demo:proactive` 和 `demo:recovery`。主动执行 18 个事件中有 2 次预期失败，16 份报告中提醒 8、跳过 3、待核实 5。早期恢复探针退出码 71、72 均符合预期。D15 覆盖本地交付命令。历史重写归档脚本、手动调试器断点、真实在线采集和付费调用未运行。D16 按[本地链接明细](links.json)检查路径大小写、标题锚点、源码行范围和 PNG 签名。另人工检查全部 14 张截图，使用本地 Mermaid 12.4.0 和独立 Chrome 在 950 px 视口检查根图与四张架构图。未验证 GitHub 在线渲染或外部 URL 可用性。

## 简历项目独立评审

**最强证据是运行控制与恢复验证。** Pi 提供任务、事务与模型循环。应用决定哪个事件入队、哪些证据能支撑提醒、何时复查权限、如何处理已经发出但没有结果的模型请求。F03 的调度前快照、F08 的未知预留和 F10 的撤权回滚，能回答“如果进程在这里退出，会留下什么”。[架构分工](../../docs/architecture.md)和[面试材料](../../docs/interview.md)可用于逐项讲解。

**数字足以支撑限定范围内的简历。** 建议用单机回归 45/45、精确强杀 53 次、六组重复读取 13 → 0。当前证据不能支持准确率改进、生产可用率或模型账单降幅。完整候选在同机新克隆已验证。外部读者仍需完整交付文件、安装网络、Git、受支持的 Node 和浏览器。未由其他机器或陌生开发者独立操作。

**工程前置条件达到，正式计分还需准备。** [最初方案第 6 节](../../../../personal-dependency-agent-mvp.md#6-810-周开发顺序)要求第 7 周完整恢复验收通过，现有证据满足。当前最大短板是上游真实路径证据稀少，[五条 Execa 发布](../quality/report.md)纳入的 10 个变更中没有明确路径正例。[开发集](../../dataset/README.md)准备 10 例，1 真实、9 合成，8 已复核、2 已指定预期、冻结 0。若只剩一周，优先复核并冻结开发样例与判分口径，再按独立协议做成对对照，分别报告误报、漏报和证据不足。当前未读取留出集、未执行正式 V1/V2，也未开放真实来源无人值守确认提醒。单机写入、静态命名导入和本地收件箱仍是边界。
