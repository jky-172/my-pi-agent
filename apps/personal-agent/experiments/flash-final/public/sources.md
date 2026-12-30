# 新上游公开样本

## 先定抽样规则

登记于 2026-12-16，基于[生产代码冻结记录](../freeze.json)，先于候选发布原文采集和本次评测。以下规则用于小样本挑战，无法推断总体分布。与原计划中的独立保管人留出分开，不使用旧留出材料。

1. 按[既有排除表](../../week-9-10/sources.json)排除开发、补采和调试仓库及其改名或镜像。查重仓库、发布 ID、原文摘要，并排除正文或语义相同的复制项。每个仓库最多取 1 条，优先不同维护团队。模型预训练可能见过这些材料。
2. 从下表每行依次尝试候选。每仓库取 GitHub Releases 第一页最近 100 条中截至 2026-12-15 最晚发布的符合条件项，时间相同优先较大 ID。仅收正式稳定单包版本、GitHub 正文非空、全文不超过 25 个空白分隔词、可以逐行完整判断范围、许可明确的发布。忽略纯链接及含代码块、纯依赖清单、漏洞细节、不可确认导出性质或含糊未说明修复对象的条目。取当前发布前一个已有的较小稳定 npm 版本为对照起点，要求 npm 版本元数据与仓库对应。抓取错误时先重试，失败后顺延，保留筛除记录。
3. 依次覆盖 2 条提高运行时下限、2 条移除或废弃既有能力、1 条其他明确兼容性变化、3 条只有增量功能或文档维护的负例。按发布说明的原意判断，不依模型输出、规则实现或测得分数筛选。不满足的名额从后备队列依次补入同类未用仓库。若仍不足则记录缺项。
4. 评分采用[标注规范](../../../../../docs/annotation-spec.md)和[前期提取协议](../../week-9-10/protocol.md)的发布原文层。变更类型以原文为准，运行时或模块格式要求为 breaking，删除既有能力为 removal，明确弃用为 deprecation。仅命名了导出时保留原名，未给入口时不补路径。包分发形式、运行时环境、配置选项等不能当导出名。忽略标题、作者、链接、纯增加能力及文档维护。按行首 1 起、去列表符和首部空白后的列号定位。只作上游提取，不推断下游影响，不假设在真实锁文件中安装。输入、标签独立封存。

| 槽位 | 条件 | 按序尝试的仓库 |
| --- | --- | --- |
| P01 | 最低运行环境变更 | sindresorhus/p-limit、sindresorhus/pretty-ms、sindresorhus/is-stream |
| P02 | 最低运行环境变更 | chalk/ansi-styles、chalk/strip-ansi、chalk/supports-color、yoctopuce/yoctolib_es2017 |
| P03 | 移除或弃用 | uuidjs/uuid、node-fetch/node-fetch、axios/axios、fastify/fastify |
| P04 | 移除或弃用 | ai/nanoid、colinhacks/zod、prettier/prettier、eslint/eslint |
| P05 | 其他明确兼容性变化 | markedjs/marked、yargs/yargs、vitejs/vite、postcss/postcss、nodeca/js-yaml |
| P06 | 增量或维护 | lukeed/clsx、lukeed/kleur、lukeed/mri、jprichardson/node-fs-extra |
| P07 | 增量或维护 | caolan/async、tj/commander.js、jashkenas/underscore、iamkun/dayjs |
| P08 | 增量或维护 | expressjs/express、expressjs/cookie、vercel/ms、debug-js/debug |

后备队列依次为 chalk/chalk、sindresorhus/camelcase、sindresorhus/dot-prop、sindresorhus/escape-string-regexp、sindresorhus/ora、sindresorhus/globby、sindresorhus/boxen、chalk/wrap-ansi、chalk/ansi-regex、npm/node-semver、jshttp/mime-types、tj/commander.js、unjs/ofetch、isaacs/minimatch、date-fns/date-fns、nanoid/non-secure、ai/size-limit、vercel/ms、debug-js/debug。

## 采集记录

上文为采集前落盘的规则。此前缀截至“后备队列”行末的 LF，以 UTF-8 计 SHA-256 为 `0fdd6f996265512b02598529173039b87e05acfa0eb53a0e6dbd903a6e22b174`，只用于检查文件漂移。以下为采集后补记。本次独立性指与已登记开发仓库分开，生产版本先冻结。未做第三方时间戳、独立保管或人审，不能替代[原留出计划](../../week-9-10/holdout.md)。

