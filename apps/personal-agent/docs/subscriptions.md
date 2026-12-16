# 第 4 周 · 一次明确确认怎样变成长期委托

项目 B 的旧规则允许破坏性变更和 API 移除。用户说「以后只提醒高影响的 API 移除」，随后又说「这次详细解释」。如果把最后一句话直接存为新规则，后台下一轮就丢失了变更类型。这里把长期偏好限定为结构化字段，临时表达只用于这轮回答。

从仓库根目录复验，依赖准备见 [README](../README.md)。两条命令都使用临时本地库。

```powershell
npm run test:subscriptions --workspace apps/personal-agent
npm run demo:proactive --workspace apps/personal-agent
```

## 4.1 订阅的边界

[订阅服务](../src/subscriptions/subscription.ts)用 Pi Durable 的 [defineDoc 与 defineDocFamily](../../../packages/durable/src/documents.ts) 保存两类会话级文档。会话在这里指本地数据目录里的 Durable Session。关闭客户端、结束一次分析任务都不删除它们。

| 数据 | 保存位置和规则 |
| --- | --- |
| 订阅配置 | `personal.subscriptions` 保存用户、项目、npm 包、已登记的上游仓库、已授权项目快照、锁定版本、状态、检查间隔及偏好。每个用户、项目、包最多一条未取消订阅 |
| 调度进度 | 订阅的 `schedule` 保存下一次到期时间、已入队事件位置、检查次数及最近失败。配置确认不会把界面看到的旧进度写回 |
| 待确认操作与结果 | 每个随机 `operationId` 对应一份 `personal.subscription-operation`。记录变更前后内容、基础订阅 ID 和修订号，接受后保存原回执，拒绝后禁止再次确认。调度器只扫描订阅 |
| 已入队分析 | [创建事务](../src/analysis/requests.ts)在任务及其文档中固定输入、执行上限、触发 Release、偏好及版本。后续修改、暂停、取消都不会重写它 |

```mermaid
stateDiagram-v2
    [*] --> active: 确认创建
    active --> active: 确认修改
    active --> paused: 确认暂停
    paused --> paused: 确认修改
    paused --> active: 确认补查或跳过
    active --> cancelled: 确认取消
    paused --> cancelled: 确认取消
    cancelled --> [*]
```

- `active` 才能入队。首次确认时 `startAt` 和 `nextCheckAt` 都取确认时间，单位为 Unix 毫秒。能确定早于确认的发布只作区间证据。上游只给出整秒时，该秒与有效订阅时段有交集就可以触发分析。详见 [D-024](../../../docs/DECISION_LOG.md)。
- `paused` 保留检查位置。恢复必须选择 `catchUp` 补查或 `skip` 跳过。跳过写入从暂停到恢复的左闭右开区间。比如 10 点最后一次检查，11 点暂停，12 点恢复并选择跳过，10 点半发布的更新仍应入队。直接把检查起点改为 12 点会漏掉这条。两种选择均记录在操作里，`lastResume` 还指向最近一次恢复。
- `cancelled` 保留历史。重新创建分配新订阅 ID，重新设置起点。暂停时再次暂停、取消后修改、用不同配置重复创建，均拒绝并返回 `request_conflict`。等价的重复创建复用有效订阅。
- 订阅绑定宿主提供的不可变项目快照。更新偏好只改规则和周期。项目文件变化后需要通过新委托登记新快照，本版不会跟随本地工作树。订阅列表及旧操作仍占用本地存储，暂无归档或过期清理。

### 怎么确认授权

宿主先认证用户，再传 `ownerId` 和获准的项目快照。订阅不接受客户端自报的用户、任意本地路径或远端 URL。注册时按[上游登记表](../src/tools/protocol.ts)找仓库，在提交外用 [readDependency](../src/tools/read-dependency.ts)核对项目、包与锁定版本。离线通道只接受合成仓库，GitHub 通道只接受已登记的真实仓库。演示授权不能用于私人项目。

[requireSubscriptionAccess](../src/subscriptions/subscription.ts)复用 [taskContext 和 requireAccess](../src/analysis/execution.ts)。此时没有目标版本，授权回调收到的 `targetVersion` 为空串，宿主需明确授权这个项目和包的订阅检查。选出新发布后还要按实际目标再次检查。查询、完整提议与回执、修改、暂停和恢复都核对当前权限。撤权后查询看不到相关订阅。暂停仍允许已入队任务执行，撤权会禁止后续未获授权的读取。

### 旧快照撤权后怎样终止委托

用户看不到旧订阅 ID 时，宿主可以用已认证的用户身份和用户明确指定的项目、包发起取消。双方交互仍分两次。第一次调用 `proposeCancellation(ownerId, { projectId, packageName })`，只展示操作 ID、取消动作和用户选定的范围。用户确认后才调用 `confirmCancellation(ownerId, operationId)`，仅返回订阅 ID 与取消状态。用户拒绝则调用 `reject`。这些操作都核对本人身份，只对取消操作放宽旧快照的读取授权要求。

