# 路径留出集的独立执行协议

**状态为 `not_run`。** 本轮无人独立保管，计划的 4 对、8 次策略执行均未开展。单元测试只有临时构造的内存输入，所有来源和版本均为测试占位，不能计入实测。另行规划的 4 条文本留出不经此入口。

## 冻结与隔离

1. 保管者依据[标注规范](../../../../docs/annotation-spec.md)准备 3 例真实、1 例合成。覆盖两个不同包的同名异路径、一个真实子路径隔离、一个 scoped 包带别名的命中。先核锁文件、版本区间、上游原文和扫描范围。封存来源修订、采集日期、原始文件哈希、许可和替补顺序。保管者与第二人分别写标签，保存原始一致数、争议仲裁和所有者签认。
2. 独立目录分开保管输入和标签。仅向断网执行环境挂载只读无答案输入、冻结的代码及其依赖。禁用账号凭据。执行前记录代码、锁文件、[排除表](sources.json)、输入与评分约定的哈希。不得将标签、修复补丁、测试、期望位置、场景名、提示答案的文件或注释交给预测端。
3. 文件名及原文仍是文本通道。字段白名单不能验证匿名化、来源真实性、授权或快照完整性。保管者另查改名、镜像、正文近重复、项目派生、已看过的候选和跨组发布。缺证据须记录缺件，禁止调换样本凑数。

## 输入约定

[入口](../../scripts/evaluation/blind.ts)只接收 UTF-8 JSON 对象。顶层仅有 `protocol`（固定 `blind-paths-1`）和 `cases`（严格 4 条）。子对象同样拒绝额外字段。

| 每例字段 | 要求 |
|---|---|
| `id`、`sourceType`、`rule` | H01–H04 各一次，`real` 3 条、`synthetic` 1 条。规则为 `high-breaking-v1` 或 `high-breaking-removal-v1` |
| `packageName`、`installedVersion`、`targetVersion` | npm 包名与严格递增的稳定版本。预核定区间内只有一条适用的目标 Release，保管者核对锁文件中该包的精确版本 |
| `project` | `repository`、`commit`（40 位小写十六进制）、`lockSha256`、`files`、`scanGaps`。合成来源也需固定夹具修订和锁文件摘要 |
| `project.files` | 1–64 个文件，每项仅含 `file`（相对 .ts 路径）、`firstLine`（从 1 起）、`source`。只做内存静态解析。节选即使从首行开始也应声明 `excerpt` |
| `project.scanGaps` | 确认扫描完整才用空数组。其余填写 `excerpt`、`missing_file`、`scan_limit`。解析器检测到的转导出等缺口另行合并 |
| `release` | `repository`、`releaseId`、`tagName`、`releaseUrl`、`rawBody`、`publishedAt`、`collectedAt`。真实上游使用 GitHub，合成使用 example.invalid，合成上下游仓库均以 synthetic/ 开头 |
| `changes` | 1–32 条独立核定的上游变更，遵照 [changeSchema](../../src/extraction.ts)。每项绑定该发布及原文行列、证据片段。禁止从下游推补路径或符号 |

入口对上下游仓库不区分大小写查重并排除开发仓库，额外排除 D09 下游和旧名。检查批内重复发布 ID、发布正文、下游提交与文件名，并对照开发目录中的 4 个公开正文摘要和 SWE 初筛提交。该流程只验证给定上游事实下的路径匹配，内部 `fixture` 表示已核定的单发布范围，不证明 GitHub 抓取完整。无法核定单发布范围时不适用。

## 保管者执行与揭盲

在隔离副本的 `apps/personal-agent` 目录执行，两个路径均指向保管者私有目录。输出文件必须尚不存在。

```sh
node --conditions=source scripts/evaluation/blind.ts /private/input.json /private/predictions.json
```

输出包含输入和目录摘要、逐例来源、修订、扫描缺口与 V1/V2 成对预测。无网络、模型调用或通知投递。输入摘要按完整 UTF-8 文本计算，逐例对象摘要按解析后字段顺序计算。结果包含仓库、文件名与代码位置，禁止直接公开。

保管者封存首轮预测后单独按 ID 连接标签，核对每例两种策略的影响、原因、行级位置和离线提醒建议。分来源报告原始计数、误报和漏报、待核实及未完成数。入口不读标签、不打分，不能阻止使用另一输出路径重复运行。失败或缺件仍按 4 对计划记录，暂停切换。揭盲后用于调整的样本转为回归集。
