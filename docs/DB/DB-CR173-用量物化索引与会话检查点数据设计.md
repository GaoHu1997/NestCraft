# DB-CR173：用量物化索引与 AI 会话检查点数据设计

- **关联需求**：[CR-173](../PRD/CR-173-全项目性能架构交互体验与智能编排全景升级.md)
- **关联方案**：[LLD-CR173](../LLD/LLD-CR173-全项目性能架构交互体验与智能编排技术方案.md)
- **Schema 版本**：`src-tauri/src/db.rs` `SCHEMA_VERSION` 由 `2` 递增至 **`3`**（由 `PRAGMA user_version` 门控幂等执行）。

---

## 1. 新增持久化表结构

### 1.1 `usage_message_parsed`（Token 用量免 JSON 解析物化索引表）

用于替代每次打开「概览 → 用量」时对 `message` 全表读取并反序列化大字段 `metaJson` 的重路径；仅作为 `message` 表的纯派生缓存，可随时清空并从 `message` 完整重建。

| 字段名 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `msgRowId` | `INTEGER` | `PRIMARY KEY` | 对应 `message.rowid` |
| `createdAt` | `INTEGER` | `NOT NULL` | 消息创建毫秒时间戳（建有 `idx_usage_msg_parsed_created` 索引） |
| `source` | `TEXT` | `NOT NULL` | `'cli'` 或 `'platform'` |
| `providerId` | `TEXT` | `NULL` | 会话关联供应商 ID |
| `modelId` | `TEXT` | `NULL` | 会话关联模型 ID |
| `cliId` | `TEXT` | `NULL` | CLI 执行器标识（平台通道为 `NULL`） |
| `inputTokens` | `INTEGER` | `NOT NULL` | 已解析的输入 Token 数 |
| `outputTokens` | `INTEGER` | `NOT NULL` | 已解析的输出 Token 数 |
| `cacheTokens` | `INTEGER` | `NOT NULL` | 已解析的缓存命中 Token 数 |
| `metaLen` | `INTEGER` | `NOT NULL DEFAULT 0` | 源 `message.metaJson` 字节长度，用于检测平台会话原地追加 `closedSteps` 更新 |

### 1.2 `usage_agg_state`（物化同步高水位单行状态表）

| 字段名 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `id` | `INTEGER` | `PRIMARY KEY CHECK (id = 1)` | 固定单行主键 `1` |
| `lastMsgRowId` | `INTEGER` | `NOT NULL DEFAULT 0` | 上次已同步的最大 `message.rowid` |
| `totalMsgRows` | `INTEGER` | `NOT NULL DEFAULT 0` | 上次已同步时的 `message` 总行数（减少时触发孤立行清理） |

### 1.3 `chat_turn_checkpoint`（AI 会话回合级 Git 代码检查点表）

| 字段名 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `id` | `TEXT` | `PRIMARY KEY` | 检查点唯一编号（`ckpt-<uuid>`） |
| `sessionId` | `TEXT` | `NOT NULL` | 所属 AI 会话 ID（建有 `idx_chat_checkpoint_session(sessionId, createdAt DESC)`） |
| `projectId` | `TEXT` | `NOT NULL` | 所属研发项目 ID |
| `turnMessageId` | `TEXT` | `NULL` | 关联的本轮用户消息 ID（保护备份快照为 `NULL`） |
| `label` | `TEXT` | `NOT NULL` | 快照摘要标签（用户消息前 48 字或「回退前自动保护备份」） |
| `workspaceRoot` | `TEXT` | `NOT NULL` | 拍摄快照时的实际工作目录（项目根或独立 Worktree 目录） |
| `treeOid` | `TEXT` | `NOT NULL` | 底层 `git write-tree` 生成的顶层 Git Tree SHA-1/SHA-256 对象哈希 |
| `headOid` | `TEXT` | `NULL` | 拍摄时的 `HEAD` commit 哈希 |
| `branch` | `TEXT` | `NULL` | 拍摄时的分支名（分离 HEAD 时为 `NULL`） |
| `changedCount` | `INTEGER` | `NOT NULL DEFAULT 0` | 拍摄时 `git status --porcelain` 统计的未提交变更文件数 |
| `createdAt` | `INTEGER` | `NOT NULL` | 创建毫秒时间戳（每会话保留最近 30 条，超出自动滚动清理） |

---

## 2. 迁移与回退安全性

- 三张表均采用 `CREATE TABLE IF NOT EXISTS` 与 `CREATE INDEX IF NOT EXISTS`，对存量用户业务数据（`project`、`session`、`message`、`knowledge_*`）零破坏、零列改写。
- 回退策略：两套表均为纯附加辅助表，若回退旧版本二进制，旧版忽略新增表即可正常运行，无任何不可逆结构变更。
