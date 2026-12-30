# 最终验证公开样本与独立预标注 A

## 采集前登记

2026-12-16 在[协议冻结](../protocol.json)后、首次获取候选发布说明前登记。本组按主题抽取 8 份短英文上游发布，其中 5 份含兼容性变更，3 份仅含增量或维护。全程不查看系统实现、预测及本轮其他标注。该样本不能推断真实分布，也没有独立保管。

1. 排除[历史名单](../../week-9-10/sources.json)的 `holdout.excludedRepositories` 和[第一轮](../../flash-final/public/sources.md)、[第二轮](../../flash-review/public/sources.md)列出的仓库，包括候选、后备、预取及已知别名。核对 npm 仓库、GitHub 规范名，并对照[第一轮输入](../../flash-final/public/inputs.json)、[第二轮输入](../../flash-review/public/inputs.json)查重发布 ID 与正文摘要。排除已知镜像、复制或仅更换版本号和链接的相同模板。每仓库只取一条。
2. 按下表各行顺序选首个合格仓库，允许提前抓取每行候选。取 GitHub Releases API 首页最多 100 条，按发布时间降序、同刻按 ID 降序选首条符合主题的英文发布。限 UTC 2026-12-16 零点前发布，非草稿或预发布，标签为三段稳定版本号或带前缀 v。完整正文去首尾空白后按连续空白分词，计入标记、链接，限 1 至 25 词。跳过纯链接、代码块、敏感或漏洞内容、无法判定具体内容的泛称与纯依赖清单。保留原始正文的全部空白和链接。
3. 要求 npm 目标版本、许可与来源可核实。起点为目标发布时间之前已存在且版本号小于目标的最高三段稳定 npm 版本。只研究单条发布原文，不推断下游项目的安装状态和影响。网络错误重试一次后顺延，记录缺项或偏离。某行不足时在其他行已抓取且未用的仓库中按表序找同类，其次在同一正负分组内补足，仍不足则记缺。不依任何评分结果换样。
4. 按[标注规范](../../../../../docs/annotation-spec.md)核对上游证据。按去掉前导列表标记和首尾空白的整行定位，原始行列从 1 起。运行时或模块要求记 breaking，删除既有 API 记 removal，明确弃用记 deprecation，默认行为变化和具体改变行为的修复记 behavior。忽略纯新增、性能和文档维护。导出名和入口只认正文中的证据，包名、配置项、实例方法或模块格式不能用来补全命名导出。输入和预标注分开保存。

| ID | 目标主题 | 依次检查的仓库 |
| --- | --- | --- |
| P01 | 运行时要求 | websockets/ws、expressjs/body-parser、bcoe/c8、sindresorhus/p-queue、nodejs/node-gyp |
| P02 | 模块格式要求 | d3/d3-array、nodejs/node-addon-api、sindresorhus/find-up、d3/d3-scale、sindresorhus/p-timeout |
| P03 | API 删除或弃用，优先点名函数 | pmndrs/valtio、unjs/ohash、d3/d3-shape、remix-run/history、effector/effector、sindresorhus/yoctocolors、vercel/swr |
| P04 | 默认行为变化 | tailwindlabs/tailwindcss、npm/node-which、sindresorhus/strip-json-comments、webpack/webpack、helmetjs/helmet |
| P05 | 点名函数的行为修复 | immerjs/use-immer、TanStack/query、microsoft/tslib、reactjs/react-modal、jashkenas/backbone、date-fns/tz、vuejs/pinia、ReactiveX/rxjs、mobxjs/mobx |
| P06 | 增量功能 | lucide-icons/lucide、d3/d3-format、ctimmerm/axios-mock-adapter |
| P07 | 仅性能或文档维护 | fastify/fastify-plugin、pugjs/pug、postcss/autoprefixer、fastify/fast-uri、sindresorhus/quick-lru |
| P08 | 扩展选项或支持范围 | webpack/webpack-cli、nodemailer/nodemailer、mermaid-js/mermaid、highlightjs/highlight.js、postcss/postcss-selector-parser |

## 采集结果

