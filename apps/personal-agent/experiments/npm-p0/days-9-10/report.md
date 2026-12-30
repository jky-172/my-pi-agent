# 第 9–10 天验收 · 从静态位置到隔离执行与重启恢复

2026-12-19，开发案例 3 个，真实执行 12 轮。A 是原锁，B 是只换依赖的副本。这里的 A/B 与第 6–8 天的策略编号独立。

| 项目与版本 | 旧项目静态位置 | A1 | B1 | A2 | B2 | 判定及边界 |
| --- | --- | --- | --- | --- | --- | --- |
| [js-wacz](ab-js-wacz.json) · glob 8.1.0 → 10.3.3 | index.js 9:8、222:28 | [通过](ab-js-wacz-A1.json) | [加载失败](ab-js-wacz-B1.json) | [通过](ab-js-wacz-A2.json) | [加载失败](ab-js-wacz-B2.json) | 复现默认导入回归。缺目标 Release，B 未进入构造函数 |
| [setup-go](ab-setup-go.json) · semver 7.5.4 → 7.7.2 | src/installer.ts 399:22、410:23、478:32 | [通过](ab-setup-go-A1.json) | [通过](ab-setup-go-B1.json) | [通过](ab-setup-go-A2.json) | [通过](ab-setup-go-B2.json) | 已测转换路径未复现。没有验证 prerelease 和 inc 行为 |
| [checkout](ab-checkout.json) · eslint-plugin-jest 25.7.0 → 28.2.0 | .eslintrc.json 第 2 行，JS/TS 直接绑定 0 | [lint 失败](ab-checkout-A1.json) | [安装失败](ab-checkout-B1.json) | [lint 失败](ab-checkout-A2.json) | [安装失败](ab-checkout-B2.json) | 无法验证。基线已有错误，B 未证明目标版生效 |

**P0-1 的开发演示通过。** 可进入第三周的开发回归、协议确认与独立评测准备。正式独立批次仍缺独立复核、冻结标签与预算。本轮没有打开正式留出集、调标签、切换默认策略、生成修复或外发提醒。

## 一条命令复算

在已安装工作区依赖的仓库根目录、Node 24 下运行。已实际使用 Node 权限模式禁网且只授予读取权限，无需下游目录、WSL 或密钥。

```powershell
node --permission '--allow-fs-read=*' --conditions=source apps/personal-agent/scripts/npm-p0/project.ts replay ab-v1
```

依次显示 `regression`、`not_reproduced`、`unverified`，附生产用法、每轮回执、执行断言数、失败阶段和历史任务 ID。`recovery` 的 `before/after` 是已交回 Agent 的轮次数。选 `running` 可见 1 → 4，整个任务仅启动四轮，结算和报告各一次。选 `unknown` 可见 1 → 1，执行端已启动两轮，报告为零。

[命令清单](commands.txt) · [预先封存的候选和版本对](manifest.json) · [运行与历史证据](evidence.json) · [逐轮 ID 和回执摘要](trace.jsonl) · [26 个文件的校验表](checksums.json) · [恢复实验](recovery.json) · [测试摘要](validation.txt)

每个 `ab-项目-侧别轮次.json` 内的 `rows` 同时记录完整命令、耗时、退出码、日志定位符、摘要和脱敏原文 `text`。生成目标锁的原文复用输入的 `sides.B.lock`。`log` 是隔离目录内逻辑名，无需寻找第二份文件。`manifest.json` 的 `delta` 列出每个发生版本变化的安装路径，`ranked` 记录完整静态绑定。历史判定仍是原来的 `not_run`。

## 先登记，再执行

