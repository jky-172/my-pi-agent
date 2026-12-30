# 公开发布说明抽样与预标注 A

## 采集前登记

2026-12-16 在[本轮冻结](../freeze.json)之后、抓取候选正文之前登记。目标是对短英文发布说明做 8 例上游提取对照，5 例含兼容性目标，3 例只有增量或维护。按主题预先指定候选顺序以覆盖多种写法。抽样不接触实现、评测输出或本轮另一份标注。这组公开样例不估计真实发生率，也不替代正式留出集。

1. 排除[历史排除表](../../week-9-10/sources.json)中 `holdout.excludedRepositories` 和[上轮登记](../../flash-final/public/sources.md)中全部仓库（含候选、后备、预取、已知旧名）。排除已知改名、镜像、正文复制及重复发布。每个仓库只取一条。检查最终 GitHub 地址与 npm 仓库名，比对[上轮输入](../../flash-final/public/inputs.json)的 ID 和正文摘要。
2. 按表中顺序逐栏取首个合格仓库，可并行预取。每仓库检查 GitHub Releases API 首页 100 条，限 UTC 2026-12-16 零点前发布、非草稿、非预发布、标签为三段稳定版本或加前缀 v。按发布时间降序、同刻按 ID 降序，取第一条符合本栏且全文可判定的英文发布。正文去首尾空白后按连续空白分词，含链接和标记，最多 25 词。完整保留原文，跳过空文、纯链接、代码块、敏感信息、漏洞内容、没有具体对象的笼统修复。
3. 要求 npm 包和 GitHub 标签对应，许可和归属可查。对照起点用 npm 中早于目标版本发布、且版本号比它小的最高三段稳定版本。仅核对这对版本和发布正文，不声称有下游锁文件或导入。获取出错重试一次，失败则顺延并登记。对应队列不足时按后备顺序找同类，其次为其他有明确目标的发布（P01–P05）或纯增量维护（P06–P08）。保留缺项，不据分数换样。
4. 依据[标注规范](../../../../../docs/annotation-spec.md)的上游证据原则，按去除列表前缀和首尾空白后的整行定位，原始行和列均从 1 起。运行时或模块要求记 breaking，删除原有 API 记 removal，明确弃用记 deprecation，默认行为改变或改变具体行为的修复记 behavior。纯新增、性能或文档维护不计。仅从发布正文认定导出名和路径，不把选项、模块制式或方法名直接当成命名导出。输入和预标注分文件固定。

| ID | 希望覆盖的内容 | 仓库顺序 |
| --- | --- | --- |
| P01 | 运行时要求 | paulmillr/chokidar、pinojs/pino、winstonjs/winston、lovell/sharp |
| P02 | 模块格式要求 | sindresorhus/p-retry、sindresorhus/file-type、unjs/defu、sindresorhus/open |
| P03 | 删除或弃用既有 API，优先有导出名的发布 | sindresorhus/query-string、pmndrs/zustand、sindresorhus/type-fest、unjs/ufo、react-hook-form/react-hook-form |
| P04 | 默认行为变化 | motdotla/dotenv、expressjs/cors、preactjs/preact、pnpm/pnpm、npm/node-tar |
| P05 | 明确命名函数的行为变化或修复 | reduxjs/reselect、immerjs/immer、jquense/yup、vitest-dev/vitest、ramda/ramda |
| P06 | 纯增量功能 | pmndrs/jotai、marmelab/react-admin、unjs/consola |
| P07 | 性能或文档维护 | jonschlinkert/picomatch、fastify/fast-json-stringify、developit/mitt、terser/terser |
| P08 | 新增选项或支持范围 | evanw/esbuild、mrmlnc/fast-glob、rollup/rollup、microsoft/TypeScript、babel/babel、node-cron/node-cron |

后备顺序为 sindresorhus/serialize-error、sindresorhus/is、sindresorhus/slugify、unjs/pathe、unjs/destr、blakeembrey/change-case、reduxjs/redux、reactjs/react-transition-group、zloirock/core-js、jsdom/jsdom、meriyah/meriyah、typicode/husky、browserslist/browserslist、chalk/supports-hyperlinks、davidmarkclements/rfdc、epoberezkin/fast-json-stable-stringify、lodash/lodash、daybrush/moveable。

## 采集结果

以上登记截至“后备顺序”行的末尾换行，UTF-8、LF，SHA-256 为 `7b5bdfbfb9be773a4505ec84ffca337d6badf8a6b0292c4ed4e131ad1de8062f`。此摘要用于检查文本漂移，无第三方时间戳。以下为采集后记录。

