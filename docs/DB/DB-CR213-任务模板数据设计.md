# DB-CR213：任务编排模板数据设计

- 关联：[CR-213](../PRD/CR-213-任务编排模板管理与任务行操作.md) · [FEAT-031](../Plan/Feature/FEAT-031-流程编排与定时触发.md) · [LLD-CR213](LLD-CR213-任务编排模板管理与任务行操作实现方案.md)。
- 状态：已授权实现；纯新增表与可空列，幂等迁移，不修改既有流程、版本、运行与事件数据。

## 1. 新增表 `orchestration_template`

| 字段 | 类型 | 约束与含义 |
| --- | --- | --- |
| `id` | TEXT | 主键，模板稳定标识（`new_id("tpl")`） |
| `scope` | TEXT | `CHECK(scope IN ('project','global'))` |
| `projectId` | TEXT NULL | 项目模板所属项目；全局模板必须为 NULL；引用 `project(id) ON DELETE RESTRICT` |
| `name` | TEXT | 模板名称，1～100 字符；同范围不可重名 |
| `description` | TEXT | 说明，默认空，≤2000 字符 |
| `definitionJson` | TEXT | 经安全裁剪的 `FlowDefinition` JSON；`CHECK(json_valid(...))` |
| `createdAt` / `updatedAt` | INTEGER | 毫秒时间戳 |

约束与索引：

- `CHECK ((scope='project' AND projectId IS NOT NULL) OR (scope='global' AND projectId IS NULL))`。
- 项目内唯一：`UNIQUE INDEX orchestration_template_project_name(projectId, name) WHERE scope='project'`。
- 全局唯一：`UNIQUE INDEX orchestration_template_global_name(name) WHERE scope='global'`。
- 全局模板只有一份物理记录，任一项目读写同一行；项目模板查询强制带当前 `projectId`，不跨项目可见。
- 删除为物理删除模板行，不级联修改 `orchestration_flow` 或运行历史；已创建任务保留独立定义。

## 2. `orchestration_flow` 增量列

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `templateId` | TEXT NULL | 创建该任务时选用的模板 ID，仅作来源与删除保护标记；不设外键，模板删除后任务仍可用 |
| `deletedAt` | INTEGER NULL | 用户删除任务的时间；非空表示已从列表隐藏且不可编辑/运行，保留既有版本、运行与事件记录用于追溯 |

- `flow::list` 只返回 `deletedAt IS NULL` 的流程；`flow::get` 对已删除流程返回不存在。
- 任务删除为软删除：先检查无运行中/排队运行且未启用定时；写入 `deletedAt`、`enabled=0`、`nextPlannedAt=NULL`，追加 `flow_deleted` 事件。不删除不可变版本、运行、节点尝试、审批与事件。
- 模板删除前检查所有未删除任务的 `templateId`：任一任务启用定时或存在活动运行时拒绝删除；不阻断已结束的历史记录。
- 复制任务与从模板创建任务生成全新 `id`，`draftRevision=1`、`enabled=0`，不复制运行、版本、事件、审批或定时启用状态。

## 3. 迁移与回退

- 在 `orchestration::store::ensure_schema` 中 `CREATE TABLE IF NOT EXISTS` 与幂等 `ALTER TABLE ... ADD COLUMN`；`SCHEMA_VERSION` 由 5 递增为 6。
- 旧库升级只新增表与可空列，既有行默认 `templateId=NULL`、`deletedAt=NULL`，不重写 `draftJson`、`publishedVersionId`、运行与事件。
- 回退应用版本不会删除新表；旧版本忽略新增列/表，既有流程与运行仍可读取。回退前如已软删除任务，旧版本可能重新显示该任务（`deletedAt` 仅新版本识别），需保留备份或恢复原版本。
