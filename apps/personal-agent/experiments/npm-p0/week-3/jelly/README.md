# Jelly 0.13.0 调用定位试跑

2026-12-20 · 开发题，已知答案，未获人工签认。两种工具都给出了三个已核对的调用起点，其中一个位于测试。此次没有发现额外位置或已知遗漏。js-wacz 的加载故障仍在导入行，不能从静态命中推出函数执行。

| [预登记模式](plan.json) | 相同旧源码文件数 | 两侧命中的文件及行列 | 本地毫秒 / 峰值 KiB | Jelly 毫秒 / 峰值 KiB | Jelly 错误 / 告警 |
| --- | ---: | --- | ---: | ---: | ---: |
| `call <glob>.sync` | 10 | [index.js:222:28](https://github.com/harvard-lil/js-wacz/blob/167febc84b6183c4c971e5aec743e79406a4f847/index.js#L222)、[index.test.js:241:27](https://github.com/harvard-lil/js-wacz/blob/167febc84b6183c4c971e5aec743e79406a4f847/index.test.js#L241) | 1180 / 155512 | 1977 / 175888 | 0 / 8 |
| `call <semver>.coerce` | 17 | [src/installer.ts:399:22](https://github.com/actions/setup-go/blob/0c52d547c9bc32b1aa3301fd7a9cb496313a4491/src/installer.ts#L399) | 1356 / 156920 | 2154 / 201044 | 0 / 12 |

[原始回执](receipts.json)保留隔离探针、命令、退出码、原始日志与摘要。两侧逐文件核对输入，仅匹配调用起点，采用 1 起始行列。三个 Jelly 结果均标为 high，告警详情在本次默认输出中不可见。[已核对位置](review.json)由旧导入声明和调用表达式确认，仅供复算。缺穷尽标注，不估算整体误报率或召回率。

## 选型与限制

[TAPIR](https://cs.au.dk/~amoeller/papers/tapir/)把 API 使用方式写成模式，再静态检索相应客户端代码。[Jelly](https://github.com/cs-au-dk/jelly)用控制流和指向分析跟踪访问路径，忽略语句执行次序，能表达更复杂的数据传递，也可能混合多个来源。试跑采用[固定版说明](https://github.com/cs-au-dk/jelly/blob/b799ed4f0d68c670fe398830aaa51dd5c628cf74/README.md)与[模式样例](https://github.com/cs-au-dk/jelly/blob/b799ed4f0d68c670fe398830aaa51dd5c628cf74/tests/micro/ts-patterns.json)，仅启用静态模式匹配，未开启近似解释或安装客户端依赖。[匹配器](https://github.com/cs-au-dk/jelly/blob/b799ed4f0d68c670fe398830aaa51dd5c628cf74/src/patternmatching/patternmatcher.ts)对默认导入有专门处理。两项均比较根入口上相应成员的调用，实际用法分别为默认导入与命名空间导入。

[本地索引](../../../../src/analysis/call-index.ts)用 TypeScript 符号区分作用域和导入，再沿语法树查找直接调用和一层成员。可保留导入方式，缺跨函数传播。本次两个简单模式没有检验复杂传播，也没有测试自动发现破坏性变更。这次本地工具在两题均耗时较少，保留静态索引为默认。是否值得为更复杂的转发场景接入 Jelly 仍待测。

## 隔离、来源与复算

- Jelly [BSD-3-Clause 许可](https://github.com/cs-au-dk/jelly/blob/b799ed4f0d68c670fe398830aaa51dd5c628cf74/LICENSE)、[清单](https://github.com/cs-au-dk/jelly/blob/b799ed4f0d68c670fe398830aaa51dd5c628cf74/package.json)、[原锁](https://github.com/cs-au-dk/jelly/blob/b799ed4f0d68c670fe398830aaa51dd5c628cf74/package-lock.json)固定到发布提交 `b799ed4f0d68c670fe398830aaa51dd5c628cf74`。首次阅读的文档提交见预登记，其许可、说明和示例与发布提交相同。仅此实验使用的[工具锁](tool-lock.json)保留原锁的生产依赖及摘要，加入 [Jelly 正式包](https://registry.npmjs.org/@cs-au-dk/jelly/0.13.0) 和原锁 TypeScript 5.9.3 作为直接依赖。未改工作区依赖。
- Jelly 要求 Node 22 以上，两侧使用同一 [Node 24.14.0](https://nodejs.org/en/blog/release/v24.14.0) Linux x64。首次直连 npm 与 Node 查询 TLS 失败，后续复核官方包摘要成功。[预取脚本](../../../../scripts/npm-p0/week3/jelly_stage.py)从配置的公开镜像取回归档，按 Node 官方 SHA-256、npm 包 SHA-512 校验。
- [执行器](../../../../scripts/npm-p0/week3/jelly_run.py)复用隔离器的 Bubblewrap 命名空间、无权限用户、只读输入、禁网和 systemd 上限。工具在隔离内用 npm 11.9.0 离线安装 92 个包，禁用脚本。未挂载真实工作区、密钥、主目录或管理套接字。客户端和工具各自放在独立目录，工具依赖不进入客户端的模块查找路径。
- 各项目先本地、后 Jelly，各一次新进程。表中耗时从启动隔离命令到退出，含装载、读源码与分析，不含预取、工具安装和复制。峰值为各 Node 进程退出时的 `process.resourceUsage().maxRSS`，不含父进程，区别于 Jelly 自报的分析阶段堆内存。顺序固定，未消除文件缓存与启动成本，单次读数不作性能排名。
- 在仓库根目录运行下列命令。[复算器](../../../../scripts/npm-p0/week3/jelly.ts)核对原始回执、授权、工具锁及实现摘要，重建本地索引，解析 Jelly 文件列表和匹配位置，再逐项对照已核对集合。计时和峰值仅校验记录，不重新执行 Jelly。再次采样应另建批次，当前脚本拒绝覆盖回执。

```powershell
node --permission '--allow-fs-read=*' --conditions=source apps/personal-agent/scripts/npm-p0/week3/jelly.ts
```
