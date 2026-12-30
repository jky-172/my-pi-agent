# RSI 离线采集与私有评分

[人工复核清单](checklist.md) · [独立验证材料要求](README.md) · [合成报告](../../experiments/rsi/validation/report.md) · [封存摘要](../../experiments/rsi/validation/summary.json)

**开发工具只支持开发预评估和合成演练。** 命令不接入会话、正式台账或发布服务，不调用模型，不安装或运行待评项目。需要保留独立性的题目由独立方在受控环境中保管，止于筛查和盲标，不能用下文的开发预测消耗它们。

## 已实际核验的范围

- [接触清单重建](../../scripts/rsi/validation/contacts.py)从 27 份本机记录恢复 2,101 个 PR、1,452 个按名称去重的仓库。重建版摘要为 `8c8ac86db4d74f81549dde93ed3077a5473e15fbb50483a6c0bc9decd4ebbe29`。同一批历史题在原底稿和重建版上排除结果一致。原始文件留在本机。
- 读取第三周补充轮 runs 对应的 17 条真实历史记录，10 条重建了两侧源码、锁文件和发布包，5 条未满足直接 require 约束，2 条原仓库无法确认。10 条全部命中历史开发记录，其中 9 条另有 Release 缺口。零条进入待标名单。采集索引摘要 `160589e22ee77068d4e76a50839f8ef0e17caece525e4fc98b6bdc6935c14813`，重建版筛查摘要 `e4e502e812af8eb099bde55bccb724f807bd97a760d862649e588c8e4420ed53`。这些数量仅反映采集筛查。
- 免费 GitHub API 返回 HTTP 403，匿名额度剩余为 0。未取得本轮在线样本。模拟传输测试覆盖了公开 PR 到双份 ZIP、锁文件、npm 包完整性与 Release 页的读取，并验证替换包与非 GitHub URL 被拒。在线链路仍待额度恢复后复验。
- 另用第八周已有合成材料跑完整隔离流程，正例 Top-3 从 1/2 到 2/2，两个反例未新增错误绑定。两次调用共约 50.4 秒，包含 WSL 与运行时准备，不含采集、打包和评分。合成结果只验证工具。已在另一目录只读复算。分别改动解压副本的 Markdown 和预测后，复算均拒绝。

## 不联网复算

在 `apps/personal-agent` 下使用 Node 24.23.0、PowerShell 和现有工作区依赖。复算不需要 WSL、私钥或网络。[合成包](../../experiments/rsi/validation/synthetic.zip)的 SHA-256 为 `e55fc5241221cea1ed0157eb3a7e233c423300a3b818955d14d5cb8d6184372d`。其中只有合成答案，真实标签不能用这种方式分发。

```powershell
$cli = "scripts/rsi/validation/main.ts"
$temp = Join-Path $env:TEMP ("rsi-" + [guid]::NewGuid())
Expand-Archive -LiteralPath experiments/rsi/validation/synthetic.zip -DestinationPath $temp
$plan = "8270d142487693f22a4e6723da780656beebbabb8e0fac100f3e464eb3b3cd77"
$predictions = "93a0d3c6a0ce6075d30f9d7e256ef8f8040c245af80cdda8d5e3b69a6bf10ab1"
$report = "c75a85345720a1c8831c00fd7cc3c51dcf0df8fcb226db6cca05ec338e43ee79"
node --conditions=source --permission "--allow-fs-read=*" $cli replay "$temp/demo3" $plan $predictions $report
```

## 采集和排重

使用 Windows Python 3.11 与 curl。输出目录必须是新目录，父目录由保管方控制。以下在本机重建已见集合。第三周私有检索缓存缺失时重建会停止，不能用空名单替代。追加历史开发批次时，将所有以往 fetch 输出目录按顺序传在 contacts 输出目录后，完整保留失败 PR。不要把当前待筛批次传成历史。

```powershell
$cli = "scripts/rsi/validation/main.ts"
$work = Join-Path $env:TEMP ("rsi-dev-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $work | Out-Null
$contacts = python -B scripts/rsi/validation/contacts.py "$work/contacts" | ConvertFrom-Json
$ids = Get-ChildItem .artifacts/npm-p0/w3s-2/runs -Filter "s*.json" | Select-Object -ExpandProperty BaseName
$batch = python -B scripts/rsi/validation/collect.py history "$work/history" $ids | ConvertFrom-Json
node --conditions=source $cli screen "$work/history" $batch.index "$work/contacts" $contacts.pin "$work/screen"
```

