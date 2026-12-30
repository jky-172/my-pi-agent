# 初始检索和后备顺序

初筛规则已写入 [criteria.md](criteria.md)。GitHub 连接器按仓库、包名顺序查询 `author:app/dependabot in:title "Bump <包名> from" created:2023-01-01..2025-12-31`，所有状态，创建时间升序，每次最多 5 项。

| 下游 | @actions/core | @actions/github |
|---|---:|---:|
| actions/setup-java | 0 | 0 |
| actions/setup-python | 0 | 0 |
| actions/github-script | 0 | 2 |

两个返回项 [#656](https://github.com/actions/github-script/pull/656) 和 [#672](https://github.com/actions/github-script/pull/672) 更新的是工作流里的 `actions/setup-node`，均排除。去除作者限制检查了 setup-java、github-script 对应 core 的标题，返回 3 和 4 个非机器人标题，未进入候选清单。

后备检索前固定顺序。保持日期、作者、排序、上限、目标包和初筛资格。先查 `actions` 组织，再查所有公开仓库，范围内先 core 后 github。按 `author:app/dependabot in:title "actions/<名称>" created:2023-01-01..2025-12-31` 查标题，再核实完整包名、版本及来源。跳过已查仓库、已调试来源和重复 PR。达到 1 项即停止。
