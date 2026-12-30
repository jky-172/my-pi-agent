# 短英文发布的抽样和预标注 A

## 抓取前登记

2026-12-16 在[协议冻结](../protocol.json)后登记。按主题取 8 个不同 npm 上游各 1 条 GitHub Release，前 5 条包含兼容性变化，后 3 条仅新增、文档或性能改进。只核对上游提取，不推断下游采用、影响或通知。采集与 A 组标注不查看实现、模型预测、评测报告或本轮另一组标注。此组用于检查新例表现，未经独立保管，不能代表真实分布。

1. 排除[历史名单](../../week-9-10/sources.json)中的 `holdout.excludedRepositories` 和[首轮](../../flash-final/public/sources.md)、[复查](../../flash-review/public/sources.md)、[验证](../../flash-validation/public/sources.md)登记的所有候选、预取、后备及已知别名。核对 npm 的版本仓库字段和 GitHub 规范地址。比对上述三批输入的发布 ID 和正文 SHA-256。跳过已知镜像、复制项及只改版本号、链接或名字的相同文案模板。
2. 按下表各行顺序找第一个合格仓库，允许并行预取。检查 GitHub Releases API 首页最多 100 条，按发布时间从新到旧、同刻按 ID 从大到小。只取 2026-12-16 UTC 零点以前发布、非草稿、非预发布、标签为 `vX.Y.Z` 或 `X.Y.Z` 的首条合题英文正文。完整正文去首尾空白后按连续空白分词，计入标记和链接，共 1 至 25 词。保留原始空白和链接。跳过纯链接、代码块、漏洞或敏感内容、纯依赖清单、语义含糊或不能确定所涉包的发布。
3. 要求许可、归属及 npm 注册表的包名和起止版本可核实。起点为目标 npm 版本发布之前已存在、版本号更低的最高三段稳定版本，仅作本次发布的对照。失败重试一次，仍失败顺延。每行用完后按表序先从已抓取的其他未用仓库中找同类，再按同一正负分组补齐。记录偏离和缺项，不按模型效果换样。
4. 按[标注规范](../../../../../docs/annotation-spec.md)核对原文证据。行列从 1 起，定位到去掉列表前缀和首尾空白后整行的第一个字符。运行时或模块要求记 breaking，明确弃用记 deprecation，删除原有 API 记 removal，具体行为修复或默认改变记 behavior。纯新增、文档或性能优化不计。仅据原文保留明确的导出名与完整入口，包名、选项、实例方法和模块格式都不能补出命名导出或导入路径。

| ID | 主题 | 按序尝试的仓库 |
| --- | --- | --- |
| P01 | 运行时或模块要求收紧 | nodejs/undici、nodejs/readable-stream、mcollina/sonic-boom、remy/nodemon、npm/ini、pinojs/pino-pretty、nodejs/node-gyp-build、mscdex/ssh2 |
| P02 | 明确弃用公开接口或选项 | d3/d3-selection、d3/d3-geo、d3/d3-time、d3/d3、mrdoob/three.js、alibaba/hooks、testing-library/react-testing-library、styled-components/styled-components |
| P03 | 删除原有公开接口或选项 | chartjs/Chart.js、typicode/json-server、apollographql/graphql-tag、graphql/graphql-js、sveltejs/svelte、vuejs/router、final-form/final-form、d3/d3-transition |
| P04 | 具体输入引发的解析或输出修复 | markdown-it/markdown-it、markedjs/marked-highlight、cheeriojs/cheerio、parse5/parse5、acornjs/acorn、DefinitelyTyped/tsd、ljharb/qs |
| P05 | 点名函数的行为修复 | react-hookz/web、streamich/react-use、testing-library/dom-testing-library、d3/d3-interpolate、d3/d3-color、d3/d3-time-format、reactjs/react-redux-form |
| P06 | 纯新增功能 | recharts/recharts、airbnb/prop-types、ianstormtaylor/slate、greensock/GSAP、kimmobrunfeldt/progressbar.js |
| P07 | 纯文档或性能改进 | fastify/fastify-cors、fastify/fastify-cookie、fastify/fastify-static、expressjs/morgan、jshttp/on-finished、driskell/log-courier、epoberezkin/fast-deep-equal |
| P08 | 新增选项或平台支持 | sass/dart-sass、less/less.js、cssnano/cssnano、postcss/postcss-load-config、stylus/stylus、PrismJS/prism、babel/babel-loader |

## 抓取记录

登记文本截至上表 P08 行末换行，UTF-8、LF，SHA-256 为 `293e203a65b43bab300769cda6597bfeb149c385d87826568162f4b4dbd15c28`。摘要用于检查文件漂移，未经第三方时间戳认证。

