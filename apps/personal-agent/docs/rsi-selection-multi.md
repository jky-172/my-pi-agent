# RSI 多策略竞争开发验收

**M1 未通过替代 M0 的验收。** 原动作表下，M1 通过 1/4 组，M0 通过 2/4 组，预先固定的 CommonJS 补查加格式提示通过 3/4 组。M1 相对 M0 独赢 1 组、独输 2 组、共同未通过 1 组。对调两侧后结果相同。保留 M0 和线上 P0，不发布，不启动 M2。

## 同预算结果

每组含两条选策题、两条验收题。每侧都有该主指标的正例和对照。调用组用前三个不同源码行中是否命中真实调用，格式组用是否提示已确认的入口迁移。按[原门槛](../scripts/rsi/judge.ts)相对 P0 要求主指标严格改善，禁止新增错误绑定、误报格式或损失既有命中。平局不算通过。

|方案|主方向通过组|交换方向通过组|主方向调用前三|主方向格式命中|
|---|---:|---:|---:|---:|
|P0|0/4|0/4|2/6|0/2|
|固定重排|0/4|1/4|2/6|0/2|
|固定补查|1/4|1/4|5/6|0/2|
|固定格式提示|2/4|2/4|2/6|2/2|
|固定重排＋补查|1/4|2/4|5/6|0/2|
|固定重排＋格式提示|2/4|3/4|2/6|2/2|
|固定补查＋格式提示|3/4|3/4|5/6|2/2|
|M0|2/4|2/4|2/6|2/2|
|M1|1/4|1/4|3/6|0/2|

调用和格式列覆盖主方向全部 8 条验收题，组通过只看预定主指标及保护条件。交换方向复用同一批题，不能将两个方向相加当作独立重复。主方向和交换方向各方案均未观察到相对 P0 的新增错误调用、错误格式提示或既有命中损失。M1 的退化是相对 M0 漏掉两个本可捕获的格式迁移。

|组|M0 选中策略及首次通过选策的轮次|M1 选中策略及轮次|主方向验收|
|---|---|---|---|
|重排|重排，第 1 次|重排，第 2 次|两者均平。X1711 的 useForm 调用从第 4 位到第 2 位，X8504 的 useFormContext 从第 7 位到第 4 位，前三仍是导入|
|补查|两次均平，回到 P0|补查，第 1 次|仅 M1 通过。N01609 两处配置调用均补回，M0 在试补查前额度耗尽|
|格式 A|格式提示，第 2 次|两次均平，回到 P0|仅 M0 通过。M1 漏掉 X5918，重排虽改变对照题顺序，但没有改善格式召回|
|格式 B|格式提示，第 2 次|两次均平，回到 P0|仅 M0 通过。M1 漏掉 F080708，重排没有改变位置|

### 收益来自哪里

沿用[第五周锁定的 M1](rsi-selection-dev45.md)，只复算 3 组合成历史，未用本批更新。过去补查 3/3 胜、另两动作各 0/3 胜。四组选策面板都同时有导入候选及 require 缺口，因此 M0 依次尝试重排、提示，M1 依次尝试补查、重排。竞争发生在组内不同真实项目之间，未证明单个 PR 内三个动作都适用。只给一次尝试时 M1 通过 1 组，M0 通过 0 组。两次时 M1 的净收益为负，当前信号不能区分定位目标和格式目标。

用 P0 位置和公开正文预先排除不改变顺序的重排，两侧使用相同过滤。主方向和交换方向均变为 **M0 3/4、M1 2/4**。补查组双方都找到补查，M1 仍早一次。格式 B 双方都找到提示，M0 早一次。格式 A 仍为 M1 独输。两轮内均未观察到连续接受两个动作的增益。

合并 16 题只看固定动作，可将组件贡献与选策分开。11 条调用正例共 25 处绑定，另有 5 条边界反例。P0 前三命中 4/11，严格绑定 16/25。重排改变 4 题顺序，仅 X1711 新进前三，合计 5/11。补查达到 9/11、25/25，重排加补查达到 10/11、25/25。格式提示检出 4/4，其他 12 条无该提示。命中格式变化不能推断实际加载失败。

## 样本与复审

从 96 次公开 PR 检索保存 4,027 条记录，含 2 次空结果或失败。按地址去重为 3,999 条，扣除与前四轮 19,199 条历史地址重合的 69 条，新增 3,930 条。定向挑选 162 条核对两侧归档和包，104 条通过该阶段，选取其中 10 条，加上三、四轮未入选的 6 条原始备选。没有复用旧 45 题。检索和初筛均有配额，不能据此推算自然发生率。

每行列出同一阶段的两条样本。调用由 AI 逐题复核。格式迁移限定为生产路径字面量 require 的实际包入口从 CommonJS 变为 ESM。按原分析器目录规则，打包脚本也可能属于生产路径。没有这类加载的项目是该静态条件的对照，其他风险和运行结果未知。下表按[标注规范 v1](rsi-validation/call-review.md)核对父提交快照，保留测试、构建和配置，未执行第三方代码。

