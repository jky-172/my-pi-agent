# 一次升级请求如何补齐参数

用户说「那下一个版本呢？」时，直接把上次目标版本加一可能查到根本没有发布的版本。沿用旧目标又会把上次问题重算一遍。[parseUpgradeIntent](../src/agent/intent.ts) 沿用同一用户、同一项目已经确认的包名，清除旧目标和旧链接，只问要分析的稳定版本。

## 为什么先在程序里判断

模型能理解更多口语，但让模型先猜包名和版本会占用每个任务最多四次模型请求中的一次，还要额外校验项目归属。首版使用中文关键词和明确的 npm 包名、稳定版本或发行链接做确定性解析。这一步不调用模型，不打开项目和数据库，不创建任务。

| 输入 | 宿主已确认 | 结果 |
| --- | --- | --- |
| 帮我分析 example-sdk 从当前版本升级到 2.0.0 是否会影响项目。 | project-b | 得到项目、包名、目标版本 |
| 帮我看看这个 Release 会不会影响当前项目。 | 仅项目 | 询问包名和目标版本，也可补一条已登记的发布链接 |
| 分析一下 axios 升级有没有风险。 | 项目和上次 example-sdk 的目标 | 保留项目、改用 axios，只问目标版本 |
| 那下一个版本呢？ | 项目、包和旧目标 | 只问目标版本 |
| 帮我看看。 | 无 | 询问项目、包名和版本 |
| 分析项目中的所有依赖。 | 任意 | 说明只支持单个依赖的只读分析 |

## 代码中的边界

```ts
const first = parseUpgradeIntent("分析一下 axios 升级有没有风险。", { projectId: "project-b" });
if (first.kind === "clarify") {
    const next = parseUpgradeIntent("目标版本是 v1.9.0", first);
    // next.kind === "analyze_upgrade"。至此只弄清了用户的请求。
}
```

用户提供的文字不能赋予项目权限。宿主选择当前会话已确认的项目，同一用户和项目内才可把补参结果带到下一次调用。切换用户或项目时丢弃上文。解析器不保存历史。只有 `analyze_upgrade` 可继续检查授权和可用数据源。上例演示参数补全，不能证明该项目使用 axios，也不会为它注册上游仓库。

- `clarify` 给出已解析字段、缺失字段和具体问题。字段齐全但用户只说「帮我看看」时，缺失列表为空，先确认是否要做升级分析。
- `unsupported` 用于批量、写操作、文字切换项目或明确的来源冲突。调用方直接返回说明。
- `analyze_upgrade` 仅包含请求范围。包名和版本复用[工具参数约束](../src/tools/protocol.ts)。即使用户写了「从 1.0.0 升级」，区间起点仍须由 [read_dependency](../src/tools/read-dependency.ts) 核对锁文件。

例如 `https://github.com/eemeli/yaml/releases/tag/v2.9.1` 只能对应[登记表](../src/tools/fetch-release-range.ts)中的 yaml 和目标 2.9.1。解析器只接受能唯一对应包的公开 GitHub 稳定版本链接。自定义域名、凭据、查询串、预发布标签和不明仓库会要求补充有效链接。请求本身永远不会访问该网址。后续取证仍由宿主选用固定快照或登记的 GitHub 接口。

## 验证

在仓库根目录用 PowerShell 执行以下命令。首个断点放在 [parseUpgradeIntent](../src/agent/intent.ts)，看第二次传入的 `confirmed`。另一个断点放在同文件的 `parseRelease`，看用户名、仓库名和标签如何匹配。

```powershell
Set-Location apps/personal-agent
node --conditions=source --test test/intent.test.ts
```

[离线测试](../test/intent.test.ts)覆盖上表以及带作用域的包名和版本写法 `@scope/sdk@2.0.0`、项目越界、冲突版本和无效链接。首版不处理通用对话、跨项目记忆、任意 Git 标签或自动查找下一版本。复杂描述建议拆成一条明确的升级请求。
