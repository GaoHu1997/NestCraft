# DB-CR193：模型检测三题指纹历史数据设计（已撤销）

- 状态：**已撤销（2026-12-24 v4）**——用户「历史记录删除，不需要了」后，模型检测不再写历史、不再建表；`migrate_cr193_model_detect` 与 `model_detect_history_list` 已从代码移除。既有数据库里若曾创建 `model_detect_history` 表则成为未使用的孤立表，不删数据、不再读写。以下内容仅保留为历史设计记录。
- 关联：[CR-193](../PRD/CR-193-模型检测改为三题整数指纹比对.md) · [LLD-CR193](../LLD/LLD-CR193-模型检测三题整数指纹实现方案.md) · STORY-247
- 变更：新增表 `model_detect_history`（`src-tauri/src/db.rs` → `migrate_cr193_model_detect`，`CREATE TABLE IF NOT EXISTS`，启动时幂等执行）。

## 表结构

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | TEXT PRIMARY KEY | 历史记录 ID（`mdt…`） |
| `providerId` / `providerName` | TEXT | 检测时的供应商 ID 与名称 |
| `modelId` / `modelDisplayName` | TEXT | 检测时的模型 ID 与显示名 |
| `protocol` | TEXT | 当次请求协议（openai / anthropic 等） |
| `state` | TEXT | `complete` / `partial` / `not_model` / `failed` / `cancelled` |
| `topName` | TEXT | 第一候选模型名（无候选为空串） |
| `topProbability` | REAL NULL | 第一候选库内概率（仅 complete 有值） |
| `validSamples` | INTEGER | 有效样本数 0–3 |
| `durationMs` | INTEGER | 总耗时 |
| `resultJson` | TEXT | 完整 `DetectReport`：`samples`（含题面、状态、有效整数、门槛、最小数字、耗时、错误原因）与 `candidates`（81 个库内身份、familyName、rankScore、probability）等 |
| `createdAt` | INTEGER | 创建毫秒时间戳 |

- 索引：`idx_model_detect_history_created ON model_detect_history(createdAt DESC)`。
- 保留策略：每次写入后删除超出最近 10 条的旧记录（与 CR-058 旧表一致）。
- 隔离与兼容：旧 `model_probe_history` 表与旧 20 针记录不删除、不改写；模型检测页只读 `model_detect_history`，旧记录不展示。报告 JSON 不保存密钥、请求头值、原始响应正文或客户端身份。
- 迁移回退：表为新增，回退应用版本无需删表，旧版本忽略该表即可。
