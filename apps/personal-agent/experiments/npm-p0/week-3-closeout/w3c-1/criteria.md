# w3c-1 公开元数据补筛登记

2026-12-20 UTC。首次新增查询前记录。所有者在当前任务确认 24 题、10/10/4、至少 8 个上游、每库最多 3 题、至少 8 题有完整调用正例。独立核对版本、位置和范围，公开日志不能单独作为答案。未安排独立保管者，未确认正式名单与费用，只准备离线材料。

继承 week-3/screen/handoff-v2.json 已占的 11 位，重新核对。暂停项维持暂停。GitHub 搜索公开 PR，按下列包序、创建时间升序及返回先后，每包至多 6 条，保留所有状态。只投影标题、作者、URL、时间、头提交和唯一父提交等元数据。检索式为 `is:public author:app/dependabot in:title "Bump <包> from" created:2024-01-01..2025-12-31 -org:actions`。不看讨论、CI、修复、隐藏检查或模型输出。

1. @vercel/ncc、jest-junit、jest-extended、eslint-plugin-github、fast-check、@octokit/action、@octokit/graphql、@octokit/auth-app、shelljs、unzipper、replace-in-file、mock-fs、jest-mock-extended、rss-parser、prom-client、cross-env。
2. csv-stringify、eslint-plugin-jsdoc、eslint-plugin-sonarjs、@azure/identity、@google-cloud/storage、@slack/web-api、jimp、node-stream-zip、standard、eslint-plugin-security、@google-cloud/pubsub、@azure/storage-blob、npm-check-updates、xmlbuilder、@sendgrid/mail、firebase-functions。

每轮至多 96 条。第一轮结束后未满 30 条可交接候选（含备用，按每库最多三条计）或上游少于 8 个则执行第二轮，之后停止并记录缺口。临时网络失败允许原位重试，不换题。按 PR URL、仓库及旧 SHA 与包版本对先后去重，旧检索 URL 优先。只接受单提交单包稳定升版，标题无子目录，旧树与目标树只有根清单和 npm 锁变化，单根直接依赖、npm 锁 v2/v3、公开许可、可核验的 tsconfig 或现有测试。保留锁树变化及执行前仍需核实的事项。禁止执行下游。

沿用历史暴露、同仓跨角色及同迁移传递合组排除，追加后续解释开发批次。初筛只给无答案槽位，超过槽位或每库限额的候选标为备用。保管者在预测前按登记顺序复核、在各层取最早可满足整体配额的组合，保留剔除与补位理由。复核更名、派生关系和非公开接触，无法排除污染则整组暂停。冻结后不再补位。