1. 从[候选登记](../days-1-2/candidates.jsonl)和[原授权](../../../scripts/npm-p0/projects.ts)恢复前两个项目。完整 SHA、A/B 的清单与锁、逐文件摘要、扫描文本、运行环境、生成及检查命令分别保存于 [js-wacz](inputs/js-wacz.json)、[setup-go](inputs/setup-go.json)、[checkout](inputs/checkout.json)。主办程序先核对输入摘要、注册包和提交，检查两个副本中所有非依赖文件摘要相同。前两例用旧快照重新扫描并逐项比对静态位置。之后冻结策略与每次派发 ID。
2. 第三例预定顺序为 actions/checkout、actions/github-script、actions/cache。先在第一个仓库按创建时间升序检查 2023-10-01 至 2025-01-01 的标题含 Bump 的 PR。#1642 和 #1643 是传递包，#1693、#1698 为批量升级，#1694–1697 更新 Actions 工作流。首个合格项 [#1699](https://github.com/actions/checkout/pull/1699) 只改根清单和锁，单一提交，父提交 [9839dc1](https://github.com/actions/checkout/commit/9839dc14a02ddc6b6995e69eb3ecb98132fc8b6b)，目标 [85c632a](https://github.com/actions/checkout/commit/85c632ae163a07f9f72eca23058919fb2e913ec0)。[MIT](https://github.com/actions/checkout/blob/9839dc14a02ddc6b6995e69eb3ecb98132fc8b6b/LICENSE)，单根 TS，锁 v2，直接开发依赖，两端稳定版。其余两个仓库未继续筛选。D09 为节选，未计入。
3. [宿主策略](../../../scripts/npm-p0/ab-plan.ts)只放行三个固定任务。`analyze` 需匹配项目与 `isolated`，`resume` 按任务恢复，`replay ab-v1` 整批重算。外部输入不能指定路径、URL 或命令。每份输入的固定摘要包含项目、版本、检查参数和资源条件。判定规则在运行前固定为双侧各两轮、校验安装与解析、重复失败须有绑定和相同签名，缺证据时保留未知。模型只复用旧回执，没有收到执行日志、答案或 C 的补丁。

### js-wacz 的诊断能证明什么

