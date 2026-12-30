# actions/setup-python · semver 7.6.0 → 7.7.1

**已测范围未复现回归**（`not_reproduced`）。两版各在干净副本运行两次。每轮 10 项版本校验断言通过，9 项求值到 `semver.validRange`，1 项 `nightly` 提前返回。四轮项目类型检查均通过。

[Dependabot #1042](https://github.com/actions/setup-python/pull/1042) 的首个提交 [B](https://github.com/actions/setup-python/commit/0f1feabada4db307c8f9c3cf09de6b8eb62c2314) 与其父提交 [A](https://github.com/actions/setup-python/commit/6ca8e8598faa206f7140a65ba31b899bebe16f58) 只差清单和锁文件。根依赖 semver 升级，同时移除其嵌套的 lru-cache 与 yallist。[冻结输入](inputs/setup-python.json)含两棵 Git 树、原始清单、锁、客户端源码和测试。排除生成的 dist 包及两个符号链接测试夹具。

## 为什么检查这一行

1. [7.6.3 第 5 行](../../closeout/retry/live/close-setup-go/snapshots/8e5e3b359df7fc40c05f9111d889c35db3fe61ebc891d172282d7dd42b769882.json)（[原文](https://github.com/npm/node-semver/releases/tag/v7.6.3)）提到 Range 解析和格式化优化。[7.6.1 第 11 行](../../closeout/retry/live/close-setup-go/snapshots/f094a0ab79874394642ad6337ec9d485c3ba69f59588e0c5624c2070dbc61660.json)（[原文](https://github.com/npm/node-semver/releases/tag/v7.6.1)）记录移除 lru-cache。按本项目区间从已归档的 29 条 GitHub Release 中筛出 5 条，npm 版本历史仍为 unverified。
2. 两版 npm 包 SHA-512 与各自锁文件一致。[包差异与声明](snapshots/635b572bf6cfcca25e7d2313cfccd9f3da57d26ef94e31c6eae3627293f23228.json)可查 CommonJS 入口 index.js 第 36、74 行和 ranges/valid.js 第 6 行。validRange 会构造 Range。运行时导出移除候选 0 个。
3. [生产代码](https://github.com/actions/setup-python/blob/6ca8e8598faa206f7140a65ba31b899bebe16f58/src/utils.ts#L68) 在 `src/utils.ts:68:47` 调用 validRange。[原始断言](https://github.com/actions/setup-python/blob/6ca8e8598faa206f7140a65ba31b899bebe16f58/__tests__/utils.test.ts#L37-L51) 对照 10 组预期值，含预发布、通配符及两个非法输入。只验证返回的布尔值。第 258 行和其他调用未获本组断言验证。

## 四轮对照

固定 Node 18.20.8、npm 10.8.2。每轮断网隔离，离线安装并禁用安装脚本，核实实际依赖树和解析入口。仅运行 utils.test.ts 的 validateVersion 组，每轮上限 600 秒。

| 原始回执 | semver | 通过 / 跳过 | 返回语句 / 右侧分支命中 | tsc 退出码 | 毫秒 |
|---|---|---:|---:|---:|---:|
| [A1](close-setup-python-A1.json) | 7.6.0 | 10 / 25 | 10 / 9 | 0 | 35441 |
| [B1](close-setup-python-B1.json) | 7.7.1 | 10 / 25 | 10 / 9 | 0 | 35531 |
| [A2](close-setup-python-A2.json) | 7.6.0 | 10 / 25 | 10 / 9 | 0 | 39841 |
| [B2](close-setup-python-B2.json) | 7.7.1 | 10 / 25 | 10 / 9 | 0 | 36457 |

项目锁定 TypeScript 5.4.2，四轮 `tsc --noEmit` 均无诊断。独立声明分析使用 TypeScript 5.9.3，配对生产调用 25 处，签名变化 0 处，新增源码诊断 0 条。该分析保留双方共有的 3 条依赖声明错误，详见包差异。

## 静态定位与回放

扫描 27 个源文件，保存 76 条定位记录，含 25 处生产调用。以下为执行前的[静态排序](close-setup-python-plan.json)前三行。没有用测试覆盖重排候选。

- [src/find-graalpy.ts:10:13](https://github.com/actions/setup-python/blob/6ca8e8598faa206f7140a65ba31b899bebe16f58/src/find-graalpy.ts#L10) · import · semver
- [src/find-graalpy.ts:104:39](https://github.com/actions/setup-python/blob/6ca8e8598faa206f7140a65ba31b899bebe16f58/src/find-graalpy.ts#L104) · call · semver.satisfies
- [src/find-pypy.ts:14:13](https://github.com/actions/setup-python/blob/6ca8e8598faa206f7140a65ba31b899bebe16f58/src/find-pypy.ts#L14) · import · semver

执行合计 147270 毫秒，单轮项目目录最大 231827076 字节，四份回执 202957 字节。模型请求 0 次。详见[执行账本](close-setup-python-audit.json)、[证据](evidence.json)、[轨迹](trace.jsonl)和[校验值](checksums.json)。

仓库根目录只读复算命令为 `node --permission --allow-fs-read=* --conditions=source apps/personal-agent/scripts/npm-p0/project.ts replay proof-setup-python`。
