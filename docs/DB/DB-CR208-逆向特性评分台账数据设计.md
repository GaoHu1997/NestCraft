# DB-CR208：逆向特性评分台账数据设计

- 关联：[CR-208](../PRD/CR-208-逆向特性评分节点与需求树评分标记.md)／[LLD-CR208](../LLD/LLD-CR208-逆向特性评分节点与需求树评分标记实现方案.md)；归属 [FEAT-005](../Plan/Feature/FEAT-005-项目接管与逆向草稿.md)／[STORY-142 AC-41～45](../Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr208)。
- 状态：**已实现（2026-12-28 授权编码，隔离验证通过 · 待验收）**：DDL 在 `src-tauri/src/commands/orchestration/reverse_score.rs::ensure_schema`，由 `db.rs` 迁移调用（`SCHEMA_VERSION` 3→4）；`cargo check --offline --lib`/`--lib --tests` 通过；真实 SQLite 迁移执行与 Rust 单测运行未验证（测试二进制受本机 `0xC0000139` 阻断）。见[REPORT-CR208-软件实现验证](../Test/REPORT-CR208-软件实现验证.md)。
- 定位：两张新增独立持久表，是逆向运行事实的台账，**不随 requirement_index 重建清空，不可从需求文档重建**；需求 Markdown 与 front matter 不写入任何评分或来源机器字段。

## 1. `requirement_reverse_origin`（来源台账）

记录「该 Feature 由逆向自动创建或最近一次由逆向自动写入」的事实；人工编辑不更新、不删除本表。

| 列 | 类型 | 约束 | 含义 |
| --- | --- | --- | --- |
| projectId | TEXT | PK 组成，NOT NULL | 项目 |
| entityId | TEXT | PK 组成，NOT NULL | Feature 稳定编号（如 FEAT-005） |
| origin | TEXT | NOT NULL，CHECK IN ('ai-reverse') | 来源类型（预留给未来其他来源，当前仅 ai-reverse） |
| firstRunId | TEXT | NOT NULL | 首次自动创建的运行 |
| firstWrittenAt | TEXT | NOT NULL | 首次写入时间（ISO8601） |
| lastRunId | TEXT | NOT NULL | 最近一次自动写入的运行 |
| lastWrittenAt | TEXT | NOT NULL | 最近写入时间 |
| lastWriteAction | TEXT | NOT NULL，CHECK IN ('create','update') | 最近写入动作 |
| docHashAtWrite | TEXT | NOT NULL | 最近写入时 Feature 文档内容哈希（用于过期/对账诊断） |
| createdAt | TEXT | NOT NULL | 行创建时间 |

- 主键 `(projectId, entityId)`；实体删除后行保留（只读审计）；人工删除的需求不自动恢复，同编号重建的新实体不继承旧行（实现时按「登记回执确认是逆向写入」维护，不按编号猜测）。

## 2. `requirement_reverse_score`（评分台账）

| 列 | 类型 | 约束 | 含义 |
| --- | --- | --- | --- |
| id | INTEGER | PK AUTOINCREMENT | 行标识 |
| projectId | TEXT | NOT NULL | 项目 |
| entityId | TEXT | NOT NULL | Feature 编号 |
| runId | TEXT | NOT NULL | 评分来源运行 |
| nodeRunId | TEXT | NOT NULL | 评分节点尝试标识 |
| documentHash | TEXT | NOT NULL | 评分时 Feature 文档内容哈希 |
| status | TEXT | NOT NULL，CHECK IN ('scored','failed') | 本次评分尝试结果 |
| score | INTEGER | NULL，CHECK (score IS NULL OR score BETWEEN 0 AND 100) | 总分（仅 scored） |
| evidenceScore | INTEGER | NULL，0–100 | 可证性分项（宿主确定性） |
| coverageScore | INTEGER | NULL，0–100 | 覆盖分项（宿主确定性） |
| semanticsScore | INTEGER | NULL，0–100 | 语义分项（模型参考） |
| scorerProvider / scorerModel | TEXT | NULL | 语义分评分模型与提供方 |
| promptVersion | TEXT | NULL | 评分提示词版本 |
| failureCategory | TEXT | NULL | failed 时原因（timeout/invalid_output/model_error/budget） |
| createdAt | TEXT | NOT NULL | 行创建时间（ISO8601） |

- 索引：`idx_reqrevscore_latest (projectId, entityId, createdAt DESC, id DESC)`（最近有效查询）、`idx_reqrevscore_run (runId)`（运行详情）。
- 幂等：同一 `(runId, entityId)` 只允许一条 `scored` 有效行；重试产生的旧 `scored` 行在新行写入时标记或被最新查询自然覆盖（历史保留，最新查询取 `createdAt/id` 最大）；`failed` 行仅审计，不参与展示。
- 「当前版本评分」定义：`status='scored'` 且 `documentHash` 等于该 Feature 当前文档哈希的最近一行；哈希不一致的最近评分展示为「评分已过期」。

## 3. 关系与权限

- 两表均含 `projectId`，按项目隔离；无外键级联到需求实体（实体可删除而台账保留）。
- 读取路径：仅新增只读查询（LLD §2.3）；写入路径：逆向自动登记与评分节点宿主校验后写入；普通会话、AI 工具无写权限。
- 迁移：随 `db.rs` 正常初始化幂等建表；不回填历史数据（CR-208 前的逆向产物无来源与评分，需求树不显示标记）。
- 保留策略：历史评分全量保留；单行体积小（无正文），不设清理。
