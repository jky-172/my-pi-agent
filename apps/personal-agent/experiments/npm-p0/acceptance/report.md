# npm P0 前两周逐项验收

2026-12-20 · 依据[计划第 3、5 节](../../../docs/npm-p0-plan.md)核对[第 1–10 天任务](week-1-2-recheck.md)。三个主演示均完成 A/B 各两轮，1 项复现回归、2 项在已测范围内未复现。新执行 setup-python 四轮，另两个项目复用经核验的历史回执。本次替换未调用模型。

**计划 §3.5 的三类结果由主案例和补充案例共同展示。** 三个主演示本身覆盖两类，checkout 单独保留证据不足的处理流程。历史批次及其失败记录保持原样。未进入第三周。

## 三个主演示

| 项目与端点 | 静态证据 | 执行验证与边界 |
|---|---|---|
| [js-wacz](proof-js-wacz/report.md) · glob 8.1.0 → 10.3.3 | 10 个源文件。旧版默认导入在 `index.js:9:8`，生产调用 `glob.sync` 在 `222:28`。新 ESM 入口没有默认导出。区间内无可用 Release | **复现回归**。A 两次通过，B 两次均在加载第 9 行失败，未进入第 222 行。独立入口探针复现，C 改用命名导入后恢复 |
| [setup-go](proof-setup-go/report.md) · semver 7.5.4 → 7.7.2 | 17 个源文件、2 个导入、7 处调用、7 处成员访问。7 份真实 Release。两端没有可确认的运行时导出移除 | **已测范围未复现**。四轮各通过 1 项、跳过 48 项。每轮 `coerce` 和 `valid` 所在语句各命中 2 次。不能外推到未覆盖调用 |
| [setup-python](proof-setup-python/report.md) · semver 7.6.0 → 7.7.1 | 27 个源文件、25 处生产调用。5 份真实 Release。两版入口均解析到 `semver/index.js`。版本校验位于 `src/utils.ts:68:47` | **已测范围未复现**。A1、B1、A2、B2 每轮通过 10 项、跳过 25 项。每轮 9 项进入 `semver.validRange`，`nightly` 提前返回。项目类型检查四次均无诊断 |

### 新案例的选择与核验

