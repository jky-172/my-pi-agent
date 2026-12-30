# Pi 核心模块导览

这个 TypeScript 单仓库有两条主要运行路径。终端命令 `pi` 由 `coding-agent` 组装，适合从命令行交互。自托管应用 `p4` 用浏览器操作，由服务端为每个会话启动独立的 worker。两条路径共用模型接入层 `ai`。

## 模块关系

```mermaid
flowchart TB
    CLI["coding-agent · 终端 CLI 和 SDK"]
    App["p4 · 自托管应用"]
    TUI["tui · 终端界面"]
    Agent["agent · Agent 执行循环"]
    Durable["durable · 可恢复会话"]
    Chord["chord · 跨进程对象与插件"]
    AI["ai · 模型接入"]

    CLI -->|渲染交互界面| TUI
    CLI -->|创建会话和 Agent| Agent
    Agent -->|通过注入的流式函数调用模型| AI
    App -->|在会话 worker 内运行| Durable
    App -->|连接页面、服务端和 worker| Chord
    Durable -->|访问模型| AI
    Durable -->|使用文档状态机制| Chord
```

## 核心模块

| 模块 | 主要职责 | 阅读入口 |
| --- | --- | --- |
| `packages/coding-agent` | 解析 CLI 参数，加载项目设置、工具和扩展，创建会话并选择交互、打印或 RPC 模式。 | [启动逻辑](./packages/coding-agent/src/main.ts) · [会话组装](./packages/coding-agent/src/core/sdk.ts) |
| `packages/agent` | 维护消息和工具状态，发起模型回合，执行工具调用，再将工具结果加入下一回合。 | [Agent 对象](./packages/agent/src/agent.ts) · [执行循环](./packages/agent/src/agent-loop.ts) |
| `packages/ai` | 提供统一的模型定义、认证与流式响应接口，各提供商的差异由适配器处理。 | [公共接口](./packages/ai/src/index.ts) · [提供商适配器](./packages/ai/src/providers/) |
| `packages/tui` | 提供终端渲染、按键处理和界面组件，供 CLI 的交互模式使用。 | [TUI 接口](./packages/tui/src/tui.ts) · [交互模式](./packages/coding-agent/src/modes/interactive/interactive-mode.ts) |
| `apps/p4` | 启动自托管服务和会话 worker，分别在服务端、worker、浏览器加载相应的插件入口。 | [命令入口](./apps/p4/src/bin.ts) · [服务端](./apps/p4/src/server.ts) · [会话 worker](./apps/p4/src/worker.ts) |
| `packages/durable` | 持久化会话、模型回合和工具任务，使进程重启后可以从已保存的状态继续执行。 | [运行时](./packages/durable/src/harness/harness.ts) · [会话入口](./packages/durable/src/session/session.ts) |
| `packages/chord` | 提供跨进程对象引用、访问控制、实时数据和插件热重载，支撑 p4 各宿主之间的协作。 | [入口与运行机制](./packages/chord/README.md) |

## 一次请求怎么走

- **终端 `pi`**。在 Windows 可从仓库根目录运行 `./run.ps1 --help` 查看参数。正常输入由 `main` 创建 `AgentSession`，会话把消息交给 `Agent`。模型要求调用工具时，执行循环调用工具，将结果送回模型。交互模式通过 TUI 显示过程事件。 [启动脚本](./run.ps1) · [会话实现](./packages/coding-agent/src/core/agent-session.ts)
- **浏览器 p4**。浏览器经 Chord 与服务端通信。会话输入交给相应 worker，由 Durable 运行并保存进度。会话状态和对话记录通过插件提供给页面。 [p4 开发入口](./apps/p4/docs/README.md) · [会话插件](./apps/p4/plugins/sessions/worker.ts)

逐目录、逐文件说明见 [完整版导览](./PROJECT_GUIDE.md)。