[PR #41](https://github.com/harvard-lil/js-wacz/pull/41) 的 A 为 `167febc84b6183c4c971e5aec743e79406a4f847`，B 为 `857cbdec952f14b9116c093b89aa62034ae6aa23`。复用第 1–2 天的[原检查](../../../scripts/npm-p0/case.py)，本轮重新安装和执行，未挂载 C。两侧树分别为 323、342 个路径。根 glob 升级并新增 19 条路径。ESM 分别解析至 `glob/glob.js` 和 `glob/dist/mjs/index.js`。旧 CommonJS 提供默认导入，新入口缺少默认导出，具名 sync 仍存在。[包差异](../days-6-8/package-diff.json)与[原源码](https://github.com/harvard-lil/js-wacz/blob/167febc84b6183c4c971e5aec743e79406a4f847/index.js#L9)可独立核对。

```text
file:///case/index.js:9
import glob from 'glob'
       ^^^^
SyntaxError: The requested module 'glob' does not provide an export named 'default'
```

[第一轮 B 的 load 日志](ab-js-wacz-B1.json)和[第二轮](ab-js-wacz-B2.json)去掉栈、临时目录、时间后，文件、行、异常类和消息相同。程序还核对插入符列、模块名与旧导入绑定。A 两次业务加载、两个 WARC 文件的构造断言及独立默认导入探针通过，原测试各执行 1 项、跳过 19 项。B 两次在加载阶段中止，实际进入 0 项测试，跳过计数 0 表示未进入选择阶段。`index.js:222` 是关联迁移点。单独去掉业务模块的探针也两次复现缺失 default，支持该包在此解析条件下的入口归因。不能归因所有传递变化，也没有证据说明 sync 被删除。维护者 C 仅见[历史复核](../days-1-2/report.md)。

### setup-go 的证据链

- [原提交](https://github.com/actions/setup-go/tree/0c52d547c9bc32b1aa3301fd7a9cb496313a4491)为 `0c52d547c9bc32b1aa3301fd7a9cb496313a4491`，锁 v3。B 是拟议升级。清单保留 `^7.5.4`，在隔离副本用 Node 18.20.8 的[固定生成程序](../../../scripts/npm-p0/ab_inputs.py)定点替换根版本、tarball 和 SHA-512，删除新版不再声明的 lru-cache 依赖边，保留 bin、engines。没有运行开放范围的在线求解。B 锁摘要 `824a1cae74567a6cf14ba639f73c9268cb516cc58159f560dd855be54925e93e`，其余安装路径版本变化为零。npm 10.8.2 的离线 ci 四次均成功，实装 482 条，各缺可选 fsevents。以业务文件为解析基点均指向根 semver/index.js，两侧版本已生效。
- [真实 Release 任务 go-flash-v5](../release-review-retest/live/go-flash-v5/run.json)有 7 份正文，目标 Release ID 218049589。历史输入快照 `76f89cca…` 经清单、锁和提交绑定到本轮。程序重算原提案和 clauses-9，六条中只接受 [v7.7.0 正文第 6 行](../release-review-retest/live/go-flash-v5/snapshots/db4cb7d9b358775987ec2af52bcfdd70adabcee3f9f7a38d89ec0dc98643d3b6.json)的 inc 标识符校验变化，证据为 symbol_only。保留[原始 invalid_tool](../days-6-8/api-study-live-setup-go.json)与[独立终答](../tool-recovery/api-setup-go-review-2.json)。同一完整源码索引 `22308a69…` 的 16 个绑定和原位置一致。
- [原用例](https://github.com/actions/setup-go/blob/0c52d547c9bc32b1aa3301fd7a9cb496313a4491/__tests__/setup-go.test.ts#L652-L655)断言 beta 和 rc 两个输入。Jest 在同一进程采集测试明细和语句覆盖，未修改源码或断言。四次均执行 1 项、跳过 48 项。[makeSemver](https://github.com/actions/setup-go/blob/0c52d547c9bc32b1aa3301fd7a9cb496313a4491/src/installer.ts#L394-L417)将输入拆分，399:22 coerce 和 410:23 valid 所在语句每轮各命中 2 次。478:32 prerelease 位于另一条过滤路径，语句计数为 0。未找到直接 inc 调用。语句命中数不能泛化为任意嵌套表达式的调用次数。
- 同一项目的发布说明、真实模型回执、完整源码定位及真实测试证据齐全。此次仅在线执行预取，客户端在断网环境执行，历史模型回执只读复核。未做同一任务内重新联网获取 Release、调用模型再执行的实验。既有语义结论保持 uncertain。

### checkout 的两个独立阻塞

[配置](https://github.com/actions/checkout/blob/9839dc14a02ddc6b6995e69eb3ecb98132fc8b6b/.eslintrc.json#L2)注册 jest 插件，配置引用单列，未冒充直接 JS/TS 调用。锁的 24 个路径有版本变化，含目标项。运行原 lint 范围，直接调用 ESLint 并使用 JSON 格式保存诊断。A 两次均安装 770 个包，插件解析至 lib/index.js。各检查 17 个文件，报 104 个错误，首个错误是 `src/fs-helper.ts:12:19` 的 `@typescript-eslint/no-explicit-any`。没有使用测试项数替代文件数。

B 两次安装出现同伴依赖告警后以 `ENOTCACHED` 退出。复算锁发现 eslint-plugin-jest 28.2.0 对可选同伴 @typescript-eslint/eslint-plugin 要求 `^6.0.0 || ^7.0.0`，根包声明 `^5.45.0`，锁定 5.45.0。缓存含已锁 tarball，缺 npm 求解时请求的包元数据。两次均未进入 lint。不能据此判断在线安装必然失败。即使补齐缓存，A 仍有独立失败。未更换题目、忽略 peer 校验或改动其他直接依赖。

## 隔离、恢复与取舍

[预取](../../../scripts/npm-p0/prefetch.py)仅访问固定公开归档和 npm 注册表。ZIP 核对 SHA、提交注释、路径和类型，tar 复用固定摘要。锁项逐个验证，checkout 的 52 个旧 SHA-1 对象额外核对注册表 SHA-512。每轮重新解包到私有目录，执行前重建冻结输入摘要。WSL2 Ubuntu 24.04.4 x64、Bubblewrap 0.9.0，[隔离器](../../../scripts/npm-p0/isolate.py)逐命令使用独立命名空间、UID 65534、无 capabilities、禁网、只读源码与运行时、安装时仅放开 node_modules 及临时区。隔离探针核对网络不可达、宿主路径和管理套接字不可见、文件限制及只读挂载。systemd 设置 1 核、768 MiB、禁交换、96 个任务，轮次共享 600 秒预算。资源限制由 systemd 应用，未独立采样每轮峰值。共享 WSL 内核，不能等同专用虚拟机。

按 [P0 计划第 2 节](../../../docs/npm-p0-plan.md)借鉴 NoRegrets 的客户端测试对照，使用直接复跑代替学习动态接口模型。[B1](ab-js-wacz-B1.json)在导入阶段就给出文件和精确列，省去通用插桩开发。setup-go 的未覆盖路径说明直接复跑的盲区。借鉴 DepBench 分开依赖变化、维护者修复与核验。这里公开日志同时用于确认结论，不作为独立预测成绩，未复现两篇论文的评测指标。

[技术决策 D-044](../../../../../docs/DECISION_LOG.md#d-044-用独立执行台账核对隔离检查按任务结算)记录了本地台账和远程任务服务的取舍。Pi Agent Core 提供已有模型与工具循环。沿用原鉴权、Pi Durable 会话、SQLite 所有者锁与事务，不让模型选择命令。新增[主机调度](../../../scripts/npm-p0/ab-session.ts)、[独立执行端](../../../scripts/npm-p0/ab_worker.py)、[判定器](../../../scripts/npm-p0/ab-result.ts)和[离线复算](../../../scripts/npm-p0/ab-replay.ts)。

B1 的稳定 ID 为 `1d009bcb76e75cd71b4b876d08484ab51e9eb01c86be94086bcec25b0865c7dd`。先提交请求，再查执行端。执行端按 ID 持锁，落盘开始标记后才执行，原子发布回执。若进程消失，只剩开始标记，返回未知。恢复重验权限与输入，查询仍在运行就等待，只在确认未受理时提交。结算按任务保存回执摘要，报告由已提交记录投影。实际只读查询原 B1 得到 done，8 条日志摘要一致。运行后为执行端补了 ID 派生值自检，实跑版本脚本 SHA-256 为 `0125b36e7831f408f585921ad18aa7f6b70a6bd706ab4d1fe5f9f2622d1a5407`，补强后验证了该查询。

### 真实 SQLite，受控故障时序

[测试](../../../test/paired.test.ts)在独立临时目录启动子进程，触发后退出码 73，不正常关闭 SQLite。父进程重新打开，连续恢复两次。模拟端的启动标记与 Durable 独立。表中前后是 Agent 保存的回执数，启动数取模拟执行端的实际受理事件。时间为两次恢复合计，不含子进程启动和初次故障。

| 注入点 | 预期与实测 | 回执前 → 后 | 启动前 → 后 | 结算 / 报告 | 毫秒 |
| --- | --- | ---: | ---: | ---: | ---: |
| B1 请求已记，未受理 | 原 ID 派发 | 1 → 4 | 1 → 4 | 1 / 1 | 317.09 |
| B1 运行中 | 轮询后复用 | 1 → 4 | 2 → 4 | 1 / 1 | 772.32 |
| B1 已完成 | 查询后复用 | 1 → 4 | 2 → 4 | 1 / 1 | 272.01 |
| B1 未知 | 连续暂挂 | 1 → 1 | 2 → 2 | 0 / 0 | 59.47 |
| 取证后撤权 | 拒绝恢复与查询 | 1 → 1 | 2 → 2 | 0 / 0 | 6.10 |
| 四份回执已保存，结算前 | 仅结算和发布 | 4 → 4 | 4 → 4 | 1 / 1 | 136.48 |
| 结算后，写报告前 | 重建输出 | 4 → 4 | 4 → 4 | 1 / 1 | 86.64 |

- HTTP 429 用注入传输复现，原任务保留 rate_limited 且零模型请求。另行授权的静态流程仍能完成三项核对。限流输入为测试夹具，独立包证据来自冻结开发项目。
- 模型超时使用真实适配器和阻塞的模拟传输。一次请求、一次中止，记录 reserved → error，结算 unknown，二次调用未重置预算。外层停因是 model_error，超时由注入信号确认。保留 6 个静态位置。
- 篡改源码、预测行号、执行结论后同步改摘要，复算分别以 input_digest、prediction_changed、report_mismatch 拒绝。撤权后报告读取和整批复算均被拒，跨项目回执绑定失败。
- 以上范围内观察到的越权成功读取、错误确认、重复启动、重复正式报告、自动外发各 0。未做真实付费超时、生产执行器强杀、跨机恢复、整盘丢失或多机并发验证。开始标记丢失时无法保证不重派。回执和校验表没有第三方签名。

### 失败尝试也保留

沙箱内初次 WSL 查询受限，A1 暂挂且完成数为零，授权访问后按原 ID 查询并继续。另两个初始执行请求因审批超时未启动，重试同一组任务后执行。初版解析器把静态入口对象当作路径，[js-wacz 初版](attempts/ab-js-wacz.json)误判为 resolution_mismatch。[checkout 初版](attempts/ab-checkout.json)把非零退出时的 lint 文件数记为零。修正为读取 target.file 和失败时仍存在的 JSON 明细。两份旧投影保留，以同一结算和原回执重建，未追加检查。这两次开发修正独立于故障注入的报告去重统计。

## 计量与下一阶段

[冷、热预取](prefetch.json)由[独立测时脚本](../../../scripts/npm-p0/ab_cost.py)在新目录进行，每项目一次冷预取再一次热核验，共用已校验 Node 归档。[执行与复算计量](costs.json)的执行合计包含环境启动、解包、验锁、安装和检查，排除外层 CLI、排队、WSL 唤醒与预取。磁盘是每轮工作副本表观大小的最大值，不含工具链及共享缓存。原始机器归档含校验表共 3,319,375 字节，不计说明文件。

| 项目 | 冷 / 热预取秒 | 安装 / 树核对 / 检查秒 | 四轮合计秒 | 单题回执复算毫秒 | 副本最大 MB | 冷资源数 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| js-wacz | 64.199 / 0.302 | 21.867 / 0.426 / 3.338 | 40.501 | 20.40 | 45.22 | 318 |
| setup-go | 24.624 / 0.323 | 30.502 / 0.486 / 33.922 | 79.130 | 17.24 | 128.17 | 462 |
| checkout | 36.528 / 0.292 | 27.344 / 0.306 / 21.358 | 63.217 | 23.01 | 186.26 | 608 |

另有共用的静态重建和历史复核 1,718.28 毫秒。冷资源数为项目归档、不同锁包与补充元数据之和，实际 curl 尝试数因内部重试未独立记录，记未知。热预取未重新下载。各项目本轮模型请求、输入输出 Token、模型耗时和新增模型费均为 0。恢复耗时是独立故障实验，未对三个真实执行任务分别注入中断。

| 复用的真实任务 | 请求 | 输入 / 输出 Token | 估算元 |
| --- | ---: | ---: | ---: |
| js-wacz 位置审阅 | 3 | 2,256 / 2,628 | 0.009165 |
| setup-go 发布审阅 go-flash-v5 | 4 | 11,379 / 4,456 | 0.021580 |
| setup-go 原位置审阅失败 | 2 | 2,256 / 2,098 | 0.007680 |
| setup-go 位置复测 | 3 | 3,824 / 3,141 | 0.011856 |

合计 12 次、32,038 Token、0.050281 元，仅计算表列旧任务。按历史费率与归档口径估计，无账单。网络、机器及人工费用未知。按本机同类项目四轮串行，冷预取加执行每例约 99.7–104.7 秒，6 例约 10.0–10.5 分钟，24 例约 39.9–41.9 分钟。热缓存每例约 40.8–79.5 秒。checkout 两轮提前停止，区间可能低估。24 题极端执行上限仍为 16 小时，另计预取。若未来每题只做一次与两次成功位置审阅同规模的模型任务，24 题约 0.22–0.28 元，不含发布提取和重试，未申请或消费该预算。

[测试](validation.txt)合计 217 项通过，包含分析 29、Agent 102、治理 42、历史定向 34、新定向 10。根检查和应用检查通过。开发前后三条历史复算输出逐字一致。离线复算可重建全部绑定、已保存安装树、诊断、语句计数、回执对应关系和结论。耗时、外部传输和故障时序只核验记录，重新注入需执行测试。

| P0-1 条件 | 判定 |
| --- | --- |
| 三个完整项目分别展示三种结果 | 通过，本轮实跑，checkout 未完成 B 侧安装 |
| 至少一例真实 Release、真实模型、完整源码定位与执行可核对 | 通过，setup-go 同一提交与版本对跨阶段关联。本轮单次全在线未测 |
| 六类故障及断网复算 | 通过。使用真实 SQLite 重启和模拟网络、执行端故障，断网复算已实跑 |
| 正式独立评测 | 未开始。开发案例已知答案，不能用于通用准确率 |

**建议** 保留静态定位为默认入口。第三周先完成 6 题开发回归与独立标签审核，确认 npm 元数据缓存策略和未覆盖路径，再冻结 A–E 输入、评分与预算。当前案例证明了可复核的结果和保守弃答。样本数量不足以证明 Agent 比静态工具更准确。

## 面试复盘

**90 秒讲解**

我想回答一个具体问题，升级依赖后，旧项目到底在哪里坏了？我用真实仓库做了三组对照。先固定提交、锁和源码位置，再让旧版和升级版各从干净副本跑两遍。js-wacz 升级 glob 后，两次都在第 9 行导入时失败。我又用独立探针复现了相同错误，所以可以解释默认导入失效，但不能说第 222 行已经执行。

第二个项目 setup-go 的测试名里有 prerelease。我采集了语句覆盖，发现实际走的是 coerce 和 valid，prerelease 所在语句一次都没进。第三个项目基线本身就失败，我保留了无法验证的结论。

Pi 提供模型工具循环和 SQLite 持久化。我实现了源码与实装入口的核对、执行回执、故障归因和恢复协议。最难的是检查已经发出、Agent 还没记下结果就退出。我给每轮分配稳定 ID，让执行端独立记录受理和完成状态。重启先查询，未知就停。用真实子进程退出做七种时序测试，能复用结果的任务只结算一次，现场还可以断网重算整个判断。

**简历**

基于 Pi Durable、TypeScript 与 Bubblewrap 实现 npm 升级影响验证，在 3 个公开项目完成 12 轮受控执行，复现 ESM 导入回归并区分测试覆盖缺口，通过 7 种 SQLite 子进程重启场景验证派发去重与报告恢复。

**三个追问**

1. **第 9 行和第 222 行的证据有何差别？** 第 9 行同时具备旧绑定和两轮真实加载诊断。链接阶段已中止，第 222 行只有静态消费关系。
2. **相关检查通过为何不能承诺兼容？** 一条断言只覆盖指定输入和路径。setup-go 的测试没有进入 prerelease 过滤逻辑，也没有验证 inc 的行为变化。
3. **为什么一个检查点不够？** 外部进程执行和本地事务无法一起提交。执行端必须独立保留受理记录，恢复者按原 ID 查询，才能区别可重派与结果未知。