于 2026-12-16 UTC 06:25 采集，使用 GitHub REST `GET /repos/{owner}/{repo}/releases?per_page=100`。按 `draft=false`、`prerelease=false`、`tag_name` 为三段数字版本（可带前缀 v）、`published_at` 早于 2026-12-16 00:00 UTC 筛选。正文去首尾空白后按连续空白分词，链接、列表符也计数。计数和排序只用于选样。按正文内容逐条判定用途，选最早满足队列顺序、仓库内时间最新的一条。用 npm 注册表的 `time` 和 `versions` 取在目标 npm 版本发布前已存在、且 SemVer 小于目标的最高三段稳定版本。历史起点仅作单条原文的区间对照。

[输入快照](inputs.json)保留 GitHub 的完整 `body` 字符串，包含原始换行、尾空格、标题和链接。精确发布时间与每条采集时刻在 JSON 内。下表包名链接原发布，版本链接 npm 注册表，ID 可重取原文，许可链接指向标签。

| ID | 原发布 | npm 版本对 | 发布日期 UTC | GitHub ID | 词数 | 许可 |
| --- | --- | --- | --- | --- | ---: | --- |
| P01 | [p-limit](https://github.com/sindresorhus/p-limit/releases/tag/v4.0.0) | [3.1.0](https://registry.npmjs.org/p-limit/3.1.0) → [4.0.0](https://registry.npmjs.org/p-limit/4.0.0) | 2021-08-12 | [47781036](https://api.github.com/repos/sindresorhus/p-limit/releases/47781036) | 18 | [MIT](https://github.com/sindresorhus/p-limit/blob/v4.0.0/license) |
| P02 | [ansi-styles](https://github.com/chalk/ansi-styles/releases/tag/v7.0.0) | [6.2.3](https://registry.npmjs.org/ansi-styles/6.2.3) → [7.0.0](https://registry.npmjs.org/ansi-styles/7.0.0) | 2026-07-26 | [360044827](https://api.github.com/repos/chalk/ansi-styles/releases/360044827) | 20 | [MIT](https://github.com/chalk/ansi-styles/blob/v7.0.0/license) |
| P03 | [node-fetch](https://github.com/node-fetch/node-fetch/releases/tag/v2.6.13) | [2.6.12](https://registry.npmjs.org/node-fetch/2.6.12) → [2.6.13](https://registry.npmjs.org/node-fetch/2.6.13) | 2023-08-18 | [117815264](https://api.github.com/repos/node-fetch/node-fetch/releases/117815264) | 19 | [MIT](https://github.com/node-fetch/node-fetch/blob/v2.6.13/LICENSE.md) |
| P04 | [nanoid](https://github.com/ai/nanoid/releases/tag/6.0.0) | [5.1.16](https://registry.npmjs.org/nanoid/5.1.16) → [6.0.0](https://registry.npmjs.org/nanoid/6.0.0) | 2026-07-12 | [352778595](https://api.github.com/repos/ai/nanoid/releases/352778595) | 17 | [MIT](https://github.com/ai/nanoid/blob/6.0.0/LICENSE) |
| P05 | [marked](https://github.com/markedjs/marked/releases/tag/v18.0.8) | [18.0.7](https://registry.npmjs.org/marked/18.0.7) → [18.0.8](https://registry.npmjs.org/marked/18.0.8) | 2026-08-04 | [364604059](https://api.github.com/repos/markedjs/marked/releases/364604059) | 19 | [MIT](https://github.com/markedjs/marked/blob/v18.0.8/LICENSE) |
| P06 | [clsx](https://github.com/lukeed/clsx/releases/tag/v1.0.2) | [1.0.1](https://registry.npmjs.org/clsx/1.0.1) → [1.0.2](https://registry.npmjs.org/clsx/1.0.2) | 2019-02-03 | [15340332](https://api.github.com/repos/lukeed/clsx/releases/15340332) | 13 | [MIT](https://github.com/lukeed/clsx/blob/v1.0.2/license) |
| P07 | [commander](https://github.com/tj/commander.js/releases/tag/v13.1.0) | [13.0.0](https://registry.npmjs.org/commander/13.0.0) → [13.1.0](https://registry.npmjs.org/commander/13.1.0) | 2025-01-20 | [195732962](https://api.github.com/repos/tj/commander.js/releases/195732962) | 20 | [MIT](https://github.com/tj/commander.js/blob/v13.1.0/LICENSE) |
| P08 | [ms](https://github.com/vercel/ms/releases/tag/2.1.1) | [2.1.0](https://registry.npmjs.org/ms/2.1.0) → [2.1.1](https://registry.npmjs.org/ms/2.1.1) | 2017-11-30 | [8722684](https://api.github.com/repos/vercel/ms/releases/8722684) | 18 | [MIT](https://github.com/vercel/ms/blob/2.1.1/license.md) |

### 取舍与查重

每个仓库括号内依次为 API 返回数、通过日期与稳定标签及非空短文条件的数量、入选前跳过的短文数。第三项含内容不合适的条目。获取失败另记。

| ID | 候选与取舍 |
| --- | --- |
| P01 | p-limit（22 / 18 / 9）较新的短文说明修复或新增功能，未明确提高 Node.js 要求。 |
| P02 | ansi-styles（16 / 14 / 0）首条符合。 |
| P03 | [uuid](https://github.com/uuidjs/uuid/releases)（17 / 12 / 12）的 v11.0.2 仅提文件删除，无法确认公开能力移除。v13.0.0 改默认导出条件，未说明移除。node-fetch（71 / 45 / 1）的 v2.7.0 为功能增加。v2.6.13 与更早的 v3.3.2 描述同一项，只保留较新发布。 |
| P04 | nanoid（37 / 35 / 5）较新的短文为修复或文档。6.0.0 明确撤销对特定环境的支持。 |
| P05 | marked（100 / 64 / 0）首条明确给出扩展返回特定值时的行为。 |
| P06 | clsx（12 / 1 / 0）仅一条通过短文条件。 |
| P07 | [async](https://github.com/caolan/async/releases)（7 / 3 / 3）为修复、性能或增加兼修复。commander（90 / 28 / 1）跳过只含测试和开发依赖的维护条目。 |
| P08 | [express](https://github.com/expressjs/express/releases)（100 / 30 / 30）含修复、撤回、依赖或内部调整。[expressjs/cookie](https://api.github.com/repos/expressjs/cookie/releases?per_page=100) 两次 HTTP 404。ms（20 / 10 / 0）首条符合。 |

候选页中还预取了 axios/axios、fastify/fastify、debug-js/debug，队列已有合格项，未用它们替换。后续独立采样应排除本次查看过的仓库与别名。候选页会随时间变化，复核优先使用固定 ID 和摘要。

- npm 中的旧地址 [bitinn/node-fetch](https://api.github.com/repos/bitinn/node-fetch) 与 [zeit/ms](https://api.github.com/repos/zeit/ms) 分别跳转到 [29849956](https://api.github.com/repositories/29849956) 和 [3655872](https://api.github.com/repositories/3655872)，对应表中的现仓库。与历史排除表比对仓库名，另与[开发原文](../../week-9-10/releases.json)和 [Execa 快照](../../releases/snapshot.json)共 9 条核对发布 ID 和正文摘要，未见重复。未审计所有潜在镜像或补丁沿袭。
- P01 和 P02 版权方相同，运行时措辞相似，也与开发集 clipboardy 的句式相近。正文、包、版本条件和关联变更均不同。仓库拆分不能隔离写作模板，建议同时列出剔除这两条的结果。样本仅覆盖短英文发布，未验证真实下游、路径绑定、导出名定位或大段文本。

### 固定摘要

正文取 JSON 解码后的 `rawBody`，不改换行，以 UTF-8 计算 SHA-256。许可文件标识为标签下原始文件的 Git blob SHA-1，已按字节复算。npm 提交来自目标版本的 `gitHead`。

| ID | 正文 SHA-256 | 许可 Git blob | npm gitHead |
| --- | --- | --- | --- |
| P01 | ed61a42bfb19d9a277ecf89c45a68dfd69cce31b7cf420fae2582cbbfa11f141 | fa7ceba3eb4a9657a9db7f3ffca4e4e97a9019de | 38a6773e552d24f4c9eb2d79d57b6cff017c587d |
| P02 | 12fd1c8243a2acb8fe6c0b76c3c0b78e84fd43d72388e58dee5ea9a65e2d3d4d | fa7ceba3eb4a9657a9db7f3ffca4e4e97a9019de | c1c3dd4e017a2938807aaff0d361f46d086aeab7 |
| P03 | b24c10741d1c1f2168dbd2302efcc419a20ca255c206768affac97080412e7fa | 660ffecb58b02f27a562c193c71f14b7b573fc96 | 65ae25a1da2834b046c218685f2085a06f679492 |
| P04 | b0964ccd90d9e86fee60570db3ba4f6efd6b97b27342f4e692e650918e5d5f03 | b2e78ae87460b8ffaa39286084e2dddc9261ca21 | 4dacb107b54ffd0e1abfe91b7ef452e0fd5a8e12 |
| P05 | 77a352b3fd0e503d83e972508201a7c228ab1794b5dd73dc5aa197305e414d95 | 4bd2d4a084987ab634893a29f72ff6d1a67bf658 | 12a84a8d3cd0e04e81655dbdae518a08362bd77f |
| P06 | d39adafe3a02e4188d26e96fc4af940e03b7c464a7a44c361bb92b0e84e6ef2b | fa6089faba3cf381229744c9f21ed3ae9ed5014a | efa2904bf1f023e715408ce24bd45d483cd320b9 |
| P07 | dd4d3e00f287366ddf8fd2586acadcda0f8c783fdc90e47ccfcc5813837823b0 | 10f997ab104594695189c3fca8fa6c65ae9ccdd6 | e6f56c888c96d1339c2b974fee7e6ba4f2e3d218 |
| P08 | fcec0483cdc71649ccece269faba6e6fd86114e3b032cd393ed005f94c215c23 | 69b61253a38926757b7de1d4df4880fc2105c2c9 | fe0bae301a6c41f68a01595658a4f4f0dcba0e84 |

## A 组预标注依据

[标签 A](labels.json)按全文逐行核对。以下为独立 AI 预标注，未经项目所有者签认，未参照本轮模型输出。完整性字段 `complete` 指全文均已查看，非目标行均在打分范围。每项取正文去列表标记并去首尾空白后的整行，保留行内链接、空格及提交编号。位置以原文计，表中所有目标均从第 3 列起。6 个目标均无明确顶层导出或入口，记为 `insufficient`，导出名与路径均为空。

| ID | 位置与类型 | 原文判据 |
| --- | --- | --- |
| P01 | L3、L4 各 1 个 breaking | Node.js 最低要求和仅支持 ESM 分属两条要求，不能把运行时或模块格式写成导出名。 |
| P02 | L3 breaking | Node.js 版本要求。L7 的样式扩展无原能力收缩。 |
| P03 | L6 removal | 明确移除原先默认发出的连接头。A 按移除对象判定，若按对默认行为的影响也可理解为 behavior。未声称删除了可导入函数。 |
| P04 | L2 breaking | 取消 Node.js 18、20 支持触及运行环境要求，按对象优先归类。L1 虽有两个函数名，仅涉及性能。 |
| P05 | L6 behavior | 指明扩展返回 false 时回退到默认复选框渲染器，具备明确条件与结果。未点名顶层导出。 |
| P06 | 无 | L3 扩宽可接受的 TypeScript 输入。 |
| P07 | 无 | L3 新增长选项写法，未说明既有调用失效。 |
| P08 | 无 | L3 新增对负数的支持，未明确更改旧输入的行为。 |

## 上游许可与署名

仅保存短发布说明和来源字段，不包含第三方运行库。目标 npm 版本均声明 MIT。P05 的标签许可文件还附有 Markdown 软件的单独条款，GitHub API 对整体返回 `NOASSERTION`，此处依据其中的 Marked 专节，未收录 Markdown 软件。各仓库标签许可见上表。相同 MIT 正文合并列出，规范了折行和引号。

```text
MIT License

P01, P02
Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)

P03
Copyright (c) 2016 David Frank

P04
Copyright 2017 Andrey Sitnik <andrey@sitnik.es>

P05
Copyright (c) 2018+, MarkedJS (https://github.com/markedjs/)
Copyright (c) 2011-2018, Christopher Jeffrey (https://github.com/chjj/)

P06
Copyright (c) Luke Edwards <luke.edwards05@gmail.com> (lukeed.com)

P07
Copyright (c) 2011 TJ Holowaychuk <tj@vision-media.ca>

P08
Copyright (c) 2016 Zeit, Inc.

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
