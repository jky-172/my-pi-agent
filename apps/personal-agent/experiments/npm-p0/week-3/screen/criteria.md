# 第 4 周无答案元数据登记顺序

2026-12-20 UTC，在首次检索前登记。开发题由另一张清单选择，本表排除 actions 组织的新候选。另核对 registration 的 1 条原有记录。先用以往公开调试来源过滤常见上游，再选不同用途的 npm 包。这里是有目的的检索，不代表自然升级分布。

1. 按 adm-zip、simple-git、csv-parse、dockerode、googleapis、aws-sdk、google-auth-library、pg、node-telegram-bot-api、form-data、pdfkit、xmlbuilder2、mssql、gaxios、ejs、sax 顺序，使用 GitHub PR 搜索 `is:public author:app/dependabot in:title "Bump <包> from" created:2024-01-01..2025-12-31 -org:actions`，每个包按创建时间升序取 5 条，包括所有状态。单次检索无结果也记入。顺序由检索批次、返回顺序决定，上限为 80 条。只投影 URL、标题、创建时间、作者，舍弃响应中其余字段，不读讨论、维护者改动、CI 或隐藏测试。
2. 先按仓库和 PR 编号去重。只接受单一稳定版升版、根路径的标题，不接受组更新、子目录、分支后缀。只取一个机器人提交的完整 SHA 和唯一父 SHA，使用 Git 数据或公开归档验证原锁和目标锁。两版本只允许根 package.json、package-lock.json 变化。检查单根包、无工作区、无混合锁、直接依赖只变目标项、锁 v2/v3 中根安装版本符合题名、源码完整可得、公开许可和可审的原有检查入口。来源限 GitHub 和 npm 包元数据，绝不执行下游。
3. 核对既有公开历史仓库及包名、flash-200 和 flash-c8-200 的筛选记录、历史开发题和本周开发题。检查上下游跨角色重叠及同一包版本迁移，传递相连的整组污染时排除。移交时按顺序取每库不超过三题，最多填 24 个待核位，空位保留。缺证据或网络失败一律保留原因。无人工签认、独立保管、所有者确认、预算及样本配额核准之前，不得冻结。