确认在同一事务中复核原订阅 ID 和修订号。重放已确认操作只返回原取消回执。旧委托终止后，按新快照的实际授权单独创建、确认新订阅，新 ID 与起点独立。旧提议的基础 ID 和修订号保留在内部文档。见 [D-023](../../../docs/DECISION_LOG.md)。

## 4.2 意图和偏好

[parsePersonalIntent](../src/subscriptions/intent.ts)只处理宿主认证的用户消息，复用 [parseUpgradeIntent](../src/agent/intent.ts) 的单包、项目和补参检查。以下是用户已确认项目 B 和依赖后的示例。

| 用户输入 | 路由与处理 |
| --- | --- |
| 帮我分析一下这个版本 | 有目标时走即时分析，缺目标时追问 |
| 那下一个版本呢 | 沿用项目和包，重新询问目标 |
| 这次详细解释一下 | 返回本轮详细回答标记，不访问订阅 |
| 持续关注 example-sdk，以后只提醒高影响的 API 移除 | 提议创建，规则为 `high` 和 `removal` |
| 以后只提醒高影响的 API 移除 | 提议修改已选订阅 |
| 暂停关注这个包 | 提议暂停，确认后才生效 |
| 这条提醒误报了 | 返回事实反馈意图，不改偏好 |

解析器只支持限定的中文表述。宿主收到 `clarify` 或 `unsupported` 后应追问或停止，不猜测项目、版本或操作。模型、工具和发布原文都没有调用订阅管理接口的能力。用户确认由宿主显式调用，不能把任何模型生成的「确认」当成授权。

```mermaid
sequenceDiagram
    participant U as 用户
    participant H as 受信宿主
    participant A as 订阅服务
    participant D as Durable
    U->>H: 表达长期要求
    H->>H: 确定用户、项目和依赖
    H->>A: propose 请求候选
    A->>A: 复核授权，创建时核对锁版本
    A->>D: 保存候选与基础版本
    A-->>H: operationId、before、after
    H-->>U: 展示作用域和差异
    alt 拒绝
        U->>H: 拒绝此操作
        H->>A: reject
        A->>D: 只记录拒绝
    else 明确确认
        U->>H: 确认此操作
        H->>A: confirm 用户与操作 ID
        A->>D: 一次提交内复核权限和基础版本
        alt 已确认
            D-->>A: 返回原回执
        else 已变更
            A-->>H: reconfirm_subscription
        else 版本匹配
            A->>D: 同时保存订阅和确认回执
            A-->>H: 返回新版本
        end
    end
```

### 两个独立请求

在 [withAgent 或 runService](../src/runtime/startup.ts) 回调内，宿主按下面的方式分两次处理。第一个请求只返回差异。第二个请求要求用户明确确认屏幕上展示的这份操作。服务重启后仍可用原操作 ID。

```ts
const proposal = await agent.subscriptions.propose(ownerId, {
    kind: "update",
    subscriptionId,
    rule: { minimumImpact: "high", changeTypes: ["removal"] },
});
// 向用户展示 proposal.before、proposal.after 和 proposal.operationId。
```

```ts
const receipt = await agent.subscriptions.confirm(ownerId, operationId);
// 拒绝时只调用 agent.subscriptions.reject(ownerId, operationId)。
const current = await agent.subscriptions.get(ownerId, receipt.subscriptionId);
```

旧回执描述确认当时的内容。查询当前配置用 `get` 或 `list`。每次修改、暂停、恢复、取消都会递增 `revision`，即使暂停后立即恢复也能识别旧操作。只有规则内容变化才递增 `ruleVersion`，并更新 `confirmedAt` 和 `ruleOperationId`。首次确认时 `ruleVersion = 1`，默认最低影响为 `high`，允许 `breaking` 和 `removal`。这两类已核实命中当前均定为高影响，降低门槛不会把证据不足变成确认影响。

### 面试追问

1. **为何不只保存最后一句用户消息？** 消息可能是临时请求或误报反馈。结构化的规则、确认来源、时间和版本能追溯每次提醒。Pi 提供事务与存储，应用负责区分意图和授权。
2. **为何检查版本还要检查订阅 ID？** 取消后新订阅也从版本 1 开始。只比较版本可能让上一次委托的旧确认覆盖新委托。并发控制在 Durable 提交内完成，两个请求在提交前各自查一遍会有竞争窗口。
3. **能否更简单地把待确认状态放进内存？** 可以，但服务重启后会丢失候选，确认回包丢失时也难以还原原回执。本地文档多占一份存储，换来跨重启复查。详见[定向测试](../test/subscriptions.test.ts)与[本轮实验](../experiments/proactive/report.md)。
