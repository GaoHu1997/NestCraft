# DB-CR226：模型检测历史记录数据设计

- 状态：**已授权编码并实现 · 待验收**（2026-12-30）。
- 关联：[CR-226](../PRD/CR-226-设置导航名称与模型检测结果及历史记录调整.md) · [STORY-247](../Plan/Story/STORY-247-模型检测三题整数指纹重设计.md#cr226) · [LLD-CR226](../LLD/LLD-CR226-设置导航名称与模型检测结果及历史记录调整实现方案.md)。
- 替代关系：恢复 CR-193 v4 撤销的检测历史存储，保留策略由旧设计「最近 10 条」改为 **最近 20 条**；表名与列结构与 CR-193 v1（`docs/DB/DB-CR193-模型检测三题指纹历史数据设计.md`，历史记录）保持一致，便于复用旧库已有表与旧行；不新建第二张检测历史表。

## 1. 表：`model_detect_history`（复用/补建）

位置：应用数据库 `workbench.db`；`src-tauri/src/db.rs` → `migrate_cr226_model_detect_history()`，`CREATE TABLE IF NOT EXISTS`，幂等；`SCHEMA_VERSION` 7 → 8（既有 v7 库启动时执行一次迁移补建表；已有同名旧表的库保持原表结构与数据）。

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | TEXT PRIMARY KEY | 记录 ID。新记录为 `mdt_<runId>`（前端每次检测生成 UUID；单题重试/更换题重测复用同一 runId，因此更新同一行）；旧 CR-193 v1 行保留原 `mdt…` 随机 ID |
| `providerId` | TEXT NOT NULL | 检测时选择的供应商 ID（仅引用，不存密钥） |
| `providerName` | TEXT NOT NULL | 供应商名称快照（改名后历史仍显示当时名称） |
| `modelId` | TEXT NOT NULL | 检测目标模型 ID |
| `modelDisplayName` | TEXT NOT NULL | 模型显示名快照（回显与历史列表展示用） |
| `protocol` | TEXT NOT NULL | 当次协议（openai / anthropic / …） |
| `state` | TEXT NOT NULL | 报告状态：`complete` / `partial` / `not_model` / `failed` / `cancelled` |
| `topName` | TEXT NOT NULL | 第一候选模型名；无候选为空串 |
| `topProbability` | REAL NULL | 第一候选库内相对概率 0..1（仅 complete 有值，否则 NULL） |
| `validSamples` | INTEGER NOT NULL | 有效样本数 0–3 |
| `durationMs` | INTEGER NOT NULL | 检测总耗时（毫秒） |
| `resultJson` | TEXT NOT NULL | 完整 `DetectReport` JSON 快照（含 `historyId`、供应商/模型快照、state、validSamples、durationMs、libraryCount、challengeVersion、`samples`（题面、语言、要求数量、状态、有效整数、门槛、最小数字、耗时、错误文本/HTTP 状态码）、`candidates`（全部库内候选：modelId、name、family、familyName、rankScore、probability）、note、reference、createdAt）。不含密钥、请求头、原始响应正文或客户端身份 |
| `createdAt` | INTEGER NOT NULL | 首次写入毫秒时间戳（列表按此倒序；重试更新不改变） |

索引：`CREATE INDEX IF NOT EXISTS idx_model_detect_history_created ON model_detect_history(createdAt DESC)`。

## 2. 写入策略

- `model_detect_run` 成功返回报告后插入（`ON CONFLICT(id) DO UPDATE`，保留原 `createdAt`）；`model_detect_retry` 与 `model_detect_match`（2026-12-30 追加的「重新匹配」，只用内存会话已取到的样本重算）返回报告后按同一 `id` 更新（先 UPDATE，缺行时 INSERT）。单次检测内多次单题重试或重新匹配仍只有 1 条记录，`createdAt` 不变。
- 事务内插入/更新后执行剪枝：`DELETE FROM model_detect_history WHERE id NOT IN (SELECT id FROM model_detect_history ORDER BY createdAt DESC, rowid DESC LIMIT 20)`，全表最多保留最近 20 条。
- 写入失败（数据库不可用等）：仅写内部日志 `eprintln!`（不含报告正文与密钥），不阻断检测结果返回与展示；下次成功检测继续正常写入。
- 检测失败且没有返回报告（如选密钥不可读、请求异常抛错）：不产生记录。返回了报告但状态为 `failed` / `cancelled` / `not_model` / `partial` 的检测仍记录一条，可回看。
- 旧表兼容：CR-193 v1 遗留的旧行（`resultJson` 同为完整报告结构）自然参与列表与回看，按 20 条窗口保留或随新写入被剪枝；不单独迁移或改写旧行。

## 3. 读取

- `model_detect_history_list(limit?)`：只读摘要列（id、providerId、providerName、modelId、modelDisplayName、state、topName、topProbability、validSamples、durationMs、createdAt），`ORDER BY createdAt DESC, rowid DESC LIMIT ?`，limit 默认 20、夹取 1..=20；不返回 `resultJson`，避免浮层一次传输完整报告。
- `model_detect_history_get(id)`：按主键读 `id, createdAt, resultJson` 并解析返回 `{ id, createdAt, report }`；查无或内容损坏返回固定中文错误。
- 权限边界：仅本机应用数据库、仅当前用户；不含跨用户数据或密钥；回看只读，不提供写/删/清空命令（剪枝在写入事务内部完成）。

## 4. 迁移、备份与回退

- 迁移顺序：应用启动 `db::init` → `PRAGMA user_version < SCHEMA_VERSION` → `migrate()` 内 `migrate_cr226_model_detect_history`（`CREATE TABLE IF NOT EXISTS` + 索引）→ `PRAGMA user_version = 8`。全部幂等，无数据回填、无破坏性操作。
- 对已有旧表的库：`CREATE TABLE IF NOT EXISTS` 不改变旧表；结构与本次读写字段一致。
- 回退：直接回退应用版本即可，旧版本忽略该表；无需删表或恢复数据。应用内不提供清空入口；如需手工清理，可在应用关闭后删除 `model_detect_history` 表行（不影响其它表与旧 20 针 `model_probe_history`）。
- 旧 20 针 `model_probe_history` 表与既有记录不删除、不改写、不在模型检测页展示。

## 5. 验证

- 软件隔离验证用合成 `__ipc` 模拟历史列表/详情；Rust 侧新增历史存储单测（插入、同 id 更新不新增、超 20 条剪枝、列表倒序与 limit 夹取、get 命中/不存在、非法 JSON 报错），实际运行结果与未验证边界见 [验证报告](../Test/REPORT-CR226-软件实现验证.md)。
- 真实应用数据库迁移（v7→v8）、重启后历史仍在的真实 SQLite 验证未由隔离脚本替代，如未执行将在报告标注未验证。
