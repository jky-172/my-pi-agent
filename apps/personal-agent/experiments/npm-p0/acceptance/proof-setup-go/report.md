# actions/setup-go · semver 7.5.4 → 7.7.2

提交 `0c52d547c9bc32b1aa3301fd7a9cb496313a4491`。本次复核使用归档源码和原 A/B 回执。执行日志未提供给排序模型。

## 结论

静态定位 `located`，执行验证 `not_reproduced`。
两侧各两轮通过，只涵盖所选检查。未命中的语句仍待验证。
Release 7 条，覆盖 complete，缺口 无记录，版本历史 unverified。
两版 npm 包已核对锁文件与 SHA-512。[包差异](snapshots/62bf645418450b7762a1c394d3988bea5212cfce8c8ff3fb29c51196959f585d.json)记录 0 个运行时导出候选。类型检查 unknown，缺口 after:declaration:TS2344、after:declaration:TS2430、before:declaration:TS2344、before:declaration:TS2430。
使用分析器 TypeScript 5.9.3，项目锁定 5.3.2。两端配对 7 处调用，签名变化 0 处，观察到项目源码新增诊断 0 条。两端共有 3 条相同的依赖声明错误，全项目编译结论保留未知。

## 位置与依据

扫描 17 个文件，保留 16 条定位记录，涉及 8 个文件行。按文件和行去重展示前三项。排序来源为 model。
- `src/installer.ts:478:32` · 生产代码中的调用 semver.prerelease 绑定到 semver 的命名空间。7.7.0 发布说明第 5 行出现同名标识符，尚不能据此认定行为变化。 [发布原文](https://github.com/npm/node-semver/releases/tag/v7.7.0) · [快照](../../closeout/retry/live/close-setup-go/snapshots/f2bc85a97aae0e2e54b2be44cfeaed20f6e00b949db5ff46fc8b063481960e5e.json)。 所在语句各轮命中 0、0、0、0 次。
- `src/installer.ts:399:22` · 生产代码中的调用 semver.coerce 绑定到 semver 的命名空间。7.6.0 发布说明第 5 行出现同名标识符，尚不能据此认定行为变化。 [发布原文](https://github.com/npm/node-semver/releases/tag/v7.6.0) · [快照](../../closeout/retry/live/close-setup-go/snapshots/ba6957b6b54ae79a2427bf1d87cada7ddd59d496d12d2cc6ca3259c17186e082.json)。 所在语句各轮命中 2、2、2、2 次。
- `src/installer.ts:352:9` · 生产代码中的调用 semver.satisfies 绑定到 semver 的命名空间。此处仅确认静态绑定。 所在语句各轮命中 0、0、0、0 次。

本次[排序复测](proof-setup-go.json)发出 4 次请求，补查 4 次，估算费用 0.0176684 元。
原发布说明审查采纳 0/9 条，判断为 uncertain。排序引用仅作定位线索。

## 执行与回放

- [A1](../../closeout/close-setup-go-A1.json) · jest 执行 1，跳过 48
- [B1](../../closeout/close-setup-go-B1.json) · jest 执行 1，跳过 48
- [A2](../../closeout/close-setup-go-A2.json) · jest 执行 1，跳过 48
- [B2](../../closeout/close-setup-go-B2.json) · jest 执行 1，跳过 48

原执行合计 89618 毫秒。详见 [证据](evidence.json)、[轨迹](trace.jsonl) 和 [校验值](checksums.json)。

在仓库根目录运行 `node --permission --allow-fs-read=* --conditions=source apps/personal-agent/scripts/npm-p0/project.ts replay proof-setup-go`。
