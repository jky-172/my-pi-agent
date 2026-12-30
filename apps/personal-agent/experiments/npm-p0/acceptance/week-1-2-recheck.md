# npm P0 第 1–10 天复核清单

按[计划第 3 节和第 5 节](../../../docs/npm-p0-plan.md)对照交付物。天数表示任务顺序。后续复测单列，原始失败和已测范围保留。A 为旧版，B 只换依赖，C 为维护者修复。

## 两批项目分别核对

[第 9–10 天原始批次](../days-9-10/report.md)和[收尾复测](../closeout/report.md)均为 js-wacz、setup-go、checkout，每批各 12 轮。当前主演示为 js-wacz、setup-go、setup-python。前两个项目沿用收尾执行回执，checkout 作为补充保留。重复回放、中断演练、D09 节选均不增加项目数。

| 用途 | 项目与升级 | 可验证范围 |
|---|---|---|
| 主演示 | [js-wacz](proof-js-wacz/report.md) · glob 8.1.0 → 10.3.3 | A 两轮通过，B 两轮均在 `index.js:9` 加载失败。独立探针复现缺默认导出。第 222 行只作迁移线索。没有目标 Release |
| 主演示 | [setup-go](proof-setup-go/report.md) · semver 7.5.4 → 7.7.2 | 拟议升级。四轮转换测试各通过 1 项、跳过 48 项。每轮 `coerce`、`valid` 所在语句各命中 2 次，`prerelease` 所在语句未命中 |
| 主演示 | [setup-python](proof-setup-python/report.md) · semver 7.6.0 → 7.7.1 | 新执行四轮，每轮 10 项通过、25 项跳过。[分支核验](../../../scripts/npm-p0/python-checks.ts)显示 `nightly` 短路，另 9 项走到 `validRange`。项目类型检查四次通过。只确认所测路径未复现回归 |
| 补充 | [checkout](proof-checkout/report.md) · eslint-plugin-jest 25.7.0 → 28.2.0 | A 两轮各报 104 个 lint 错误。B 最初缺缓存，[补齐后](../closeout/cache/report.md)两次因同伴依赖冲突退出，未运行 lint。保留证据不足结论 |

## 每日任务与证据

| 日 | 核查项 | 档案记录与局限 |
|---|---|---|
| 1 | 固定输入、隔离与首次对照 | [三份提交](../days-1-2/manifest.json)、[隔离探针](../days-1-2/logs/env-isolation.txt)、[首次记录](../days-1-2/day1.json)。js-wacz A/B 实装 323/342 条路径。首次目录权限错误导致的 [5 次安装失败](../days-1-2/failed-install/runs.jsonl)单列 |
| 2 | 重复复现、参考修复与登记 | [封存 A/B](../days-1-2/ab.json)后用相同入口和构造检查验证 C。含[独立复跑](../days-1-2/report.md)，A 通过 4 次、B 同签名失败 4 次、C 恢复 2 次，仅一题。[独立候选登记](../registration/README.md)另暂收 1 条，待独立复核，冻结 0 条 |
| 3 | 项目授权、锁与发布来源 | [采集记录](../days-3-5/report.md)核对固定提交、根清单、锁和上游。setup-go 从 29 条发布筛出 7 份。js-wacz 区间无可用 Release。遍历 GitHub 分页仍无法保证 npm 版本史完整 |
| 4 | 真实模型与引用核验 | [首次任务](../days-3-5/live/go-flash/run.json)将 3 份截断正文报作完整审阅，程序拒绝整份提案。[分批复测](../release-review-retest/report.md)完整提供 7 份，原规则接受 0/6。[离线重判](../semantic-fix/report.md)接受 1/6，仅到符号级 |
| 5 | 续跑、断网复算与弃答 | [首次验收](../days-3-5/report.md)的 4 个终态复算一致，含 3 份模拟报告、1 次真实拒绝。[D09](../days-3-5/faux/pi-offline/run.json)保持 `uncertain / missing_change`。节选中的 `parse` 导入不能证明调用或兼容 |
| 6 | 独立比较发布包 | [两组包差异](../days-6-8/package-diff.json)与[解析依据](../days-6-8/report.md)表明 glob 新入口缺默认导出，命名导出 `sync` 仍在。semver 无可确认的结构移除。setup-go 两侧声明存在共同错误，编译状态保留未知 |
| 7 | 绑定、别名、遮蔽与子路径 | [位置清单](../days-6-8/locations.json)区分导入、成员和调用。js-wacz 生产位置 9、222 行，测试位置 9、241 行。对 setup-go 同一批 14 个 TS 文件重查 5 个符号，旧索引未命中，新索引找到 2 个符号的调用。复杂转发和动态访问仍有遗漏风险 |
| 8 | 模型补查和排序 | [原对照](../days-6-8/comparison.json)中 setup-go 缺终答。[首次复测](../tool-recovery/report.md)有效，补查前后三名相同。[新排序回执](proof-setup-go/proof-setup-go.json)将未覆盖的第 478 行排在首位。排序变化没有证明找到新调用 |
| 9 | 执行与归因 | [冻结输入](../days-9-10/manifest.json)与[收尾轨迹](../closeout/trace.jsonl)按轮次分别核对。新增 [setup-python 的四轮账本](proof-setup-python/close-setup-python-audit.json)。同为 Node 18.20.8、npm 10.8.2，断网，每轮上限 600 秒。原批第三题 checkout 的安装失败不能解释为 API 回归 |
| 10 | 恢复、交付与成本 | [收尾记录](../closeout/report.md)与[追加中断](../closeout/flight.json)显示两组子进程均退出后恢复两次，每组只结算和发布一次。[收尾成本](../closeout/costs.json)中 js-wacz、setup-go 四轮分别耗时 55.130、89.618 秒。模型按用量估价，回放不重复计费 |

## 验收边界

- **三类结论。** 当前三个主演示共 1 个复现、2 个已测范围未复现。按计划 §3.5 衡量，证据不足由补充案例 checkout 展示，三个主演示自身覆盖两类。
- **真实在线取证。** [setup-go 收尾任务](../closeout/evidence.json)在 GitHub 403 后重试，取得 7 份发布、4 次模型回执、源码定位和四轮执行证据。9 条提案获采纳 0 条。可核验整条流程，不能据此宣称模型确认了回归。后续排序是另一任务。
- **六类故障。** [限流、撤权、超时、损坏及两种重启](report.md)中，有真实 403 和[运行中退出记录](../closeout/flight.jsonl)。模型超时和[结算前精确中断](../days-9-10/recovery.json)使用受控注入。未验证整机故障或多机恢复。
- **逐项交付。** 从[项目入口](../../../scripts/npm-p0/project.ts)核对四文件、续跑和只读复算。setup-python 单列[执行成本与引用](proof-setup-python/evidence.json)，四轮合计 147.270 秒。两项 semver 升级复用同一上游的原始发布页，按各自区间核对，不能算作两个不同上游。
