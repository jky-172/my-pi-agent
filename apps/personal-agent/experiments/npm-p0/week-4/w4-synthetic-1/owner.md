# 所有者操作清单 · w4-solo-1

当前停在准备。没有正式成绩。工作目录均从仓库根目录起，`$w="apps/personal-agent/scripts/npm-p0/week4"`。以下操作只在个人保管机完成。保管目录 `$vault` 和主机归档目录 `$hostDir` 使用仓库外两个独立空目录。保管目录、模型端和评分端分账户。不要上传私钥、个人材料、映射或原始回执。

## 1　保管与核准

1. 对照另存的原摘要运行 [commands.txt](commands.txt) 前半部。若原根不符，停止并核对原件。已有 `.artifacts/npm-p0/w4-releases-1` 是原始分页缓存，须随两批私有原件备份。`python -B "$w/custodian.py" fetch` 仅供保管端预取缺页，使用匿名公开 GET。冻结后不得原位补抓。当前 1 个缺页需本人决定能否接受覆盖范围，任何重采或换样另开版本。
2. 运行 `node --conditions=source "$w/custody.ts" stage $vault`。仅在私有目录生成随机题号映射、材料、review.json 和预算模板。运行前核对可用磁盘。先用 observations.json 查阅未附建议的取证摘录与原件摘要。禁止把原题号、预审顺序或取证路径直接给模型。原预审页面是 preview，不能导出正式标签。
3. 在 review.json 逐题填写经核对的 JS/TS、独立依据 basis、触及用法与限制 scope、每轮实际测试数 tests。没有测试时写实际 0，没有运行记录时保留空数组。核验树、入口、锁、故障位置、直接调用、覆盖和反证。材料不足不得猜测。JS 公开检查仅 load，TS 为项目同配置 tsc，严禁把私有 TS 转译探针当作公开结果。
4. `node --conditions=source "$w/custody.ts" prepare $vault` 生成题单、独立证据引用、正式待签页 owner.html。离线打开，逐题先独立判断再看建议，保存分歧、裁定、依据与调用位置完整性，完成后导出 labels.jsonl 到保管目录。所有者标识须与公钥清单一致。导出记录仍需整批签名。未审保持待审，不接受 AI 代签。配额或证据变化另开版本，旧目录不覆盖。

## 2　隔离、核价与单签

- `node --conditions=source "$w/custody.ts" binding $vault` 输出批次、实现、输入和计划摘要。把无敏感内容的探针布置在真实受限账户的同一访问边界，保存正向读取和拒绝日志。`probe.ts` 的 synthetic 回归结果不能填作正式记录。
- 按 [attest](../../../../scripts/npm-p0/week4/custody.ts) 结构建立隔离记录。包含上述四个摘要字段、mode 为 restricted_account、不同的 account 与 custodian、transcript 原始实测日志摘要，以及 A/B/C/R/D/E 顺序的 probes。每项 allowed 为实际成功读取本组输入，denied 依序含 custody、labels、preview、report、independent、future-log，静态另有 public-log。报告、对话和策略提示不得进入被测上下文。文字声明和文件摘要本身不能替代人工核实。
- 原始实测日志、隔离记录、报价原文均按原字节 SHA-256 存到 `blobs/<摘要>`。填写 custody.json 的 batch、reviewer、isolation、sourceReview、selection、isolationRecord、at，at 应不早于所有裁定。将 budget.template.json 另存为 budget.json，本人核定报价 URL、原文摘要、报价及到期时间、模型、输入上限、每百万输入与输出的微元价、总上限和磁盘、内存、并发限额。最坏单次预留为 `ceil((输入上限×输入价+2048×输出价)/1000000)` 微元，每题 4 倍，全批 96 倍。未核定时保持关闭。
- 按 D-064 由本人在仓库外使用 Ed25519。trust.json 只含 `{"batch":"w4-solo-1","owner":{"id":"本人标识","key":"公钥 PEM"}}`。核实身份和公钥来源后分开保管清单文件的原始 SHA-256，记为 `$trust`。禁止用待查文件现场摘要充当外部信任锚。
- `node --conditions=source "$w/custody.ts" request $vault $trust` 生成待签 owner.txt。逐一核对旧源码、检查、证明、预算和应用版本后，本人用独立离线签名工具对原字节签名，将二进制签名保存为 owner.sig。未确认不得继续。
- 依次运行下面的命令，每次先确认退出码。seal 只运行一次，将输出根另存为 `$root`。verify 检验封存时点，ready 另查当前授权和有效期，均不发请求。

```powershell
node --conditions=source "$w/custody.ts" preflight $vault $trust
node --conditions=source "$w/custody.ts" seal $vault $trust
node --conditions=source "$w/custody.ts" verify $vault $trust $root
node --conditions=source "$w/custody.ts" ready $vault $trust $root
```

## 3　正式适配与离线复算边界

本次提供主机侧验收和封存接口，不自动派发正式任务。真实 runner 仍需在隔离环境接入、验证取证投影和限额，不能用 synthetic.ts 替代。实际报价、执行账户、模型传输和 24 题的完整原始回执未联调。不得直接把 plan.json 或整个主机目录交给模型。

1. 放行后 `node --conditions=source "$w/handoff.ts" plan $vault $trust $root $hostDir` 生成主机计划。运行端校验实际挂载字节、工具链、实现与签认摘要，按 [archive.ts](../../../../scripts/npm-p0/week4/archive.ts) 的 Static[] 交回 submitted-static.json。执行前以 [ledger.ts](../../../../scripts/npm-p0/week4/ledger.ts) 的 journal 独占预留，未知停止。禁止按首排补终答。运行 `node --conditions=source "$w/handoff.ts" static $vault $trust $root $hostDir` 并分开保管 `$staticPin`。
2. 静态封存通过后，复用审核过的 WSL2/Bubblewrap 清单，预取与执行分离，离线干净安装两锁各两次。每轮 600 秒，核对实际树、编译器、入口、环境、命令、测试数、退出码和签名。保留原始运行记录，D/E 仅用同一投影。按 Execution[] 交回 submitted-public.json。运行 `node --conditions=source "$w/handoff.ts" public $vault $trust $root $hostDir $staticPin` 并另存 `$predictionPin`。这些命令验证提交记录，不证明外部执行器未伪造记录。
3. 评分端执行 `node --conditions=source "$w/offline.ts" $vault $trust $root $hostDir $staticPin $predictionPin`。先重验预测与静态封存，再验正式根、逐题对齐。生成私有 private-results.json 与 blind-review.json。另在原件的受控工作副本复算，避免重写已有产物。同一非空输出或无独立来源不得当作真值。人工另核表达是否夸大、是否缺引用，盲审未完成不得宣称冲突漏检为零。
4. 本目录 public.ts 只核验当前公开开发与合成归档、配对行及用量汇总，无法核实私有答案、公钥身份或真实隔离。正式发布需要另外脱敏和人工审核。
