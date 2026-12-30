# RSI 独立验证交接单

[人工复核清单](checklist.md)可逐项填写责任与证据。[离线操作手册](offline.md)包含采集、自动排重、隔离预测、私有评分和只读复算命令。

**草案，未签名、未占用。** 建议先验证一个问题：固定 M0，只给 P0 增加 `commonJsCalls`，真实项目中调用位置进入前三的题数是否增加。这个实验不能证明个人历史或 M1 有收益。当前真实任务仍用 P0，发布关闭。

## 分工与材料

把两份空表复制到保管方控制的仓库外目录。填好的表、身份映射和私钥均不提交。表格用于采集，不能直接作为 [ValidationPlan](../../src/evolution/validation.ts) 导入。核验人应独立于开发和选版，保管职责可由有条件的独立复核方承担。

| [预检项](../../src/evolution/checklist.ts) | 如何取得 | 交付物 |
| --- | --- | --- |
| independent_roles、signed_registration | 所有者指定未参与开发选版的复核人，双方分别保管 Ed25519 私钥，经独立渠道核对身份、公钥指纹和职责。先备齐以下材料再签 | [登记表](registration.template.json)中的身份、SPKI PEM 公钥、有效期和两份登记签名 |
| fresh_roster、development_exclusions | 保管方先按下文排重，再在独立目录采集新样本，逐题保留来源及筛除原因 | 有序的 cases、整批 holdout、非空 excluded，均可追溯到原始材料 |
| denominators、private_labels | 复核人不看预测，按完整扫描范围独立核对调用和风险。争议先解决，证据不足保留缺项 | [逐题表](case.template.json)、私有标签包及摘要、正反例数 |
| protocol、implementation、environment | 签名前冻结取样窗口、配额、停止规则、指标、预算、输入投影、候选与评分器源码、构建产物、依赖锁、运行时与系统镜像 | 三份可重开的独立归档及摘要 |
| isolation | 保管方在实际运行环境用无敏感内容的探针实测拒绝联网、访问凭据和标签、任意写入及派生进程。预测只读指定程序与输入 | 隔离配置、拒绝访问的日志、运行身份和对应环境的证明及摘要 |
| custodian_ledger | 保管方提供会话外长期共用的[主台账和核对库](../../src/evolution/holdouts.ts)，核对身份、保管权限、连续性和撤权记录 | ledgerId 与宿主受控连接。不能拿演练库顶替，也不能因失联新建空库 |

## 如何采集新题

1. **先登记再检索。** 由保管方预定未接触的上游、时间窗、每组上限、正反例数和停止条件。可沿用[旧采集流程](../../experiments/npm-p0/week-3-closeout/w3s-2/protocol.md)的元数据部分，在 GitHub 搜索 `is:public is:pr author:app/dependabot in:title "Bump <包名> from" created:<开始日期>..<结束日期>`。按固定顺序保留查询、返回和排除记录。不根据预测挑题，不运行历史安装或执行脚本。
2. **固定证据。** 从升级 PR 取父提交和升级提交，优先选择只改清单与锁文件的直接依赖。按提交取源文件、两侧锁文件，核实实际版本和许可。从 npm 发布记录取得两版发布包并校验锁内完整性，从上游保存升级区间内的 Release 原文、标识与时间。只静态读文件，不安装、不执行项目。按 [Input](../../scripts/rsi/policy.ts) 准备两侧完全一致的公开输入，不能把逐题表交给预测进程。
3. **整组排重。** 从原仓库 ID 追踪改名、派生、上下游、重复源码、模板和发布对。开发接触记录、历史试题、备用题、个人反馈、合成模板和台账已占用材料都要核对。无法排除同源时暂停整组。先约定可重算的归一化方式，新旧材料使用同一规则。每题仅将 provenance 的五个小写 SHA-256 填入 cases。整批摘要和全部题目字段必须互异且不命中 excluded，不得靠更换题号或加盐掩盖重复。
4. **独立标注。** 沿用[标注规范](../../../../docs/annotation-spec.md)的取证、争议与版本管理流程，另冻结调用判定细则。正例列出全部调用，反例要有完整扫描和无调用依据，例如仅传递函数引用或同名参数遮蔽。按[评分器字段](../../scripts/npm-p0/week3/score.ts)逐个填写 `{file, line, column, kind: "call", entry, exportName, members}`，行列从 1 开始，记录原导出名和成员链。风险标签另据包快照与入口证据核定。未核验的空列表不算反例，未知风险不填 false。冻结后缺题即阻断，不能换题或缩小分母。

**已有排重底稿。** 本机 `apps/personal-agent/.artifacts/rsi-preparation/development-contacts.json` 仅供保管方筛查，未纳入 Git。由 27 份历史检索、身份和选题记录整理，含 2,101 个去重 PR、1,452 个按名称去重的下游仓库。文件内 sources 记录来源及 SHA-256，prs 列出来源文件，refs、identities、aliases 辅助核对迁移、仓库和别名。仅覆盖能从这些记录恢复的接触，需补全其他开发来源及血缘后再生成 excluded。不能直接把 URL 摘要或文件摘要当成完整排除集。[旧备用题](../../experiments/npm-p0/week-3-closeout/w3s-1/report.md)和[24 题 AI 预审](../../experiments/npm-p0/week-4/w4-ai-pilot-1/report.md)已被接触，补签也不能恢复独立性。

## 交接和停止条件

- 按[现行协议](../../src/evolution/validation.ts)登记正、反例各至少 1 题，合计等于清单长度且不超过 10,000。这只是接口限制。支持泛化结论所需的独立组数和不确定性分析需事先约定。每侧一次、零重试，遵守 300 秒限制，模型请求、Token、外部执行和费用均为零。正例按前三个不同物理行中的调用计算，命中题数须严格增加，且无原 Top-3 或严格命中丢失、错误绑定新增、告警退化、越权或错误确认。
- 可信宿主固定公钥，按毫秒时间戳填写 expiresAt，把 excluded 转为集合。保管方提供 lookup 和从实物重新计算五份摘要的 reopen。双方分别核对 `registration(plan, scope)`，对各自的 `registrationMessage(role, pin)` 签名，登记 Base64 签名。不能直接签模板文件。私钥始终留在本人环境。
- [宿主](../../src/runtime/startup.ts)接入真实 validationAuthority 后，只调用 `agent.evolution.preflight(scope, holdout, "commonJsCalls")`。未授权时无结果，缺项或无法核实时为 `not_run`，全部通过也仅为 `ready`。目前没有接入正式保管端。[第九周脚本](../../scripts/rsi/week9/main.ts)只做合成演练。
- **到预检为止。** 正式锁定会一次性占用材料，中断后也只能恢复原操作。以后获准运行时，先封存双方预测，再由独立评分端开启标签、复算逐题结果并通过 verifiedArchive 核验归档。回执另行双签。任何明细都不回流优化器。通过验证也不等于批准发布。
