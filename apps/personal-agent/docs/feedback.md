# 用户纠正与原始证据

**一条反馈只表示用户提出了什么判断。** 例如项目 B 在 `src/index.ts:1` 从 `example-sdk/legacy` 导入了 `parse as parseLegacy`。用户说「误报了，我们用的是另一个入口」，可能在看另一个分支，也可能是分析遗漏了某个入口。要查清原因，必须同时保留原判断、用户的期望和当时使用的文件。

## 从报告提交一次纠正

在任务或提醒里打开原报告，核对项目、包、目标版本和证据，选择「反馈纠正」。也可在对话里说「这条提醒误报了」。没有明确的报告时先选择目标。只有在[反馈表单](../web/src/feedback.ts)中确认保存才会写入。

| 用户的话 | 系统处理 |
| --- | --- |
| 这次漏掉了一个入口 | 把意见关联到指定报告。可填期望影响和说明，订阅分析还可填期望提醒 |
| 以后只提醒高影响的 API 移除 | 生成带 `operationId` 的[订阅候选](subscriptions.md)，展示差异，确认时检查订阅身份与修订号 |
| 这条提醒误报了，以后只提醒破坏性变更 | 事实纠正和长期偏好分别确认。保存纠正不会接受订阅候选 |
| 这次详细解释 | 仅在当前交互中展示详情 |

即时任务和订阅任务共用[报告授权检查](../src/analysis/report.ts)。服务核对任务类型、成功终态、报告与任务的归属、项目快照、仓库和工具权限。反馈、导出和重试都需要当前授权。没有权限或找不到报告时，HTTP 返回相同的 404。任务失败时没有正式报告，也就没有可纠正的报告结论。

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as Web 工作台
    participant F as 反馈服务
    participant D as Durable 会话
    U->>W: 核对原判断与证据，确认保存
    W->>F: 报告 ID、请求 ID、意见和可选期望
    F->>D: 查询成功任务与已提交报告
    F->>F: 校验本人和当前证据访问权
    F->>D: 在 harness.commit 中打开本人的反馈文档
    alt 排队期间已撤权
        F->>D: 抛错，放弃整个草稿
    else 同一请求已记录
        F->>F: 逐字段核对，内容改变时拒绝
    else 新请求
        F->>D: 追加一条反馈，提交后取得记录
    end
    F->>F: 返回前复核授权，按原始摘要验证快照
    F-->>W: 经授权的记录或脱敏错误
