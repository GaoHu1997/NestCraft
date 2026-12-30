# DB-CR213：任务编排模板数据设计

> **CR-228（2026-12-30，已授权编码）**：复用现有 `orchestration_template.definitionJson` 存完整流程，`FlowNode.config.deliverables` 为声明数组（name/type/storage/location/purpose/required），不新增表列、无迁移、无schema版本调整。显式编辑传完整definition才更新模板；复制不传id由现有服务端生成；保存前校验声明与安全图结构，原安全裁剪继续执行。产物事实复用 `orchestration_node_run.artifactJson` 新增可选 `materialization` 精简宿主回执（runId/nodeRunId/attempt、资料分类、相对路径或模型ID、readBack及不适用依据），只从 `materialize_checked` 成功返回生成，不从模型正文生成，不存大段正文或绝对sourceUri。旧运行不回填／不改变终态，旧模板不批量改写；模板编辑独立工作副本可按明确预设补预期声明，但显式保存前不写入。位置声明不迁移／导出报告或模型、不产生实际写文件授权。完整合同与边界见 [CR-228工作包](../LLD/WP-CR228-FEAT031-模板流程编辑与交付物清单.md)；Rust编译检查通过不等于真实库或回执端到端验收。

- 关联：[CR-213](../PRD/CR-213-任务编排模板管理与任务行操作.md) · [FEAT-031](../Plan/Feature/FEAT-031-流程编排与定时触发.md) · [LLD-CR213](../LLD/LLD-CR213-任务编排模板管理与任务行操作实现方案.md)。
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

## 4. CR-220 增量：默认全局模板初始化标记（2026-12-30，已授权编码并实现）

- 背景：用户澄清「没有普通全局和内置全局，之前是因为没有设计入口」——正向开发、逆向整理、重构前重大问题分析在数据上就是 `scope='global'` 的普通模板行，无内置类型或特殊保护。
- 新增内部表 `orchestration_template_meta`（`orchestration::store::ensure_schema` 中 `CREATE TABLE IF NOT EXISTS`，幂等）：

| 字段 | 类型 | 约束与含义 |
| --- | --- | --- |
| `key` | TEXT | 主键，内部标记键；本增量使用 `defaults.cr220.v1` |
| `value` | TEXT | 标记值，写入 `'1'` 表示默认全局模板已完成一次性初始化 |

- 初始化命令 `orchestration_template_seed_defaults(defaults)`：仅当 `defaults.cr220.v1` 标记不存在时执行；逐项校验 key 非空/不重复、名称 1～100 字、说明 ≤2000 字、定义经 `sanitize_definition` 与 `validate_definition`；若已有同 id 或同名全局模板则跳过（不覆盖用户模板）；插入 `scope='global'`、`projectId=NULL` 的模板行；最后写标记并返回 `true`；标记已存在返回 `false`。因此删除默认全局模板后不会因下次启动被重新写回；编辑走既有 `orchestration_template_save`，作用于同一行。
- 现有 `orchestration_template` 表结构、约束、索引与 `orchestration_flow.templateId/deletedAt` 均未改变；本增量无用户数据迁移、无 `SCHEMA_VERSION` 变更。
- 回退：旧版本忽略该内部表；已初始化的全局模板仍按旧版本可读的 `orchestration_template` 行存在（旧版本可能不展示为可管理全局模板），无需回滚数据脚本。

<a id="bug078"></a>
## 5. BUG-078 修正：SCHEMA_VERSION 递增创建缺失表（2026-12-30，已授权修复代码 · 仅静态检查通过 · 未构建 exe）