2026-12-16 UTC 08:25–08:27 通过 GitHub REST `GET /repos/{owner}/{repo}/releases?per_page=100` 抽取候选，按 npm 注册表的 `versions`、`time` 和两个版本的 `repository` 核对包名、区间和仓库。[输入快照](inputs.json)保留了完整的 `body` 字符串，包括换行、链接、拼写和尾空格。下表日期为 GitHub 发布时间。发布者取 GitHub 的 `author.login`。版本链接指向 npm，ID 链接可重查原发布。

| ID | 原发布 | npm 起点 → 目标 | 日期 UTC | 发布 ID | 发布者 | 词数 | 标签许可 |
| --- | --- | --- | --- | --- | --- | ---: | --- |
| P01 | [readable-stream](https://github.com/nodejs/readable-stream/releases/tag/v3.0.3) | [3.0.2](https://registry.npmjs.org/readable-stream/3.0.2) → [3.0.3](https://registry.npmjs.org/readable-stream/3.0.3) | 2018-09-10 | [12821339](https://api.github.com/repos/nodejs/readable-stream/releases/12821339) | `mcollina` | 14 | [MIT](https://github.com/nodejs/readable-stream/blob/v3.0.3/LICENSE) |
| P02 | [graphql](https://github.com/graphql/graphql-js/releases/tag/v15.6.0) | [15.5.3](https://registry.npmjs.org/graphql/15.5.3) → [15.6.0](https://registry.npmjs.org/graphql/15.6.0) | 2021-09-20 | [49922523](https://api.github.com/repos/graphql/graphql-js/releases/49922523) | `IvanGoncharov` | 22 | [MIT](https://github.com/graphql/graphql-js/blob/v15.6.0/LICENSE) |
| P03 | [marked-highlight](https://github.com/markedjs/marked-highlight/releases/tag/v2.0.0) | [1.0.2](https://registry.npmjs.org/marked-highlight/1.0.2) → [2.0.0](https://registry.npmjs.org/marked-highlight/2.0.0) | 2023-05-19 | [103630885](https://api.github.com/repos/markedjs/marked-highlight/releases/103630885) | `github-actions[bot]` | 20 | [MIT](https://github.com/markedjs/marked-highlight/blob/v2.0.0/LICENSE) |
| P04 | [cheerio](https://github.com/cheeriojs/cheerio/releases/tag/0.2.1) | [0.2.0](https://registry.npmjs.org/cheerio/0.2.0) → [0.2.1](https://registry.npmjs.org/cheerio/0.2.1) | 2020-12-15 | [35266584](https://api.github.com/repos/cheeriojs/cheerio/releases/35266584) | `fb55` | 21 | [MIT](https://github.com/cheeriojs/cheerio/blob/0.2.1/Readme.md#license) |
| P05 | [@react-hookz/web](https://github.com/react-hookz/web/releases/tag/v24.0.4) | [24.0.3](https://registry.npmjs.org/@react-hookz%2Fweb/24.0.3) → [24.0.4](https://registry.npmjs.org/@react-hookz%2Fweb/24.0.4) | 2024-02-04 | [139802090](https://api.github.com/repos/react-hookz/web/releases/139802090) | `xobotyi` | 20 | [MIT](https://github.com/react-hookz/web/blob/v24.0.4/LICENSE) |
| P06 | [recharts](https://github.com/recharts/recharts/releases/tag/v3.4.1) | [3.4.0](https://registry.npmjs.org/recharts/3.4.0) → [3.4.1](https://registry.npmjs.org/recharts/3.4.1) | 2025-11-10 | [261026347](https://api.github.com/repos/recharts/recharts/releases/261026347) | `ckifer` | 23 | [MIT](https://github.com/recharts/recharts/blob/v3.4.1/LICENSE) |
| P07 | [fastify-cors](https://github.com/fastify/fastify-cors/releases/tag/v1.0.1) | [1.0.0](https://registry.npmjs.org/fastify-cors/1.0.0) → [1.0.1](https://registry.npmjs.org/fastify-cors/1.0.1) | 2019-02-26 | [15786550](https://api.github.com/repos/fastify/fastify-cors/releases/15786550) | `mcollina` | 7 | [MIT](https://github.com/fastify/fastify-cors/blob/v1.0.1/LICENSE) |
| P08 | [postcss-load-config](https://github.com/postcss/postcss-load-config/releases/tag/v1.2.0) | [1.1.0](https://registry.npmjs.org/postcss-load-config/1.1.0) → [1.2.0](https://registry.npmjs.org/postcss-load-config/1.2.0) | 2017-02-13 | [5435048](https://api.github.com/repos/postcss/postcss-load-config/releases/5435048) | `michael-ciniawsky` | 9 | [MIT](https://github.com/postcss/postcss-load-config/blob/v1.2.0/LICENSE) |

### 候选取舍

查询 33 个仓库，成功 31 个。初次在沙箱内请求 undici 时域名解析失败，改用获准的匿名 HTTPS 请求。d3/d3-geo 和 chartjs/Chart.js 各两次连接被提前关闭，跳过。d3/d3-time 和 streamich/react-use 重试成功。括号内为首页发布总数和满足日期、稳定标签、非空短文条件的条数。P02、P03 按采集前登记的跨栏规则补入。

| ID | 选择依据 |
| --- | --- |
| P01 | undici（100 / 18）有新增 Node 兼容性，未找到运行环境收紧。readable-stream（62 / 42）多处说明更新 Node 源码或测试环境，v3.0.3 明确在包配置中加入最低版本。 |
| P02 | d3-selection（43 / 33）、d3-time（37 / 33）、d3（100 / 65）、alibaba/hooks（100 / 45）、react-testing-library（100 / 75）未见明确弃用。three.js 和 styled-components 各 100 / 0。转用 P03 中的 graphql-js，其 v15.6.0 点名弃用旧类型，较新的短文提到的是带弃用字样的参数等其他变更。 |
| P03 | json-server（49 / 10）、graphql-tag（7 / 4）、graphql-js（100 / 18）、svelte（100 / 0）、vuejs/router（100 / 47）、final-form（79 / 37）、d3-transition（37 / 29）没有明确移除公开接口的短文。移除包的 engines 字段、修复 remove 方法不计。跨栏候选 undici 的 v7.24.2 没说明被删除的名称是否为公开接口或选项，另有一条含糊的路径修复。d3-selection 删除的是内部回退逻辑。转用 P04 的 marked-highlight（23 / 23），v2.0.0 明确删除导出。 |
| P04 | markdown-it（0 / 0）。marked-highlight 已用于 P03。cheerio（62 / 20）的 v1.1.2 仅泛称 baseURI 问题，v1.1.1 未说明具体行为。按 GitHub 发布时间继续检查，0.2.1 给出无父节点的场景和注释渲染修复。该版本于 2011-11-06 发布到 npm，GitHub 记录晚于 npm 多年。 |
| P05 | react-hookz/web（100 / 74）较新短文为新增、打包、测试、依赖或徽章修正，v24.0.4 点名钩子及依赖更新后的行为。 |
| P06 | recharts（100 / 5）最新短文为两个新增导出。 |
| P07 | fastify-cors（49 / 14）较新条目涉及代码、依赖或类型。v1.0.1 仅澄清文档。 |
| P08 | dart-sass（100 / 0）、less.js（72 / 18）、cssnano（100 / 5）无合格的纯扩展短文。postcss-load-config（5 / 3）v2.1.0 同时有选项检查修正，v1.2.0 只扩展配置文件的支持范围。 |

还预取了 sonic-boom（18 / 6）、parse5（0 / 0）、acorn（0 / 0）、react-use（100 / 91）、stylus（14 / 9），未用于替换已合格的仓库。后续抽样应排除本页全部候选和旧名。

npm 旧地址 [MatthewMueller/cheerio](https://api.github.com/repos/MatthewMueller/cheerio) 和 [michael-ciniawsky/postcss-load-config](https://api.github.com/repos/michael-ciniawsky/postcss-load-config) 分别对应 [cheeriojs/cheerio](https://api.github.com/repositories/2541284) 和 [postcss/postcss-load-config](https://api.github.com/repositories/60031447)。其余 6 组两个版本的仓库名直接相符。与历史名单及前三批候选比对，未见登记仓库重合。本批与此前 24 份公开输入间未见相同发布 ID 或正文 SHA-256。未穷尽未知镜像。P01 与 P07 发布者相同，P03 和早期的 marked 属同一组织。部分样本使用相同的自动发布标题，具体变更内容不同。预训练可能接触过公开材料。

## 预标注 A

[标签 A](labels.json)由 AI 逐行独立预标，未经项目所有者确认。`complete` 表示全文均已核对，非目标行也参加评测。共 5 个正例、6 个目标位置。其中 3 个只有符号证据，3 个没有可核实的命名导出。没有原文绑定完整导入路径。

| ID | 位置与类型 | 判据 |
| --- | --- | --- |
| P01 | L2 C3 breaking | 包配置声明 Node 最低版本为 6。L1 的版本更新没有声明 10.10.0 为运行时下限。 |
| P02 | L4 C3 deprecation | 原文把 deprecate 拼作 `Depreacate`，上下文指向旧类型 `VisitorKeyMap`。同一行的 `ASTVisitorKeyMap` 是补入的类型。整行从 PR 链接起。 |
| P03 | L11 C3 removal | 明确移除 `escape` 导出。L6 为新增声明文件。 |
| P04 | L1 C3、L2 C3 behavior | 无父节点时两个方法的修复共用一个条件和位置。正文没有证明它们可独立导入。注释渲染修复在另一行。 |
| P05 | L6 C3 behavior | `useDebouncedCallback` 所调用的函数随依赖更新。行首加粗标记保留。 |
| P06 | 无 | 补上前一版本漏掉的两个导出，未说明有旧调用失效。 |
| P07 | 无 | 只澄清 fastify v1 用法。 |
| P08 | 无 | 允许配置文件带扩展名，未说明旧格式失效。 |

## 快照与归属

[输入](inputs.json)于 08:29:39 UTC 固定，文件 SHA-256 为 `5501cd80d3f5b18c27edf0059ec60281004dee02886598eb6973d07846721ee0`。[预标注 A](labels.json)于 08:29:51 UTC 保存，文件 SHA-256 为 `e7e98b88eb5c327e192b2f8371e53410d12958774299d4f90610f0f88cc14898`。文件按 UTF-8、LF 计。下表正文按 JSON 解码后的 `rawBody` 的 UTF-8 字节计算，保留每条原始换行。许可列为标签文件原始字节的 Git blob SHA-1，P04 对应整个 Readme.md。末列取目标版本在 npm 的 `gitHead`。

| ID | 正文 SHA-256 | 许可文件 Git blob | npm gitHead |
| --- | --- | --- | --- |
| P01 | 410341e2cc613ee84647bb78dd730195e945e64ca41e4b96a78aa44cb19ccc0c | 2873b3b2e595072e66330369d83e8af46655970c | e890201f99f448c97d3d0bab36c403d8d3f30407 |
| P02 | ec2a13aafd01a798536ff23102692324e06966badf40863f084587e2b5523147 | 7bbf892a0493619a5a9d46ecb8d74b99bc4a2604 | 未提供 |
| P03 | 3890904c8c9f1e1e8252c3089456bd310d910776eeaae3710592290d08e2481e | 9238e93daf21e78e635ff1726c902b323a1a40fc | 1467b04109b39b184e17d8f9e3e0f149579a73ad |
| P04 | 88935d7f6f1c046283e2eb89364db4f28b3ff5e69aef06499c787006e1e6cf7a | afec57b7a406a9763707672fd3ed5393a7670e90 | 未提供 |
| P05 | 4e38ff847859a100f8087b620db6ee1d3141025fb7d0fbca06a98848375cee5f | fa8f0b29af26643742e2dbc71c30c2b9434e4fde | daa2a91b6fa23b89bb2284a254200b6845da0e80 |
| P06 | 99c7393f55e99df27a13968aaf0960e15483f9becf7663938953fe5b076e3a54 | 88a9b03614ff76bddccae2eb444b31be95ab4503 | 6d96b114b2198ec5d76b67e6e5456df8844b5f28 |
| P07 | c4dbec70f2c44a63bb48dd52553ab371f758ffe92bc91d8d3efbfeba5b4c3c27 | 4fca41512c57e31043156260f2f913270f00206a | 3715e14ea0ccc5174ead19ac6af7c9a5947acd63 |
| P08 | 4e3b31125fe4969cf9a6cef0bb42ccf473605f97c2164f0807e2fc5f6973ba5e | d36964f6bddca53a8c2a5361159803be03701beb | a97396c6c9ede81a05e6dceab1a9c2aa896803bf |

只保存短发布说明和元数据。P04 的 npm 旧版本未列许可，GitHub 许可 API 两次返回 404，经标签根目录核对后按 Readme.md 的许可段记录。其余目标版本 npm 均为 MIT。P01、P08 标签的 GitHub 许可识别为 `NOASSERTION`，按原文件核对 MIT 条款。P01 的两条版权声明均保留。合并相同条款并统一折行和引号。

```text
MIT License

P01
Copyright Node.js contributors. All rights reserved.
Copyright Joyent, Inc. and other Node contributors. All rights reserved.

P02
Copyright (c) GraphQL Contributors

P03
Copyright (c) 2021 @markedjs

P04
Copyright (c) 2011 Matt Mueller <mattmuelle@gmail.com>

P05
Copyright (c) 2021 react-hookz

P06
Copyright (c) 2015-present recharts

P07
Copyright (c) 2018 Fastify

P08
Copyright (c) Michael Ciniawsky <michael.ciniawsky@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
