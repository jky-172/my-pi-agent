# 第六周 · 本地个人化学习

项目 B 的用户连续两次指出遗漏调用，项目 A 也使用同一个包。B 的意见只能触发 B 的静态检查。即使补查找到了调用，也还需要独立标注才能知道这两次判断是否正确。因此本轮只生成开发观察，固定使用 M0，保持 P0，不发布、不发送提醒。

## 本机演示

在仓库根目录启动独立的离线工作台。演示分析使用本地 Faux，学习任务不调用模型，不请求网络，不运行项目代码。

```powershell
npm run build:web --workspace apps/personal-agent
node --conditions=source apps/personal-agent/scripts/workbench.ts apps/personal-agent/.artifacts/rsi-demo 0
```

1. 打开终端输出的本地地址，选择「项目 B → 改进记录」。新项目默认关闭。工作台只读，以下命令均在运行服务的终端输入。
2. 输入 `learn enable project-b`，在项目 B 分别分析 `example-sdk` 的 `2.0.0`、`1.1.0`。在两份报告各保存一次「漏报」或「证据」反馈。只用开发夹具演示，请勿据此生成真实标签。
3. 服务空闲后刷新「改进记录」，查看候选与 P0 的差异、支持和反对意见、费用、阻断原因及原报告链接。切到项目 A 核对隔离。
4. 输入 `learn status project-b` 查看信号编号。用 `learn revoke project-b <信号编号>` 撤销一条，刷新后该来源链接及依赖它的批次观察均不再展示。
5. `learn disable project-b` 停止采集并使已有授权失效。再开启也不会恢复旧信号。用 `stop` 正常关闭。重开需使用同一目录，保留 SQLite 和快照。

浏览器只通过 `GET /api/evolution/:projectId` 读取当前授权范围内的记录。用户由宿主提供，包和项目快照由注册表解析。接口不接受用户参数、授权变更、候选提交或发布命令。第七周增加了[只读策略记录和终端演练](rsi-governance.md)。

## 从意见到回放

- [反馈](feedback.md)和[信号](../src/evolution/signals.ts)同事务写入。只处理启用后新提交的漏报、误报、证据反馈。未读、无反馈、偏好和其他类型均不计入。订阅变更仍须单独确认。
- [会话文档](../src/evolution/registry.ts)按用户、项目和包分开。同一报告或发布事件最多贡献一条信号。只保留枚举、缺口、来源与快照引用、版本和生命周期信息。原评论、源码和发布正文不复制到学习文档。撤销或到期停止使用，原报告和意见按原规则保留。
- 采用每批两条有效信号的演示阈值，便于用不同发布复现去重。信号从登记时起满 30 天失效。组批、回放、结算和读取时复查权限和快照。授权失效或证据缺失时隔离相关观察，不从当前工作区补文件。
- [回放](../src/evolution/replay.ts)复用调用索引和第五周的静态动作。对有漏报或证据反馈的适用动作，按 M0 顺序分别从 P0 尝试发布说明重排、CommonJS 静态补查。误报单列为反对意见。缺少前后两个包快照，跳过格式切换分析。新增候选按报告计数，同一源码在两份发布报告中可各计一次。次数不能解释成命中、准确率或个人化收益。
- [Durable 任务](../src/evolution/task.ts)在创建时原子占用两条信号，准备阶段完成本地比较并封存摘要，决议阶段校验来源和摘要，结算与任务终态一起提交。未封存时可重新准备，已封存时直接恢复决议。摘要异常阻断。没有独立标签时显示 `no_independent_labels`。没有外部评分、模型费用、策略发布或自动订阅变更。

## 复验

先构建 Web 资源。以下命令在 `apps/personal-agent` 下运行，浏览器用例需要本机 Chromium。

```powershell
node --conditions=source --test --test-concurrency=1 test/rsi-personal.test.ts test/rsi-task.test.ts test/rsi-recovery.test.ts
node --conditions=source --test test/rsi-workbench.test.ts
```

[隔离和过期](../test/rsi-personal.test.ts)覆盖两个用户、同包不同项目、重复反馈、排队撤权、精确到期、快照丢失及别名遮蔽。[恢复测试](../test/rsi-recovery.test.ts)在 SQLite 已封存后强制结束子进程，分别验证正常恢复、恢复前撤销、摘要异常，再次打开检查结算未重复。[浏览器用例](../test/rsi-workbench.test.ts)检查终端开关、只读请求、项目切换、来源隐藏和窄屏布局。
