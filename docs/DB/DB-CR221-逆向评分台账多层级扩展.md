# DB-CR221：逆向评分台账多层级扩展数据设计

- 关联：[CR-221](../PRD/CR-221-逆向评分扩展至史诗特性用户故事.md)／[LLD-CR221](../LLD/LLD-CR221-逆向评分扩展至史诗特性用户故事实现方案.md)；基线：[DB-CR208](DB-CR208-逆向特性评分台账数据设计.md)。归属 [FEAT-005](../Plan/Feature/FEAT-005-项目接管与逆向草稿.md)／[STORY-142](../Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr221)。
- 状态：**已授权编码并实现 · 无 schema 变更/无迁移 · Rust 单测实跑待补**（2026-12-30）。正式代码已在 `reverse_score.rs`、`reverse_reconcile_store.rs` 与 `runtime.rs` 落地本条语义；真实 SQLite/迁移验证无需执行（结构未变），真实台账读写与 Rust 单测未实际运行（见 [REPORT-CR221-软件实现验证](../Test/REPORT-CR221-软件实现验证.md)）。

## 1. 变更结论

- **不新增表、不新增/删除/修改列、不新增索引、不提升 `SCHEMA_VERSION`、无迁移脚本**。两表 DDL 与 [DB-CR208](DB-CR208-逆向特性评分台账数据设计.md) 完全一致。
- 变化仅发生在应用层语义与校验：
  - `entityId` 由仅 `FEAT-…` 扩展为 `EPIC-…`／`FEAT-…`／`STORY-…`（仍受长度 ≤120、ASCII 字母数字/`-`/`_` 约束，`projectId + entityId` 隔离）。
  - `requirement_reverse_origin`：来源写入覆盖逆向自动创建/更新/对账的 Epic、Feature、Story（create/update）。
  - `requirement_reverse_score`：评分行覆盖上述三层目标；三项分项、总分、`band`、`status`、`failureCategory`、`documentHash`、`runId/nodeRunId`、`scorerProvider/scorerModel`、`promptVersion` 字段含义不变。
  - 只读查询 `reverse_requirement_scores_list` 返回三前缀条目，响应结构不变（`entityId/origin/latest/latestFailed/history` 等）；`current` 仍按「最近 scored 行文档哈希 == 当前源文档哈希」判定，哈希扫描覆盖 Epic/Feature/Story。
- 新合同 `reverse-requirement-score-v2`／`promptVersion=reverse-score-v2` 的记录写入同一表；旧 `reverse-score-v1`（reverse@7）记录仍按原样读取与展示，不迁移、不改写。

## 2. 查询与幂等

- 幂等键语义不变：同一 `(projectId, runId, entityId)` 同一状态/版本按既有去重规则保留历史；`(runId, entityId)` 对三种前缀一致。
- 项目查询：`requirement_reverse_origin WHERE projectId=?` 返回 E/F/S 行；`requirement_reverse_score WHERE projectId=?` 按 entityId 分组返回；`list_for_project` 扫描项目需求源 `node.kind in (epic, feature, story)` 的文档哈希，缺失/扫描失败/项目不可用仍分别落到 `source_missing`/`scan_failed`/`project_unavailable` 降级，不把旧分当当前分。
- 评分聚合属于 FEAT-031 运行时计算，不落库额外字段：Epic/Feature/Story 均存自身 `evidenceScore`/`coverageScore`/`semanticsScore`/`score`；其可证性/覆盖取数规则由 [LLD-CR221 §2.2](../LLD/LLD-CR221-逆向评分扩展至史诗特性用户故事实现方案.md) 定义（Epic 聚合后代、Feature 沿用、Story 取自身 AC/证据/surface）。

## 3. 历史数据与边界

- **历史不回溯**：不扫描旧文档的逆向 marker 回填 `requirement_reverse_origin`；不补写 CR-208 之前或本 CR 之前的历史 Epic/Story/Feature 评分；不删除/重置既有行。已有 Feature 来源/评分行保持可读；历史条目在无台账记录时前端不显示标记或显示未评分（视其是否已有行），不伪造。
- 不评分对象：Vision、Bug、模型、人工创建、复用/确认/needs_review 条目、历史遗留；不写入需求 Markdown/front matter。
- 权限：两表写入仍仅宿主内部逆向登记/对账/评分节点路径；前端 API 仍只读 `reverse_requirement_scores_list`，无写封装/按钮；命令 `reverse_requirement_score_upsert` 仅宿主使用。
- 回退：因无 schema 变更，回退仅涉及应用校验/查询范围与运行时/模板/前端；已写入的 EPIC/STORY 行在回退后可能不可见但不损坏数据，旧 Feature 行不受影响；无不可逆数据迁移。
- 验证（编码后）：`cargo check --offline --lib` 初测通过；`reverse_score.rs` 单测已更新为三前缀（含 `EPIC-001`／`STORY-001`）并覆盖来源回执/列表/幂等，但本机未能实际运行（链接/启动环境限制与并行 Cargo 锁）；真实 SQLite 迁移不涉及（schema 不变），真实台账读写验证未执行；软件隔离验证用合成 IPC 覆盖三层读取/展示与降级（67/67），不替代真实台账验证。
