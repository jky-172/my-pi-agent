# Personal Agent

一个基于 [Pi](https://github.com/earendil-works/pi) 的本地开发助手。它核对 npm 依赖升级会影响哪一行代码，按你确认的规则持续检查新版本，服务重启后从已保存的步骤继续。

[快速启动](#快速启动) · [三分钟产品演示](apps/personal-agent/docs/demo-guide.md) · [系统设计](apps/personal-agent/docs/architecture.md) · [交付验收](apps/personal-agent/experiments/delivery/report.md) · [故障实验原始记录](apps/personal-agent/experiments/reliability/README.md)

> 以后帮我持续关注 example-sdk，只有新版移除了我正在使用的 API 时才提醒我。

## 从一条发布说明到一行代码

假设 2.0.0 移除了 `example-sdk/legacy` 的 `parse`。只查包名和函数名会把两个项目混在一起。助手先核对上游原文，再把完整入口和导出名与 TypeScript 导入逐一比对。

| 固定开发项目 | 项目里的代码 | 实际报告 |
| --- | --- | --- |
| [A](apps/personal-agent/fixtures/projects/project-a/src/index.ts) | `import { parse } from "example-sdk"` | 入口不同，已扫描的静态命名导入中未发现影响 |
| [B](apps/personal-agent/fixtures/projects/project-b/src/index.ts) | `import { parse as parseLegacy } from "example-sdk/legacy"` | 确认受影响，定位到 `src/index.ts:1`，保留本地别名 |

![项目 B 的升级报告，左侧是 Release 原句，右侧是命中的别名导入](apps/personal-agent/experiments/delivery/screenshots/report.png)

**一次分析只生成报告。** 确认长期委托后，即使关掉网页，运行中的服务仍会检查发布。命中提醒规则才生成确认提醒。上游只说“移除了 parse”时，助手把证据缺口列入待核实。用户可以纠正原判断，反馈单独保存，订阅规则和原报告保持不变。

![后台检查的站内提醒，附规则版本、命中位置和报告入口](apps/personal-agent/experiments/delivery/screenshots/inbox.png)

## 快速启动

本地 MVP 已在 Windows x64、Node.js 24.23.0、npm 11.21.3 验证。从**完整 Git 克隆的仓库根目录**逐行执行，任一步失败先看[环境要求与排查](apps/personal-agent/README.md)。首次安装和下载固定模型目录需要网络。构建完成后，演示使用本地样例和脚本化模型响应（Faux），无需模型密钥或 GitHub API。

```powershell
npm ci --ignore-scripts
node scripts/update-model-catalog-pin.mjs --hydrate-only
npm run build:offline
npm run check --workspace apps/personal-agent
npm run demo:workbench --workspace apps/personal-agent -- .artifacts/week8 4317
```

1. 打开 [127.0.0.1:4317](http://127.0.0.1:4317/)，选择项目 B，发送「帮我分析 example-sdk 升级到 2.0.0 的影响。」查看报告与运行详情。
2. 在「新建分析」发送上面的长期委托，核对仅提醒 API 移除，点「确认创建订阅」。
3. 关闭页面，保留服务。回到终端输入 `release` 并回车。等出现「已提交报告」后重新打开收件箱。
4. 输入 `stop` 正常退出。原命令重开同一库。再演示时换一个新目录名，保留旧数据。完整步骤见[演示指南](apps/personal-agent/docs/demo-guide.md)。

## 复现一次崩溃恢复

准备好本机 Chrome、Edge 或设置 `CHROMIUM_BIN` 后，在仓库根目录执行。

```powershell
npm run demo:reliability --workspace apps/personal-agent -- --group walkthrough
```

父进程在报告写入事务草稿、提醒尚未写入时强杀自己的实验子进程。新进程重开同一临时库，**恢复调度前**可以看到原任务、五项证据和 `finalize` 检查点，正式报告和提醒均为 0。随后只续跑结算，浏览器核对 1 份报告、1 条提醒和恢复轨迹。详见 [F03 操作与验收](apps/personal-agent/docs/demo-guide.md#路径-b进程强杀与恢复)。

### 可靠性实验

以下取自第 7 周[同一批最终回归](apps/personal-agent/experiments/reliability/regression/cases.md)。运行 `npm run report:reliability --workspace apps/personal-agent` 可只读复算。第 8 周新运行[另行记录](apps/personal-agent/experiments/delivery/report.md)。

| 验证的问题 | 观察结果 |
| --- | --- |
| 覆盖了哪些中断与干扰 | 15 类场景，61/61 例通过，精确命中并强杀 53 次 |
| 重启后能否自行完成 | 可恢复组 45/45，重启至结果可查的本机中位数 2.405 秒 |
| 应当停下时能否停下 | 安全停止或拒绝 11/11，另有 4 个对照、1 个正常基线 |
| 检查点省去了哪些工作 | 6 组成对对照中，已提交步骤的重复业务读取合计从 13 次降至 0 次 |

固定输入的恢复实验只验证执行与本地记录一致性。它无法证明端到端提速、语义准确率、外部调用只计费一次或生产可用性。[分母、源码版本与计数方法](apps/personal-agent/experiments/delivery/metrics.md)

## 系统架构

```mermaid
flowchart TB
    Web["本地工作台"] --> Host["确认意图与授权"]
    Host -->|即时分析| Tasks["Pi Durable 任务"]
    Host -->|长期委托| Scan["应用调度器"]
    Scan -->|去重与入队| Tasks
    Tasks --> Analysis["Agent Core 或规则分析"]
    Analysis --> Tools["锁定版本 · Release · 导入索引"]
    Tools --> Verify["宿主核验证据和规则"]
    Verify -->|原子结算| DB[("SQLite 业务库")]
    DB -->|报告与站内提醒| Web
```

| 沿用的 Pi 能力 | [本项目应用层](apps/personal-agent/src)负责 |
| --- | --- |
| Agent Core、Pi AI、AgentTool | 三项只读工具、任务内模型预算、逐次验权、候选核验 |
| Durable 的任务调度、检查点、文档与事务 | 单实例守卫、定时发现、事件去重、冻结输入、入队与结算边界 |
| Chord SQLite 遥测与 Durable 业务记录 | Web 工作台、偏好确认、反馈、运行轨迹和真实进程故障验证 |

**支持范围**为可信本机、单实例、本地 SQLite 和固定授权快照。工作台即时分析走 Faux，订阅默认走规则。工具支持受限的公开 GitHub Release 采集，真实来源的无人值守确认提醒仍关闭。动态导入和复杂转导出可能无法判断。没有公网多租户、分布式调度、外部通知或主机掉电保证。A/B 是同一策略下的开发演示，正式 V1/V2 留出评测尚未进行。

## 继续阅读

- [运行与开发手册](apps/personal-agent/README.md) · [40 项功能清单与限制](apps/personal-agent/experiments/delivery/inventory.md)
- [架构简版](docs/personal-agent-overview.md) · [四张架构与时序图](apps/personal-agent/docs/architecture.md) · [技术决策](docs/DECISION_LOG.md)
- [进程故障注入](apps/personal-agent/docs/fault-injection.md) · [真实文本提取复核](apps/personal-agent/experiments/quality/report.md) · [评测标注规范](docs/annotation-spec.md)
- [最初的 MVP 方案与路线图](personal-dependency-agent-mvp.md) · [Pi Durable 恢复示例](packages/durable/test/examples/12-recovery.ts)

本仓库基于 [earendil-works/pi](https://github.com/earendil-works/pi) 开发，保留上游源码与 [MIT 许可证](LICENSE)（Copyright © 2026 Earendil Inc.）。Personal Agent 应用、实验和演示位于 [apps/personal-agent](apps/personal-agent)。
