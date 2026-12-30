---
id: DB-CR222
type: db
title: "运行节点执行器覆盖数据设计"
status: 已确认（随 CR-222 实现）
created: 2026-12-30
---

# DB-CR222：运行节点执行器覆盖数据设计

- 关联：[CR-222](../PRD/CR-222-取消运行时长限制与失败重试改配模型CLI.md)、[LLD-CR222](../LLD/LLD-CR222-取消运行时长限制与失败重试改配模型CLI实现方案.md)。
- 结论：新增一张追加表，不改既有表结构；`orchestration_flow_version.definitionJson` 保持不可变；`orchestration_node_run` 不加列，继续以 `(runId,nodeId,attempt)` 标识尝试。

## 1. 新表 `orchestration_run_node_executor`

| 列 | 类型 | 约束 | 含义 |
| --- | --- | --- | --- |
| projectId | TEXT | 非空，复合主键 | 项目归属，与 run 同项目 |
| runId | TEXT | 非空，复合主键 | 所属运行 |
| nodeId | TEXT | 非空，复合主键 | 流程定义中的节点 ID（非 nodeRunId） |
| fromAttempt | INTEGER | 非空，`> 0`，复合主键 | 覆盖自该尝试号起生效（含） |
| cli | TEXT | 非空 | 执行器 ID（如 codex/claude/grok/dsh…） |
| providerId | TEXT | 非空 | 供应商 ID |
| model | TEXT | 非空 | 模型 ID |
| effort | TEXT | 非空，默认 '' | 思考等级；'' 表示默认 |
| permission | TEXT | 可空 | 权限模式；沿用旧值时可为空 |
| createdAt / updatedAt | INTEGER | 非空 | 毫秒时间戳 |

索引：主键已覆盖 `(projectId, runId, nodeId, fromAttempt)` 查询；另建 `orchestration_run_node_executor_run ON (projectId, runId)` 便于整体读取。

写入：仅在 `run::retry` / `run::continue_run` 同一事务内、针对本次会被重置为新尝试且提供覆盖的执行节点写入一行；`fromAttempt` 等于该节点新尝试号。重复重试同节点产生更大的 `fromAttempt` 行，历史行保留。

读取：`run::get` 读取该 run 全部覆盖行，对每个节点尝试取 `fromAttempt <= attempt` 的最新一行合并进 `NodeRun.config`（cli/providerId/model/effort/permission 五键）；`FlowDefinition` 快照不变。

权限与隔离：随运行所属项目，读写路径复用 `store::run_access` 与既有 `with_conn`；不新增对外独立命令。清理沿用运行/项目既有保留策略（运行记录不删除，覆盖行随运行保留）。

## 2. 迁移与回退

- 迁移：`store::ensure_schema` 内 `CREATE TABLE IF NOT EXISTS`；启动迁移受 `PRAGMA user_version`／`SCHEMA_VERSION` 门控，并非每次启动都执行。实现时未递增 `SCHEMA_VERSION`，已为 `user_version=6` 的既有库不会创建本表（[BUG-078](BUG-078-既有数据库跳过迁移导致模板管理缺少三个默认全局模板.md)）；BUG-078 已授权修复代码：`src-tauri/src/db.rs` 将 `SCHEMA_VERSION` 6 → 7，旧库下次启动随幂等迁移创建本表（`cargo check --lib --offline` 通过；按用户指示未构建 exe，真实旧库升级待验收）。无存量数据改写，无回填。
- 回退：旧版本程序忽略该表；如需清除仅删除该表，不影响既有运行与定义。不可逆数据风险：无。