[采集器](../../scripts/rsi/validation/collect.py)的 `history` 只读旧缓存。在线 `fetch` 接收事先选好的公开 PR URL，复用第三周的 ZIP 树和锁文件检查、第四周发布包投影。限定 Dependabot 单提交、根目录直接依赖、稳定三段版本、两侧仅清单与锁变化、有许可文件和字面量 require 的 CommonJS 项目。只读固定 GitHub、codeload 和 npm 地址，不接收密钥。范围有限，不能据此推断所有项目的平均表现。

```powershell
# 每行一个已获准用于开发的公开 PR URL
$urls = Get-Content -Encoding utf8 -LiteralPath "$work/development-prs.txt"
$batch = python -B scripts/rsi/validation/collect.py fetch "$work/prs" $urls | ConvertFrom-Json
$screen = node --conditions=source $cli screen "$work/prs" $batch.index "$work/contacts" $contacts.pin "$work/selected" | ConvertFrom-Json
```

[筛查器](../../scripts/rsi/validation/screen.ts)核验采集索引与接触清单摘要。以仓库、历史别名、上下游、历史包名、PR、提交、归档、版本对、同批源码内容和清单声明的原仓库做关联分组。相同源码按文件内容摘要排序，能识别纯改名。整组隔离已见或重复样本，保留失败原因。Release 需覆盖截止时间前的目标版本。索引中的 `blocked` 与各排除原因可能重叠。仍需人工核实模板衍生、改名、永久 ID、历史资料完整性与授权。重建清单不能代替正式排除集或台账。

## 开发盲标、预测与报告

1. 保管方在 `selected/screen.json` 查排除原因，按序号对应 `prs/<序号>/material.json` 核验证据。用 `selected/review/review-<筛查摘要>.json` 的私有副本填写每题 privateReview，保持原顺序、快照、provenance 和输入摘要。参考[标注字段](README.md)。只有完整正反例、证据和无未决争议才能进入开发试评。私有目录需单独限制 Windows 访问权限。
2. [prepare](../../scripts/rsi/validation/private.ts)按预定正反例数复核输入和标签，生成分开的 public 与 private 封存目录。保管方只向预测端提供 public 目录，保留 private 目录供评分。隔离进程只读运行所需输入。登记摘要和后续两个根摘要应另行保存。
3. [预测器](../../scripts/rsi/validation/run.ts)复用 WSL2、Bubblewrap、libseccomp、已有 x86-64 Linux Node 18.20.8 归档。归档 SHA-256 由 [prepare.py](../../scripts/npm-p0/prepare.py)固定。传入 WSL 绝对路径。每侧单独建命名空间，以 UID 65534、空凭据、只读挂载运行，进程过滤器仅允许创建线程。每次执行都实测拒绝联网、写入、读取宿主目录与创建子进程。没有宿主回退。预测失败保留预留文件，禁止覆盖。该入口没有正式操作恢复或授权能力。
4. [评分器](../../scripts/rsi/validation/report.ts)先核对两侧预测、预算、隔离记录和登记摘要，再打开私有答案，复用第三周位置评分与 RSI 判定。只在 report 生成汇总，逐题明细保留在 private。实际验证还需保管方审查可执行文件、操作系统信任、文件访问权限和角色独立性。本机探针不能替代外部证明。

以下变量由保管方事先设定。`$reviewDir` 指向已填表所在目录，`$positives` 和 `$controls` 是预定分母，`$nodeArchive` 是上述 Linux 归档路径。命令失败即停止，不根据结果修改分母。

```powershell
$run = "$work/development"
$plan = node --conditions=source $cli prepare "$work/selected" $screen.pin $reviewDir $positives $controls $run | ConvertFrom-Json
# 合成演练可改用以下两行生成独立计划，不需要任何人工标签
# $run = "$work/synthetic"
# $plan = node --conditions=source $cli synthetic $run | ConvertFrom-Json
$predictions = node --conditions=source $cli predict $run $plan $nodeArchive | ConvertFrom-Json
$report = node --conditions=source $cli report $run $plan $predictions | ConvertFrom-Json
node --conditions=source --permission "--allow-fs-read=*" $cli replay $run $plan $predictions $report
```

## 定向回归

```powershell
python -B scripts/rsi/validation/test_collect.py
node --conditions=source --test test/rsi-validation.test.ts
```
