# 第 7 周回归命令记录

2026-12-15，仓库根目录，Windows x64，Node v24.23.0，Pi Durable 1.8.0。完成[完整矩阵](regression/measurements.md)后串行执行。两项检查成功，14 组共 417 项测试全部通过，跳过和取消均为 0。测试数字来自 Node 测试执行器，未将矩阵案例、前置守卫检查或独立演示加进来。

| 命令 | 退出码 | 测试 | 通过 | 失败 | 跳过 | 取消 | 毫秒 |
|---|---:|---:|---:|---:|---:|---:|---:|
| `npm run check` | 0 | — | — | — | — | — | — |
| `npm run check --workspace apps/personal-agent` | 0 | — | — | — | — | — | — |
| `npm run test:guard --workspace apps/personal-agent` | 0 | 14 | 14 | 0 | 0 | 0 | 51755.6727 |
| `npm run test:recovery --workspace apps/personal-agent` | 0 | 3 | 3 | 0 | 0 | 0 | 13121.0963 |
| `npm run test:analysis --workspace apps/personal-agent` | 0 | 28 | 28 | 0 | 0 | 0 | 94712.2736 |
| `npm run test:tools --workspace apps/personal-agent` | 0 | 94 | 94 | 0 | 0 | 0 | 3845.5222 |
| `npm run test:agent --workspace apps/personal-agent` | 0 | 85 | 85 | 0 | 0 | 0 | 60918.2739 |
| `npm run test:governance --workspace apps/personal-agent` | 0 | 42 | 42 | 0 | 0 | 0 | 46700.2485 |
| `npm run test:quality --workspace apps/personal-agent` | 0 | 37 | 37 | 0 | 0 | 0 | 11771.8255 |
| `npm run test:subscriptions --workspace apps/personal-agent` | 0 | 10 | 10 | 0 | 0 | 0 | 6018.4704 |
| `npm run test:scheduler --workspace apps/personal-agent` | 0 | 32 | 32 | 0 | 0 | 0 | 11284.3606 |
| `npm run test:inbox --workspace apps/personal-agent` | 0 | 12 | 12 | 0 | 0 | 0 | 6912.4304 |
| `npm run test:proactive --workspace apps/personal-agent` | 0 | 27 | 27 | 0 | 0 | 0 | 38981.3893 |
| `npm run test:web --workspace apps/personal-agent` | 0 | 21 | 21 | 0 | 0 | 0 | 25393.5606 |
| `npm run test:feedback --workspace apps/personal-agent` | 0 | 9 | 9 | 0 | 0 | 0 | 7643.9983 |
| `npm run test:workbench --workspace apps/personal-agent` | 0 | 3 | 3 | 0 | 0 | 0 | 31876.4644 |

本次守卫、工具和 Chrome 工作台测试在允许创建目录链接和启动本地浏览器的环境执行。守卫初次在受限环境的失败见 [ENV-01](failures/guard.md)。本次没有调整超时。新增调度观察用例随 test:scheduler 一起执行。

```text
✔ throwing admission listeners preserve the whole batch and its order around publication (306.1461ms)
✔ revoking the subscription grant after the last draft rolls back both admissions (229.5542ms)
✔ revoking the 2.1.0 grant after the last draft rolls back both admissions (217.2326ms)
```

## 根检查输出

```text
> pi-monorepo@0.0.3 check
> node scripts/biome-check.mjs --write && npm run check:pinned-deps && npm run check:runtime-deps && npm run check:ts-imports && npm run check:entry-graphs && npm run check:install-lock:coding-agent && tsc --noEmit && tsc --noEmit -p packages/coding-agent/examples/tsconfig.json && npm run check:browser-smoke

Checked 2891 files in 79s. No fixes applied.

> pi-monorepo@0.0.3 check:pinned-deps
> node scripts/check-pinned-deps.mjs


> pi-monorepo@0.0.3 check:runtime-deps
> node scripts/check-runtime-deps.mjs

Public package runtime imports have declared dependencies.

> pi-monorepo@0.0.3 check:ts-imports
> node scripts/check-ts-relative-imports.mjs


> pi-monorepo@0.0.3 check:entry-graphs
> node scripts/check-entry-graphs.mjs

Entry point graphs are within budget.

> pi-monorepo@0.0.3 check:install-lock:coding-agent
> node scripts/generate-coding-agent-install-lock.mjs --check

packages/coding-agent/install-lock is up to date.

> pi-monorepo@0.0.3 check:browser-smoke
> node scripts/check-browser-smoke.mjs
```

## 应用检查输出

```text
> personal-agent@0.0.1 check
> node ../../scripts/biome-check.mjs && node ../../node_modules/typescript/bin/tsc --noEmit && npm run check:web && npm run check:baseline

Checked 159 files in 1069ms. No fixes applied.

> personal-agent@0.0.1 check:web
> node ../../node_modules/typescript/bin/tsc -p web --noEmit


> personal-agent@0.0.1 check:baseline
> node --conditions=source scripts/check-durable-baseline.ts

{
  node: 'v24.23.0',
  commit: 'a998ecc60454d0a2c4ae496ab422e1e2d7c9b315',
  durable: '1.8.0',
  entry: 'D:\\harness-study\\简历项目\\my-pi-agent\\packages\\durable\\src\\index.ts',
  tree: 'b20f3f2b9571f2aeadb931a5757940ab31f26b45'
}
```
