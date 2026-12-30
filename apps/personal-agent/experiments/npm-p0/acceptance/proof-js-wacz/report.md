# harvard-lil/js-wacz · glob 8.1.0 → 10.3.3

提交 `167febc84b6183c4c971e5aec743e79406a4f847`。本次复核使用归档源码和原 A/B 回执。执行日志未提供给排序模型。

## 结论

静态定位 `located`，执行验证 `regression`。
两轮基线通过，升级后均在加载阶段失败。`load index.js:9 SyntaxError: The requested module 'glob' does not provide an export named 'default'`。不能据此声称后续调用已执行。
Release 0 条，覆盖 incomplete，缺口 no_release_evidence、missing_target，版本历史 unverified。
两版 npm 包已核对锁文件与 SHA-512。[包差异](snapshots/68e2e41ff9b76da2f27179a1a1fc106cfb6a0e339d2c6099677ba55a4504507d.json)记录 1 个运行时导出候选。类型检查 unknown，缺口 before:missing_declarations、missing_tsconfig。

## 位置与依据

扫描 10 个文件，保留 6 条定位记录，涉及 4 个文件行。按文件和行去重展示前三项。排序来源为 static。
- `index.js:9:8` · 生产代码中的导入 glob 绑定到 glob 的默认导出。该绑定与 import 条件下的发布包差异 default_unavailable 匹配，实际影响需执行核验。
- `index.js:222:28` · 生产代码中的调用 glob.sync 绑定到 glob 的默认导出。该绑定与 import 条件下的发布包差异 default_unavailable 匹配，实际影响需执行核验。
- `index.test.js:9:8` · 测试代码中的导入 glob 绑定到 glob 的默认导出。该绑定与 import 条件下的发布包差异 default_unavailable 匹配，实际影响需执行核验。

## 执行与回放

- [A1](../../closeout/close-js-wacz-A1.json) · esm 执行 1，跳过 19
- [B1](../../closeout/close-js-wacz-B1.json) · load 加载失败，执行 0 项，独立探针已核实
- [A2](../../closeout/close-js-wacz-A2.json) · esm 执行 1，跳过 19
- [B2](../../closeout/close-js-wacz-B2.json) · load 加载失败，执行 0 项，独立探针已核实

原执行合计 55130 毫秒。详见 [证据](evidence.json)、[轨迹](trace.jsonl) 和 [校验值](checksums.json)。

在仓库根目录运行 `node --permission --allow-fs-read=* --conditions=source apps/personal-agent/scripts/npm-p0/project.ts replay proof-js-wacz`。
