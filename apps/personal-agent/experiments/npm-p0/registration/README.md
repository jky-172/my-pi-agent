# npm P0 独立候选登记

2026-12-20 补齐第 1–2 天的登记起点。[登记表](candidates.jsonl)新增 1 条待独立复核的真实升级，已冻结独立题仍为 0。原有三个开发项目保持原用途。本次只做元数据初筛。

## 如何选到这条升级

按[初筛资格](criteria.md)和[预先写下的检索顺序](search.md)查询公开 GitHub 元数据。7 次机器人查询返回 7 个不同 PR，其中 5 个按顺序核对，排除 4 个，暂收 1 个，剩余 2 个只见标题。诊断检索的 7 个非机器人标题另计。

| 顺序 | 记录 | 处理 |
|---|---|---|
| 1–2 | actions/github-script #656、#672 | 更新工作流操作，未更新 npm 包，排除 |
| 3 | [actions/labeler #672](https://github.com/actions/labeler/pull/672) | 仓库出现在 [flash-200 的历史来源](../../flash-200/history.json)，排除 |
| 4 | [actions/typescript-action #765](https://github.com/actions/typescript-action/pull/765) | PR 元数据有 2 个提交、3 个改动文件，超出根清单和锁两个文件的范围，排除 |
| 5 | [actions/javascript-action #329](https://github.com/actions/javascript-action/pull/329) | 一个机器人提交，只变更根锁文件，暂收，停止检索 |
| 6–7 | actions/add-to-project #470、actions/dependency-review-action #603 | 同一页余项，未核资格，不计入排除 |

历史清单和两批公开实验输入按仓库、包名去重，共 798 个仓库名、528 个包名。候选的上下游和包名在上述名单及现有 P0 开发题中均未匹配。已用历史名单排除 `actions/labeler`，不能把这一结论外推到未公开的调试来源。

## 可复核证据

以 [Dependabot 升级提交](https://api.github.com/repos/actions/javascript-action/git/commits/680b5419dfbe1a2b57e59ddcfa509658451d3c13)的唯一父提交为旧快照。按路径、文件模式和 Git 对象 ID 比较[旧树](https://api.github.com/repos/actions/javascript-action/git/trees/3a1899fd9df54422debbf33d65d18062e7630447?recursive=1)和[目标树](https://api.github.com/repos/actions/javascript-action/git/trees/398eec60d6d29e4b97deeabed07e647a981b634b?recursive=1)，均未截断。22 个文件中 21 个相同。仅根目录有 `package.json` 和 `package-lock.json`，没有 workspaces 或其他包管理器的锁文件。

- 两侧[项目清单](https://github.com/actions/javascript-action/blob/3377b7aab7f3fb8a4983e67521a994bcab81be19/package.json)均声明直接生产依赖 `@actions/core@^1.10.0`。[旧锁](https://github.com/actions/javascript-action/blob/3377b7aab7f3fb8a4983e67521a994bcab81be19/package-lock.json#L20)和[目标锁](https://github.com/actions/javascript-action/blob/680b5419dfbe1a2b57e59ddcfa509658451d3c13/package-lock.json#L20)均为 v2。逐字段比较，只变动一个安装路径的版本、下载地址和完整性值，锁中两处记录都从 1.10.0 升至 1.10.1。
- [下游许可](https://github.com/actions/javascript-action/blob/3377b7aab7f3fb8a4983e67521a994bcab81be19/LICENSE)为 MIT。[PR 创建前的上游清单](https://github.com/actions/toolkit/blob/c5c786523e095ca3fabfc4d345e16242da34e108/packages/core/package.json)确认包名、目标版本、上游仓库及 MIT 声明。未验证实际发布包或 Release 覆盖。
- [既有 Jest 用例 `test runs`](https://github.com/actions/javascript-action/blob/3377b7aab7f3fb8a4983e67521a994bcab81be19/index.test.js#L19-L24) 通过子进程启动源码入口。它对输出没有业务断言。后续要独立核对相关行为覆盖和隔离运行条件。两侧各有 15 个安装路径只记录 SHA-1，预取前需参照[既有预取逻辑](../../../scripts/npm-p0/prefetch.py)补核注册表 SHA-512。没有执行下游代码或调取 CI 结论。

## 校验与移交

[来源摘要](source.json)只保存核对所需的元数据。Git 对象 ID 用于重新读取固定的源文件，本地 SHA-256 校验表用于检查登记材料有无改动。下列 PowerShell 命令从仓库根目录离线运行。它检查登记材料和版本坐标，不能代替联网重读两份锁或执行验证。

```powershell
$dir = 'apps/personal-agent/experiments/npm-p0/registration'
$hashes = Get-Content -Raw -LiteralPath (Join-Path $dir 'checksums.json') | ConvertFrom-Json -AsHashtable
foreach ($name in 'README.md','criteria.md','search.md','candidates.jsonl','source.json') {
    if ((Get-FileHash -LiteralPath (Join-Path $dir $name)).Hash -ne $hashes[$name]) { throw $name }
}
$rows = @(Get-Content -LiteralPath (Join-Path $dir 'candidates.jsonl') | ConvertFrom-Json)
$source = Get-Content -Raw -LiteralPath (Join-Path $dir 'source.json') | ConvertFrom-Json
if ($rows.Count -ne 1 -or $rows[0].sha -ne $source.parents[0] -or $rows[0].upgrade -ne $source.head) { throw 'commit' }
if ($rows[0].from -ne $source.old.version -or $rows[0].to -ne $source.target.version) { throw 'version' }
$rows | Select-Object id, repo, package, from, to, status
```

待独立保管者复核重复来源、同一迁移和答案接触情况，再由人工核对检查范围。登记材料只供候选交接，不向模型提供 PR、升级提交或测试线索。本轮未建立正式分组、标签或成绩。
