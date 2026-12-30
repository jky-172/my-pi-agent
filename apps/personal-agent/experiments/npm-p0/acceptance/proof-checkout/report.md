# actions/checkout · eslint-plugin-jest 25.7.0 → 28.2.0

提交 `9839dc14a02ddc6b6995e69eb3ecb98132fc8b6b`。本次复核使用归档源码和原 A/B 回执。执行日志未提供给排序模型。

## 结论

静态定位 `insufficient`，执行验证 `unverified`。
证据不足，原因 `lint_failed_unlinked`。不得确认兼容或归因。
Release 0 条，未登记上游。
两版 npm 包已核对锁文件与 SHA-512。[包差异](snapshots/1854c16e7b80b93654564293bdd5a25de1bc74e68b4c1e596059c2cfc41c55f1.json)记录 0 个运行时导出候选。类型检查 unknown，缺口 after:missing_declarations、before:missing_declarations。

## 位置与依据

扫描 25 个文件，保留 0 条定位记录，涉及 0 个文件行。按文件和行去重展示前三项。排序来源为 无候选。
仅发现插件配置 `cfd1b3d4fe1823c76d0c43fd1244732b634731158a8a7ff29ad6fa3465a2e922/.eslintrc.json#L2`，没有可核实的调用。

## 执行与回放

- [A1](../../closeout/close-checkout-A1.json) · lint 17 个文件，104 个错误
- [B1](../../closeout/close-checkout-B1.json) · install ERESOLVE，npm error ERESOLVE could not resolve
- [A2](../../closeout/close-checkout-A2.json) · lint 17 个文件，104 个错误
- [B2](../../closeout/close-checkout-B2.json) · install ERESOLVE，npm error ERESOLVE could not resolve

原执行合计 95969 毫秒。详见 [证据](evidence.json)、[轨迹](trace.jsonl) 和 [校验值](checksums.json)。

在仓库根目录运行 `node --permission --allow-fs-read=* --conditions=source apps/personal-agent/scripts/npm-p0/project.ts replay proof-checkout`。
