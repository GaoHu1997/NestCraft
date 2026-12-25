# DB-CR201：工作区默认项目数据设计

- **状态**：设计中／仅需求与设计（2026-12-25）；**未修改数据库、未执行任何迁移或写入**。关联 [CR-201](../PRD/CR-201-工作区默认项目与模型交互调整.md)、[STORY-251 CR-201](../Plan/Story/STORY-251-工作区多项目会话树.md#cr-201默认项目2026-12-25仅需求设计)、[LLD-CR201](../LLD/LLD-CR201-默认项目与模型交互实现方案.md)、[LLD-CR081](../LLD/LLD-CR081-本地数据统一存储.md)。
- **范围**：仅部分 A（工作区默认项目）涉及持久化；部分 B（模型检测）与部分 C（模型路由/选择器）**无表结构、索引、迁移变更**（模型检测沿用无历史写入；路由状态接口只读计算；路由配置仍存既有 `route_config`）。

## 1. 数据模型（复用既有表/设置）

### 1.1 `project` 表新增一条系统记录（无 schema 变更）

现有 `project` 表字段沿用（`id, name, type, rootUri, icon, iconColor, createdAt, updatedAt, owner, description, tagsJson`），不新增列、不新增索引；系统默认项目以固定主键 `id='default'` 标识：

| 字段 | 值 | 说明 |
| --- | --- | --- |
| `id` | `default` | 保留标识；普通项目创建禁止使用；取消/归档不复用 |
| `name` | `默认项目` | 固定名称；不可在项目编辑中修改 |
| `type`（kind） | `work` | 复用既有项目类型推导；图标单独指定为 `sparkles` |
| `rootUri` | `storage_layout::category("default-project")` 返回的绝对路径 | 默认 `<安装目录>/data/default-project`；自定义数据根时为 `<数据根>/default-project`；每次启动/接口调用同步为当前生效根 |
| `icon` | `sparkles` | 命中既有 50 图标白名单（CR-051） |
| `iconColor` | `blue` | 命中既有 10 色卡白名单（对应主色浅底，与设计稿一致） |
| `createdAt` / `updatedAt` | 首次创建时的 `now_ms()` | 后续同步不改 `createdAt`，`updatedAt` 可选不变（避免列表顺序抖动） |
| `owner` | 空串 | 未设置 |
| `description` | 系统默认项目，用于临时任务；文件保存在数据目录 default-project 下 | 仅记录用途 |
| `tagsJson` | `[]` | 无标签 |

- **不属于** `workspace.projects.v1` 成员数组（`setting_default`）：默认项目始终显示，成员数组只保存普通项目 ID；不执行现有成员数据迁移。
- **不属于**项目管理列表：`list_projects` 查询条件增加 `id <> 'default'`（既有排序/筛选/统计保持），因此项目管理页、添加项目候选、主菜单计数、项目选择器均不含默认项目。
- **会话关联**：默认项目下的会话仍在 `session.projectId='default'`（既有外键/关联语义不变，无新增表）；归档 `session_archive` 按既有 `projectId` 记录。归档分组查询若返回 `default`，界面映射为「默认项目」。

### 1.2 存储分类目录 `default-project/`

- `storage_layout::CATEGORIES` 追加 `"default-project"`；数据根为 `<root>` 时目录 `<root>/default-project`。
- 目录用途：默认项目临时任务文件（项目 `rootUri`）；不与 `knowledge/`、`db/`、`chat/`、`office/` 等混用。
- 数据根切换：沿用 CR-081 启动迁移（`migrate_on_startup`）；`default-project` 按既有目录合并规则迁移（逐文件：目标不存在复制、已存在跳过，不覆盖、不删除源），并把默认项目记录的 `rootUri` 同步为新根。若编码时评估临时文件可能较大，可按 CR-081 后台续传机制安排（不得改变不覆盖与幂等语义），在实现报告记录最终归类。

## 2. 初始化与更新规则（幂等）

`ensure_default_project(conn, root)`（建议位于 `projects.rs`，启动 `db::init` 后及 `workspace_default_project` 命令内调用）：

1. 调 `storage_layout::category("default-project")` 确保目录存在（幂等；失败返回存储错误并记录日志，不阻断其它启动步骤）。
2. 查 `project` 是否存在 `id='default'`：
   - 不存在 → `INSERT INTO project (...) VALUES ('default','默认项目','work',<abs path>,'sparkles','blue',now,now,'',<description>,'[]')`；
   - 存在 → `UPDATE project SET name='默认项目', rootUri=<abs path>, type='work', icon=COALESCE(icon,'sparkles') ...`（仅同步系统固定/路径字段；不修改会话数据、不清空 `owner/description/tags`；`icon/iconColor` 若为空则补默认，否则保留）；
3. 重复执行结果一致；不移动/复制任何普通项目文件，不改动 `workspace.projects.v1` 或其它 `setting_default` 值。

**约束**：
- `create_project` 拒绝 `id='default'`（明确错误提示）。
- `update_project`、`delete_project` 对 `id='default'` 返回错误「默认项目为系统内置，不能修改/删除」。
- 工作区移除仅改前端/既有 `workspace.projects.v1`，不改 `project` 行；默认项目无移除入口，前端与服务端逻辑均防御（成员数组过滤掉 `default`）。
- 损坏/缺失回退：若默认项目目录丢失，下次 `ensure` 重建空目录；若 `project` 行丢失，重新插入并在下一次会话查询中恢复可用（已有会话若 `projectId='default'` 仍能归属）；不删任何既有数据。

## 3. 迁移、备份与回退

- **无 Schema 迁移**：不建表/改列/加索引；仅启动 ensure 写入 1 行记录与创建目录。
- **备份**：数据文件均在既有数据根（CR-081 备份/迁出机制覆盖）；若正式实现提供数据根切换/备份步骤，`default-project/` 随根目录一起备份。
- **回退**：停止 ensure 调用并删除 `project` 中 `id='default'` 行与 `default-project/` 目录可回到改动前；若默认项目下已产生会话，回退前应导出/保留会话并说明其将不再显示（不自动删除会话记录）。回退步骤写入实现时的发布/恢复文档。
- **不迁移旧数据**：不把既有项目文件搬入 `default-project/`；不合并既有会话。

## 4. 验证计划与边界

- Rust 单测（编码后编译并尽量运行）：空库首次 ensure 插入一条、重复调用幂等、`rootUri` 随数据根变化更新、`list_projects` 排除 default、`create/update/delete` 拒绝保留 ID、`storage_layout::CATEGORIES` 含 `default-project` 及切换根时合并不覆盖的既有测试补充。
- 真实 Tauri/WebView2、真实 SQLite 写入/目录创建、数据根切换迁移、归档分组 `default` 显示与用户验收均**未执行**；当前仅设计，无任何数据库写入。

## 5. 实现结果（2026-12-25，获用户「授权编码」后 · FEAT-021／STORY-251 WP-201-A）

- **Schema 核对**：无 schema、迁移脚本、`SCHEMA_VERSION` 或索引变更；未修改 `src-tauri/src/db.rs` 迁移逻辑。`project` 表固定行按既有列写入，不新增列；`session`/`session_archive` 沿用既有 `projectId` 关联，无新表/第二套会话存储。
- **代码位置**：
  - `src-tauri/src/commands/projects.rs`：`DEFAULT_PROJECT_ID = "default"`；`ensure_default_project(conn, data_root)` 幂等创建 `<数据根>/default-project` 目录（`storage_layout::DEFAULT_PROJECT_CATEGORY`）并插入/同步固定记录（`name='默认项目'`、`type='work'`、`rootUri=<当前数据根>/default-project`、`icon='sparkles'`、`iconColor='blue'`、`owner=''`、`description='系统默认项目，用于临时任务；文件保存在数据目录 default-project/'`、`tagsJson='[]'`；已存在时保留 `createdAt/updatedAt/owner/description/tags` 与非空图标/色卡）；`workspace_default_project()` Tauri 命令；`list_projects_inner` 以 `WHERE id <> 'default'` 排除默认项目；`resolve_project_id` 拒绝创建 `default`；`update_project_inner`/`delete_project_inner` 对 `default` 返回「默认项目为系统内置，不能修改/删除」。
  - `src-tauri/src/lib.rs`：setup 中 `db::init(&db_path)?` 之后调用一次 `ensure_default_project(conn, &dir)`，失败仅 `eprintln!("[CR-201] 默认项目初始化失败：{error}")`，不阻断启动；`generate_handler!` 注册 `workspace_default_project`。
  - `src-tauri/src/storage_layout.rs`：`DEFAULT_PROJECT_CATEGORY = "default-project"`，`CATEGORIES` 追加该分类；启动建目录与 `migrate_on_startup` 逐文件合并自动覆盖。
  - 前端：`src/modules/workspace/WorkspaceHome.tsx` 通过 `workspace_default_project` 读取默认项目（失败降级常量），不写入 `workspace.projects.v1`；`workspace.projects.v1` 仅保存普通项目 ID；默认项目下的会话通过既有 `chat_session_create` 以 `projectId='default'` 写入 `session` 表，归档沿用 `session_archive.projectId='default'`；`src/modules/settings/SettingsArchive.tsx` 将 `default` 分组/下拉/恢复提示映射为「默认项目」且视为始终在工作区。
- **验证**：编写 Rust 单测 7 个（`projects.rs` 5 个：插入固定记录与目录、幂等与 rootUri 同步/固定字段保留、`list_projects` 排除 default、保留 ID 拒绝创建/修改/删除、普通项目删除不波及默认项目；`storage_layout.rs` 2 个：分类登记、迁移合并默认项目目录且不覆盖/幂等）；`cargo check --lib --offline` 通过（含上述生产代码）；`cargo test --lib --offline --no-run` 因并行 CR-200 测试文件（`chat_cr130_tests.rs:140` E0425、`chat_cr200_tests.rs:266` E0507）编译失败未生成测试二进制，**Rust 单测未执行**，不计通过。隔离软件验证 `node scripts/verify-cr201-workspace-software.mjs` **29/29、11 图、0 页面异常**（mock 下验证 `list_projects` 排除 default、`workspace_default_project` 返回固定记录、默认项目会话创建/归档/删除与归档页映射；非真实 SQLite）。详见 [REPORT-CR201-工作区软件实现验证](../Test/REPORT-CR201-工作区软件实现验证.md)。
- **未执行/未验证**：真实 SQLite 建行与 `<数据根>/default-project` 目录创建、自定义数据根切换迁移、旧库升级、归档页真实数据查询与用户验收。回退策略沿用 §3（停止 ensure、删除 `id='default'` 行与目录；本次未执行任何真实写入或迁移）。
