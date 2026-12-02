# DB-CR089：知识库语义向量索引

- 归属 FEAT-009／CR-089；[需求](../PRD/CR-089-知识库图谱与本地语义.md)／[方案](../LLD/LLD-CR089-知识库图谱与语义实现.md)。
- 状态：**已实现（2026-11-25）**，建表在 `src-tauri/src/db.rs` 的 `migrate()`。
- 性质：**派生数据**。正文仍是文件真相；本表可整表删除并重建，不影响原件、正文、链接与 AI 授权。

## 表结构

```sql
CREATE TABLE IF NOT EXISTS kb_embed (
  libraryId    TEXT NOT NULL,
  noteId       TEXT NOT NULL,
  chunkKey     TEXT NOT NULL,     -- 与切块一致（file:ordinal 之类，实现层定义）
  sourcePath   TEXT NOT NULL,
  revision     TEXT NOT NULL,     -- 编码时的源修订，用于失效判断
  modelId      TEXT NOT NULL,     -- 例如 bge-small-zh-v1.5
  modelVersion TEXT NOT NULL,     -- 模型+量化+分词器组合版本
  dim          INTEGER NOT NULL,  -- 512
  vector       BLOB NOT NULL,     -- int8 量化，长度=dim
  preview      TEXT NOT NULL,     -- 片段摘要（≤200 字），仅用于展示
  updatedAt    INTEGER NOT NULL,
  PRIMARY KEY (libraryId, noteId, chunkKey)
);
CREATE INDEX IF NOT EXISTS kb_embed_library ON kb_embed(libraryId, noteId);
```

## 一致性

| 事件 | 处理 |
| --- | --- |
| Markdown 保存 | 同事务删除该 note 旧行 → 重新切块编码写入（编码失败不回滚正文保存，只标记语义索引待重建） |
| 文件删除/移动 | 删除旧 note 行；移动后按新路径重编码 |
| 模型升级/替换 | `modelVersion` 不匹配的行视为无效，后台重建 |
| 索引损坏 | 删除表或按库删除后全量重建（可取消、有进度） |

## BUG-016 增量一致性修正（2026-11-30）

- 复用现有kb_embed与knowledge_note_index，无新增持久表或列，无生产数据迁移。revision统一为原件字节FNV hash；modelVersion保持独立，固定512token及既有分块口径未变。
- 保存后先提交正文／关键词与源hash，再合并进入后台增量任务；推理脱离共享业务连接锁。任务用独立连接及TEMP staging，仅在批量全部成功、原件hash／库根／库revision／note路径登记仍一致时，以短事务替换该篇向量。
- 完整性检查涵盖预期chunkKey集合、行数、源revision／sourcePath、模型ID／版本、维度／BLOB长度；无变化不推理、不改向量updatedAt。空正文清旧向量；已删除note清孤儿。不可读取或超8MiB原件不再保留可召回旧向量，关键词与原文不删除，语义任务报告待重试。
- 语义查询只召回当前登记源revision、模型版本及合法维度的向量，避免增量进行中混合旧口径。推理失败保留旧行但过期行被查询过滤；不中断正文保存。
- staging为连接私有临时表、2MiB缓存且temp_store=FILE，中断不公开半份结果；下次启动重新校验并补齐。仅本次来源缺陷修正，不以DROP表作为日常升级或修复操作。

## 迁移与回退

- 仅新增表，无历史数据迁移；`db::migrate()` 中 `CREATE TABLE IF NOT EXISTS`。
- 回退：`DROP TABLE kb_embed` 并关闭语义开关，检索自动回落关键词（`semantic: unavailable`），其余功能不受影响。
- 向量不参与权限判定；AI 授权仍以 `project_library_grant` 与库启用状态为准。

## CR-107：核验网关使用的修订约束（2026-11-27）

FEAT-008 / AC-STORY-009-CR107-02 的 AI 语义消费复用本派生表，不新增表结构或迁移。新保存及后台重建的 `revision` 必须为编码原件实际 UTF-8 字节的 `sha256:<64hex>`；旧 `onnx-int8-v1`、FNV 或未知修订行不能视为已绑定当前原件。仅模型 ID、版本和维度匹配的行可参与候选召回。正常重建逐篇覆盖旧行；未重建前明确回落已核验关键词。

候选按 noteId、sourcePath 与 SHA 绑定活动快照／当前旧代原件身份，`preview` 不进入 AI 核验网关输出。候选是文档级召回，规范片段、hitRef、字节位置与原件 SHA 均由原有网关生成和复核；向量不授予权限，也不替代源文件核验。源不兼容时返回降级状态，不猜最新原件。方案与验证入口见 [K107-12](../LLD/LLD-CR107-FEAT008-受管知识读写.md#k107-12ai-语义候选纳入原件核验网关实施中)。
