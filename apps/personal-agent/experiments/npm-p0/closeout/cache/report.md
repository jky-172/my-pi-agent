# checkout 的离线安装诊断

**离线缓存修复通过。B 安装失败，仍无法完成 lint 对照。** 这里只记录独立的安装诊断。诊断没有提交正式 A/B 任务，也不并入正式分母。

## 现象与证据

沿用[冻结计划](../../days-9-10/inputs/checkout.json)中的 actions/checkout 两份公开快照、Node 18.20.8 和 npm 10.8.2。B 的安装命令保留 `ci --offline --ignore-scripts --no-audit --no-fund --cache=/tmp/cache`。按输出中 `npm error code` 取最终错误，单独出现的 `npm warn ERESOLVE` 不足以证明安装因依赖冲突终止。

| 运行 | 额外元数据 | 退出码 | 最终错误 |
| --- | --- | --- | --- |
| 原 [B1](../../days-9-10/ab-checkout-B1.json) 与 [B2](../../days-9-10/ab-checkout-B2.json) | 无 | 各 1 | ENOTCACHED |
| [第一次诊断](attempts/probe.json) | 精简版，10,443,973 字节 | 1 | ENOTCACHED |
| [第二次诊断](probe.json) | 完整版，19,709,293 字节 | 1 | ERESOLVE |

两份锁中 `@typescript-eslint/eslint-plugin` 都由根项目声明 `^5.45.0`，锁定 `5.45.0`。A 的 `eslint-plugin-jest@25.7.0` 接受 `^4.0.0 || ^5.0.0`，B 的 `28.2.0` 要求 `^6.0.0 || ^7.0.0`。这个 peer 虽标记为可选，但根项目显式依赖它。npm 找到的候选 7.18.0 与根约束不兼容，没有安装。整个诊断未改清单或锁，未强制安装，未忽略 peer 检查。

## 处理方法

原缓存按完整性摘要提供 tarball。npm 解析冲突时还会按 URL 和内容类型查包元数据。精简版 `application/vnd.npm.install-v1+json` 仍未命中。npm 10.8.2 随附的 Arborist 在 `lib/arborist/build-ideal-tree.js` 的解析路径请求完整元数据。预取同一 URL 的 `application/json` 后，在同一断网环境中得到明确的 peer 冲突。

[准备脚本](../../../../scripts/npm-p0/checkout_cache.py)按原计划摘要限定输入，核对公开包元数据的 SHA-256、包名、两份锁所指版本的下载地址和完整性。归档的 [seed.json](seed.json) 绑定了解压后的内容、SHA-512、URL 及命令前缀。[首轮归档](attempts/seed.json)用同样的结构保留第一次失败。压缩的两份原始响应体分别为各自目录中的 `packument.json.gz`。重放读取归档，避免上游新增版本改变依赖解析。新下载若与冻结值不一致会拒绝使用。

准备阶段将原 554 个内容对象硬链接到独立目录。安装仍由原 `isolate.execute` 在 Bubblewrap 中运行。进程 UID 为 65534，断网探针返回 `ENETUNREACH`，内容目录只读。安装前缀使用固定版本 npm 自带的 `cacache` 在一次性 tmpfs 中建立 URL 索引并回读内容，随后透传原命令和退出码。每条安装记录都保留完整前缀和原命令。这个办法依赖 npm 10.8.2 的内部缓存格式，换运行时需重新验证。固定快照只能解释本组安装失败，无法替代 B 的依赖树校验或 lint 结果，也无法证明业务 API 出现运行时回归。

## 复算

在 `apps/personal-agent` 下用 Python 3.11 以上版本离线核验。4 项测试覆盖两次诊断日志、归档、命令、锁与冲突的对应关系，以及拒绝摘要漂移和越权安装参数。

```powershell
python -B test/test_checkout_cache.py -v
```

在原 WSL2 Ubuntu 24.04 x64 执行环境重新诊断。新机需先按[原说明](../../days-9-10/commands.txt)用 `prefetch.py checkout` 准备 Node、项目 ZIP 和依赖，系统库等环境需匹配冻结计划。以下命令复用归档元数据。

```powershell
wsl.exe -d Ubuntu -u root --exec python3 -B scripts/npm-p0/checkout_cache.py prefetch
wsl.exe -d Ubuntu -u root --exec python3 -B scripts/npm-p0/checkout_cache.py diagnose
```

诊断在 `/var/tmp/npm-p0-ab-v1/closeout-cache/` 新建 `probe-<时间戳>.json`，不会替换已归档的两次记录。脚本成功表示已采集证据，实际安装结果取最后一条 `install` 的 `exit` 和 `text`。日志时间、耗时和临时路径允许变化。