|组别与用途|源码与调用复核|格式迁移|
|---|---|---|
|重排选策|[X1711](https://github.com/attilarepka/year-planner/pull/547) 有 2 处，表单入口第 25 行调用 useForm，UI 第 47 行调用 useFormContext。[F022501](https://github.com/therightstuff/simple-free-encryption-tool/pull/117) 仅 3 处构造|均无，node-rsa 两版均命中 node.require 的 .cjs|
|重排验收|[X8504](https://github.com/DarshShah10/Invoify-/pull/1) 第 45 行调用 useFormContext，Controller 是 JSX。[F034217](https://github.com/step-security/action-send-mail/pull/2) 仅构造 Converter|均无|
|补查选策|[F069005](https://github.com/plynoi/node3-task-manager/pull/16) 第 134 行调用 sharp，resize 属于返回值。[X3001](https://github.com/slack-samples/bolt-ts-search-template/pull/87) 只构造 App 和读取枚举，其余为类型导入|均无|
|补查验收|[N01609](https://github.com/cds-hooks/sandbox/pull/194) 两份 webpack 配置各调用一次 merge。[X6809](https://github.com/mozilla/web-ext/pull/3566) 仅构造 SignJWT，动态导入指向配置和测试命令|均无|
|格式 A 选策|[F027502](https://github.com/sudoeren/eckra/pull/7) 加载后传参，无直接调用。[X8815](https://github.com/siddharthamaity/nextjs-15-starter-shadcn/pull/64) 有 useForm、useFormContext、useFormState 共 3 处|仅 F027502，2.0.1 → 3.0.1 的 index.js 变为模块|
|格式 A 验收|[X5918](https://github.com/SmartBear/swaggerhub-cli/pull/609) 四个命令调用 prompt，测试替身排除。[X1115](https://github.com/veenaurkude/Stay-Vista-Hotel-Booking/pull/2) 4 个文件 8 处，含子路径默认导入和同行嵌套|仅 X5918，8.2.7 的 lib/inquirer.js → 13.1.0 的 dist/index.js|
|格式 B 选策|[X6933](https://github.com/willdurand/pino-devtools/pull/214) 第 145 行调用 openUrl。[X6015](https://github.com/wo-ist-markt/wo-ist-markt.github.io/pull/729) 第 45 行调用 ora，start 属于返回值|仅 X6933，8.4.2 的隐式 index.js → 11.0.0 的默认导出入口 index.js|
|格式 B 验收|[F080708](https://github.com/Louis121710/PassKeeper/pull/6) 打包脚本第 10 行调用 flipFuses，其余动态加载指向 electron 与本地脚本。[X2727](https://github.com/fortemate/dicechess-bot-random/pull/27) 第 25 行调用 app.http|仅 F080708，1.8.0 → 2.1.3 的 dist/index.js 变为模块|

两侧按提交 SHA、锁和 npm 包完整性核对。X1711、X8504、X8815、X1115 缺下游 manifest 仓库字段，以 GitHub PR 仓库 ID、单提交和两侧源码确认开发来源，不能计入正式准入。重排组采用 react-hook-form 升级区间内的 GitHub 正式发布正文，两题分别 1 和 32 份。其他组仅用目标版，F069005 正文为空，N01609 缺发布，不补写文本。16 个不同下游仓库和父快照，3 题同属 react-hook-form，模板和上游相关性仍在。开发接触清单已单列，后续正式取样需排除同源材料。

## 封存与复算

[只读复算器](../scripts/rsi/validation/competition.ts)复用第五周策略顺序、预算、评分、封存校验和历史回放。先封存题目、分组、复核、模型和程序。预测端只接收公开输入和固定配置。逐配置运行[原预测函数](../scripts/rsi/worker.ts)，在[隔离环境](../scripts/rsi/validation/sandbox.py)中复用验证探针。留存的 bundle.json 含打包前代码和实际运行内容。按分组仅用选策侧分数确定两个优化器的选择，再对另一侧评分。

- 每组每优化器同样从 P0 开始，最多两次单字段改动，重复 1 次，候选重试 0 次，墙钟上限 300 秒。主方向双方各试 8 次。固定策略预先指定，最多两项增强，不搜索或择优。七个配置的预测共享，不能把共享耗时解释成各策略独立运行耗时。
- 首次 Windows 向 WSL 管道传输报 EOF，没有预测回执，单记基础设施失败。保持原注册摘要，改由 WSL 从文件读相同输入后完整运行 81.47 秒。该时间只含成功批次。历史训练另计 12 次本地运行、5.63 秒。Node v18.20.8，隔离内 uid 65534，网络、写入、子进程、宿主文件和凭据检查通过。付费请求、模型 Token、外部项目执行和费用均为零。
- 本地材料位于 `.artifacts/rsi-multi/`。注册摘要 `140df817da7f5f1e0dcce9defc1e688e9153f5ac38a36cefbf8ef6b51e8737e2`。结果含逐次候选、固定对照、逐题得失及成本。重复复算一致，错误封存摘要被拒。接触清单在 `contacts/`，与上一批合并的排重文件在 `excluded/`。原采集材料和正式台账均未改动。
- 从应用目录执行以下命令。需要本机封存目录和 `.artifacts/rsi-select45/seed/synthetic-02`。复算不请求网络，不执行目标代码。

```sh
node --conditions=source scripts/rsi/validation/competition.ts .artifacts/rsi-multi fecb79b93872f77d008d6035d0a5c5a279dc2347b9691f02f1c4e746c6bd569f
```

下一步优先补不同上游、重排在另一侧也能进入前三的配对，以及同一项目内多动作确实竞争的用例。保持固定补查加提示对照，按任务目标分别检验历史排序是否值得保留。当前证据只有定向采集的 4 组和 AI 复审，不能推断总体胜率、真实兼容性或独立发布资格。未占用正式留出集。
