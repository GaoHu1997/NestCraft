# DB-CR200：项目新会话草稿数据设计

- 状态：**已授权编码并实现（2026-12-25）· 待验收**；2026-12-28 CR-209 增量见 §6（适用范围扩展至默认/办公项目，迁移标记升级 `migration.cr200.v2`）。关联 [CR-200](../PRD/CR-200-未发送新会话草稿生命周期与列表排序.md)、[LLD-CR200](../LLD/LLD-CR200-新会话草稿与列表排序实现方案.md)、[STORY-021 CR-200](../Plan/Story/STORY-021-多会话历史与后台任务.md#cr-200未发送新会话草稿与列表置顶2026-12-25仅需求设计)。本次实现未新增表或改 `session` 表结构：草稿仍存 `setting_default`（scope `project-draft:<projectId>`，key `chat.newSession.v1`）；实际迁移逻辑在 `src-tauri/src/commands/chat_cr200.rs::migrate_cr200`（桌面初始化 `db.rs` recover 路径调用，备份文件 `<数据目录>/backups/cr200-blank-sessions-<ts>.json`，先写临时文件并回读校验再事务清理/迁移；备份失败保留原数据不写标记）；恢复函数 `restore_cr200_backup` 保留迁移标记避免再次清理。真实数据库迁移/备份尚未执行。

## 1. 数据设计结论

- **不新增表、不修改 `session` / `message` 表结构、不新增迁移脚本到代码仓库**（当前仅文档）。未发送新会话不写 `session` 表；项目草稿复用既有 `setting_default(scope, key, value, updatedAt)` 键值表（[db.rs](../../src-tauri/src/db.rs) 建表语句），不污染会话历史、分页、归档、搜索与计数。
- 正式会话首条消息发送后仍写既有 `session` / `message` 表，标题初始化沿用 `chat_title` 既有 `setting_default(scope='session:<id>')` 键，不改其结构。
- 旧空白/旧带草稿未发送会话清理为一次性升级迁移：先产生可校验备份文件，再事务删除/迁移；备份与迁移版本标记复用 `setting_default`（见 §4）。不修改其它会话数据。

## 2. 项目新会话草稿记录（复用 `setting_default`）

| 字段 | 值 |
| --- | --- |
| `scope` | `project-draft:<projectId>`（每个普通项目一行作用域；仅 `projectId` 非空且项目存在的普通项目使用） |
| `key` | `chat.newSession.v1` |
| `value` | UTF-8 JSON（结构见下）；仅当 `text.trim()` 非空或 `refs`/`atts` 非空时存在；空白即删除该行 |
| `updatedAt` | 最后写入毫秒时间戳；同时作为草稿 `revision` 来源（详见 LLD §2.2） |

JSON 结构（版本 1）：

```json
{
  "v": 1,
  "text": "用户尚未发送的正文",
  "refs": [
    { "kind": "file", "objectId": "README.md", "display": "README.md", "libraryId": null, "content": null }
  ],
  "atts": [
    { "name": "截图.png", "mime": "image/png", "byteSize": 12345, "imageBase64": null }
  ],
  "runtime": "platform",
  "cliId": null,
  "providerId": "provider-id",
  "modelId": "model-id",
  "effort": "high",
  "permissionId": "limited",
  "revision": 1760000000000
}
```

字段语义与约束：

| 字段 | 类型/约束 | 含义 |
| --- | --- | --- |
| `v` | 整数，固定 1 | 结构版本；未来变更以新 key 版本或迁移处理，不静默改写旧记录 |
| `text` | 字符串；与现行输入框允许长度一致 | 输入框正文；可为空字符串但此时必须有 refs/atts 才保存 |
| `refs` | `ContextRef[]`（复用 `src/api/index.ts` 现类型：`kind/file/requirement/knowledge/session/command/skill`、`objectId`、`display`、可选 `libraryId`/`content`） | `@` 引用与上下文引用；发送时仍按现行校验归属/可读性 |
| `atts` | `AttachmentMeta[]`（`name`、可选 `mime`/`byteSize`/`imageBase64`） | 附件；图片 `imageBase64` 体积上限编码前按现有输入/设置限额对齐（见 LLD 未决项） |
| `runtime` | `"platform"` 或 `"cli"`，可空 | 草稿选中的运行通道；提升时按现行默认/失效规则处理 |
| `cliId`/`providerId`/`modelId`/`effort` | 可空字符串 | 草稿选中的 CLI/模型/思考档位；提升时校验候选有效性，失效则保持草稿并提示（不静默用默认值替换） |
| `permissionId` | 可空字符串 | 平台权限档位或 CLI 权限值；按现行权限语义校验 |
| `revision` | 整数（毫秒时间戳），每次保存更新 | 发送提升时 CAS 校验，避免多窗口并发发送同一草稿创建两个会话；与行 `updatedAt` 同步 |

约束/操作：

- 读取：`chat_new_draft_get(projectId)` 只读 `scope='project-draft:<projectId>' AND key='chat.newSession.v1'`；无记录/空内容返回 None；JSON 解析失败返回错误、不自动覆盖。禁止读取 Feature 执行/主机绑定/服务器作用域。
- 写入：`chat_new_draft_save(projectId, draft)` 在单连接互斥下事务 `INSERT ... ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value, updatedAt=excluded.updatedAt`；空白（text trim 空且 refs、atts 均空）则 `DELETE` 并返回 None；非空必须完整校验字段后一次写入，失败不写半成品。
- 清除：`chat_new_draft_clear(projectId)` 删除该行（幂等）；提升事务中删除并插入正式 `session` 行/初始化标题，同事务提交。
- 安全/隐私：草稿属于本机用户项目数据，跟随既有数据库存储位置与备份策略；不写日志正文、不进入全局搜索/归档、不发送到外部；附件按现有附件处理规则不额外复制到公开目录。
- 索引：`setting_default` 主键 `(scope, key)` 已满足按项目点查；无需新增索引。

## 3. 正式会话与排序（不改 `session` 结构）

- 提升成功后仍通过既有 `session` 列保存：`id`、`projectId`、`title='新会话'`、`cliId`/`providerId`/`modelId`/`effort`/`runner`/`permissionMode`（取草稿配置或现行默认，经校验）、`draft=''`、`createdAt=updatedAt=now`、`sessionRole='ordinary'`、`featureId=NULL`、`serverId=NULL`。
- `chat_sessions` / `chat_sessions_page` 查询与 `ORDER BY s.pinnedAt DESC, s.updatedAt DESC, s.id DESC` 保持：置顶仍在前，新建会话因 `updatedAt=now` 位于非置顶第一（同毫秒由 id 倒序兜底）；归档/分页过滤不变。
- 历史消息与失败记录持久化、标题初始化/生成、归档/删除/置顶/分叉/重命名等表结构不改；本 CR 不新增会话行字段。

## 4. 旧数据一次性迁移（先备份后自动清理）

### 4.1 迁移版本标记

- `setting_default`：`scope='global'`、`key='migration.cr200.v1'`、`value` JSON：`{ "done": true, "backupPath": "...", "finishedAt": 1760000000000, "removedBlank": N, "migratedDraft": M, "skipped": K }`。
- 成功完成全部步骤后才写入；失败/中止不写标记，下次启动重试。标记存在即跳过（幂等）。备份路径为 `<app data>/backups/cr200-blank-sessions-<timestamp>.json`（实际目录按项目 `storage_layout`/数据目录规范，编码阶段确定并在验证报告记录绝对路径）。

### 4.2 候选选择（只读、保守）

满足全部条件才纳入：

1. `session.projectId IS NOT NULL` 且项目存在；
2. `session.serverId IS NULL`、`session.featureId IS NULL`、`session.sessionRole = 'ordinary'`；
3. 非运行中（以现有 `is_running` / 状态判定）；
4. 无 `message` 行、无 `execution_session_turn` 行；
5. `nativeThreadRef IS NULL`、`nativeConfirmedTurnId IS NULL`、无 worktree 绑定（按现有 `chat_worktree::selected` 语义/字段）；
6. `title IN ('新会话', '待生成任务标题')`；
7. 其它关联（审批/任务/归档/置顶等）不存在或按保守跳过：若存在归档记录/置顶/外部绑定/未知关联引用，记录为 skipped 不清理。

分类：
- **空白类**：`draft` trim 后为空；→ 备份后删除 `session` 行。
- **带草稿类**：`draft` trim 非空；→ 按项目取 `updatedAt DESC, id DESC` 最新一条转换为 §2 项目草稿（映射 `text=draft`、`runtime` 按旧 session 的 `runner`（空按 `cli`）、`cliId/providerId/modelId/effort/permissionMode` 原值，`refs=[]`、`atts=[]`；若现有项目草稿 `updatedAt` 更新则不覆盖，只保留备份）；随后删除该旧会话行（同项目其它较旧带草稿旧会话只进备份，不合并内容，避免猜测用户意图）。

### 4.3 备份文件与校验

- 在删除/迁移任何行之前，单个事务外先读取所有候选完整记录（session 全列 + 分类/是否被选为项目草稿），写入 JSON 备份文件（写到临时文件后原子替换/`fsync`），再重新打开解析校验版本、条目数、每行 id/projectId/draft/updatedAt 与查询结果一致。
- 任一写/读/校验失败：记录明确错误（含路径/原因，不含正文到 UI），不开始删除/迁移事务，不写迁移标记；应用继续以旧数据工作（旧空白仍显示，但新行为生效；下次启动重试迁移）。**禁止“备份失败仍清理”。**
- 备份文件保留策略：至少保留到用户确认迁移结果；后续由既有备份/清理策略管理，不在自动迁移中删除备份。

### 4.4 事务与回退/恢复

- 删除/迁移在单个 `IMMEDIATE` 事务中完成；任何 SQL 失败回滚全部改动，保留原数据与备份；成功后写 `migration.cr200.v1` 标记（可与事务同提交或成功后写入并确认，编码阶段固定顺序并测断电/中断场景）。
- 恢复命令/脚本（编码阶段实现，需单独授权执行）：读取并校验备份文件 → 对备份中每行 `INSERT` 回 `session`（遇到 id 冲突或约束冲突按显式策略报告/跳过，不静默覆盖现有会话）→ 需要时为对应项目恢复旧草稿/清除新草稿（按备份中现项目草稿状态记录处理）→ 不自动重新删除已恢复行；记录恢复结果与路径。验证报告须覆盖「备份→清理→按备份恢复→数据与关键字段一致」。
- 不在本次需求/设计交付执行任何迁移、备份或恢复命令；上述条目作为获编码授权后的实施合同。

## 5. 验证与记录（待编码授权后补充实测）

- 设计阶段：不涉及真实数据库；验证见 [REPORT-CR200-设计验证](../Test/REPORT-CR200-设计验证.md)（仅设计原型）。
- 实现阶段须补：`chat_new_draft_*` 读写/空白删除/非法 JSON 不覆盖、并发保存串行、提升事务 CAS 与单会话、置顶/排序 SQL、迁移分类计数/空白删除/带草稿迁移/备份失败中止/幂等/恢复一致性、以及真实项目隔离与不含 Feature/主机/服务器作用域。未执行前不得记为通过。

## 6. CR-209 增量：适用范围与残余空白清理（2026-12-28）

- 关联 [CR-209](../PRD/CR-209-默认项目与办公项目纳入新会话草稿.md)、[LLD-CR200 §7](../LLD/LLD-CR200-新会话草稿与列表排序实现方案.md#7-cr-209-增量默认项目与办公项目纳入草稿生命周期2026-12-28)；用户 2026-12-28「确认修复」授权。
- **数据模型不变**：仍复用 `setting_default`（`scope='project-draft:<projectId>'`、`key='chat.newSession.v1'`）保存默认项目与 `work` 办公项目的未发送新会话草稿；不新增表/字段/索引，不改 `session` 表结构，不改 JSON 字段或边界值。默认项目 `projectId='default'`、办公项目 `projectId` 均按原键存储，工作区与项目 AI 工作台共享同一行草稿。
- **迁移版本衔接**：迁移完成标记由 `migration.cr200.v1` 升级为 `migration.cr200.v2`（`setting_default` `scope='global'`、`key='migration.cr200.v2'`，value JSON 结构沿用 `{done,version,finishedAt,backupPath,removedBlank,migratedDraft,skipped}`）。`migrate_cr200` 只检查 v2 标记：已有 v1 标记（CR-200 首轮清理）不阻止本次执行；v1 标记与历史备份保留不改写。未写入 v2 的数据根在下次启动时按既有 `collect_migration_candidates` 规则执行一次清理；候选条件不按 `project.type` 过滤，因此会覆盖旧路径在 `default` / `work` 项目产生的空白「新会话」行。
- **清理范围与安全**：候选条件沿用 §4.2（普通项目会话、`serverId`/`featureId` 为空、`sessionRole='ordinary'`、无 `message`/`execution_session_turn`、无原生线程/确认轮、非运行中、无 worktree/归档/置顶、标题为「新会话」/「待生成任务标题」）；空白行备份后删除，带草稿行按项目迁移为项目草稿（已有较新项目草稿不覆盖）后删除旧行。备份文件沿用 `<数据目录>/backups/cr200-blank-sessions-<timestamp>.json` 前缀，先写临时文件/回读校验，备份失败中止不删数据不写标记，成功清理/迁移在 `IMMEDIATE` 事务中完成并写 v2 标记，重复启动幂等；`chat_restore_cr200_backup` 恢复后保持 v2 标记避免再次清理。
- 验证记录：Rust 单测更新迁移标记断言并新增「v1 已完成仍执行 v2 清理残余空白」用例（编译检查通过，本机定向运行时链接超时未执行）；真实用户数据库迁移/备份执行未自动进行；`node scripts/verify-cr200-software.mjs` 35/35 通过（默认/办公项目草稿与提升，不涉及真实 SQLite 迁移）。结果见 [REPORT-CR209-默认项目办公项目草稿修复验证](../Test/REPORT-CR209-默认项目办公项目草稿修复验证.md)。
