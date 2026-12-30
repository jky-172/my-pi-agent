# w3s-2 · 定向补充轮

2026-12-20 UTC，检索前登记。继承 w3s-1 的单人协议及 w3c-1 的排除、限额与签认要求。所有者授权补齐可复现回归及 AI 预审。按跨主版本的 Node 加载兼容性风险定向补充，不能据此估计生态回归率。旧题优先，补充轮只填回归层。不看预测、讨论、CI、修复和提示建议，不请求模型。

按下列包和版本顺序，GitHub 公开 PR 检索式为 `is:public author:app/dependabot in:title "Bump 包 from 版本 to" created:2021-01-01..2026-06-30 -org:actions`。按创建时间降序，每包至多 40 条，保留全部状态，返回顺序破同分。每四包一组，按组执行至有足够合格项后停止，允许并行预取。网络失败原位重试。保存命中与淘汰原因。

```
mime 3.0.0
change-case 4.1.2
flat 5.0.2
quick-lru 5.1.1
get-stream 6.0.1
update-notifier 5.1.0
escape-string-regexp 4.0.0
is-stream 2.0.1
slash 3.0.0
normalize-url 6.1.0
d3 6.7.0
read-pkg-up 7.0.1
delay 5.0.0
p-wait-for 3.2.0
p-throttle 4.1.1
p-cancelable 2.1.1
figures 3.2.0
is-ip 3.1.0
configstore 5.0.1
ip-regex 4.3.0
remark 13.0.0
is-fullwidth-code-point 3.0.0
indent-string 4.0.0
array-move 3.0.1
env-paths 2.2.1
path-exists 4.0.0
latest-version 5.1.0
is-path-inside 3.0.3
log-update 4.0.0
package-json 6.5.0
is-online 9.0.1
is-up 5.0.0
```

仅收根目录单提交、单包直接跨主版本、两侧归档除清单和锁外相同、有许可、有测试或类型检查、npm 锁 v2/v3 的真实升级。排除历史暴露、派生重复及跨角色同组。优先核对生产 JS/CJS 文件里可定位的原始字面量 require 及其绑定调用。排除生成物、示例、打包后才执行的路径及无法确认运行时的情形。按源码路径、位置稳定排序。审查后在固定 Node 18.20.8 原生 CommonJS 环境按原路径重放该加载表达式，检查范围只及装载，关联调用另记。不得推断未执行的业务逻辑或其他版本。

在已有离线沙箱中按旧、目标、旧、目标分别干净安装两锁。核实实际版本、错误码与下游位置，两次旧版成功且目标版两次稳定新增同一可归因诊断才纳入回归。安装失败、缺依赖、未取得诊断和不相关错误不计。逐题 AI 先审原始证据。候选按登记先后满足 10/10/4、至少 8 个上游、每库最多 3 题、至少 8 题完整调用正例后才锁定预审材料。正式封存另需本人签认、隔离和本批预算授权。