采集前登记截至 P08 行末的 LF，以 UTF-8 计算 SHA-256 为 `de17b2542d4e14a7f625af2292965db2c16ea45b60d23584c7366e2c706aa705`。这是文件一致性校验，未使用第三方时间戳。2026-12-16 UTC 07:31 通过 GitHub REST `GET /repos/{owner}/{repo}/releases?per_page=100` 采集候选。用 npm 注册表的 `versions` 和 `time` 核对两端，按发布标签核对仓库许可文件。下表分别链接到原发布、npm 版本、GitHub REST 记录与许可文件。时间和原始 `body` 见[输入快照](inputs.json)，含 P07 末尾空格。

| ID | 发布 | npm 起点 → 目标 | 日期 UTC | 发布 ID | 词数 | 许可 |
| --- | --- | --- | --- | --- | ---: | --- |
| P01 | [c8](https://github.com/bcoe/c8/releases/tag/v8.0.0) | [7.14.0](https://registry.npmjs.org/c8/7.14.0) → [8.0.0](https://registry.npmjs.org/c8/8.0.0) | 2023-06-13 | [108406737](https://api.github.com/repos/bcoe/c8/releases/108406737) | 23 | [ISC](https://github.com/bcoe/c8/blob/v8.0.0/LICENSE.txt) |
| P02 | [valtio](https://github.com/pmndrs/valtio/releases/tag/v1.2.4) | [1.2.3](https://registry.npmjs.org/valtio/1.2.3) → [1.2.4](https://registry.npmjs.org/valtio/1.2.4) | 2021-10-01 | [50636521](https://api.github.com/repos/pmndrs/valtio/releases/50636521) | 21 | [MIT](https://github.com/pmndrs/valtio/blob/v1.2.4/LICENSE) |
| P03 | [d3-shape](https://github.com/d3/d3-shape/releases/tag/v1.2.0) | [1.1.1](https://registry.npmjs.org/d3-shape/1.1.1) → [1.2.0](https://registry.npmjs.org/d3-shape/1.2.0) | 2017-05-16 | [6403270](https://api.github.com/repos/d3/d3-shape/releases/6403270) | 13 | [BSD-3-Clause](https://github.com/d3/d3-shape/blob/v1.2.0/LICENSE) |
| P04 | [tailwindcss](https://github.com/tailwindlabs/tailwindcss/releases/tag/v4.0.6) | [4.0.5](https://registry.npmjs.org/tailwindcss/4.0.5) → [4.0.6](https://registry.npmjs.org/tailwindcss/4.0.6) | 2025-02-10 | [199372623](https://api.github.com/repos/tailwindlabs/tailwindcss/releases/199372623) | 18 | [MIT](https://github.com/tailwindlabs/tailwindcss/blob/v4.0.6/LICENSE) |
| P05 | [tslib](https://github.com/microsoft/tslib/releases/tag/2.3.1) | [2.3.0](https://registry.npmjs.org/tslib/2.3.0) → [2.3.1](https://registry.npmjs.org/tslib/2.3.1) | 2021-08-11 | [47708791](https://api.github.com/repos/microsoft/tslib/releases/47708791) | 25 | [0BSD](https://github.com/microsoft/tslib/blob/2.3.1/LICENSE.txt) |
| P06 | [lucide](https://github.com/lucide-icons/lucide/releases/tag/1.91.0) | [1.90.0](https://registry.npmjs.org/lucide/1.90.0) → [1.91.0](https://registry.npmjs.org/lucide/1.91.0) | 2026-12-12 | [479209589](https://api.github.com/repos/lucide-icons/lucide/releases/479209589) | 17 | [ISC](https://github.com/lucide-icons/lucide/blob/1.91.0/LICENSE) |
| P07 | [fastify-plugin](https://github.com/fastify/fastify-plugin/releases/tag/v1.2.1) | [1.2.0](https://registry.npmjs.org/fastify-plugin/1.2.0) → [1.2.1](https://registry.npmjs.org/fastify-plugin/1.2.1) | 2018-09-17 | [12931748](https://api.github.com/repos/fastify/fastify-plugin/releases/12931748) | 8 | [MIT](https://github.com/fastify/fastify-plugin/blob/v1.2.1/LICENSE) |
| P08 | [webpack-cli](https://github.com/webpack/webpack-cli/releases/tag/v2.0.1) | [2.0.0](https://registry.npmjs.org/webpack-cli/2.0.0) → [2.0.1](https://registry.npmjs.org/webpack-cli/2.0.1) | 2018-01-08 | [9152892](https://api.github.com/repos/webpack/webpack-cli/releases/9152892) | 12 | [MIT](https://github.com/webpack/webpack-cli/blob/v2.0.1/LICENSE) |

## 取舍和限制

括号内为 API 返回数及通过日期、稳定标签、非空和词数筛选的数量，后者仍需排除敏感内容和不合主题的发布。实际查询以下 18 个仓库，无失败或限流。P02 按登记的跨栏候补顺序取样。

| ID | 选择依据 |
| --- | --- |
| P01 | websockets/ws（100 / 63）与 expressjs/body-parser（87 / 49）提到 Node 修复或适配，未找到明确的运行环境收缩。bcoe/c8（47 / 32）较新短文多为工具配置或依赖，v8.0.0 在两个小节重复声明取消 Node 10 支持。 |
| P02 | d3/d3-array（70 / 60）与 d3/d3-scale（57 / 44）有早期全局名称或入口调整，未说明模块格式要求。nodejs/node-addon-api（51 / 21）与 sindresorhus/find-up（9 / 6）没有此类短文。sindresorhus/p-timeout（21 / 18）的 v5.0.0 沿用第一轮 p-limit 的 Node 和 ESM 模板，v3.1.0 只说类型定义适配 CommonJS。转用 P03 未入选的 valtio，明确说明导出格式与 Node 版本要求的关系。较新的 v1.13.2 是浏览器构建目标。 |
| P03 | pmndrs/valtio（80 / 12）与 unjs/ohash（23 / 10）的短文涉及格式、修复或新增导出，未找到 API 删除或弃用。d3/d3-shape（42 / 35）中 v1.2.0 明确点名两项弃用，较新的短文为构建、模块要求、修复或新增。 |
| P04 | tailwindlabs/tailwindcss（100 / 20）较新短文针对特定插件、平台或表达式场景。v4.0.6 回退编译器对未使用主题变量的默认处理。 |
| P05 | immerjs/use-immer（0 / 0）、TanStack/query（100 / 0）无合格短文。microsoft/tslib（46 / 34）中 2.4.0 提到减少重导出间接层，未说明具体调用效果。2.3.1 点名函数和受影响集合类型。 |
| P06 | lucide-icons/lucide（100 / 5）首条短文增加图标。按 npm 同名基础包 lucide 核对，未将各框架的封装包分别计入。 |
| P07 | fastify/fastify-plugin（44 / 30）较新短文涉及代码、构建或测试，v1.2.1 只修正 README 链接。 |
| P08 | webpack/webpack-cli（87 / 21）较新短文有验证修复、空白发布标题和链接等。v3.3.8 明确描述校验问题，未按纯增量选入。v2.0.1 明确新增命令行选项用法。 |

16 个 npm 版本记录中的 GitHub 仓库地址与原发布一致，忽略协议、大小写和 `.git` 后缀。例如 P05 使用 `Microsoft/tslib`。P04 和 P06 的包目录分别为 `packages/tailwindcss` 与 `packages/lucide`。名称与已登记排除仓库无重合。本批及前两轮 16 条公开输入间未发现重复发布 ID 或相同正文摘要。未穷尽未知别名和镜像。预训练可能接触过公开发布。

## A 组预标注

[标签 A](labels.json)是 AI 独立预标注，未经项目所有者确认。`complete` 指全文逐行查看，非目标行也在评分范围内。A 共标 7 个证据位置，涉及 5 个发布。重复证据与版本回退的取舍如下。只出现符号时记 `symbol_only`，未出现符号时记 `insufficient`。没有一条正文绑定了完整导入路径。

| ID | 位置与类型 | 判据 |
| --- | --- | --- |
| P01 | L6 C3、L10 C3 breaking | 两行均可单独证明取消 Node 10 支持，指向同一个 #475。按整行证据分别标注，按事件只发生一次。若按事件去重，第二处会产生分歧。 |
| P02 | L1 C1 behavior | 意外要求较新 Node 的是 1.2.3。目标 1.2.4 回退导出格式修复这种行为，未新增运行时或模块限制。L3 给出实现方式，未单独说明用户可观察的变化。 |
| P03 | L1 C3、L2 C3 deprecation | 弃用的是 `d3.radialArea`、`d3.radialLine`，A 将 `d3` 视为命名空间前缀，分别保留 `radialArea`、`radialLine`。此写法无法证明静态导入路径。链接均指向新 API 的文档。L3 纯新增。 |
| P04 | L3 C3 behavior | 回退对未用主题变量的省略规则，改变生成 CSS 的内容。未删除公开 API。 |
| P05 | L1 C1 behavior | `__spreadArray` 对不可用 concat 直接展开的集合修正处理。DOM 集合名是输入示例。 |
| P06 | 无 | 只添加三种图标。 |
| P07 | 无 | README 链接修复不改变运行行为。 |
| P08 | 无 | 新增以 `--output` 指定目标文件夹的用法，未说明旧用法受限。 |

## 摘要和归属

正文 SHA-256 使用 JSON 解码后的 `rawBody` 的 UTF-8 字节。许可文件的 Git blob SHA-1 用标签下原始字节计算。末列为 npm 目标版本的 `gitHead`。

| ID | 正文 SHA-256 | 许可 Git blob | npm gitHead |
| --- | --- | --- | --- |
| P01 | 70c0ba5bfe18a73bf9122df35fdfe7d204096c7b20780154d7e90228a6d2d76f | 629264e941d45f2bd92fdbf82d7dd11faa2d77f4 | be9ef33dd2349ee57bec33d1a118f1833db20b58 |
| P02 | df910b91b9ee2b0308bb5c6ccc85c2cb0ee1e997a3a8fc830b436640be1b385c | a5fe5852e5cd16694af72cccd4979c958fe2a70d | 未提供 |
| P03 | 6406a7ac147f688b70b2a6975e164e20f3bf43462936630053d5680e49bb3ff7 | 4f0b022ceefd39f1f270bce414220b2aa51faff5 | acb6053eae36fe6dcdb0b62fe2691bee2acc511b |
| P04 | 530a41f139d8a450395b277d78507dabd546386face491b38910f1da3e878bc7 | d6a82290738a9f78946cbcb4594535d6984086dd | 未提供 |
| P05 | 979554e87c8ca435319098a96f5c1644932356b757862d880fb6a9f95f61ebec | bfe6430cb0d83f34f5ed859d118dd3dc8ec1f7e8 | 251802eeddb5556f507595c624ee7792154ce9fc |
| P06 | c946c25713e1e3e580aa97f05675e15b4018826e082080380cd03a5793b04e9e | 718bb3f0e44153809972abed31839375804bf652 | 未提供 |
| P07 | a0e9c8ff19759d46a4d1fef88045e926472a5076de3b29f2eb10ecb48ca4f18b | 98544ed7cb53f701302fcafa4f068c4c81c5794d | a78ddcdcf105a33838061d01415d1dd02ae008a7 |
| P08 | e7884b4011843dc6763e9224657e47907feeea19a2ae432b676b08e0e52f55e7 | 3d5fa7325883ae8cb5373d031c5685efb8cbca59 | 896cd572b4abc810faca95c0511e782f397faee9 |

只保留短发布说明和元数据，未收录运行库或图标。P06 许可中另列了部分源自 Feather 的图标和相应 MIT 条款，本组未取用这些图标。以下按项目许可汇总署名，合并相同文本并统一折行和引号。

```text
P01, P06 — ISC

Copyright (c) 2017, Contributors
Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software
for any purpose with or without fee is hereby granted, provided
that the above copyright notice and this permission notice
appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES
OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE
LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

```text
P02, P04, P07, P08 — MIT

MIT License

Copyright (c) 2020-2021 Poimandres
Copyright (c) Tailwind Labs, Inc.
Copyright (c) 2017 Fastify
Copyright JS Foundation and other contributors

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

```text
P03 — BSD-3-Clause

Copyright 2010-2015 Mike Bostock
All rights reserved.

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.

* Neither the name of the author nor the names of contributors may be used to
  endorse or promote products derived from this software without specific prior
  written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

```text
P05 — 0BSD

Copyright (c) Microsoft Corporation.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```