2026-12-16 UTC 06:57–06:58 通过 GitHub REST `GET /repos/{owner}/{repo}/releases?per_page=100` 采集。[输入](inputs.json)保留 8 条完整 `body` 字符串，包括原始换行、空格、链接，没有拼接、改写或删节。版本取自 npm 注册表 `time` 和 `versions`。本轮只检查上游文本，不评估下游影响。包名、版本、ID 和许可分别链接到发布页、npm 元数据、原始 API 和该标签的许可依据。

| ID | 发布 | npm 起点 → 目标 | 日期 UTC | 发布 ID | 词数 | 许可 |
| --- | --- | --- | --- | --- | ---: | --- |
| P01 | [chokidar](https://github.com/paulmillr/chokidar/releases/tag/3.0.0) | [2.1.5](https://registry.npmjs.org/chokidar/2.1.5) → [3.0.0](https://registry.npmjs.org/chokidar/3.0.0) | 2019-05-02 | [17120053](https://api.github.com/repos/paulmillr/chokidar/releases/17120053) | 14 | [MIT](https://github.com/paulmillr/chokidar/blob/3.0.0/LICENSE) |
| P02 | [consola](https://github.com/unjs/consola/releases/tag/v2.11.3) | [2.11.2](https://registry.npmjs.org/consola/2.11.2) → [2.11.3](https://registry.npmjs.org/consola/2.11.3) | 2019-12-31 | [22533151](https://api.github.com/repos/unjs/consola/releases/22533151) | 11 | [MIT](https://github.com/unjs/consola/blob/v2.11.3/README.md#license) |
| P03 | [zustand](https://github.com/pmndrs/zustand/releases/tag/v3.5.1) | [3.5.0](https://registry.npmjs.org/zustand/3.5.0) → [3.5.1](https://registry.npmjs.org/zustand/3.5.1) | 2021-05-08 | [42645314](https://api.github.com/repos/pmndrs/zustand/releases/42645314) | 19 | [MIT](https://github.com/pmndrs/zustand/blob/v3.5.1/LICENSE) |
| P04 | [preact](https://github.com/preactjs/preact/releases/tag/10.26.8) | [10.26.7](https://registry.npmjs.org/preact/10.26.7) → [10.26.8](https://registry.npmjs.org/preact/10.26.8) | 2025-05-29 | [221746785](https://api.github.com/repos/preactjs/preact/releases/221746785) | 12 | [MIT](https://github.com/preactjs/preact/blob/10.26.8/LICENSE) |
| P05 | [reselect](https://github.com/reduxjs/reselect/releases/tag/v2.0.3) | [2.0.2](https://registry.npmjs.org/reselect/2.0.2) → [2.0.3](https://registry.npmjs.org/reselect/2.0.3) | 2016-02-01 | [2532173](https://api.github.com/repos/reduxjs/reselect/releases/2532173) | 21 | [MIT](https://github.com/reduxjs/reselect/blob/v2.0.3/LICENSE) |
| P06 | [type-fest](https://github.com/sindresorhus/type-fest/releases/tag/v5.4.0) | [5.3.1](https://registry.npmjs.org/type-fest/5.3.1) → [5.4.0](https://registry.npmjs.org/type-fest/5.4.0) | 2026-01-12 | [276074578](https://api.github.com/repos/sindresorhus/type-fest/releases/276074578) | 17 | [MIT](https://github.com/sindresorhus/type-fest/blob/v5.4.0/license-mit) |
| P07 | [fast-json-stringify](https://github.com/fastify/fast-json-stringify/releases/tag/v7.3.10) | [7.3.9](https://registry.npmjs.org/fast-json-stringify/7.3.9) → [7.3.10](https://registry.npmjs.org/fast-json-stringify/7.3.10) | 2026-11-22 | [454502353](https://api.github.com/repos/fastify/fast-json-stringify/releases/454502353) | 16 | [MIT](https://github.com/fastify/fast-json-stringify/blob/v7.3.10/LICENSE) |
| P08 | [query-string](https://github.com/sindresorhus/query-string/releases/tag/v9.2.0) | [9.1.2](https://registry.npmjs.org/query-string/9.1.2) → [9.2.0](https://registry.npmjs.org/query-string/9.2.0) | 2025-05-20 | [219798493](https://api.github.com/repos/sindresorhus/query-string/releases/219798493) | 14 | [MIT](https://github.com/sindresorhus/query-string/blob/v9.2.0/license) |

## 抽样偏差与查重

**三处偏离预先登记的仓库顺序。** [rollup/rollup](https://api.github.com/repos/rollup/rollup/releases?per_page=100) 连续两次 HTTP 403，匿名 API 剩余请求数为 0。停止获取新候选，未跑完后备队列。P02、P06、P08 在已获取的其他栏候选中按原主题补齐，同一仓库仍只用一次。这三项是看过候选后的取舍。未访问模型输出或本轮其他标注。样本可能受主题选择、篇幅与写作模板影响，不能作为独立保管或随机抽样的证据。

下表每对数字为 API 返回总数及通过日期、版本、稳定性和非空短文限制的数量。短文还需按语义筛选。后续采样应排除本页所有查阅过的仓库和别名。

| ID | 选择依据 |
| --- | --- |
| P01 | chokidar（21 / 12）较新短文涉及修复、平台扩展或默认行为，所选条目在性能与体积说明后给出运行时下限。 |
| P02 | [p-retry](https://github.com/sindresorhus/p-retry/releases/tag/v5.0.0)（26 / 20）的两项要求与上轮 p-limit 几乎逐字相同，剔除。改用 P06 的 consola（51 / 29）。较新版本出现构建回退与导出配置调整，未清楚说明撤掉哪一类导出。入选项明确指出 TypeScript 中撤掉的模块导出格式。 |
| P03 | query-string（59 / 53）未找到明确的 API 移除或弃用。zustand（100 / 18）中 v3.5.13 弃用的是配置选项，按本栏优先有明确函数名的要求，取 v3.5.1 的函数参数删除。 |
| P04 | [dotenv](https://github.com/motdotla/dotenv/releases)（0 / 0）和 [cors](https://github.com/expressjs/cors/releases)（1 / 0）无短文。preact（100 / 23）的较新短文中有性能、维护和其他修复，目标版本明确涉及空值的默认属性。 |
| P05 | reselect（49 / 15）跳过性能、类型、打包和新增功能等说明。选中了明确写出函数名、调用条件和错误返回行为的一条。 |
| P06 | [jotai](https://github.com/pmndrs/jotai/releases)（100 / 0）无短文，[react-admin](https://github.com/marmelab/react-admin/releases)（100 / 5）均含修复。consola 已用于 P02。改用 P03 预取的 type-fest（100 / 53），按时间跳过五条修复后，首条纯增量为三项新类型。 |
| P07 | [jonschlinkert/picomatch](https://api.github.com/repos/jonschlinkert/picomatch/releases?per_page=100) 两次 HTTP 404。fast-json-stringify（100 / 35）的首条短文即为性能改进。 |
| P08 | [esbuild](https://github.com/evanw/esbuild/releases)（100 / 0）无短文，[fast-glob](https://github.com/mrmlnc/fast-glob/releases)（40 / 8）含初版、恢复或修复，随后遇到上述限额。改用 P03 未入选的 query-string。比 v9.2.0 新的 v9.3.0 还含行为修复，v9.2.2 则改变无值参数的解释。 |

核对 npm 起点和目标的仓库字段。[nuxt/consola](https://github.com/nuxt/consola) 和 [rackt/reselect](https://github.com/rackt/reselect) 的公开页面分别跳转到 [unjs/consola](https://github.com/unjs/consola) 和 [reduxjs/reselect](https://github.com/reduxjs/reselect)。其余 6 个仓库名称直接相符。核对上述名称与历史排除表、上轮清单，以及本轮和上轮的发布 ID 与正文 SHA-256 后未发现重复。未穷举未登记的别名、镜像或相似改写。P06 与 P08 作者相同。公开材料可能已被预训练使用。

## A 组判据

[预标注 A](labels.json)为独立 AI 预标注，未经项目所有者确认。`complete` 表示逐行查看了完整发布，所有非目标行均纳入评测。位置以原文为准。没有导出证据时，两字段留空并记 `insufficient`。仅见符号时保留名称并记 `symbol_only`。对跨行关联等有争议的判断，保留本份原标注供独立复核。

| ID | 位置和类型 | 正文依据与限制 |
| --- | --- | --- |
| P01 | L1 C1 breaking | 整行末尾限定 Node 8 及以上。性能、体积变化不另计。 |
| P02 | L3 C3 breaking | TypeScript 层撤去 CJS 导出，按模块格式收缩归类。CJS 是模块制式，未指出被删除的命名 API。该行没有断言运行时也改成仅支持 ESM。 |
| P03 | L4 C3 removal | 删除 `createContext` 的 `initialState` 参数，保留受影响函数名。L1 提及 `zustand/context` 的部分修复，未明确写出该函数从此路径导出。A 保守记为 `symbol_only`。若将首句视作整个列表的绑定范围，路径判断会有分歧。L3 增加钩子不计。 |
| P04 | L3 C3 behavior | 明确说明修复空值触发默认属性的行为。`defaultProps` 是属性名，未说明存在同名导出。 |
| P05 | L3 C1 behavior | `defaultMemoize` 在可变参数调用时可能错误返回缓存值，原文点名函数但未提供导入路径。 |
| P06 | 无 | L3–L5 为三个新增类型，文件链接不构成旧 API 变更。 |
| P07 | 无 | L2 仅说明性能改进，未说明已有选项的行为发生变化。 |
| P08 | 无 | L1 扩充 `types` 选项的支持类型，未宣告原用法失效。 |

## 固定摘要

`rawBody` 解码后按原始 UTF-8 字节计算 SHA-256。许可列为上表所链接标签文件的 Git blob SHA-1，按原始文件计算。P02 对应 README 全文。末列取自目标 npm 版本，未提供时不补推测值。

| ID | 正文 SHA-256 | 许可文件 Git blob | npm gitHead |
| --- | --- | --- | --- |
| P01 | 7fce712df1f4d9805e220ba2fb75d23adcf846a469ad544b4a07e58f08b873c0 | fa9162b51acb582ac3b63c75552db2ca9b9d9bb2 | 7b8e02af255f54bcc3978f2a926cdc0b0ca107b3 |
| P02 | 098c4a19203f54c55ec23b6d107a4966d8d0d8547e5c50568a97a8f86c7e2b08 | a709938b5c8eec4ae2970dde5818a37f5efca94e | 2cc613c6c8c75a846da42ae0264970fe022b3cde |
| P03 | 3446a583b5508e001e028ee445a99df15fa0bde6aa4d974a05ceb28d21095047 | a2c2649deec2aabf248294a60a6e2e63a58f4a2b | 未提供 |
| P04 | 206868b027070a64c16873ffda41eb8c634dec97b17a7aac4efe1f1079be2009 | da5389a93cbaa3ffcde17e2c76df6cb850912477 | 未提供 |
| P05 | b2687b2e38ae7edee80dc0fa631d7c831e41f1619c543923973ce6f4859f492b | 23e00f67c5fba4b70ef9f06e92fe27b4e0ff9335 | 244ba5b908e04d94308fcba2e6513c3bf5cb10c3 |
| P06 | 61c26dd15537f3a50e4686d56c9a6dfbc9339be219a437ca07dec986c7e72f01 | fa7ceba3eb4a9657a9db7f3ffca4e4e97a9019de | 0028cc5ede59f9e96b472b6f0c7aaf7af87f6ba9 |
| P07 | c14ab0f8a2d83c8b7daa9826aee8d85e1c40a73cb172bf96e0b9124a5545a5b9 | f21ecaaf61fb067ce83c96326013b96d6d953094 | 005470fda04aa2b487855ee5efd37d53fe22c5d8 |
| P08 | 4c3721f3e5de18ab8038638be291ff5b98e358f2b2755234bd5da4ee50187260 | fa7ceba3eb4a9657a9db7f3ffca4e4e97a9019de | fc532f8d2dcc42c1980b421d83aa363157f4b430 |

## 许可和归属

只提供短发布原文及元数据，未收录运行库。许可依据为目标 npm 版本与上表链接的项目文件。P02 该标签的 README 许可段声明 MIT 并署名 Nuxt.js team，未附单独许可文件。P06 的 npm 许可为 `MIT OR CC0-1.0`，此处采用 MIT。以下合并列出相同许可文本，统一引号和换行。

```text
MIT License

P01
Copyright (c) 2012-2019 Paul Miller (https://paulmillr.com), Elan Shanker

P02
Nuxt.js team

P03
Copyright (c) 2019 Paul Henschel

P04
Copyright (c) 2015-present Jason Miller

P05
Copyright (c) 2015 Reselect developers

P06, P08
Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)

P07
Copyright (c) 2016-present Matteo Collina
Copyright (c) 2016-present The Fastify team <https://github.com/fastify/fastify#team>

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