- 关联：[BUG-078](../PRD/BUG-078-既有数据库跳过迁移导致模板管理缺少三个默认全局模板.md) · [LLD-CR213 §8](../LLD/LLD-CR213-任务编排模板管理与任务行操作实现方案.md#bug078) · [STORY-170 AC-STORY-170-BUG078-01～05](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#bug078)。
- 事实修正：§4 记录「无 `SCHEMA_VERSION` 变更」是导致本次缺陷的直接原因。`db.rs` 迁移按 `PRAGMA user_version` 门控，v0.0.21 及之后的使用中数据库已为 `user_version=6`，代码 `SCHEMA_VERSION` 仍为 6 时 `migrate()` 被跳过，`orchestration_template_meta` 不会创建，`orchestration_template_seed_defaults` 报 `no such table: orchestration_template_meta`，默认三条全局模板行无法写入。同一原因使 `DB-CR222` 的 `orchestration_run_node_executor` 在既有库缺失。
- 修复实施（已授权代码）：`src-tauri/src/db.rs` 将 `SCHEMA_VERSION` 6 → 7；既有 v6 库下次启动执行一次完整幂等结构迁移并创建 `orchestration_template_meta`、`orchestration_run_node_executor`，写入 `user_version=7`。表结构、约束与初始化标记语义不变；不改写既有模板、流程、版本、运行、事件数据；无独立数据回填脚本。验证：`cargo check --lib --offline` 通过；回归单测未运行（既有无关 `fs_ops.rs:438-439` 测试编译错误）；按用户指示未构建／未替换 exe，真实旧库升级待验收。回退旧版本时保留数据库备份即可，旧版本忽略这两张内部表。

<a id="bug079"></a>
## 6. BUG-079 修正：`orchestration_flow` 活动任务名称唯一约束（2026-12-30，已授权编码并实现 · 待验收）

- 关联：[BUG-079](../PRD/BUG-079-删除任务后同名任务无法创建.md) · [CR-227](../PRD/CR-227-编排运行加载优化与模板管理操作按钮常显.md) · [LLD-CR227 §4](../LLD/LLD-CR227-编排运行加载优化与模板按钮常显实现方案.md#bug079) · [STORY-170 AC-STORY-170-BUG079-01～05](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#bug079)。
- 背景：§2 的 `deletedAt` 软删除保留已删行，但原建表带表级 `UNIQUE(projectId,scope,name)`，已删除任务仍占用名称，删除后无法新建同名任务。
- 变更（`orchestration::store::ensure_schema`）：
  - 新库 `orchestration_flow` 去掉表级 `UNIQUE(projectId,scope,name)`，保留 `UNIQUE(id,projectId)`、`CHECK` 约束与全部列；新增部分唯一索引
    `CREATE UNIQUE INDEX IF NOT EXISTS orchestration_flow_active_name ON orchestration_flow(projectId,scope,name) WHERE deletedAt IS NULL`。
  - 既有库迁移 `migrate_orchestration_flow_active_name`（`db.rs`，仅当 `sqlite_master` 中 `orchestration_flow` 仍存在表级唯一约束 `sqlite_autoindex_orchestration_flow_3` 时执行，幂等）：关闭外键 → `BEGIN IMMEDIATE` → 按新结构建 `orchestration_flow__v9` → `INSERT ... SELECT` 全部 15 列 → `DROP TABLE orchestration_flow` → `ALTER TABLE ... RENAME TO orchestration_flow` → 重建触发器 `orchestration_published_owner` → 建部分唯一索引 → `PRAGMA foreign_key_check` 无违规 → `COMMIT` → `PRAGMA foreign_keys=ON`；失败回滚并恢复外键设置。子表 `orchestration_flow_version`／`orchestration_run` 等对 `orchestration_flow(id,projectId)` 的外键引用在重命名后继续指向新表（由外键检查与迁移单测验证）。
  - `SCHEMA_VERSION` 8 → 9；迁移在 `migrate()` 中 `orchestration::store::ensure_schema` 之后执行，既有 v8 库与新建库都在启动时得到部分唯一索引。
- 数据影响：不删除、不改写任何行；已删除任务（`deletedAt` 非空）与其不可变版本、运行、节点尝试、事件、产物全部保留；历史运行仍显示原任务名称。既有库中当前无重名活动任务（便携版实查 0 条重复），迁移不会因活动重名失败。
- 回退：回退到旧版本后，表级唯一约束已被部分唯一索引替代；旧版本忽略该索引语义，仍按部分索引拒绝活动重名，唯一差异是旧版本允许的「已删除同名再建」在回退后仍可读到已建行，不影响数据完整性。保留迁移前数据库备份即可完整回退。

| 对象 | 迁移前 | 迁移后 |
| --- | --- | --- |
| `orchestration_flow` 名称唯一性 | 表级 `UNIQUE(projectId,scope,name)`（含已删除行） | 部分唯一索引 `orchestration_flow_active_name(projectId,scope,name) WHERE deletedAt IS NULL` |
| `orchestration_published_owner` 触发器 | 存在 | 重建，定义不变 |
| 行数／列／`UNIQUE(id,projectId)`／外键 | — | 不变（`PRAGMA foreign_key_check` 空） |
| `PRAGMA user_version` | 8 | 9 |
- 验证补记（2026-12-30）：迁移在便携版库副本上以同结构 SQL 原型执行——`orchestration_flow` 行数 16 保持、`PRAGMA foreign_key_check` 空、旧 `sqlite_autoindex_orchestration_flow_3` 消失、`orchestration_flow_active_name` 生效、已删除同名可再建、活动重名仍拒绝、`orchestration_published_owner` 触发器与子表 RESTRICT 生效；新增 Rust 迁移单测已通过 `cargo check --lib --tests` 编译，因本机测试二进制 `0xC0000139` 未执行；真实旧库首启升级未执行。详见 [REPORT-CR227-软件实现验证](../Test/REPORT-CR227-软件实现验证.md)。
