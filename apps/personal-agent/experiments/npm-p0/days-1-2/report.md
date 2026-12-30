# js-wacz 升级 glob 的回归复现与验收

2026-12-19 · npm P0 第 1–2 天 · 开发回归 1 例 · [原始 PR #41](https://github.com/harvard-lil/js-wacz/pull/41/files)

**已稳定复现业务模块加载回归。** 在 Linux x64、Node 18.20.8 的 ESM 导入条件下，A 两次通过，B 两次在 [index.js 第 9 行](https://github.com/harvard-lil/js-wacz/blob/167febc84b6183c4c971e5aec743e79406a4f847/index.js#L9) 失败。C 保留 B 的依赖，改用命名导入后，同一独立入口和构造检查均恢复。B 未进入构造函数，不能把第 222 行记成运行时故障点。

## 一条可以当场复核的轨迹

在仓库根目录运行 `node apps/personal-agent/scripts/npm-p0/replay.ts`。只需本机 Node 24，离线读取归档，无需安装样例或提供密钥。对照下表查看原始输出。表内为主实验，各行均从干净副本重新安装。同一行的各项检查也在独立进程和命名空间运行。

| 运行 | 安装 / 树核对 | 业务加载 | 构造并匹配两个文件 | 定向测试 | 原默认导入探针 |
|---|---|---|---|---|---|
| A1 | 323 / 通过 | [通过](logs/A1-load.txt) | [通过](logs/A1-call.txt) | [通过 1，跳过 19](logs/A1-test.txt) | [通过](logs/A1-probe.txt) |
| B1 | 342 / 通过 | [失败](logs/B1-load.txt) | [加载中止](logs/B1-call.txt) | [0 项执行](logs/B1-test.txt) | [失败](logs/B1-probe.txt) |
| A2 | 323 / 通过 | [通过](logs/A2-load.txt) | [通过](logs/A2-call.txt) | [通过 1，跳过 19](logs/A2-test.txt) | [通过](logs/A2-probe.txt) |
| B2 | 342 / 通过 | [失败](logs/B2-load.txt) | [加载中止](logs/B2-call.txt) | [0 项执行](logs/B2-test.txt) | [失败](logs/B2-probe.txt) |
| C1 | 342 / 通过 | [通过](logs/C1-load.txt) | [通过](logs/C1-call.txt) | [通过 1，跳过 19](logs/C1-test.txt) | [失败](logs/C1-probe.txt) |

1. [A1 的实际安装树](logs/A1-tree.txt)显示根包是 glob 8.1.0，ESM 解析到 `glob/glob.js`。入口导出 `WACZ`。独立调用传入 `fixtures/*.warc.gz`，构造后校验 `WARCs` 恰为 lil-about 和 lil-projects 两份夹具。结合[构造路径](https://github.com/harvard-lil/js-wacz/blob/167febc84b6183c4c971e5aec743e79406a4f847/index.js#L175-L240)，可推断执行了第 222 行的 `glob.sync(path)`。没有采集逐行覆盖率。
2. [B1](logs/B1-tree.txt)和 [B2](logs/B2-tree.txt) 均解析到 glob 10.3.3 的 `glob/dist/mjs/index.js`。两份加载原始输出 SHA-256 相同，退出码 1。首个诊断如下。

```text
file:///case/index.js:9
import glob from 'glob'
       ^^^^
SyntaxError: The requested module 'glob' does not provide an export named 'default'
```

3. [原测试文件](https://github.com/harvard-lil/js-wacz/blob/167febc84b6183c4c971e5aec743e79406a4f847/index.test.js#L9)也在第 9 行导入 glob。B 测试日志首个诊断仍指向业务文件。Node 测试框架把整个测试文件记为 1 个失败，`index.test.js:1:1` 是文件位置，实际没有进入测试断言。定向选择的是接受字符串或数组输入的构造测试。[测试第 241 行](https://github.com/harvard-lil/js-wacz/blob/167febc84b6183c4c971e5aec743e79406a4f847/index.test.js#L241)在另一个处理流程测试中，三侧都未执行。
4. [C 的参考差异](reference.json)在业务文件 9、222 行和测试文件 9、241 行分别将默认导入、成员调用换成命名导入和 `globSync(...)`。C 自带测试文件有变化，单列其结果。独立加载及构造命令的源码、参数和夹具均未变，它们也通过，支持维护者的迁移解释。
5. 独立探针省去 js-wacz，直接默认导入 glob 并对同一通配符调用 `sync`。A 两次匹配正确，B 两次和 C 一次均在探针自己的 `[eval1]:6` 报相同的缺失默认导出错误。C 恢复来自客户端用法改变。证据支持这一解析条件下旧导入不可用，未隔离全部传递依赖，不能推断 glob 是所有行为变化的唯一原因，也没有证明新版的 `sync` 方法本身被删除。

## 提交、清单与安装树

[清单](manifest.json)记录仓库、提交和用途。[A/B 计划](plan.json)与 [C 复核记录](reference.json)分别保存 GitHub API 来源、父提交、Git tree、每个文件的 SHA-256、锁内版本、根 glob 完整性值及差异。仓库为 MIT，见 [LICENSE](https://github.com/harvard-lil/js-wacz/blob/167febc84b6183c4c971e5aec743e79406a4f847/LICENSE)。三份锁均为 v3。

| 快照及完整 SHA | 根依赖声明 → 实装 | 文件核对 |
|---|---|---|
| [A 167febc84b6183c4c971e5aec743e79406a4f847](https://github.com/harvard-lil/js-wacz/commit/167febc84b6183c4c971e5aec743e79406a4f847) | ^8.1.0 → 8.1.0 | 升级前基线 |
| [B 857cbdec952f14b9116c093b89aa62034ae6aa23](https://github.com/harvard-lil/js-wacz/commit/857cbdec952f14b9116c093b89aa62034ae6aa23) | ^10.3.3 → 10.3.3 | 唯一父提交 A。只改 package.json 中 glob 一行及 package-lock.json（+248 / −17），其余 30 个文件相同 |
| [C 12fe776401cfc219a32d49573d1505acc4063708](https://github.com/harvard-lil/js-wacz/commit/12fe776401cfc219a32d49573d1505acc4063708) | ^10.3.3 → 10.3.3 | 唯一父提交 B。只改 index.js 和 index.test.js，各 +2 / −2。两份依赖文件和实装树均与 B 一致 |

按安装路径逐项比较版本。除了根 glob，新增下列 19 个路径，未移除路径，其余路径的版本不变。路径数包含嵌套和别名。两版均另有嵌套 glob 7.2.3，不能凭树中任意同名包判断升级已生效。

| 相对 node_modules 的位置 | 新增包及版本 |
|---|---|
| 根层，11 项 | @isaacs/cliui 8.0.2、@pkgjs/parseargs 0.11.0、eastasianwidth 0.2.0、foreground-child 3.1.1、jackspeak 2.2.2、minipass 7.0.2、path-scurry 1.10.1、signal-exit 4.1.0、string-width-cjs 4.2.3、strip-ansi-cjs 6.0.1、wrap-ansi-cjs 7.0.0 |
| @isaacs/cliui/node_modules，6 项 | ansi-regex 6.0.1、ansi-styles 6.2.1、emoji-regex 9.2.2、string-width 5.1.2、strip-ansi 7.1.0、wrap-ansi 8.1.0 |
| glob/node_modules | minimatch 9.0.3 |
| path-scurry/node_modules | lru-cache 10.0.0 |

## 隔离、失败和复跑

[原 CI](https://github.com/harvard-lil/js-wacz/blob/167febc84b6183c4c971e5aec743e79406a4f847/.github/workflows/test.yml)选 Ubuntu 和 Node 18.x，[清单](https://github.com/harvard-lil/js-wacz/blob/167febc84b6183c4c971e5aec743e79406a4f847/package.json)要求 ≥18。本实验采用 WSL2 Ubuntu 24.04.4 LTS x86_64，内核 6.6.114.1，Bubblewrap 0.9.0，Node 18.20.8，npm 10.8.2。未使用 OCI 镜像，无镜像 ID。[Node 官方压缩包摘要](https://nodejs.org/dist/v18.20.8/SHASUMS256.txt)为 `5467ee62d6af1411d46b6a10e3fb5cacc92734dbcef465fea14e7b90993001c9`，动态库摘要保存在计划的 environment 中。只复现目标用法，未搭建 CI 的签名服务。

- 预取仅访问公开固定提交、官方 Node 归档和锁中 registry.npmjs.org 的 tarball。A/B 共 316 个不同 URL，按锁内 SHA-512 校验。运行时由 npm 读取内容缓存，`ci --offline --ignore-scripts --no-audit --no-fund`。安装树逐目录读取实际 package.json，并用 `import.meta.resolve` 核对 ESM 入口。仅向进程提供选定源码、断言辅助文件、两份依赖文件和两份 WARC。检查时安装树也只读。
- [隔离探针](logs/env-isolation.txt)在任何目标代码执行前核实 UID 65534、无有效 capabilities、运行时只读、对外连接 ENETUNREACH、文件上限 64 MiB。只有回环接口和 HOME、PATH、PWD 三个环境变量，HOME 指向一次性 /tmp。无宿主工作区、用户目录或管理套接字。每条命令由 systemd 限制为 1 核配额、内存 768 MiB、禁用交换、最多 96 个任务、570 秒运行时间和 5 秒终止宽限，外层 600 秒超时。共享 WSL 内核，不等同独立虚拟机。
- [首次失败](failed-install/runs.jsonl)的 5 次安装均退出 243，[首个错误](failed-install/logs/A1-install.txt)为 npm 创建目录时 EACCES。宿主目录属主与命名空间内身份不匹配。改为在私有 0700 实验目录下仅给临时 node_modules 开放安装写入。该批无业务执行，离线结论为无法验证，未混入有效轮次。
- 主实验[第 1 天进度](day1.json)绑定前 14 条记录，[A/B 封存](ab.json)绑定前 26 条及计划摘要，随后加入 C 的 6 条。已在准备阶段人工看过 C 的差异。这是已知答案的开发样例，永不进入盲测。执行 A/B 时未挂载 C，判定函数不读参考修复。
- 从空目录复验，预取先后在 Node 和 A 源码归档下载时出现 `curl: (18) Transferred a partial file`，两次均在安装前终止。改用临时文件和可重试下载后，在新空目录重取并核验全部输入。[完整复跑](repeat/runs.jsonl)再次得到 A 通过 2 次、B 相同失败 2 次、C 恢复 1 次。两批共 4、4、2 次有效运行，仍仅 1 个真实案例。[复跑计划](repeat/plan.json)记录最终执行脚本摘要，主实验与复跑间只有 prepare.py 变化。
- [主实验日志索引](runs.jsonl)逐条给出 id、阶段、完整命令、毫秒耗时、退出码、合并输出路径和 SHA-256。日志仅出现隔离路径。以 [checksums.json](checksums.json) 校验主批和各子批摘要，重算两个日志前缀，再从实装版本、退出码、首条异常和 TAP 测试计数独立判定。比较时只保留失败阶段、相对文件行号、异常类和关键消息，排除时间、栈和临时目录。本次总摘要文件的 SHA-256 为 `56af8d27bcd6dc08f90a63ed04422bbb7e41b09b6c263a9c5df5ff949c024e99`。摘要可检测归档改动，未提供外部签名。

## 从仓库根目录复现

以下命令均已实跑。前两条只需本机 Node，离线执行。后两条依赖当前仓库已安装的开发环境。

```powershell
node apps/personal-agent/scripts/npm-p0/replay.ts
node --test apps/personal-agent/test/npm-p0.test.ts
npm run check
npm run check --workspace apps/personal-agent
```

完整重跑使用 PowerShell 7 和启用 systemd 的 WSL2 Ubuntu x86_64，需 Python 3.12、curl、Bubblewrap 0.9.0、systemd-run、cgroup v2 和公网预取权限。下列命令使用 Linux root 启动资源受限的隔离进程，第三方检查在隔离内以非特权 UID 运行。只在受信的本地仓库执行。每次新建私有目录，保留缓存和全部证据，不覆盖上述归档。

```powershell
wsl.exe -d Ubuntu -u root --exec bash -c 'set -eu; scripts="$PWD/apps/personal-agent/scripts/npm-p0"; test -f "$scripts/prepare.py"; cd "$(mktemp -d /var/tmp/npm-p0.XXXXXXXX)"; pwd; python3 -B "$scripts/prepare.py" --prefetch; python3 -B "$scripts/run.py" --run'
```

命令输出的 `trial-*/evidence` 是该批次归档。可从 Windows 使用 `node apps/personal-agent/scripts/npm-p0/replay.ts '\\wsl.localhost\Ubuntu\var\tmp\<实验目录>\<trial 目录>\evidence'` 复算新批次，替换为输出的真实目录名。本机已用实际 WSL 路径和复制回工作区的归档分别验证，两者结论一致。GitHub 归档字节或公开依赖发生漂移时，应重新核实来源，禁止跳过摘要或回退到宿主运行。

[准备](../../../scripts/npm-p0/prepare.py)负责固定版本、预取和摘要。[隔离](../../../scripts/npm-p0/isolate.py)设置边界。[案例](../../../scripts/npm-p0/case.py)固定命令、夹具和成功断言。[执行](../../../scripts/npm-p0/run.py)分轮和封存。[复算](../../../scripts/npm-p0/replay.ts)读取记录，[判定](../../../scripts/npm-p0/decision.ts)只接收两侧观测。模拟测试只在[定向测试文件](../../../test/npm-p0.test.ts)内。它们不增加真实案例数。

## 验收与后续输入

- **验收通过，可以进入第 3 天。** 真实用例、两轮干净对照、独立复跑、C 复核、失败记录、断网复算和候选登记均已完成。8 项定向测试通过，覆盖稳定回归、双侧通过、坏基线、错误版本、波动、缺轮、零有效测试、仅探针失败和摘要篡改。仓库根检查和 personal-agent 工作区检查均以退出码 0 完成，Biome 分别检查 2,891 和 302 个文件，均未改写文件。
- **边界。** 本次只覆盖 Linux x64、ESM 加载和构造输入展开。未验证 CommonJS、其他 Node 版本、归档写入、签名、全量测试或生产场景。没有模型调用、补丁生成、线上判定或下游评测成绩。复算器只识别当前缺失导出的加载诊断，其他失败保守列为无法验证。未核实 glob 的 GitHub Release 覆盖。
- **可复用输入。** 仅取仓库、A 完整 SHA、包名 glob、目标 10.3.3，再从 A 的锁读取 8.1.0。旧锁 SHA-256 为 `10e7dbe49d854b657351169ad0d353a624c22eefbf477b17ede522b144eff432`。不要把整份归档、参考提交、PR 讨论、诊断或行号发给 Agent。
- **候选。** [登记表](candidates.jsonl)中的 [actions/setup-go v5.0.0](https://github.com/actions/setup-go/tree/0c52d547c9bc32b1aa3301fd7a9cb496313a4491) 为 MIT 单根 TS 项目。[完整锁文件](https://github.com/actions/setup-go/blob/0c52d547c9bc32b1aa3301fd7a9cb496313a4491/package-lock.json)锁定直接依赖 semver 7.5.4，拟升级至 [7.7.2](https://github.com/npm/node-semver/releases/tag/v7.7.2)，Release ID 218049589，有正文。已核对[预发布版本转换测试](https://github.com/actions/setup-go/blob/0c52d547c9bc32b1aa3301fd7a9cb496313a4491/__tests__/setup-go.test.ts#L652-L655)。还没有目标锁或运行结果，不预设影响结论。
- **现有能力。** read-dependency 能核验受授权根直接依赖的声明和 v2/v3 锁，无法确认进程实际加载版本。project 采集 TS、TSX、MTS、CTS，import-index 记录静态命名导入和别名位置，默认和命名空间导入只标记缺口，不追踪成员调用。js-wacz 的 JS 不进入该索引。本轮位置来自人工源码复核和真实诊断，没有新增生产定位器。

## 简历表述

为 npm 升级影响分析实现断网隔离复现实验与离线证据复算，核对真实项目提交和安装树，在同一开发案例中复现 4 次 ESM 加载失败，并用维护者版本完成 2 次独立恢复验证。

## 90 秒面试讲解

我当时想确认一个问题，升级依赖后，用户原来的代码还加载得起来吗？如果直接看维护者的补丁，会看到业务和测试一共改了四处，很容易误以为这四处都运行失败了，或者只要新测试通过就证明问题修好了。

我把 js-wacz 的三个提交拆开。A 用旧依赖，B 只换清单和锁文件，C 才引入维护者的修改。我先比较所有文件摘要，在隔离环境中断网安装，逐个核对实际包版本。A 能加载模块，构造函数也找到了两份文件。B 两次都在第 9 行导入 glob 时失败，根本没走到第 222 行。测试框架还记了一个文件失败，但没有执行断言。于是我把业务加载单独作为主检查。

B 同时多了 19 个依赖路径，所以我又单独验证旧导入，在新版复现相同错误。封存 A/B 后，C 用同一套新版依赖通过了原来的独立检查，旧导入探针依然失败。这支持迁移解释。

npm 负责安装，Node 负责解析模块，Bubblewrap 提供隔离。我实现的是提交约束、实际依赖树核对、分阶段检查、证据封存和离线判定。面试现场可以直接复算，也能看到第一次安装失败为什么没有被算成升级回归。