优先选有真实升级提交、业务源码和断言不变、可离线安装且能直接验证业务调用的单根 npm 项目。[actions/setup-python #1042](https://github.com/actions/setup-python/pull/1042) 采用 MIT 许可。核对[父子提交的完整 Git 树和文件](proof-setup-python/inputs/setup-python.json)后，确认仅根清单和 v3 锁文件变化。除 semver 外，锁内仅移除其嵌套的 lru-cache 和 yallist。复用同一上游的历史发布页，按本例版本区间重算，没有使用 setup-go 的模型判断。两例共享上游，不计作两个不同的库。

执行前固定[静态候选](proof-setup-python/close-setup-python-plan.json)和校验命令。核对两份锁中 443 份不同归档的 SHA-512，补齐缓存中缺少的 56 份。在断网隔离环境分别运行原项目的 `validateVersion` 用例和 `tsc --noEmit`。实际安装树 A 为 464 条路径、B 为 462 条路径，两侧均只缺平台可选包 fsevents。通过[分支记录](proof-setup-python/evidence.json)区分语句命中和真实调用，避免将 10 项通过误写为调用了 10 次 semver。

项目锁定的 TypeScript 5.4.2 四次均通过。独立分析器使用 5.9.3 和两侧同一份 `@types/semver@7.5.8`，25 处生产调用均配对，签名变化和新增源码诊断各 0 条。[声明比较](proof-setup-python/snapshots/635b572bf6cfcca25e7d2313cfccd9f3da57d26ef94e31c6eae3627293f23228.json)另有双方共有的 3 条 `@types/node` 声明错误，因此独立分析器的全项目结果仍为 `unknown`。本次业务断言只检查版本字符串是否被接受。

### 补充案例

[checkout](proof-checkout/report.md) · eslint-plugin-jest 25.7.0 → 28.2.0，**证据不足**。扫描 25 个源文件，只核实到 `.eslintrc.json:2` 的插件配置。两版包已核验，缺声明，未登记上游 Release。A 两次各有 17 个文件、104 个 lint 错误。B 补齐缓存后仍两次在安装时报 `ERESOLVE`。[同伴依赖冲突](../closeout/cache/report.md)阻断对照，不能认定为 API 回归或兼容。不计入主演示的 12 轮。

## 按排期和交付项核验

| 范围 | 判定 | 复核依据 |
|---|---|---|
| 第 1–2 天，A/B/C | 通过 | [原始树、加载、构造、探针和测试](../days-1-2/report.md)保留首次安装失败。独立检查使用相同业务入口，参考修复 C 仅供核验 |
| 第 1–2 天，启动独立候选登记 | 已启动 | [登记表和排除记录](../registration/README.md)暂收 1 条真实升级，仅锁文件变化。待独立复核，冻结数 0。未用于模型、开发测试或评分 |
| 第 3–5 天，3.1 项目入口和权限 | 通过 | [CLI](../../../scripts/npm-p0/project.ts)按宿主名单固定仓库、SHA、包、锁、版本和策略。[输入校验](../../../scripts/npm-p0/projects.ts)绑定所有者、快照、模型和上下游范围。原始任务保留 `withAgent`、`submitAnalysis` 与离线演示。拒绝越权和任意路径 |
| 第 3–5 天，3.1 在线取证与回放 | 通过，含弃答 | [原在线任务](../closeout/report.md)含首次 403 和恢复后的真实分页、7 份原文及模型回执。原提案 0/9 通过语义核验，结论为 `uncertain / unverified_change`。分页完整不保证版本史完整。[D09](../days-3-5/faux/pi-offline/run.json)保留 `uncertain / missing_change`，不输出位置，不计入在线成功 |
| 第 6–8 天，3.2 采集与入口比较 | 通过 | 三项目共 6 个端点核对锁、来源、包身份、SHA-512 和本地摘要。只在内存解包。[入口测试](../../../test/package-api.test.ts)覆盖命名、默认、子路径、条件导出、通配符、缺文件、纯类型变化及非法归档。无法解析不计移除 |
| 第 6–8 天，3.2 声明、诊断和存储 | 机制通过，项目结论有限 | [类型测试](../../../test/package-types.test.ts)区分签名候选、原有错误及新诊断。每份报告链接版本化包差异，记录两版摘要、入口、解析条件、TS 版本、配置和分析器，内容按摘要保存。未更改 Release 等级或订阅 |
| 第 6–8 天，3.3 完整定位 | 通过 | [绑定测试](../../../test/call-index.test.ts)覆盖 JS/JSX/MJS/CJS、TS、别名、遮蔽、同名不同入口及未解析项。按源码文件和行去重展示前三处。完整位置、成员、导入引用、分组、排除项和源码摘要保留在各项目 `evidence.json`。手查生产位置见上表 |
| 第 6–8 天，3.3 模型补查与解释 | 历史真实排序复测 1/1 有效 | [复测回执](proof-setup-go/proof-setup-go.json)和[引用核验](../../../src/agent/location-evidence.ts)。按首屏、补查和终答顺序复原可见候选和物理行。模型失败时返回有缺项原因的静态结果。本轮只读复算 |
| 第 9–10 天，3.4 执行及归因 | 通过 | 主演示共 12 份回执，含[原执行账本](../closeout/trace.jsonl)中的 js-wacz 和 setup-go 共 8 份及[本次新执行](proof-setup-python/trace.jsonl)的 4 份。逐轮核对环境、依赖树、日志、诊断与覆盖。固定 Node 18.20.8、npm 10.8.2、离线隔离、每轮 600 秒。中断演练不重复计入 |
| 第 9–10 天，3.5 报告与恢复 | 通过 | 三项目各自交付四文件及可还原快照。新旧任务 ID 独立，完成后再续跑复用原回执。断网复算重建业务字段和摘要，不调用模型、不重跑下游、不发通知 |
| 第 9–10 天，3.5 案例覆盖 | 主演示 2 类，含补充共 3 类 | 真实回归由 js-wacz 展示。setup-go 和 setup-python 展示已测范围未复现。证据不足由 checkout 展示。setup-go 具备同一升级的真实 Release、模型回执、源码定位和执行结果 |

## setup-go 的复核边界

**模型补查确实改变了排序。** 静态前三行为 `src/installer.ts` 的 4、352、399。首轮模型排序为 399、352、4。查询 `prerelease`、`valid`、`major`、`lt` 后，终答为 478、399、352。第 478 行只匹配到 [7.7.0 第 5 行](../closeout/retry/live/close-setup-go/snapshots/f2bc85a97aae0e2e54b2be44cfeaed20f6e00b949db5ff46fc8b063481960e5e.json)中的同名词，原句描述 `diff`，该位置的语句四轮均未命中。第 399 行可回指 [7.6.0 第 5 行](../closeout/retry/live/close-setup-go/snapshots/ba6957b6b54ae79a2427bf1d87cada7ddd59d496d12d2cc6ca3259c17186e082.json)中的 `coerce`。引用可还原，尚不能证明升级影响或模型净收益。保持静态排序默认策略，保留[历史语义复核未通过项](../semantic-disputes/report.md)。

**声明可局部比较。** 两端均锁定 `@types/semver@7.5.6`，另从原隔离执行机缓存核验 10 个未变的声明依赖。分析器使用工程固定 TS 5.9.3，项目锁定 5.3.2。两侧 7 处调用均配对，观察到签名变化 0 处，项目源码新增诊断 0 条。[类型记录](proof-setup-go/snapshots/62bf645418450b7762a1c394d3988bea5212cfce8c8ff3fb29c51196959f585d.json)保留 `@types/node` 的 3 条共同错误，涉及 `buffer.d.ts:631` 的 TS2430 和 `fs/promises.d.ts:56,238` 的 TS2344。全项目编译状态仍为 `unknown`。

## 六类故障

| 注入或观察 | 核验结果 |
|---|---|
| 发布限流 | [真实 403](../closeout/live/close-setup-go/run.json)首次未请求模型。授权恢复时沿用已花费工具预算。[受控限流测试](../../../test/npm-p0-live.test.ts)覆盖无结果情形 |
| 撤权 | [任务复算](../../../test/api-replay.test.ts)和[报告测试](../../../test/project-report.test.ts)撤权后拒绝读取与继续，项目、策略和回执不得替换 |
| 模型超时 | [注入测试](../../../test/location-evidence.test.ts)保留预算占用和静态前三项，不能计入在线成功 |
| 快照损坏 | [重写摘要和伪造位置](../../../test/api-replay.test.ts)仍被拒绝。改写四文件中的业务字段再更新摘要同样失败 |
| 外部检查已发出后重启 | [真实中断](../closeout/flight.jsonl)确认 B1 在控制端退出后仍运行。恢复先按原 ID 查询，完成数 1 → 4 → 4，每轮只启动一次 |
| 结算前重启 | [可控执行端与真实 Durable 状态](../../../test/paired.test.ts)验证复用回执、拒绝未知状态和单次结算。[独立账本](../closeout/flight.json)保留实测恢复记录 |

## 费用与复算

[历史执行成本](../closeout/costs.json)与[本次执行成本](proof-setup-python/evidence.json)按四轮汇总。磁盘值取单轮项目目录最大字节数，回执大小为四轮之和。价格按回执和归档费率估算，未查询账户账单。

| 项目或任务 | 执行秒数 | 峰值磁盘字节 | 回执字节 | 模型请求 | 输入 / 输出 Token | 模型秒数 | 估算元 |
|---|---:|---:|---:|---:|---:|---:|---:|
| js-wacz 原执行 | 55.130 | 45,218,607 | 96,777 | 0 | 0 / 0 | 0 | 0 |
| setup-go 原在线与执行 | 89.618 | 128,168,019 | 212,427 | 4 | 11,419 / 4,592 | 76.18 | 0.0219928 |
| setup-python 本次执行 | 147.270 | 231,827,076 | 202,957 | 0 | 0 / 0 | 0 | 0 |
| checkout 补充，原执行 | 95.969 | 186,263,367 | 330,915 | 0 | 0 / 0 | 0 | 0 |
| setup-go 历史排序复测 | 复用 | 复用 | 见单独回执 | 4 | 4,708 / 4,965 | 78.73 | 0.0176684 |

三个主演示的原始执行合计 292.018 秒，本轮新增 147.270 秒。其中安装 44.933 秒、树核对 0.714 秒、Jest 26.548 秒、类型检查 55.291 秒，其余为隔离准备、环境验证等开销。预取在执行前完成，未单独计时，不计为零。

setup-go 排序复测的历史授权上限为 0.60 元，累计预留 0.599656 元，4 次请求均返回 HTTP 200，缓存输入为 0。已关闭该次授权并固定回执摘要。替换案例和复算增加的模型请求及费用均为 0。

从仓库根目录运行，需本地工作区依赖和 Node 24。依次核对三个主演示、补充案例、含中断恢复的历史批次及 D09。

```powershell
node --permission '--allow-fs-read=*' --conditions=source apps/personal-agent/scripts/npm-p0/project.ts replay proof-v1
node --permission '--allow-fs-read=*' --conditions=source apps/personal-agent/scripts/npm-p0/project.ts replay proof-checkout
node --permission '--allow-fs-read=*' --conditions=source apps/personal-agent/scripts/npm-p0/project.ts replay close-v1
node --permission '--allow-fs-read=*' --conditions=source apps/personal-agent/scripts/npm-p0/project.ts replay pi-offline
```

按项目复算时，`proof-v1` 可换成 `proof-js-wacz`、`proof-setup-go` 或 `proof-setup-python`。单项命令把 `replay` 换成 `resume` 可验证回执复用。报告生成操作为 `analyze proof-js-wacz js-wacz static`、`analyze proof-setup-go setup-go review`、`analyze proof-setup-python setup-python static`、`analyze proof-checkout checkout static`。生成新文件需正常的 Node 文件写入权限。缺失已关闭的收费回执将拒绝重发。

报告只复核既有执行。新项目的执行任务为 `close-setup-python`，策略为 `isolated`，使用[已冻结输入](proof-setup-python/inputs/setup-python.json)和[隔离准备脚本](../../../scripts/npm-p0/python_case.py)。首次执行需要已核验的 WSL 缓存，报告复算无需 WSL、密钥或下游安装目录。普通项目的 `analyze` 与 `resume` 另在 `experiments/npm-p0/requests/<id>/` 输出四文件。未执行的检查标为 `not_run`。

## 验证记录

仓库和 `apps/personal-agent` 的 `npm run check` 均通过。以下 17 个文件共 121 项定向测试通过，无跳过项。另以只读方式核对第 1–2 天复现、第 6–8 天静态结果与补查、原 A/B 批次、收尾批次和 D09。

P0 目录下 26 份校验表的 365 个文件引用均匹配。索引、登记说明和验收目录下的 200 个本地链接均可打开。另运行 `resume close-setup-python`，返回同一组四份回执摘要，执行账本保持不变。CLI 的 `types` 表示独立声明分析状态，项目实际编译结果见 `execution.typecheck`，业务检查结论见 `execution.execution.kind`。

在 `apps/personal-agent` 目录运行定向测试。该命令不启动付费任务。

```powershell
node --conditions=source --test --test-concurrency=2 test/npm-p0.test.ts test/npm-p0-live.test.ts test/api-replay.test.ts test/location-review.test.ts test/tool-recovery.test.ts test/paired.test.ts test/close-checks.test.ts test/release-review.test.ts test/closeout.test.ts test/call-index.test.ts test/package-api.test.ts test/location-evidence.test.ts test/package-types.test.ts test/project-report.test.ts test/python-upstream.test.ts test/python-checks.test.ts test/python-types.test.ts
```

在无网络、无文件写入权限的 Node 进程分别验证 `replay proof-v1`、`replay proof-checkout` 与四次按项目 `resume`。各自的 `checksums.json` SHA-256 一致。

| 项目 | 回放与续跑摘要 |
|---|---|
| js-wacz | `1c7b66d9d3578c740bd569bf4dc1db15dbea04ea2e5f0f2c799308eb65caa006` |
| setup-go | `2431efb65e6d985b9434b819f0a14173fef5acb74910bf7d002ab6d2c586f4f1` |
| setup-python | `a4d73663ee17e5cd7810bc70d8d22032f83d6a8784b949b4bf04c1e135204151` |
| checkout（补充） | `ea50912896270d848fe18f262888d318e1cc146bf10dab448c3fad36504fa066` |
