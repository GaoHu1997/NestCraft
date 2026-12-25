# DB-CR196：会话归档与工作区成员数据设计

- 关联：[CR-196](../PRD/CR-196-主菜单折叠工作区与会话归档.md)／[LLD](../LLD/LLD-CR196-主菜单折叠工作区与会话归档实现方案.md)／[STORY-252](../Plan/Story/STORY-252-会话删除归档与归档会话页.md)。
- 状态：**v1.1／v1.2 均已实现（迁移幂等）· 待验收**；v1.1 2026-12-24，v1.2 2026-12-25（用户「授权编码」）。范围仅新增归档表与既有设置键，不修改 `session`、`message` 表结构。
- **v1.2 实现补充（2026-12-24 第三轮反馈，2026-12-25 授权编码并实现）**：归档页默认收起 + 项目下拉/标题关键字筛选 + 展开懒加载每批 20 条，新增「按项目汇总计数（支持标题关键字）」与「按项目/未归属/标题关键字分页查询（offset/limit，返回 items/total/hasMore）」两个只读查询（§5）。**不新增表、字段或索引变更**：两者直接在现有 `session_archive` JOIN `session` 上聚合/分页（沿用既有 `user_session_predicate` 与 `escape_like`），历史/搜索排除归档的语义不变；归档/恢复/删除/分叉/置顶/重命名写入路径未改。

## 1. 实体与表结构

### 1.1 新表 `session_archive`

| 字段 | 类型 | 约束 | 含义 |
| --- | --- | --- | --- |
| `sessionId` | TEXT | PRIMARY KEY | 被归档会话 ID（引用 `session.id` 逻辑关联；不设外键以兼容旧夹具/独立删除清理） |
| `archivedAt` | INTEGER NOT NULL | 毫秒时间戳 | 最近一次归档时刻；重复归档更新该时刻 |

- 索引：`idx_session_archive_archived ON session_archive(archivedAt DESC)`。
- 归档不复制消息、不改 `session.projectId`、不改 `session.updatedAt`、不改 `message`；恢复仅删除归档行，会话原 id/项目归属/消息保持，按原 `updatedAt` 回到原项目排序位置。
- 删除会话（`chat_session_delete` 或归档页永久删除复用）在同一事务内清理对应归档行；孤立归档行因归档列表 `JOIN session` 不显示，且不影响读取。
- 归档会话的查看复用 `chat_session_get`/`chat_messages`（`require_user_session` 不排除归档）；历史列表 `chat_sessions`、`chat_sessions_page` 通过 `active_session_archive_predicate` 仅在归档表存在时追加 `AND NOT EXISTS (SELECT 1 FROM session_archive arch WHERE arch.sessionId = s.id)`，旧单测夹具无该表时 SQL 保持一致。

### 1.2 既有表 `setting_default`（复用，不新增表）

| scope | key | value | 说明 |
| --- | --- | --- | --- |
| `global` | `workspace.projects.v1` | JSON 字符串数组（项目 ID，按加入顺序） | 工作区左侧树展示的项目成员；移除项目仅从数组删除 ID，不删项目/会话。无值/非法按空工作区处理，加载时过滤已不存在的项目 |
| `global` | `ui.mainNav.mode` | `normal` 或 `narrow` | 主菜单形态偏好；无值/非法按 `normal`；普通宽度沿用既有 `usePaneWidth("home","navigation")` 会话偏好 |

## 2. 迁移与回退

- 迁移实现：`src-tauri/src/commands/chat.rs::ensure_session_archive_table`（`CREATE TABLE IF NOT EXISTS ...; CREATE INDEX IF NOT EXISTS ...`），由 `src-tauri/src/db.rs` 数据库初始化迁移序列调用（位于 `migrate_cr065_session_pin` 后）；命令侧写归档前亦会幂等确保表存在。
- 幂等：重复执行安全；旧库升级自动建表，既有会话无归档记录（默认未归档）。
- 备份/回退：仅新增表，回退旧版本无需删表/改表；旧版本忽略归档表，历史查询不再过滤归档（会话仍可读，仅归档隐藏语义失效）。如需彻底回退，可在确认无归档数据依赖后 `DROP TABLE session_archive` 并清除 `setting_default` 中 `workspace.projects.v1` / `ui.mainNav.mode`（可选，不影响会话）。
- 不可逆操作：归档页「永久删除」复用 `chat_session_delete`，物理删除会话与消息并清理归档行，确认框已明确「无法恢复」；其余归档/恢复/移除项目均可逆。

## 3. 权限与查询边界

- 归档/恢复/归档列表/删除均经 `require_user_session`（受管子会话 `agent-*` 与执行绑定子会话按既有规则排除）；归档命令在持 DB 连接后获取 `RUNNING` 锁，运行中会话拒绝归档（「会话运行中，停止后再归档」）；删除命令保留既有运行中拒绝（「会话运行中，先停止再删除」）。
- 归档列表查询 `SELECT {SESSION_COLUMNS}, a.archivedAt FROM session s JOIN session_archive a ON a.sessionId = s.id WHERE {user_session_predicate} ORDER BY a.archivedAt DESC, s.updatedAt DESC, s.id DESC`。
- 迁移/清理中的归档表存在性通过 `sqlite_schema` 判断；不使用动态拼接用户输入，全部参数化。

## 4. 验证