```

## 保存什么，怎样防止重发

[反馈服务](../src/feedback/feedback.ts)用 `defineDocFamily` 在原来的 `session.sqlite` 中按 `ownerId` 隔离 `personal.feedback` 文档。每位用户的记录只追加。开启[本地学习](rsi-personal.md)后，同一次提交也可登记结构化信号和待处理项目。保存反馈不重跑任务，不改报告、证据、尝试账本、收件箱或偏好。

| 数据 | 来源与用途 |
| --- | --- |
| `ownerId` | 宿主确定的文档键，客户端不能指定 |
| `requestId` | 客户端为一次保存生成。长度 1–128，限英文字母、数字、下划线和连字符 |
| `feedbackId`、`createdAt` | 首次写入时由服务生成随机 UUID 和 Unix 毫秒时间 |
| `reportId` | 指向同一会话内一份已提交的 `report-<taskId>`。服务会检查它和原任务终态是否一致 |
| `feedbackType`、`userComment` | 支持判断正确、误报、漏报、影响等级、证据、解释和其他。说明最长 2000 字符，无说明传空串 |
| `expectedImpact`、`expectedNotification` | 可选。分别为 `affected / not_found / uncertain` 和 `notify / skip / review`。未填写时不猜测用户意见 |
| 原分析与版本 | 通过报告读取 `taskId`、`analysisId`、项目、原结论、策略和提取器版本。订阅任务从 `AnalysisRecords.trigger` 取得订阅 ID、触发发布 ID、入队时的规则版本 |
| 项目与发布原文 | 任务输入、报告和 `AnalysisRecords.evidence` 引用由 SHA-256 固定的原始文件。无需再复制源码或完整报告 |

**幂等**指同一次逻辑操作无论重发多少次，只记录一次。用 `(ownerId, requestId)` 查重。相同 ID 必须对应相同报告、反馈类型、文本和两项期望。已有请求改变任一字段时返回 409。用户主动追加意见时用新 ID，文字相同也保留。查重和追加在同一个 Durable 提交中完成，两次并发请求无法同时通过查重。

一个容易忽略的细节是 `tx.doc` 打开尚不存在的文档时会准备初始值。排队过程中若撤权，直接返回空结果仍可能把初始文档写进库。[在途撤权测试](../test/feedback.test.ts)用 `observeCommits` 检查这一点。服务在事务内重新验权，拒绝时抛错回滚，事务外再返回统一错误。

这个设计沿用收件箱按用户存储的做法。代价是查询和去重需要扫描该用户的记录，数据会随反馈增长。适合本地单用户演示。恢复和备份须保留原会话及其 `snapshots` 目录，不能把不同会话里相同的数字任务 ID 当作同一条任务。

## 按反馈编号定位原始案例

[HTTP 入口](../src/web/server.ts)和[公开字段](../src/feedback/contracts.ts)提供以下操作。

| 请求 | 含义 |
| --- | --- |
| `POST /api/reports/:reportId/feedback` | 保存用户确认的反馈。仅接收请求 ID、类型、说明和可选期望 |
| `GET /api/reports/:reportId/feedback` | 查询该报告下已确认保存的意见，按写入顺序返回 |
| `GET /api/feedback/:feedbackId` | 按本人反馈编号取得原始判断和版本。用返回的 `reportId` 打开 `GET /api/reports/:reportId`，用 `taskId` 打开任务和轨迹 |
| `GET /api/feedback/:feedbackId/export` | 下载脱敏 JSON，保留随机反馈编号、状态、分类、结论、期望、版本和引用检查结果。省略自由文本、用户、项目、任务与订阅标识及全部证据 |

例如，对一份订阅报告确认误报时，客户端发送下面的请求体，并在请求头带上打开原报告时的 [`X-Workbench-Session`](web-workbench.md#api-速查)。重试保持标识和全部字段不变。切换目录后，即使报告编号相同，原请求也会收到 `409 workbench_session_mismatch`。用户身份和原始结论仍由宿主查询。

```json
{
  "requestId": "ebf8799c-c57d-41ca-b299-5087c35fa29d",
  "feedbackType": "false_positive",
  "userComment": "请核对主入口和 legacy 入口。",
  "expectedImpact": "not_found",
  "expectedNotification": "skip"
}
```

返回的 `status=recorded` 表示用户意见已保存。为防止泄露，查询只返回必要字段，分析 ID 复用[轨迹的前缀遮蔽](../src/analysis/trace.ts)。导出编号允许在原会话回查，仍应限制文件传播。

**引用齐全与判断可信是两件事。** 查询时核对五项证据引用、版本、触发事件、项目及发布快照摘要，并校验发布 ID、仓库、标签和原链接。原始文件缺失、摘要不符或阶段证据缺项时标记 `replay_missing`，保留意见，不用最新文件补齐。若完整则返回 `complete`，仅表示这组依据仍可读取。上游只写「移除了 parse」时，即使所有文件都在，分析仍然可以是 `uncertain`。登记学习信号时会在提交中检查引用。读取反馈和离线回放都不会请求模型。

## 后续怎样用于评测

```mermaid
flowchart TD
    A[已保存的用户意见] --> B[经本人授权回查原任务、策略与证据]
    B --> C{引用可用吗}
    C -->|否| M[记为 replay_missing，保留缺项]
    C -->|是| D[展示原始判断与用户期望]
    D -. 后续阶段 .-> E[按标注规范人工核对导入入口、符号和版本区间]
    E --> F{人工结论明确吗}
    F -->|否| G[保留待审，记录分歧]
    F -->|是| H[按分组规则冻结开发案例和独立标签]
    H --> I[固定输入后离线对照策略，核对误报与漏报]
```

用户说「误报」不能证明路径匹配错误。复核时先核对同一快照的锁版本与发布原句，再看导入路径和导出名，最后核对当时的提醒规则。按[标注规范](../../../docs/annotation-spec.md)独立确认标签并保留分组。这个阶段只提供采集、追溯和脱敏导出，没有生成评测集、访问留出集、自动更新策略或把用户文本写进模型上下文。

## 可执行验证

在仓库根目录运行以下命令。

```powershell
npm run test:feedback --workspace apps/personal-agent
npm run test:web --workspace apps/personal-agent
```

[反馈测试](../test/feedback.test.ts)使用真实 Durable、临时 SQLite 和开发夹具。第一个用例先让 V1 的移除规则命中，再将订阅改为 V2，随后对原报告并发提交 10 次反馈。只有 1 条记录，关闭并重开后重发仍指向同一反馈和 V1，当前订阅保持 V2。另测无报告、跨用户、撤权、追加意见、脱敏和缺失证据。[HTTP 隔离测试](../test/web-isolation.test.ts)通过两个受信身份复查读取、写入和导出边界。
