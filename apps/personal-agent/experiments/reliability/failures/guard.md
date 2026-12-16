# ENV-01 · 单实例前置检查

2026-12-15，Windows，Node v24.23.0，HEAD a998ecc60454d0a2c4ae496ab422e1e2d7c9b315。首轮 `npm run test:guard --workspace apps/personal-agent` 在受限环境中执行。原始失败摘录如下。

```text
tests 14
pass 13
fail 1
cancelled 0
skipped 0
duration_ms 76054.4651
test at test\instance-guard.test.ts:10:1
Aliases share the transaction; busy never creates session.sqlite; release is idempotent (20.1786ms)
Error: EPERM: operation not permitted, symlink 'D:\harness-study\简历项目\my-pi-agent\apps\personal-agent\guard-path-jkG2wH\数据 目录' -> 'D:\harness-study\简历项目\my-pi-agent\apps\personal-agent\guard-path-jkG2wH\alias'
at symlinkSync (node:fs:1941:11)
errno: -4048, code: 'EPERM', syscall: 'symlink'
```

目录别名测试在创建 junction 时被拒，尚未执行第二个持锁断言。D-1、D-2、D-3 通过。未改守卫、测试或断言，经授权在沙箱外复跑相同命令。

```text
> personal-agent@0.0.1 test:guard
> npm run check:baseline && node --conditions=source --test test/instance-guard.test.ts


> personal-agent@0.0.1 check:baseline
> node --conditions=source scripts/check-durable-baseline.ts

{
  node: 'v24.23.0',
  commit: 'a998ecc60454d0a2c4ae496ab422e1e2d7c9b315',
  durable: '1.8.0',
  entry: 'D:\\harness-study\\简历项目\\my-pi-agent\\packages\\durable\\src\\index.ts',
  tree: 'b20f3f2b9571f2aeadb931a5757940ab31f26b45'
}
✔ Aliases share the transaction; busy never creates session.sqlite; release is idempotent (50.2055ms)
✔ Invalid data paths and SQLite open failures retain their original causes (11.5781ms)
✔ A real business SQLite open failure releases the guard without running the service (87.6015ms)
✔ Single writer A (4016.009ms)
✔ Single writer B (3893.1465ms)
✔ Single writer C (3956.088ms)
✔ Single writer D-1 (4091.092ms)
✔ Single writer D-2 (3916.865ms)
✔ Single writer D-3 (3898.9737ms)
✔ Single writer E (4276.5502ms)
✔ Single writer F1 (5022.5878ms)
✔ Single writer F2 (5964.978ms)
✔ Single writer F3 (5677.6997ms)
✔ Single writer G (7227.3118ms)
ℹ tests 14
ℹ suites 0
ℹ pass 14
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 53937.898
```

该批只确认原有守卫测试可运行，不计入正式业务的 F15。