- 新增 `src-tauri/src/commands/chat_cr196_tests.rs`（共 5 项，编译通过）：归档隐藏/恢复原位置/不改消息与 updatedAt/归档列表含 archivedAt；无归档表旧夹具行为保持 + 归档排序与重复幂等；建表幂等；v1.2 新增 `archived_project_summary_counts_by_project_and_title_keyword`（p1/p2/未归属汇总、标题关键字、`%` 字面转义、旧夹具空）与 `archived_sessions_page_filters_paginates_and_reports_has_more`（按 archivedAt 倒序、项目过滤 + limit/offset/hasMore、未归属、标题关键字、越界空页、旧夹具空页）。`cargo check --lib --tests --offline` 通过；本机 `cargo test` 运行时未执行（超时/既有测试二进制环境限制），未宣称通过。
- 前端隔离验证使用浏览器内存 mock 后端模拟 `session_archive`、汇总与分页（不影响本表设计结论），覆盖归档隐藏、恢复、永久删除、分页/汇总/加载更多/重载与通知链路；真实 SQLite 迁移与数据文件未在本次环境实跑。

## 5. v1.2 查询实现（只读，无 schema 变更）

- **按项目汇总** `archived_project_counts_query(conn, keyword)`（命令 `chat_archived_projects(keyword?)`）：
  `SELECT s.projectId, COUNT(*) FROM session s JOIN session_archive a ON a.sessionId = s.id WHERE {user_session_predicate} [AND s.title LIKE ? ESCAPE '\'] GROUP BY s.projectId ORDER BY COUNT(*) DESC, s.projectId ASC`。
  `projectId` 为 `NULL` 表示未归属项目；`keyword` 先 `trim` 并忽略空串，仅匹配 `s.title`（`%{escape_like(kw)}%`）；归档表不存在时返回空列表。归档页用该结果（无关键字与带关键字各一次）得到默认汇总、分组数量与筛选后的可见分组；**2026-12-25 增量调整后设置左栏「归档会话」菜单不显示数量徽标，`SettingsCenter` 不再为徽标调用汇总，`chatArchivedProjects` API 保留供归档页使用**。
- **分页查询** `archived_sessions_page_query(conn, project_id, unassigned_only, keyword, offset, limit)`（命令 `chat_archived_sessions(project_id?, unassigned_only?, keyword?, offset?, limit?) -> ArchivedSessionPage`）：
  - 过滤：`{user_session_predicate}` +（`project_id` 非空 → `AND s.projectId = ?`；否则 `unassigned_only` → `AND s.projectId IS NULL`）+（`keyword` → `AND s.title LIKE ? ESCAPE '\'`）；
  - `total`：同过滤条件 `SELECT COUNT(*) FROM session s JOIN session_archive a ON a.sessionId = s.id WHERE ...`；
  - 列表：`SELECT {SESSION_COLUMNS}, a.archivedAt FROM session s JOIN session_archive a ON a.sessionId = s.id WHERE ... ORDER BY a.archivedAt DESC, s.updatedAt DESC, s.id DESC LIMIT ? OFFSET ?`；
  - 边界：`offset = max(0)`；`limit` 默认 20（`ARCHIVED_PAGE_DEFAULT`）、夹在 `[1, 100]`（`ARCHIVED_PAGE_MAX`）；`hasMore = offset + items.len() < total`；归档表不存在时返回 `{items: [], total: 0, hasMore: false}`；
  - 全部参数化（`rusqlite::types::Value` + `params_from_iter`），`keyword` 经 `escape_like` 处理 `%`/`_`/`\`；`total` 与 `items` 使用同一连接/同一过滤条件，单连接串行读取下保持一致；未新增索引（现有 `idx_session_archive_archived(archivedAt DESC)` 与主键 `session.id` 支撑 JOIN/排序；数据量增长后的性能需真实库验证，见 LLD §9.5 未验证项）。

## 6. 2026-12-25 新增项目入口：无 schema 变更

- 新增项目入口复用现有项目管理创建链路：`api.createProject` → Rust `create_project` 写入既有 `project` 表（`id`、`name`、`kind`、`owner`、`description`、`tags`、`rootUri` 等既有字段与校验），不新增或修改表、字段、索引、约束，不新增迁移。
- 「加入工作区」沿用 `setting_default` 的 `workspace.projects.v1`（JSON 项目 ID 数组）写入，与现有工作区添加/移除项目同一持久化格式；本次仅把新建项目自动追加进该数组并展开/滚动显示，移除仍只修改该数组。
- 移除项目不删除 `project` 行、不修改/删除 `session`/`session_archive`/消息数据；真正删除项目仍只在项目管理中走既有删除流程。
- `create_project` 成功后由前端 `api.invoke` 自动派发 `app:projects-changed`，供项目页与工作区刷新列表，不属于数据持久化变更。
- 验证边界：隔离验证以内存 mock 模拟 `create_project` 与 `pick_project_directory`（`scripts/cr196-harness/mock-ipc.js`），真实 SQLite 写入、目录选择与迁移未在本次环境实跑；无新增 Rust 单测。

## CR-201 增量（2026-12-25，仅需求与设计）：默认项目不进入成员数组

- 关联：[CR-201](../PRD/CR-201-工作区默认项目与模型交互调整.md)／[DB-CR201](DB-CR201-工作区默认项目数据设计.md)。
- 工作区成员仍由 `setting_default` 的 `workspace.projects.v1`（JSON 项目 ID 数组）保存，**只保存普通项目 ID**，不写入 `default`；默认项目由前端从后端 `workspace_default_project` 获取并始终置顶渲染，不依赖该成员数组；无需数据迁移。默认项目下的会话仍写既有 `session`/`session_archive` 表并保留 `projectId='default'`；`project` 表新增固定 `id='default'` 系统记录（无 schema 变更）。
