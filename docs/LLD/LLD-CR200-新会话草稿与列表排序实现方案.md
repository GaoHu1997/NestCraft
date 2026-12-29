# LLD-CR200：未发送新会话草稿与列表排序实现方案

- 状态：**已授权编码并实现（2026-12-25）· 设计验证 54/54、隔离软件验证 22/22（含 CR-202）· 待验收；前端 `npx tsc --noEmit` 通过；后端 `cargo check --lib --offline` 通过，`NESTCRAFT_TEST_MANIFEST=1 cargo test --lib cr200_tests --offline` 运行 10 项 9 通过、1 失败（唯一失败为测试夹具顺序错误：先 `VACUUM INTO` 后保存草稿），已修正夹具顺序，按用户「不再编译」收口指示未再复跑；真实桌面/数据库未验证**；关联需求 [CR-200](../PRD/CR-200-未发送新会话草稿生命周期与列表排序.md)、验收标准单源 [STORY-021 CR-200 AC-STORY-021-CR200-01～10](../Plan/Story/STORY-021-多会话历史与后台任务.md#cr-200未发送新会话草稿与列表置顶2026-12-25仅需求设计)（工作区联动 [STORY-251](../Plan/Story/STORY-251-工作区多项目会话树.md)）、设计 [UI-CR200-v1](../UI/文档/UI-CR200-新会话草稿与列表排序设计.md)、数据 [DB-CR200](../DB/DB-CR200-项目新会话草稿数据设计.md)。同批按用户追加要求实现 [CR-202](../PRD/CR-202-已读会话不显示灰点仅未读显示状态点.md)（已读不显示灰点、仅未读显示状态点）；未修改依赖/构建产物、未打包/未发布，真实 Tauri/WebView2、真实 SQLite 迁移/备份与用户验收未执行。
- 实际实现（2026-12-25）：后端 `src-tauri/src/commands/chat_cr200.rs`（`NewSessionDraft`、`chat_new_draft_get/save/clear`、`chat_session_promote_draft` IMMEDIATE 事务 + revision CAS、`migrate_cr200` 备份校验后清理/迁移、`restore_cr200_backup`），`chat.rs` 移除 CR-124 普通项目空白会话复用并导出命令，`db.rs` 桌面 `init_connection(recover=true)` 调用迁移（失败只记日志保留旧数据），`lib.rs` 注册 5 个命令；`chat_cr200_tests.rs` 10 项测试（首轮运行 9 通过、1 失败：`cr200_promote_two_concurrent_revisions_only_one_wins` 夹具先 `VACUUM INTO` 后存草稿导致副本无草稿；已改为先存草稿再复制，未复跑）。前端 `ChatPanel.tsx` 草稿态/草稿保存恢复/配置更新/发送前 flush/提升/草稿不落历史/空项目草稿 welcome；`api/index.ts` 新 API；`WorkspaceHome.tsx` 草稿态树同步与置顶排序；并发 CR-201 默认项目改动保留。
- 并行边界：本方案涉及 FEAT-011／STORY-021 与 FEAT-021／STORY-251 的共享会话呈现，按单特性执行要求须作为一个工作包由同一执行会话实现同一 CR；不得与其它 Feature 编码混在同一执行会话。禁止同时修改 `ChatPanel.tsx`、`WorkspaceHome.tsx`、`chat.rs` 的其它进行中变更；编码前先核对工作区已有未提交改动。

## 1. 当前实现（只读核查事实）与受影响模块

| 模块 | 现状事实 | 本 CR 影响 |
| --- | --- | --- |
| `src-tauri/src/commands/chat.rs` `chat_session_create` / `create_or_reuse_session` / `reusable_project_draft` | 点击新会话即插入 `session` 行（`title='新会话'`）；`reusable_project_draft` 按同项目无消息/无执行轮/无原生线程等条件复用已持久化空白会话（按 `length(draft)>0` 优先） | 普通项目新会话不再调用立即建行；草稿存独立项目草稿存储；首条消息发送时提升为正式会话并仅创建一行；删除/绕过 `reusable_project_draft` 对新会话的旧行为（旧会话清理另见迁移） |
| `src-tauri/src/commands/chat.rs` `chat_sessions` / `chat_sessions_page` | 未归档会话按 `pinnedAt DESC, updatedAt DESC, id DESC` 返回；新会话立即成为历史行并受该排序 | 未发送草稿不写入 `session`，不在结果中；正式会话提升时 `updatedAt=now` 自然位于非置顶最前（置顶仍优先）；分页/搜索/归档过滤保持 |
| `src/modules/chat/ChatPanel.tsx` | `drafts` 内存 Map（`${scope}:${id ?? "new"}`）、`draftVersions`、`persistDraft`（`chat_session_update` 800ms 防抖）、`createSession`/`newSession` 立即调用 `chatSessionCreate` 并插入 `sessions`、`onDraftChange`、`startSend`/`performSend` | 新会话改进入草稿态（`cur=null`）并读写项目草稿；`newSession` 不调用创建；`onDraftChange` 同步项目草稿（空白清除）；`startSend` 校验通过后调用提升；历史列表不插入草稿行；当前会话为 null 时显示草稿欢迎态与恢复的草稿/配置 |
| `src/modules/chat/ChatPanel.tsx` 配置区 | `runtimeDraft` 为 React 内存状态；`ModelPicker`/CLI/权限值来自 `cur` 或草稿内存 | 草稿态选中运行通道/CLI/模型/思考/权限纳入项目草稿持久化；进入草稿态回填；发送提升使用草稿配置 |
| `src/modules/chat/Composer.tsx` / `sendDraftState.ts` | 正文由 `ChatPanel` 管理，引用/附件（`refs`/`atts`）存内存 `Map`，键为 `${scope}:${sid ?? "new"}`；`AttachmentMeta` 可含 `imageBase64` | 草稿态正文/引用/附件一并随项目草稿持久化/恢复；既有真实会话的 `session.draft` 与 `sendDraftState` 发送幂等/CAS 保持；依赖恢复后的 scope key 与发送移稿流程 |
| `src/modules/chat/ChatPanel.tsx` 选择/同步 | 项目加载后自动选中 `items[0]`；`newSession` 创建会话并插入列表；`onChatSessionsChanged` 重读列表；`WorkspaceHome` 以 `controller.currentId` 同步选中 | 草稿态 `currentId=null`、`sessions` 不含草稿行；已有正式会话的项目打开仍自动选最近会话；进入草稿态时清除选中并保留树/列表原行；提升后正式会话成为当前会话并刷新两处 |
| `src/modules/workspace/WorkspaceHome.tsx` | `sortSessions` 置顶优先后 `updatedAt` 倒序；项目 `+` 调用 `controller.newSession()`；树按 `sessionsByProject` 渲染并计算计数；当前选中按 `controller.currentId` | 项目 `+` 进入草稿态（不新增树行/不改计数）；列表中原会话保留、无选中；提升后新行插入该项目的非置顶第一并刷新计数/折叠；草稿态恢复由共享 `ChatPanel` 控制器负责 |
| `src/modules/workbench/Workbench.tsx` | 左栏历史 `onNew={controller.newSession}`，历史行由 `controller` 驱动 | 复用同一控制器行为；草稿态不插入历史行，标题区显示草稿欢迎态 |
| `src-tauri/src/db.rs` / `command_chat_title.rs`（语义标题） | 普通会话创建时初始化标题任务；`session` 表存 `draft` | 提升创建的正式会话仍走既有标题初始化；新增项目草稿存储于 `setting_default`（见 DB-CR200）；不改 `session` 表结构 |
| `src-tauri/src/commands/chat_cr196_tests.rs` / 任务标题等 | 既有历史/归档/计数/标题规则 | 仅调整新会话创建时机与草稿来源；历史归档/删除/分页/搜索不回归 |

## 2. 选定方案与核心流程

### 2.1 项目草稿态（前端状态机）

明确两个与某项目关联的输入作用域：

- `session:<sessionId>`：已有正式会话的草稿与配置（保持现行 `ChatPanel` 逻辑、`session.draft`）。
- `project-new:<projectId>`：项目未发送新会话草稿（本 CR 新增，跨入口/跨窗口共享）：

| 状态 | 进入条件 | 会话区/列表表现 | 草稿存储 |
| --- | --- | --- | --- |
| 普通会话态 | 打开已有会话 / 提升后 | 当前会话正常显示；左栏/工作区树含历史行 | 正式会话草稿仍存 `session.draft` |
| 项目草稿态 `draftActive` | 项目无正式会话时的初始空态，或用户点击任一「新会话」入口 | `cur=null`，会话区显示草稿欢迎态与输入区，标题「新会话」/项目·草稿；项目历史与工作区树不新增行、不计数、不选中任何历史行 | 正文/引用/附件/配置由 `project-new:<projectId>` 保存；空白时不写 |
| 提升中 | 草稿态发送首条消息并通过校验，等待创建/消息持久化 | 保持草稿态直到创建成功；禁止重复发送（现有 `sendLock` + 单飞） | 成功后清除项目草稿；失败按 2.4 恢复 |
| 提升后正式会话态 | 首条消息创建成功并持久化 | 正式会话成为当前会话，插入历史与工作区树非置顶第一；计数 +1；标题「新会话」待生成 | 项目草稿清除 |

规则补充：
- `newSession` 不再调用 `chatSessionCreate`，不插入 `sessions` 行/不增加 `sessionsPage.total`/不改变工作区项目计数。进入草稿态时：
  1. `saveDraftNow()` 保存当前正式会话草稿（维持现行行为）；
  2. `setCurrent(null, ...)` 清当前选中，`currentIdRef.current=null`；
  3. 读取项目草稿（后端 `chat_new_draft_get` 或本地缓存 + 后端校验），恢复正文到 `draft`、引用/附件到 Composer 作用域、配置值到运行时/模型/思考/权限显示状态；
  4. 历史列表与工作区树保持原行，只是不选中（工作区 `selectedSessionId=null`，按空选中态显示但保留树数据）。项目没有任何正式会话时左栏空态/树「暂无会话」仍显示，`+` 可进入草稿态。
- 已有真实会话的项目打开时仍自动选中 `items[0]`（现行逻辑），不强制进入草稿态；若项目无会话，打开即处于空草稿态（`cur=null`），加载并展示该项目已有项目草稿（若有）。
- 草稿态离开：
  - `saveDraftNow()` / 离开清理时检查当前草稿是否有内容（text trim 非空，或 refs 非空，或 atts 非空）。无内容 → 调用 `chat_new_draft_clear(projectId)` 删除项目草稿（若不存在无操作），不写任何会话行；有内容 → 序列化为 `NewSessionDraft` 持久化保存（防抖 + 失焦/切换前落盘，串行 Promise 保证顺序），不创建会话行。
  - 切换项目/页面/关闭 ChatPanel 的 cleanup 必须执行上述保存/清除（保持现有 `saveDraftNow` 调用点，扩展为保存/清除项目草稿）；组件卸载不丢草稿；应用重启后从后端恢复。
- 草稿态输入变更：`onDraftChange`、Composer `setComposerDraft`（引用/附件）、配置变更（runtime/CLI/模型/思考/权限）触发项目草稿防抖保存；只保存内容与配置，不写 `session`。`scopeKey` 仍可用 `${scope}:new` 给 Composer 交互，但其内容需与项目草稿双向同步/初始化，避免与真实会话冲突。
- 单项目唯一草稿：`project-new:<projectId>` 为唯一键；同项目多入口/多窗口共享；前端单飞 + 后端串行事务/行级键防并发创建重复草稿；跨项目 key 隔离。

### 2.2 草稿数据与后端接口

复用 `setting_default(scope,key,value,updatedAt)`，不新增表；具体结构见 [DB-CR200](../DB/DB-CR200-项目新会话草稿数据设计.md)。新增/扩展命令（命名在编码阶段按现有注册规范确定）：

1. `chat_new_draft_get(project_id) -> Result<Option<NewSessionDraft>, String>`
   - 读取 `project-draft:<projectId>` / `chat.newSession.v1`；无记录返回 `None`；空文本且无引用/附件视为无草稿；JSON 损坏返回明确错误（不静默覆盖，前端保留本地不一致提示/空态并允许用户重新输入；实现需记录）。仅允许普通项目作用域（`projectId` 非空），不读取执行/服务器会话作用域。
2. `chat_new_draft_save(project_id, draft: NewSessionDraft) -> Result<Option<i64>, String>`（返回 revision/updatedAt）
   - 校验 `projectId` 存在且为普通项目任务范围；对 `text`、`refs`、`atts`、`runtime/cliId/providerId/modelId/effort/permissionId` 做与现有发送/配置一致的类型/长度边界校验（具体上限需编码前与附件/设置现有配额对齐并写入 DB/LLD 增量）；若 `text.trim()` 为空且 refs/atts 均为空则删除该行并返回 `None`；否则在一个 `INSERT ... ON CONFLICT DO UPDATE` 中写入 JSON、`updatedAt=now`，作为新的 `revision`。空值/无效 projectId 返回错误不写半成品。
   - 单连接互斥下自然串行；`updatedAt/revision` 用于并发发送提升的 CAS（见 2.3）。
3. `chat_new_draft_clear(project_id) -> Result<(), String>`
   - 删除该项目草稿行（幂等）；仅用于空白丢弃、取消草稿或提升后清理的幂等补偿。
4. 正式会话提升（修改既有 `chat_session_create` 或新增 `chat_session_promote_from_draft`，编码阶段定稿）：
   - 输入：`projectId`、客户端持草稿 `revision`（可选/必填二选一，推荐必填以支持并发 CAS）、发送所需且已校验的配置（若客户端未传则后端从项目草稿读取）。
   - 在一个 `IMMEDIATE` SQLite 事务中：读取并校验该项目草稿/revision（若 CAS 不符返回冲突错误 `new_draft_conflict`，不创建会话）；解析/校验运行通道与模型/权限（与现有 `chat_session_create` 的 ordinary 默认值/显式配置规则一致，使用草稿配置不重置）；`INSERT INTO session`（`title='新会话'`、`draft=''`、`updatedAt=createdAt=now`，普通角色/featureId null/serverId null）；初始化语义标题任务（保持现有 `task_title::initialize` 行为）；删除 `project-draft:<projectId>` 行；提交并返回 `SessionMeta`（含新 id）。事务提交后与现有单会话创建一致，只产生一条正式会话行，二并发只有首个匹配 revision 的成功，第二个返回冲突/让前端刷新后按最新状态处理，不创建第二个会话。
   - 现有 `chat_send`/`dispatch` 继续负责首条用户消息与轮次持久化；**必须在调用提升前完成**当前 `performSend` 中的 CLI/模型/思考/权限/引用/附件/可发送性校验（这些校验在创建之后或之前需调整顺序），保证校验失败不调用提升、不留空白会话；若提升成功后 `dispatch` 在消息持久化前失败，按现有失败/暂停队列机制与新增补偿：仅当新会话无消息、无执行轮、未进入运行态时删除该空会话并把原稿恢复到项目草稿态（或让提升命令直接把首条消息写入纳入同一事务，编码阶段按实际 send 管道选更小改动方案并记录）。一旦首条消息/失败记录落库，则保留正式会话（CR-124/STORY-032），不删除、不伪装成功。
   - 继续保留 `chat_session_create` 对 Feature 执行会话、主机绑定、服务器作用域和既有调用方的行为；普通项目草稿来源只影响以 `projectId` 发起的新会话普通路径。旧的 `reusable_project_draft` 仅用于迁移前兼容读取/清理，不再用于普通新会话创建（编码时移除或仅迁移路径使用）。

### 2.3 排序与列表同步

- `chat_sessions` / `chat_sessions_page` SQL 不改现有排序表达式：`ORDER BY s.pinnedAt DESC, s.updatedAt DESC, s.id DESC`。新提升会话 `updatedAt=now` 因此位于所有置顶（`pinnedAt>0`）之后、所有非置顶之前；多窗口/并发下若其它会话恰有更新，按同一顺序规则一致。若需严格保证「刚提升的新会话在所有非置顶最前」且不受同毫秒更新影响，编码阶段以现有 `now_ms()` 单调/同毫秒 id 规则验证并补测试（不得改变置顶优先）。
- 未发送草稿不写 `session` 表，天然不出现在列表/计数/搜索/归档/分页；前端 `sessions` 不插入草稿行，`sessionsPage.total` 不加 1；工作区 `sessionsByProject` 不变、项目计数不变、`selectedSessionId=null`（草稿态）。
- 提升成功后：前端以返回的 `SessionMeta` 插入历史第一（置顶后第一位），工作区同样按 `sortSessions` 重排/刷新；两处通过现有 `notifyChatSessionsChanged` / 列表重载保持同步；标题生成沿用 `chat_title` 并更新两处标题。
- 草稿态期间若用户选中历史会话：先保存/清除当前项目草稿（有内容保存，无内容清除），再按现行 `openSession` 打开；`currentId` 变为该会话；不串数据。工作区/项目窗口都复用同一 `ChatPanel` 逻辑。
- 搜索：草稿态不进入搜索结果/总数；搜索态下点击「新会话」进入草稿态时保持或清空搜索由现行 `searchSessions`/`loadSessionPage` 语义保持（草稿不伪造搜索命中；编码阶段补搜索态切换回归）。

### 2.4 失败与并发处理

- **发送前校验失败**：CLI 未配置/失效、模型不可用、思考档位失效、权限不合法、引用不可读/不属于项目、附件不允许等均按现有错误提示返回且不调用提升，保持草稿态与全部草稿输入；不产生会话行。
- **提升事务冲突**：同项目两窗口同时发送同一项目草稿，首个事务成功并删除草稿；第二个收到 `new_draft_conflict`（或读取无草稿），前端重新读取项目当前会话/草稿状态并提示「该草稿已在新会话中发送」，不创建第二条空白会话、不丢原输入（第二窗口本地仍有输入时可保留为其草稿）。
- **创建成功但消息未持久化**：按 2.2 补偿或事务方案，确保没有空会话行留存；只在消息/失败历史持久化后保留正式会话。
- **草稿保存失败**：前端保留本地输入与内存草稿不清空，提示保存失败并重试/下次触发保存；离开时仍保留当前会话输入可见性（不静默丢）。应用重启后只能恢复已成功保存的草稿，未保存内容明确提示范围（避免假称已保存）。
- **草稿读取/解析失败**：不创建会话、不默认写入空草稿覆盖原值；显示可重试错误并保留输入框可操作（不丢当前输入）；记录诊断信息但不泄露敏感正文到日志/错误UI。

### 2.5 旧空白会话迁移与回退（仅编码授权后执行）

实现于应用启动数据库初始化后的幂等迁移（版本标记见 DB-CR200），不在本次需求/设计交付执行：

1. 查询候选（普通项目未发送会话）：`sessionRole='ordinary'`、`projectId IS NOT NULL`、`serverId IS NULL`、`featureId IS NULL`、非运行中、不存在 `message`、不存在 `execution_session_turn`、`nativeThreadRef IS NULL`、`nativeConfirmedTurnId IS NULL`、无 worktree 绑定（按现有 `chat_worktree::selected` 语义/字段）、`title IN ('新会话','待生成任务标题')`；再分为 `draft` trim 为空（空白）与 `draft` 非空（带草稿）两类。对不确定/有执行身份/有消息/运行中的会话一律跳过并计数记录。
2. 备份：将两类受影响会话的完整字段（含 id/projectId/title/draft/时间/角色/配置等）序列化为 JSON 写入 `<app data>/backups/cr200-<timestamp>.json`（含版本、迁移时间、分类数量、按项目选取的最新草稿映射）；写入后重新读取校验 JSON 可解析且条目数与查询一致；任何失败/磁盘不可写 → 中止迁移、不删除/不修改任何行，写入诊断日志并在设置/健康日志中可查（不阻断应用使用旧数据，但下次重试）。
3. 迁移带草稿旧会话：按项目把非空草稿按 `updatedAt DESC, id DESC` 取最新一条，转换为 `NewSessionDraft`（至少含 `text=draft`、`runtime/cliId/providerId/modelId/effort/permissionMode` 从旧会话字段映射；refs/atts 旧库未存则留空）写入 `setting_default` 项目草稿（若已存在项目草稿且其 revision 较新则保留现有，不覆盖，旧稿仅留备份）；随后在事务中删除这些旧会话行（及其关联元数据，如无消息无需级联）。
4. 迁移空白旧会话：同一事务中删除其 `session` 行（无消息/无其他引用时无级联残留；若存在未预期外键/关联引用，按 SQLite 约束中止并记录，不强制删除）。
5. 设置迁移版本标记（如 `setting_default(scope='global', key='migration.cr200.v1')`），全部成功才写标记；中途失败回滚事务保留原数据，备份文件保留用于排查/重试。重复运行幂等：已清理候选为空/标记存在则跳过。
6. 回退/恢复：提供显式恢复脚本/命令（编码阶段再定入口，不与迁移自动并行）：校验备份文件后，把备份中的会话行按原 id/字段插回 `session`（冲突需显式确认/跳过并报告），移除对应项目草稿标记/记录按备份前状态恢复；不自动重新删除已恢复行。恢复操作需单独授权并记录证据。
7. 迁移完成后前端刷新项目历史/工作区树/计数；若当前选中会话被删除，`ChatPanel`/`WorkspaceHome` 按现行规则自动选同项目下一条有效会话或进入未选/空态；草稿态项目草稿若由旧会话迁移而来，进入 `+`/无会话初始态时可恢复。

## 3. 复用机制与取舍

- 复用 `setting_default`、单连接 SQLite `IMMEDIATE` 事务、`ChatPanel` 的 `drafts`/`sendDraftState`/`startSend`/`performSend`、`WorkspaceHome` 的 `sortSessions`/控制器/事件同步、现有标题生成与失败历史机制；不创建第二套会话存储、不改变 `session` 表结构、不新增网络/外部依赖。
- **弃选方案**：继续保留空白 `session` 行但列表隐藏——被用户 Q1「均不进入历史、自动清理旧空白」否定，且会污染计数/搜索/归档与重启恢复；新建独立草稿表——`setting_default` 已提供键值+事务能力，避免无谓 schema 变更；把草稿塞入 `session.draft` 并保留隐藏行——仍有空行残留、迁移/计数复杂。
- 复用现有 `session.draft` 给正式会话输入草稿（不改其语义）；项目草稿只为未发送新会话服务，发送提升后清除，避免双重来源。
- `UI-CR200-v1` 沿用现有工作台/工作区视觉令牌与组件形态，不新增导航、按钮或弹窗；仅调整草稿态呈现与历史行出现/排序。

## 4. 实现步骤（获编码授权后）

1. 冻结工作包：确认 [UI-CR200-v1](../UI/文档/UI-CR200-新会话草稿与列表排序设计.md)、编写 CR-200 工作包（授权后按现行模板建立，含 UI-SCROLL-001 义务、文件边界、AC→测试映射），确认无并行写入冲突。
2. DB/后端：新增 `NewSessionDraft` 模型/读写与 `chat_new_draft_get/save/clear` 命令并注册；扩展/新增提升命令与事务；迁移清理逻辑与备份恢复命令、单测（覆盖空白/带草稿/重复/幂等/备份失败回滚/并发 CAS/排序置顶）。
3. 前端 `ChatPanel`：项目草稿态状态机、`newSession` 改为进入草稿态、草稿加载/保存/清除、配置回填、`startSend` 前置校验与提升、不插入草稿行/不计数；真实会话逻辑与失败恢复回归。
4. 前端 `WorkspaceHome`/`Workbench`：项目 `+` 草稿态选中/树不新增行/计数不变、提升后插入非置顶第一、跨入口同步；搜索/空态/窄屏。
5. 测试与验证：后端定向与迁移备份测试、前端隔离组件（真实 ChatPanel? 或契约替身+真实组件混合沿用既有测试设施）、成对设计/软件视觉与 `UI-SCROLL-001` 动态证据、跨入口/并发/重启/旧空白清理复验。

## 5. 验证、交付与恢复策略

- 验收映射以 STORY-021 CR-200 表为准；设计验证记录 [REPORT-CR200-设计验证](../Test/REPORT-CR200-设计验证.md)；软件实现后另出报告并对照 [UI-CR200-v1] 逐场景与 `UI-SCROLL-001` 动态证据；不得以设计稿验证代替软件视觉或功能验收。
- 数据迁移仅在明确编码授权后执行：上线前告知备份路径与迁移数量；迁移备份保留至少 7 天/由用户确认清理，恢复按 §2.5 显式命令执行并记录。
- 未授权情况下交付边界：仅需求、Story、UI 设计/原型、LLD/DB 草案与设计验证记录；不修改正式软件源码/配置/依赖、不执行任何数据库写入/迁移/备份、不发布或替换便携版。

## 6. 未决项、假设与风险

- 提升事务与 `chat_send` 首次消息持久化的边界需编码前结合当前 `dispatch` 队列实现定稿（采用事务内含首条消息或可证明的空会话补偿；无论哪种须满足 AC-05 不留空白会话与不丢草稿）。
- 草稿中附件（可能含 base64 图片）的 JSON 大小上限与 `setting_default` 单值/性能需编码前评估；若超出既有设置存储舒适范围，可在 DB/LLD 增量中改为项目数据目录独立文件并保留同一命令语义，不得静默丢附件。
- 项目草稿与 `session.draft` 的职责边界、跨窗口并发同步事件、旧数据例外（非默认标题的旧空会话不清理只报告）需在编码前确认。
- 真实 Tauri/WebView2、真实 SQLite 迁移与备份恢复、真实发送失败路径未验证；当前设计验证只针对设计原型。

## 7. CR-209 增量：默认项目与办公项目纳入草稿生命周期（2026-12-28）

- 关联需求与授权：[CR-209](../PRD/CR-209-默认项目与办公项目纳入新会话草稿.md)、[STORY-021 AC-STORY-021-CR209-01～06](../Plan/Story/STORY-021-多会话历史与后台任务.md#cr-209默认项目与办公项目纳入未发送新会话草稿2026-12-28确认修复)；用户 2026-12-28 反馈后回复「确认修复」授权编码。设计沿用 [UI-CR200-v1](../UI/文档/UI-CR200-新会话草稿与列表排序设计.md)（无视觉资源变更）；数据见 [DB-CR200 §6](../DB/DB-CR200-项目新会话草稿数据设计.md#6-cr-209-增量适用范围与残余空白清理2026-12-28)。
- 根因（只读核查）：`ChatPanel.tsx` 的 `ordinaryProjectDraft = Boolean(props.projectId && !props.featureTarget && !props.serverId && !props.office)` 排除了 `office`；CR-201 默认项目 `DEFAULT_PROJECT_KIND = "work"`，工作区与项目工作台对 `project.kind === "work"` 传 `office=true`，导致默认项目与所有 `work` 办公项目点击「新会话」落入 `newSession()` 旧分支 `createSession()` → `chat_session_create` 立即插入空白 `session` 行；重复点击生成多条空「新会话」。便携版数据库只读核对发现 2026-12-28 10:21 在 `default` 与 `proj-demo-brand`（均 `type=work`）各产生 2 条 0 消息空会话，而 `code` 项目未产生。
- 选定方案（最小、复用既有链路）：
  1. **前端资格修订**：将 `ordinaryProjectDraft` 改为 `Boolean(props.projectId && !props.featureTarget && !props.serverId)`，不再因 `props.office` 排除办公项目。`props.office` 仍保留用于 `sessionScope` 的 `office:` 作用域前缀、办公文件能力、排除 worktree/workspaceChanges 等既有办公专属逻辑，不改动这些分支。`App.tsx`/`WorkspaceHome.tsx` 的 `office={project.kind === "work"}` 传参不变；默认项目 `default` 与 `work` 项目由此共用 CR-200 的 `enterDraft`/草稿保存恢复/`createSessionFromDraft` 提升链路，后端草稿命令与 `promote_project_draft` 本就只按 `projectId` 工作、不限制项目类型，无需改后端协议或 schema。
  2. **草稿作用域兼容**：项目草稿存储键仍为 `project-draft:<projectId>`（不含 `office` 前缀），工作区与项目 AI 工作台同一 `work`/`default` 项目共享同一份草稿；Composer 内存作用域沿用既有 `office:<projectId>:<serverId>:new`，渲染与草稿恢复键一致。办公 `office:` 资料引用沿用 `enrichSendRefs` 既有归属校验（`ChatPanel.tsx` 办公引用校验分支）；办公项目文控/成果/审阅不受影响。
  3. **残余空白清理迁移 v2**：`chat_cr200.rs` 的 `MIGRATION_KEY` 由 `migration.cr200.v1` 升级为 `migration.cr200.v2`。`migrate_cr200` 仅判断当前 `v2` 标记是否存在；已有 `v1` 标记的数据根在下次启动时仍执行一次 v2（清理 CR-200 迁移完成后由旧路径产生的残余空白新会话，含 `default`/`work` 项目）。候选查询、备份文件路径前缀（`backups/cr200-blank-sessions-<ts>.json`）、先备份回读校验后单事务清理/迁移、失败不写标记不删数据、`restore_cr200_backup` 恢复后保持 v2 标记等均沿用既有实现，不新增第二套迁移逻辑；不按项目类型过滤候选（`collect_migration_candidates` 原 SQL 已覆盖全部 `projectId` 非空普通会话）。
- 实现位置：`src/modules/chat/ChatPanel.tsx`（第 301 行资格条件）；`src/modules/workspace/WorkspaceHome.tsx`（CR-209 跨项目切换修复：① 草稿态同步在 `intendedSessionRef.current` 有显式目标时不清空选中，避免新挂载 ChatPanel 首屏瞬时空草稿态覆盖用户刚点击的其他项目会话；② `handleController` 增加项目身份守卫与 `controllerLiveRef`（`{projectId, controller}`），旧 ChatPanel 卸载 `null` 通知只清本项目实例，pending 新建只调用目标项目控制器，修复跨项目点 `+` 被旧控制器覆盖而打开旧会话）；`src-tauri/src/commands/chat_cr200.rs`（`MIGRATION_KEY` 与注释）；`src-tauri/src/commands/chat_cr200_tests.rs`（迁移标记更新 + v1 已完成仍执行 v2 清理残余空白测试）；`scripts/cr200-harness/mock-ipc.js`（默认项目 `kind=work`、`p2` 办公项目夹具）；`scripts/verify-cr200-software.mjs`（默认/办公项目草稿、重复点击、恢复、提升断言/截图）。`App.tsx`、`api/index.ts`、`lib.rs`、`db.rs`、schema、UI 设计资源不需改动（`WorkspaceHome` 因跨项目草稿/新建切换竞态修复而纳入）。
- 边界与风险：不改特征执行/主机绑定/服务器作用域会话；不改办公项目 `office:` 引用、文档编辑/审阅/成果、`!props.office` 的 worktree/workspaceChanges/检查点分支；不改排序 SQL 与 UI 视觉；v2 迁移只清理满足保守条件（无消息/执行轮/原生线程/确认轮/运行中/worktree/归档/置顶、默认占位标题）的空白旧会话，带草稿旧会话迁移为项目草稿且不覆盖较新项目草稿；真实 SQLite 迁移/备份执行与真实 Tauri/WebView2 仍不在本轮自动执行范围。
- 验证计划与结果：`npx tsc --noEmit` 通过；`npm run build` 通过（52.21s）；`cargo check --lib --offline` 通过；`NESTCRAFT_TEST_MANIFEST=1 cargo test --lib cr200_tests --offline` 本机链接/启动超时 900s 未完成（仅编译检查通过，运行时未验证）；`node scripts/verify-cr200-software.mjs` **35/35、0 页面错误**（含新增 CR-209 12 项断言/4 图）。结果记录于 [REPORT-CR209-默认项目办公项目草稿修复验证](../Test/REPORT-CR209-默认项目办公项目草稿修复验证.md)。未授权不打包/发布/替换便携版。
- 变更记录：2026-12-28 新增本节（CR-209 确认修复授权后）。
