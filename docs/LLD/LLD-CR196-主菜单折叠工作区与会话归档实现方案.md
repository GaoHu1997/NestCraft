# LLD-CR196：主菜单折叠、工作区多项目会话与归档会话实现方案

## CR-198：首页默认为工作区（已授权编码并实现 · 隔离验证通过 · 待验收；2026-12-25，未启动、未打包）

- 状态更新（2026-12-25）：用户选择「仅授权编码，暂不启动」与默认页口径「仅冷启动初始页（推荐）」后，已按下述选定方案完成最小实现并验证；未改后端、DB、依赖、命令面板、主菜单结构或窗口语义。实现细节与结果：`src/store/app.tsx` 初始 home 路由 `{ page: "workspace" }`；`src/App.tsx` `HomeWindow` 初始 `visited` `["workspace"]`，日程 section 改为 `{visited.includes("workbench") && <section hidden={page !== "workbench"}><OverviewHome page="schedule" /></section>}`（避免日程在首屏提前挂载；首次点击日程后纳入 `visited` 保活，行为同其它首页页）。`npx tsc --noEmit`、`npm run build` 通过；`node scripts/verify-cr198-software.mjs` **18/18、0 页面异常、10 图**；`node scripts/verify-cr196-software.mjs` 整包 **183/183、0 页面异常、109 图**（含主菜单专项 87/87）。详见 [REPORT-CR198-软件实现验证](../Test/REPORT-CR198-软件实现验证.md)／[cr198-software-results.json](../Test/cr198-software-results.json)。未执行：真实 Tauri／WebView2 桌面冷启动、真实数据库／会话、真实 ChatPanel、完整成对视觉、用户验收；**未启动、未打包、未替换便携版**。下方为初次设计阶段记录（历史）。
- 关联需求与范围：[CR-198](../PRD/CR-198-首页默认为工作区.md)／[STORY-250 CR-198（AC-CR198-01～05）](../Plan/Story/STORY-250-主菜单极窄与普通双形态.md#cr-198首页默认为工作区2026-12-25仅需求设计)；设计 [UI-CR196-v1.4 §15](../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)。仅冷启动默认首页调整，不新增业务功能。
- 当前实现与事实：`src/store/app.tsx` `AppProvider` 初始 `windows` 为 `[{ key: "home", route: { page: "workbench" } }]`，`src/App.tsx` `HomeWindow` 将 `workbench` 渲染为 `<OverviewHome page="schedule" />`（日程）；`HomeWindow` 初始 `visited` 为 `["workbench"]`。因此当前冷启动默认页是日程，不是工作区。状态与保活：`visited` 数组在首页窗口内保留已访问页面不卸载；`windows[home].route` 随 `go()` 更新，由点击主菜单改变。
- 选定方案（获编码授权后）：① `src/store/app.tsx` 初始 home 路由 `{ page: "workbench" }` → `{ page: "workspace" }`；② `src/App.tsx` `HomeWindow` 初始 `visited` 由 `["workbench"]` 改为 `["workspace"]`。`HomeWindow` 的日程 section/其它页面渲染条件与保活逻辑保持不动（点击「日程」等其它主菜单项时照旧加入 `visited` 并渲染；`activePage` 由当前 route 派生，无需改）。③ 不新增任何持久化、不读取页面偏好；不修改顶栏「首页」页签 click（`activateWindow("home")` 回到首页窗口当前页）、对象窗口 `closeWindow`／`discardWindow` 返回 `home` 的现行规则（不强制把首页窗口当前页重置为工作区）；不改命令面板（既有「前往概览（日程与全平台 Token 用量）」等条目保持现行实现，如后续需要单独提出）。
- 复用机制与取舍：复用既有首页级路由 `workspace`、`WorkspaceHome` 懒加载/保活、主菜单活动态 `activePage === item.page`、`aria-current="page"` 规则；不新建第二套首页、默认页配置项或存储表。原默认 `workbench` 路由保留为「日程」独立入口（CR-197 已拆出「用量统计」`usage` 与「日程」`workbench`）。
- 数据／DB：默认页是前端内存初值，无新建或变更持久化数据结构；不新增设置项（如 `ui.home.default` 之类），不读写 `setting_default`；**DB 不适用，无迁移／回退数据**。
- 影响范围与不做：仅前端两处初始值（及必要的隔离验证脚本/断言、文档）；不改工作区页面（`WorkspaceHome.tsx`／`workspace.css`）、不改 `ChatPanel`／会话 API／归档／后端命令／Rust／Cargo／依赖／版本／运行配置；不打包／发布／替换便携版；启动平台按用户授权方式另行执行。不改变主菜单顺序、分组、16／2px 间距与极窄机制（CR-197／UI-CR196-v1.3）。
- 边界与未决：Q1 默认页是否仅指冷启动初始页（本稿默认「是」；顶栏「首页」与对象窗口返回保持现行）；Q3 不记忆上次页面（确认）。
- 验证（已执行，见本节顶部状态更新）：`npx tsc --noEmit`、`npm run build` 通过；`node scripts/verify-cr198-software.mjs` **18/18、0 页面异常、10 图**（真实 App 组件 + 真实 CSS，mock `__ipc`，`ChatPanel` 替身；空／有数据冷启动、深色、极窄、390、切日程/用量/项目/知识库/服务器/数据库与返回、顶栏首页不重置、重载无记忆）；`node scripts/verify-cr196-software.mjs` 整包 **183/183、0 页面异常、109 图**（含主菜单专项 87/87）。真实 Tauri/WebView2 桌面整窗冷启动、真实数据库/会话、真实 ChatPanel、完整成对视觉、读屏与用户验收未执行（用户选择不启动）；未打包、未替换便携版。
- 变更记录：2026-12-25 新建（仅需求／设计，设计验证 19/19、6 图）；同日用户选择「仅授权编码，暂不启动」与「仅冷启动初始页」后完成实现与隔离验证（未启动、未提交）。

## CR-197：双入口与两组导航方案（2026-12-25）

正式实施增量：用户选择「授权编码实现（推荐）」，范围见 [WP-CR197-FEAT001](../Plan/Story/STORY-250-主菜单极窄与普通双形态.md#wp-cr197-feat001-正式实施准入)。保留 `workbench` 对应原默认日程，新加 `usage` 首页级路由；首页窗口 `visited` 分别保活，首次进入统计再懒加载。原 OverviewHome 以显式页面参数显示独立标题和原有业务组件，移除旧页签。不改项目内工作台、命令面板、DB 和接口。分组用两组语义容器，沿用锁定 gauge/calendar 图标与全局 700ms 滚动控制。正式改动已按该方案实施。超矮修订 v1.3.1 将极窄列表向两侧各扩展8px并留稳定双侧滚动槽，外侧拖拽把手不再越界；由 `nc-nav-list` 独立滚动。应用与设计同条件专项87项通过；[软件验证与边界](../Test/REPORT-CR196-软件实现验证.md)。下文为首次设计阶段记录。

关联 FEAT-001／STORY-250 AC-04～06 与 [CR-197](../PRD/CR-196-主菜单折叠工作区与会话归档.md#cr-197概览拆分为用量统计与日程主菜单两组间距2026-12-25仅需求设计)。采用 UI-CR196-v1.3：导航夹具 `usage`／`schedule` 为两个独立入口，第一组 2 项、第二组 5 项；组内 flex gap 2px，组间 gap 16px，无可见组标题／分隔线。用量沿用 gauge 图标，日程为同语言日历图标，原折叠／设置／计数机制不变。设计稿业务正文保持沿用夹具，不接入真实业务执行。

设计资源只改 `docs/UI/workspace-cr196/` 的 HTML／CSS／JS；普通／极窄统一组容器。主菜单导航区 `overflow-y:auto`、组与按钮不收缩，超矮视口可滚动且底部设置可到达。UI-SCROLL-001 采用 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)（700ms；来源指纹见本轮设计结果）；沿用设计原有 data-scrollbar 独立监听，不禁用滚动或切换宽度。验证涵盖两组间距、两入口切换、折叠后保持、全部菜单与计数、浅深／宽窄／超矮、滚轮动态和嵌套隔离；既有工作区与归档交互回归仍由现有设计验证脚本执行。

未来获编码授权后，才在 `src/App.tsx`／`src/store/app.tsx` 的导航与页面宿主中按独立入口复用原 `OverviewHome`／`UsageTab` 相关内容及保活机制，并更新 `src/theme/workbench.css`；不新写日历、用量图表或存储。统计口径、周期、日程编辑状态、权限与 [DB-CR078](../DB/DB-CR078-日程表与用量聚合.md) 不变，无数据库迁移。默认首页未在本次变更，不擅自改变。软件实施与成对视觉验证均未执行；不构建／部署，恢复仅限本轮设计差异，不回退用户其他未提交改动。

以下 v1.1／v1.2 是已实现的历史记录；主菜单入口／顺序的新设计以本节为准，其他场景继续沿用 v1.2。

- 关联：[CR-196](../PRD/CR-196-主菜单折叠工作区与会话归档.md)（v1.1 覆盖 AC-CR196-01～23；v1.2 覆盖 AC-CR196-24～29，已实现）／[STORY-250](../Plan/Story/STORY-250-主菜单极窄与普通双形态.md)／[STORY-251](../Plan/Story/STORY-251-工作区多项目会话树.md)／[STORY-252](../Plan/Story/STORY-252-会话删除归档与归档会话页.md)。
- 设计基准：[UI-CR196-v1.2](../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)（当前设计基准，v1.2 已实现）；数据设计：[DB-CR196](../DB/DB-CR196-会话归档与工作区成员数据设计.md)；工作包：[WP-CR196](WP-CR196-FEAT021-主菜单折叠工作区与会话归档工作包.md)。
- 状态：**v1.1 与 v1.2 均已授权编码并实现 · 待验收**（v1.1 2026-12-24；v1.2 2026-12-25）。v1.1 用户授权原话：「以上修改完成后，授权编码，但是不要重复造轮子，该复用的复用」；v1.2 用户回复「授权编码」。v1.1 设计验证 128/128 通过后才修改正式软件；v1.2 先修订设计并验证 146/146、37 图后再实现。
- **v1.2 实现概要（2026-12-25）**：见 §9。复用既有剪贴板、会话 `pin/fork/update/archive/delete` API、归档表与设置壳，不新建持久化字段或第二套组件；软件隔离验证 90/90、23 图。

## 1. 目标与范围

按用户三点诉求在既有栖造外壳增量实现：① 主菜单普通 224px ↔ 极窄 64px 双形态与折叠图标；② 主菜单「概览」下方新增工作区（左「项目 → 会话记录」二级树 + 复用 AI 工作台当前会话与辅助栏，添加/移除项目不影响会话，与项目会话历史互通，默认显示最近 5 条、运行中第 6 条也显示）；③ 会话归档/删除与设置「归档会话」（默认可搜索记录列表、按项目分组、按需只读查看、恢复、永久删除）。

复用优先：不新写消息渲染/输入/会话运行时/文件浏览/弹窗/设置壳/会话删除链路，全部复用现有组件与命令；后端归档只加独立表与三个小命令，不改 `session` 表结构与消息数据。

## 2. 复用点与不变边界

| 能力 | 复用实现 | 说明 |
| --- | --- | --- |
| 会话消息/输入/运行/审批/统计 | `ChatPanel`（`src/modules/chat/ChatPanel.tsx`） | 工作区中间直接挂载真实 `ChatPanel`，同一项目同一份后端会话数据；仅新增 2 个增量 effect（打开意图、外部会话变更刷新）与新建/删除后的通知，不改发送、运行时与权限逻辑 |
| 会话数据源 | `api.chatSessions / chatSessionsPage / chatSessionGet / chatStatus / chatSessionCreate / chatSessionDelete` | 工作区树按项目调用 `chatSessions`（后端已排除归档）并读 `chatStatus`；`ChatPanel` 仍走 `chatSessionsPage` |
| 会话删除 | `chat_session_delete`（既有命令） | 归档页永久删除归档会话直接复用；命令补充清理 `session_archive` |
| 辅助栏 | `ToolHome`、`FileManager`、`BrowserPane`（CR-195 组件）与 `.wb-conv/.wb-open-tools/.wb-aux` 样式 | 工作区右栏沿用工具卡片页/只读文件管理/浏览器，不重写 |
| 归档消息查看 | `MessageList` + `fromChatMessage`（`readOnly`、`projectId`、`sessionKey`） | 归档详情对话框用真实只读消息渲染（Markdown、工具块、复制等随组件复用） |
| 弹窗/确认/提示 | `Modal`、`useToast`（`src/components/ui.tsx`） | 添加项目/移除确认/删除确认/归档永久删除确认复用；归档「撤销」为工作区底部轻量提示条 |
| 设置中心壳 | `SettingsCenter`（`src/modules/settings/index.tsx`） | 沿用 1040×700 弹窗、分类导航、按需挂载与保活；仅增分类、徽标与归档内容挂载 |
| 偏好持久化 | `setting_default(scope='global')`（`get_setting / set_setting`） | 工作区成员 `workspace.projects.v1`、主菜单形态 `ui.mainNav.mode`；不新建偏好表 |
| 图标 | 现有锁定 sprite：`briefcase`（工作区）、`panelLeft`（折叠/展开，极窄时镜像）、`inbox`（归档/归档分类）、`undo`、`eye`、`trash` 等 | 不修改图标 sprite 或图标清单，满足「不重复造轮子」 |
| 滚动条按需 | 既有 `installScrollbarReveal` / `UI-SCROLL-001`（700ms） | 新增滚动容器沿用全局机制（自动挂载 `scrollbar-active`） |

明确不改：会话消息格式、AI 运行时/发送/审批、项目窗口三栏及现有历史行菜单、设置其它分类、项目/知识库/服务器/数据库页面、图标 sprite、版本号和发布产物。

## 3. 实现方案（按模块）

### 3.1 主菜单普通 / 极窄双形态

- `src/App.tsx`：
  - `NAV_ITEMS` 在 `概览` 后插入 `{ page: "workspace", label: "工作区", icon: "briefcase" }`；`activePage` 直接取 `route.page`。
  - 新状态 `navMode: "normal" | "narrow"`（默认 normal，挂载读取 `getSetting("ui.mainNav.mode")`）；`narrowViewport` 监听 `innerWidth <= 960`；`compactNav = navMode === "narrow" || narrowViewport`。
  - 切换回调写回 `setSetting("ui.mainNav.mode", next)`（失败静默，不阻塞界面）。
  - 主菜单 `<aside>`：普通形态沿用 `usePaneWidth("home","navigation")`（默认 224、可拖 176–320、既有 `ResizeHandle`）；极窄/窄视口形态改用固定 64px 内联宽（不再套用 pane 宽度计算，避免被自动折叠为 0），移除 `ResizeHandle` 与该形态的主菜单隐藏；原底部 `.pane-controls` 的 `PaneToggle` 主菜单整体隐藏入口删除（避免两个折叠入口）。
  - 侧栏结构：`.nc-nav-head`（`工作空间` 标签 + `#navToggle` 28px 图标按钮：`aria-label/title`「收起主菜单 / 展开主菜单」，`aria-expanded`、`aria-controls="mainNav"`，`Icon name="panelLeft"`）→ `<nav class="nc-nav-list">` 导航按钮（保留 `.nav-item` 类与文字，兼容既有按文本点击的脚本/冒烟；新增 `title`/`aria-label` 含数量，`aria-current="page"`；工作区不显示计数）→ 底部用户/设置入口。
- `src/theme/workbench.css` 追加 CSS：`.nc-sidebar.nc-nav-narrow`（64px、居中 40×40 图标按钮、隐藏文字与计数、镜像折叠图标）、`.nc-nav-head`、`.nc-nav-toggle`、`.nc-nav-list` 及 `≤960px` 隐藏折叠按钮。普通/极窄切换只改主菜单宽度与图标样式，不动路由与当前会话。

### 3.2 工作区路由与页面宿主

- `src/store/app.tsx`：`Route` 增加 `{ page: "workspace" }`；`routeKey` 仍归 `home`（首页窗口内页面，主菜单保存可见）。
- `src/App.tsx`：`HomePage` 类型与 `HomeWindow` 懒加载 `<WorkspaceHome />`；`visited` 机制保持切页保活（同其他主页面）。
- `src/modules/workspace/WorkspaceHome.tsx` + `workspace.css`：
  - **成员**：挂载读 `listProjects` 与 `getSetting("workspace.projects.v1")`（首次无值=空工作区，按设计 Q3）；`persistWorkspace` 同时更新状态并调用 `setSetting` 保存 JSON 数组。添加项目仅追加 ID；移除仅删除 ID，不触碰项目与会话。
  - **会话加载**：对工作区每个项目调用 `api.chatSessions(pid)` 按 `updatedAt` 倒序存入 `sessionsByProject`，并对全部会话 `api.chatStatus(id)` 合成 `runningIds`；监听 `window focus`、跨入口 `app:chat-sessions-changed` 与 ChatPanel 控制器变化时刷新（运行态取 `runningIds ∪ controller.runningIds`）。
  - **树渲染**：项目头（折叠箭头、文件夹图标砖、名称、有效会话数、悬停 `+` / `⋯`）；会话行（状态点/旋转 `role=status`、标题、元信息复用 `sessionRuntime.getRuntime/formatDur`、悬停归档 `inbox`/删除 `trash`，运行中禁用并给停止后提示）；0 会话提示；搜索框按项目名或会话标题过滤已加入项目，命中全部展开不折叠；空态/搜索无结果/清空；缩进严格按 UI-CR196-v1.1（`padding-left:52px`、状态点 `left:31px`/运行中 `left:30px`、引导线 `left:34.5px`、`查看更多` 内容起点 52px）。
  - **5 条折叠**：`base = all.filter((s,i) => i < 5 || running || s.id === selected)`；未展开更多时仅显示 `base` 并给出「查看更多 · 还有 N 条」；展开后显示全部并在 `all.length > base.length` 时显示「收起」；当前选中与运行中始终可见。
  - **选中 ↔ ChatPanel**：中间 `<ChatPanel key={projectId} variant="workbench" projectId rootUri office officeFiles onController={handleController}>` 为每项目独立实例（卸载即保存草稿）；`handleController` 记录 `controllerProjectRef` 防旧项目控制器串扰。
    - 树选中由 `intendedSessionRef` 记录**显式意图**（点击、恢复、添加后自动选中、删除/归档后的下一条）；打开 effect 仅在存在意图且与 `controller.currentId` 不同时调用 `controller.openSession(meta)`（无缓存则 `chatSessionGet`）；完成后清除意图。
    - `controller.currentId` 变化（ChatPanel 内部新建草稿/自动选择）向下同步树选中；若存在有效意图则不被 ChatPanel 自动选中的最新会话覆盖（修复跨项目选择竞态）。
    - 项目行 `+`：同项目且控制器就绪直接 `controller.newSession()`；否则置 `pendingNewProject`，等项目 `ChatPanel` 控制器就绪后调用 `newSession()`。
    - `⋯` → 「在项目中打开」：`requestOpenSession(projectId, sessionId)` 写入单例意图并 `openObject({ page:"project", projectId, tab:"workbench" })`；项目窗口 `ChatPanel` 挂载/收到 `app:open-session-intent` 时消费并打开同一会话。
  - **归档/删除**：归档调用 `api.chatSessionArchive`，删除确认后调用 `api.chatSessionDelete`；随后按同项目下一条有效会话或其它工作区项目首条切换选中，并派发 `notifyChatSessionsChanged({projectId, sessionId, archived|deleted})`；归档显示 6 秒「撤销」条（`chatSessionRestore` + `restored` 通知）；不删除项目/其它会话；运行中由按钮禁用与后端双保险拒绝。
  - **辅助栏**：`.wb-conv` 内复用 `.wb-open-tools` 开关与 `.ws-aux` 容器；`ToolHome / FileManager / BrowserPane` 复用；`ResizeObserver` 以容器宽度 `< 1008px` 判定覆盖层（`is-overlay`）；`≤960px` 窄屏左树/会话单栏切换（`data-mobile-view`、返回按钮）。

### 3.3 ChatPanel 增量

- `src/modules/chat/sessionEvents.ts`：`notifyChatSessionsChanged` / `onChatSessionsChanged`（`app:chat-sessions-changed`，只带项目/会话 ID 与 archived/deleted/restored 标志，不含正文）。
- `src/modules/chat/sessionOpenIntent.ts`：`requestOpenSession` / `takeOpenSessionIntent`（单例意图 + `app:open-session-intent`）。
- `src/modules/chat/ChatPanel.tsx`：
  - `createSession` 成功后 `notifyChatSessionsChanged({ projectId, sessionId })`；`deleteSession` 成功后 `notifyChatSessionsChanged({ projectId, sessionId, deleted:true })`。
  - 新增 effect：消费打开意图（`chatSessionGet` → `inSessionScope` 校验 → `openSession`）；监听 `app:chat-sessions-changed`：如当前会话被外部归档/删除则清理运行时/消息并 `setCurrent(null)`，重读当前页并在被移除时自动打开首条可用会话；其他项目事件忽略。
  - 不改发送、运行时、审批、草稿、统计、历史菜单与权限。

### 3.4 后端（Rust）

- `src-tauri/src/models.rs`：新增 `ArchivedSession { #[serde(flatten)] session: SessionMeta, archived_at: i64 }`（`camelCase`）。
- `src-tauri/src/commands/chat.rs`：
  - `ensure_session_archive_table`：`CREATE TABLE IF NOT EXISTS session_archive(sessionId TEXT PRIMARY KEY, archivedAt INTEGER NOT NULL)` + `idx_session_archive_archived`；由 `db.rs` 初始化迁移调用，命令内也可幂等确保。
  - `active_session_archive_predicate(conn)`：仅当归档表存在时返回 ` AND NOT EXISTS (SELECT 1 FROM session_archive arch WHERE arch.sessionId = s.id)`；`chat_sessions` 与 `sessions_page_query` 拼接，历史列表/搜索/分页默认排除归档；旧测试夹具无该表时 SQL 不变，保持既有单测行为。
  - `archive_session_on/restore_session_on/archived_sessions_query`：归档 upsert（不计入 updatedAt、不改消息）、恢复删除归档行（幂等）、归档列表 JOIN `session` 按 `archivedAt DESC, updatedAt DESC` 取 `SESSION_COLUMNS + a.archivedAt`。
  - 命令：`chat_session_archive`（`require_user_session` + 持 `RUNNING` 锁拒绝运行中「会话运行中，停止后再归档」）、`chat_session_restore`、`chat_archived_sessions`。
  - `chat_session_delete`：在既有删除事务内若归档表存在则 `DELETE FROM session_archive WHERE sessionId=?1`，复用原有 ledger/title/approval/memory 清理。
- `src-tauri/src/db.rs`：初始化时调用 `crate::commands::chat::ensure_session_archive_table(conn)?`。
- `src-tauri/src/lib.rs`：注册三个新命令。
- `src-tauri/src/commands/chat_cr196_tests.rs`：3 个内存 SQLite 单测（归档隐藏/恢复原顺序/不改消息与时间/归档列表含 archivedAt；无归档表旧夹具行为保持 + 归档排序与重复幂等；建表幂等）。

### 3.5 设置 → 归档会话

- `src/api/index.ts`：新增 `ArchivedSession = SessionMeta & { archivedAt: number }`、`chatSessionArchive / chatSessionRestore / chatArchivedSessions`。
- `src/modules/settings/index.tsx`：
  - `TABS` 在 `通用` 后插入 `{ id:"archive", label:"归档会话", icon:"inbox", sub:"按项目查看、搜索、恢复或永久删除已归档的会话。" }`；导航按钮加 `data-tab` 便于测试与样式定位；`archive` 徽标显示 `chatArchivedSessions().length`（挂载与 `onChatSessionsChanged` 刷新，0 不显示）。
  - `.set-scroll` 对 `archive` 隐藏；归档内容渲染在 `.arch-workspace`（`flex:1; min-height:0`），按 visitedTabs 保活。
- `src/modules/settings/SettingsArchive.tsx` + `cr196-archive.css`：
  - 加载 `listProjects` 与 `chatArchivedSessions`，监听 `onChatSessionsChanged` 重读；错误态可重试。
  - **默认只渲染可搜索的归档记录列表**：`.arch-toolbar`（`#archSearch` 搜索框 + `.arch-summary` 汇总）+ `.arch-list-scroll` 按项目分组（项目列表顺序；未加入工作区仍归原项目；未知项目显示「已移除的项目」）；行只显示标题与「归档于 … · 最后更新 … · N 条消息」及 查看/恢复/删除 动作；标题/项目名过滤（忽略大小写），无匹配空态 + 清空；全部为空时只显示「还没有归档的会话」空态（无工具条）。
  - **按需查看**：点击行或「查看」打开 `.arch-modal-mask > .arch-modal[role=dialog][aria-modal=true]`；`api.chatMessages` 载入后以 `<MessageList msgs={messages.map(fromChatMessage)} projectId readOnly visible sessionKey>` 只读复用渲染；头部显示已归档徽标/标题/项目/归档时间/最后更新/消息数 + 恢复会话 + 关闭；无输入框；Escape（捕获阶段）仅关闭详情；读取失败可重试；加载中状态。
  - **恢复**：`chatSessionRestore` → 关闭详情（若打开）→ `notifyChatSessionsChanged({projectId, sessionId, restored:true})` → 提示「已恢复会话「…」到「…」的历史中」；工作区收到 restored 且项目在工作区时自动选中并展开该项目。**永久删除**：`Modal` 确认（复用原生 dialog）→ `chatSessionDelete` → 通知 deleted → 提示并刷新列表。
  - CSS 复用全局主题令牌；详情消息区 `.arch-modal-msgs` 加 `overflow:hidden`、`.chat-msgs` 显式纵向滚动（修复初版消息区与对话框头部重叠的视觉缺陷，见软件验证报告）。

## 4. 数据、权限与兼容

- 数据表与设置键见 [DB-CR196](../DB/DB-CR196-会话归档与工作区成员数据设计.md)：只新增 `session_archive` 表与 `idx_session_archive_archived`；`session`/`message` 表结构、消息与会话本体不变；工作区成员与主菜单形态存于既有 `setting_default`。
- 权限：归档/恢复/归档列表均先 `require_user_session`（沿用受管子会话排除）；归档操作受 `RUNNING` 运行态保护；归档列表 JOIN `session` 且沿用 `user_session_predicate`；不记录正文/凭据到日志。
- 兼容：迁移幂等；旧库打开时自动建表；既有会话默认未归档；旧测试夹具无表时历史 SQL 不加归档过滤条件（行为不变）；回退到旧版本时旧代码忽略新表，会话仍可读（仅归档隐藏语义失效，可保留数据待恢复）。

## 5. 代码变更清单

修改：`src/App.tsx`、`src/store/app.tsx`、`src/theme/workbench.css`、`src/api/index.ts`、`src/modules/chat/ChatPanel.tsx`、`src/modules/settings/index.tsx`、`src-tauri/src/models.rs`、`src-tauri/src/db.rs`、`src-tauri/src/lib.rs`、`src-tauri/src/commands/chat.rs`（以及工作区已有未提交改动保持不动）。
新增：`src/modules/workspace/WorkspaceHome.tsx`、`src/modules/workspace/workspace.css`、`src/modules/settings/SettingsArchive.tsx`、`src/modules/settings/cr196-archive.css`、`src/modules/chat/sessionEvents.ts`、`src/modules/chat/sessionOpenIntent.ts`、`src-tauri/src/commands/chat_cr196_tests.rs`、验证脚本 `scripts/verify-cr196-software.mjs` 与 `scripts/cr196-harness/*`、设计验证脚本 `scripts/verify-cr196-design.mjs`。

## 6. 验证与结果

- 设计稿（仅设计资源）`node scripts/verify-cr196-design.mjs`：**128/128 通过、0 页面异常**，34 张设计截图（v1.1：缩进对齐、归档默认记录列表 + 搜索 + 按需详情对话框）。
- 正式前端：`npx tsc --noEmit` 通过；`npm run build`（tsc + vite）通过（2026-12-24 最终版本，仅既有 chunk 体积告警）。
- Rust：`cargo check --lib --offline` 与 `cargo check --lib --tests --offline` 通过（exit 0，新增测试模块编译通过）；尝试 `cargo test --lib cr196_tests --offline` 链接/启动超过 480 秒被工具终止，**Rust 单测运行时未验证**（与仓库已知本机测试二进制 `0xC0000139` 环境限制一致，不宣称通过）。
- 前端隔离组件验证 `node scripts/verify-cr196-software.mjs`：**60/60 通过、0 页面脚本异常**，17 张软件截图（真实 App 导航/路由、真实 WorkspaceHome + 真实设置中心 + 真实 SettingsArchive + 真实 MessageList，mock `__ipc` 内存后端；`ChatPanel` 为契约替身，详见 [REPORT-CR196-软件实现验证](../Test/REPORT-CR196-软件实现验证.md)）。
- 未验证：真实 Tauri/WebView2 桌面整窗、真实 SQLite 迁移与真实会话运行/归档、真实 `ChatPanel` 流式交互与工作区/项目窗口双实例并发观感、真实辅助栏文件管理/浏览器在真实文件系统上的行为、读屏与用户验收。

## 7. 未决项、假设与风险

- `ChatPanel` 在工作区与已打开的项目窗口可能同时挂载同一 `projectId` 的实例：两者共享同一后端会话数据并都订阅标题事件/会话变更事件；已实现外部变更刷新，但一个实例正在流式生成时另一实例不会实时逐字同步（仅在切换/刷新后读取持久化消息）。真实桌面双实例并发观感未验证，列入后续观察项。
- 工作区首次进入为空（按设计 Q3），用户需通过「添加项目」加入；未自动迁移既有项目。
- 归档列表搜索在前端过滤全部 `chat_archived_sessions` 结果，适用于个人工作台规模；若归档量极大需后续下沉后端分页搜索。
- 归档详情使用真实 `MessageList` 只读渲染；对图片/工具结果等复杂消息复用既有渲染路径，但隔离验证仅覆盖合成文本消息。
- 主菜单 ≤960px 固定极窄、不提供展开；如后续需要移动端抽屉展开另立增量。

## 8. 变更记录

- 2026-12-24：首版 LLD，按 UI-CR196-v1.1 与用户「授权编码，不重复造轮子」实现并记录验证结果。
- 2026-12-25：v1.2 第三轮反馈先设计（UI-CR196-v1.2）后按用户「授权编码」实现，补充 §9 实现契约、验证结果与边界；§7 中「归档列表搜索在前端过滤全部结果」由 v1.2 后端分页/汇总替代。

## 9. v1.2 实现补充（2026-12-25，已授权编码 · 待验收）

### 9.1 后端契约（Rust，复用归档表，无 schema 变更）

- `models.rs`：`ArchivedProjectCount { project_id: Option<String>, count: i64 }`（camelCase 序列化为 `projectId`/`count`）；`ArchivedSessionPage { items: Vec<ArchivedSession>, total: i64, has_more: bool }`（`hasMore`）。
- `commands/chat.rs`：
  - `archived_project_counts_query(conn, keyword: Option<&str>) -> Result<Vec<ArchivedProjectCount>, String>`：`session s JOIN session_archive a ON a.sessionId = s.id WHERE {user_session_predicate} [AND s.title LIKE ? ESCAPE '\'] GROUP BY s.projectId ORDER BY COUNT(*) DESC, s.projectId ASC`；keyword 先 `trim` 过滤空串，复用 `escape_like`；`projectId IS NULL` 表示未归属；旧夹具无归档表时返回空。
  - `archived_sessions_page_query(conn, project_id: Option<&str>, unassigned_only: bool, keyword: Option<&str>, offset: Option<i64>, limit: Option<i64>) -> Result<ArchivedSessionPage, String>`：`project_id` 非空按 `s.projectId = ?`，否则 `unassigned_only` 按 `s.projectId IS NULL`；`keyword` 仅匹配 `s.title`（LIKE + ESCAPE）；先同条件 `COUNT(*)` 得 `total`，再 `SELECT {SESSION_COLUMNS}, a.archivedAt ... ORDER BY a.archivedAt DESC, s.updatedAt DESC, s.id DESC LIMIT ? OFFSET ?`；`offset = max(0)`，`limit` 默认 `ARCHIVED_PAGE_DEFAULT = 20`、夹在 `[1, ARCHIVED_PAGE_MAX = 100]`；`hasMore = offset + items.len() < total`；旧夹具无归档表返回空页。
  - 命令：`chat_archived_projects(keyword: Option<String>)`（`db::conn()` 后调用汇总查询）；`chat_archived_sessions(project_id, unassigned_only, keyword, offset, limit)` 改为返回 `ArchivedSessionPage`（原全量命令由分页版本取代；`archived_sessions_query` 仍保留供 v1.1 单测使用）。`lib.rs` 在 `chat_archived_sessions` 前注册 `chat_archived_projects`。Tauri 参数由 JS 以 camelCase 传入：`projectId`、`unassignedOnly`、`keyword`、`offset`、`limit`。
  - 单测 `chat_cr196_tests.rs` 新增：`archived_project_summary_counts_by_project_and_title_keyword`（p1/p2/未归属计数、标题「日志」过滤、`%` 字面转义、旧夹具空）；`archived_sessions_page_filters_paginates_and_reports_has_more`（全量按 archivedAt 倒序、项目过滤 + limit/offset/hasMore、未归属、标题关键字、越界空页、旧夹具空页）。

### 9.2 前端 API 与事件

- `src/api/index.ts`：`ArchivedProjectCount`、`ArchivedSessionPage`；`chatArchivedProjects(keyword?)` → `invoke("chat_archived_projects", { keyword: keyword?.trim() || null })`；`chatArchivedSessions({ projectId?, unassignedOnly?, keyword?, offset?, limit? } = {})` → `invoke("chat_archived_sessions", { projectId: args.projectId || null, unassignedOnly: args.unassignedOnly ?? false, keyword: args.keyword?.trim() || null, offset: args.offset ?? 0, limit: args.limit ?? 20 })`。
- `src/modules/settings/index.tsx`：归档分类说明文案改为与设计一致的「已归档的会话不会出现在项目与工作区的历史记录中；可在此按项目搜索、查看、恢复或永久删除。」；**2026-12-25 增量调整后不再显示归档菜单数量徽标，已移除 `archiveCount` 状态、`chatArchivedProjects` 调用、`onChatSessionsChanged` 监听及相关导入**（`chatArchivedProjects` 仍由 `SettingsArchive` 汇总使用）。
- `src/modules/chat/sessionEvents.ts`：`ChatSessionsChangedDetail` 增加 `title?: string`；`ChatPanel.tsx` 在 `onChatSessionsChanged` 中若 `detail.sessionId` 且 `typeof detail.title === "string"`，同步更新 `sessions` 与当前 `cur` 的标题（其余刷新/清空逻辑不变）。

### 9.3 工作区（`WorkspaceHome.tsx` + `workspace.css`）

- **复用**：`copyText` 从 `ChatPanel.tsx` 抽到 `src/modules/chat/clipboard.ts`，两处共用同一实现；会话操作全部复用既有 `api.chatSessionFork/chatSessionPin/chatSessionUpdate`；会话刷新复用 `notifyChatSessionsChanged`。
- **排序与置顶**：`sortSessions` 置顶优先（`pinnedAt > 0`），其次 `updatedAt` 降序；标题前渲染 `.ws-pin-ic`（`arrowUp` 11px、`--muted`）；置顶/取消置顶后本地更新列表并通知刷新。
- **行操作与菜单**：删除内联 `.ws-act`；`.ws-sess-actions` 仅含 24px `.ws-more-btn`，默认 `visibility:hidden`，`.ws-sess:hover` / `:focus-within` / `.menu-open` 时可见，`@media (hover:none)` 与 ≤960px 常显；按钮 `aria-haspopup="menu"`、`aria-expanded`、`title="更多操作"`、`aria-label="更多操作：标题"`。点击打开 `.ws-row-menu`（`role="menu"`、`aria-label="会话操作"`，六项：`copy-id`、`fork-session`、`pin-session`、`rename-session`、分隔线、`archive-session`、`ask-delete-session`）；菜单互斥关闭项目菜单，外点（`[data-ws-row-menu]`/`[data-ws-row-menu-trigger]` 除外）与 Escape 关闭；打开后 `useLayoutEffect` 比较菜单底边与 `.ws-tree-scroll`，空间不足且上方足够时加 `.up` 向上展开。
- **动作**：复制 → `copyText(id)` 提示「已复制会话 ID：{id}」；分叉 → `chatSessionFork` 返回新会话，插入本地列表并选中、清项目折叠、通知刷新，提示「已分叉会话，上下文已保留」；置顶/取消置顶 → `chatSessionPin(id, next)`，本地合并返回 meta 并重排，提示「已置顶会话/已取消置顶」；重命名 → 原位 `input#wsRenameInput.ws-rename-input`（聚焦置尾、maxLength 200、`aria-label=重命名会话标题`），Enter/失焦提交（trim 后空拒绝并提示「标题不能为空」），Esc 取消，成功后更新本地标题、关闭输入并通知 `{ projectId, sessionId, title }`，提示「已重命名」；归档/删除沿用既有逻辑（菜单点击先关闭菜单，删除弹既有确认框）；运行中禁用分叉/归档/删除并设 title 提示，复制/置顶/重命名可用。
- **运行中行与样式**：运行中行不渲染 `.ws-sess-meta` 与 `.ws-run-tag`，保留 `.ws-mk.run`（`role=status`/`aria-label=运行中`，边框 `--muted-2`）；`.ws-more` 改 `--muted`、500 字重、悬停 `--surface-3`+`--ink-2`；`.ws-pin-ic`、`.ws-rename-input`、`.ws-row-menu`（含 `.up`、禁用 `.45`、危险色项）按 UI 规格实现。

### 9.4 归档页（`SettingsArchive.tsx` + `cr196-archive.css`）

- **状态**：`projects`、`overallCounts`（全部归档汇总）、`matchCounts`（当前关键字汇总）、`workspaceIds`（`workspace.projects.v1` 解析，用于「未加入工作区」标签）、`keyword`、`projectFilter`、`expanded`、`itemsByKey`、`totalsByKey`、`phaseByKey`（`loading`/`more`/`idle`）、`viewing`/`messages`/`confirmDelete`/`busy`；`querySeq` 与 `groupToken` 防止过期汇总/分组响应覆盖新状态。
- **汇总与分组**：`buildGroups(projects, counts, filter)` 按项目列表顺序生成分组（附已移除项目与未归属分组），`filter` 时只保留所选项目；`overallTotal = sum(overallCounts)`；默认全部项目且无关键字时 `visibleGroups` 仅含有归档记录的项目，全部收起 0 行；有筛选或关键字时自动展开命中分组并加载首批；`onChatSessionsChanged`（active 时）置 `preserveExpansion` 并 bump `refreshTick`，汇总 effect 在无筛选时保留原展开分组并清空已加载缓存重新懒加载首批。
- **懒加载**：`PAGE_SIZE = 20`；`loadGroupPage(group, offset, append, seq, kw)` 调分页 API（项目或未归属、关键字、offset/limit），`phase` 置 `loading`/`more`；首批完成写 `items`、`totals`（取 `page.total`）、`phase=idle`；加载更多用 `append` 追加；收起时递增该组 token 并清空已加载记录与 phase，再次展开重新加载首批。
- **UI**：工具条 `select#archProject.arch-select`（全部项目 + 项目 + 必要时已移除/未归属）→ `.arch-search`（`#archSearch`，占位/aria「搜索归档会话名称」）→ `.arch-summary`（`role=status`）；空态按「总归档为 0（无工具条，还没有归档的会话）／关键字无命中（没有匹配「kw」…＋清空搜索 `clear-arch-search`）／所选项目无归档（「项目名」暂无归档会话＋查看全部项目 `clear-arch-project`）」区分；分组头 `button.arch-group-head`（`aria-expanded`/`aria-controls`、chevron 旋转、图标、名称、未加入工作区 tag、数量）；分组体 `hidden`，加载中 `.arch-loading`（灰 spinner + 文案）、加载更多 `.arch-load-more`（浅灰，按 `total - rows.length` 计算剩余）、加载更多中 `.arch-loading`「正在加载更多…」；归档行/只读详情/永久删除确认沿用 v1.1；恢复与永久删除成功后 `notifyChatSessionsChanged` 触发汇总与展开组重载，并关闭详情/确认框、提示原文案不变。
- **CSS**：新增 `.arch-select`、`.arch-group-head` button 重置与悬停、`.arch-group-chev`（展开旋转 90°）、`.arch-group-body`、`.arch-group-head .tag`、`.arch-loading` flex 居中 + 灰 spinner `@keyframes archSpin`、`.arch-load-more`（浅灰、悬停浅灰底、disabled .55）；保留归档行/详情对话框/移动端媒体查询。

### 9.5 验证与边界

- 设计：`node scripts/verify-cr196-design.mjs` 146/146、37 图（UI-CR196-v1.2）。
- 软件隔离：`node scripts/verify-cr196-software.mjs` **90/90、0 页面异常、23 图**（脚本与 mock 更新：归档 25 条夹具、分页/汇总/置顶/分叉/重命名 IPC、120ms 分页延迟以观察加载态；新增工作区菜单/灰色/重命名/分叉/归档删除入口与归档默认收起/懒加载/加载更多/收起再展开/项目筛选/标题搜索/恢复与删除重载等断言）；详见 [REPORT-CR196-软件实现验证](../Test/REPORT-CR196-软件实现验证.md) 与 [cr196-software-results.json](../Test/cr196-software-results.json)。
- 构建：`npx tsc --noEmit`、`npm run build`、`cargo check --lib --offline`、`cargo check --lib --tests --offline` 通过；Rust 单测运行时未执行（已知本机测试链接/启动限制）。
- 未验证：真实 Tauri/WebView2 整窗、真实 SQLite 分页/汇总运行时与性能、真实 ChatPanel 渲染与重命名即时刷新、真实系统剪贴板、真实运行中任务保护、软件隔离下 `UI-SCROLL-001` 动态三帧/深色/1100/390 归档页逐项断言、读屏与用户验收。状态：**v1.2 已实现 · 隔离验证通过 · 待验收**；未发布、未替换便携版。

### 9.6 2026-12-25 增量调整：去掉工作区项目行会话数与归档菜单徽标（已授权编码实现 · 待验收）

- 用户反馈「历史记录上面不要显示会话条数的标识，归档会话的菜单上也不要显示」，经确认去掉两处：① 工作区左侧项目节点后的会话数（`.ws-proj-count`）；② 设置左栏「归档会话」分类右侧的数量徽标（`.set-nav-badge`）。其余计数保留（工作区头部「N 个项目」、项目工作台/历史浮层「会话历史」旁 `N / N`、归档页汇总与分组数量、添加/移除弹窗会话数、搜索提示、插件下载任务角标；`chatArchivedProjects` API 仍供 `SettingsArchive` 使用）。
- 实现：`WorkspaceHome.tsx` 不再渲染 `.ws-proj-count`，`workspace.css` 删除其规则；`settings/index.tsx` 移除 `archiveCount` 状态与 effect、`onChatSessionsChanged`/`api` 导入及归档菜单徽标 JSX（插件任务角标保留）；设计原型 `docs/UI/workspace-cr196/cr196.js`/`cr196.css` 同步移除并清理样式。
- 验证：软件隔离 `node scripts/verify-cr196-software.mjs` **90/90、0 页面异常、23 图**（相关断言改为校验两类元素不存在，其余 90 项复跑通过；截图 05、12 等重拍）；`npx tsc --noEmit`、`npm run build`、`cargo check --lib --offline`、`cargo check --lib --tests --offline` 通过；设计原型聚焦检查通过（工作区 4 项目无 `.ws-proj-count`、头部仍「4 个项目」；归档页无 `.set-nav-badge`、分组 23/1/1 与汇总 25 条/3 项目保留；项目工作台 `hist-count` 仍 9 / 9）。共享全量设计脚本同时包含并行 CR-197 主菜单导航调整（非本次范围），由对应增量维护验证结果。状态：**已实现 · 隔离验证通过 · 待验收**；未发布、未替换便携版。

### 9.7 2026-12-25 新增项目入口实现（已获「授权编码」· 独立隔离验证 21/21、4 图 · 待验收）

- 来源与授权：用户要求工作区添加项目按钮仅图标、点击弹出「已有项目／新增项目」；已有项目只从项目管理未加入项目中选择；新增项目沿用项目管理新建流程，创建后项目管理同步出现并自动加入工作区；移除项目仅移出工作区，项目管理与会话不动，真正删除在项目管理中操作。先更新 [UI-CR196 §14](../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md) 并通过设计验证 192/192、58 图，用户回复「授权编码」后实现。
- 复用（不复制表单或创建逻辑）：
  - `src/modules/projects/ProjectHome.tsx`：`ProjectFormModal` 由内部函数改为导出（`export function ProjectFormModal`），项目管理新建/编辑继续使用同一组件；新增可选 props `successToast?: (saved: api.Project) => string`（成功 toast 文案，缺省保持「项目已创建」/「项目已保存」）与 `notice?: string`（表单顶部 `.project-form-note` 说明，缺省不渲染）；既有调用方不传即完全保持原行为。`ProjectHome` 新增 `window` 监听 `app:projects-changed` 调用 `reload()`，使工作区新建项目后项目页列表同步刷新。
  - `src/api/index.ts` 未改：复用 `api.createProject(name, kind, rootUri, owner?, description?, tags?, projectId?)` → `create_project`、`api.pickProjectDirectory()` → `pick_project_directory`、`api.listProjects()`；`api.invoke` 在 `create_project`/`update_project`/`delete_project` 成功后自动派发 `window` 自定义事件 `app:projects-changed`，`App.tsx` 既有监听刷新项目列表，本次仅新增 `WorkspaceHome`、`ProjectHome` 监听。
  - 弹窗沿用共享 `Modal`（实际 DOM `.modal.nc-dialog`，内容宽 620px；与原型 `.modal.proj-modal` 类名不同，但表单结构、字段、顺序、校验与文案一致：项目名称、项目标识（可选）、类型（编码项目/办公项目）、负责人、项目描述、项目标签、本地目录只读+「浏览…」、取消/创建项目）。
- `src/modules/workspace/WorkspaceHome.tsx`：
  - 状态：`addMenu`、`createProjectOpen`、`scrollToProjectId`；effect：`addMenu` 外部点击/Escape 关闭（排除 `[data-ws-add-menu]`、`[data-ws-add-menu-trigger]`）；`scrollToProjectId` 查找 `.ws-proj[data-project=...]` 并 `scrollIntoView({ block: "nearest" })` 后清空；监听 `app:projects-changed` 调用 `api.listProjects().then(setProjects)` 刷新可选项目。
  - Header 添加按钮：`.ws-add-wrap` 内仅图标 `button#addProjectBtn.ws-add-btn`（`data-act="open-add-project"`、`data-ws-add-menu-trigger`、`aria-haspopup="menu"`、`aria-expanded={addMenu}`、`title`/`aria-label`「添加项目」、`folderPlus` 14px），点击 toggle 菜单并关闭项目/会话菜单与重命名；空工作区两处文字按钮「添加项目」调用 `openAddMenu` 打开同一菜单。
  - 选项菜单：`addMenu` 时渲染 `.ws-add-menu`（`role="menu"`、`aria-label="添加项目"`、`data-ws-add-menu`）两项 `role="menuitem"`：`choose-existing-project`「已有项目／从项目管理选择未加入的项目」→ 关闭菜单并打开既有「添加项目到工作区」弹窗（`avail = projects.filter(p => !workspaceIds.includes(p.id))`，天然排除已加入项目）；`choose-new-project`「新增项目／新建项目，同时显示在项目管理」→ 关闭菜单并 `setCreateProjectOpen(true)`。
  - 根级渲染：`createProjectOpen && <ProjectFormModal .../>`，传入 `onClose` 关闭表单、`successToast`（模板字符串返回「已创建项目「{saved.name}」并加入工作区，项目管理已同步出现」）、`notice`「沿用项目管理「新建项目」表单：创建成功后项目会出现在「项目管理」中，并自动加入当前工作区。」、`onSaved={(saved) => { setCreateProjectOpen(false); void addCreatedProjectToWorkspace(saved); }}`。
  - `addCreatedProjectToWorkspace(created)`：`setProjects` 追加新项目 → `persistWorkspace(nextIds)` 写入 `workspace.projects.v1` → `loadSessions(nextIds)` → `setCollapsed` 展开新项目 → `setScrollToProjectId(created.id)`；当前选中会话不变（新项目暂无会话）。
  - 移除确认框正文补充「项目管理中的项目不会被删除，会话记录也不做任何处理…如需真正删除项目，请在「项目管理」中操作。」；`confirmRemove` 逻辑不变（仅改工作区成员），不会调用项目删除或会话删除/归档接口。
- `src/modules/workspace/workspace.css`：`.ws-add-wrap`（relative inline-flex）、`.ws-add-btn` 26×26、`padding:0`、居中、`gap:0`；`.ws-add-menu`（绝对定位右对齐、`--surface`/`--line`/`--shadow-pop`）及按钮 hover/focus-visible、`.ws-add-menu-ico`（含暗色底）、`b`/`small` 文案层级；`.project-form-note`（`grid-column: 1 / -1`，说明条）。
- 设计对照：软件截图 `docs/Test/screenshots/cr196-add-project-software/`（`01-add-project-menu.png`、`02-new-project-modal.png`、`03-project-created-workspace.png`、`04-workspace-empty-menu.png`）与设计 `08a`～`08d` 核对：图标按钮无文字、菜单两项及说明、表单字段/说明/按钮、创建后新项目在工作区展开可见均一致；差异：共享 `Modal`/真实项目页而非原型 `.proj-modal`/stub 项目列表（软件项目页同步以 `app:projects-changed` + `list_projects` 断言与 `db.projects` 数据验证，未做真实项目页 DOM 像素对照）。
- 数据/接口：无新 API、无新表/字段/迁移；复用 `project` 表 `create_project` 与 `setting_default.workspace.projects.v1`（见 [DB-CR196](../DB/DB-CR196-会话归档与工作区成员数据设计.md) §6，无 schema 变更）。
- 验证：`node scripts/verify-cr196-add-project-software.mjs` **21/21、0 页面异常、4 图**（结果 `docs/Test/cr196-add-project-software-results.json`、时间 `2026-12-25T04:04:20.370Z`；新增独立入口 `scripts/cr196-harness/add-project-harness.tsx` 与 mock `create_project`/`pick_project_directory`，验证真实 `WorkspaceHome` + 共享 `ProjectFormModal` + 真实 `workspace.css`）；`npx tsc --noEmit`、`npm run build` 通过；本轮无 Rust 变更，沿用此前 `cargo check --lib --offline`／`cargo check --lib --tests --offline` 通过结果。共享 `scripts/verify-cr196-software.mjs` 在本轮并行 CR-197 改造期间未作为全量通过依据（其已同步新增项目用例与选择器）；`docs/Test/REPORT-CR196-软件实现验证.md` §7 记录本增量。
- 未验证：真实 Tauri/WebView2 整窗、真实 SQLite `create_project` 与 `pick_project_directory`、真实 App 项目页列表刷新与导航计数、真实运行中任务与用户验收；不按通过计。
- 状态：**已获「授权编码」并实现 · 独立隔离验证 21/21、4 图 · 待验收**；未发布、未替换便携版。

## CR-201 增量（2026-12-25，仅需求与设计 · 未授权编码）：工作区默认项目

- 关联：[CR-201](../PRD/CR-201-工作区默认项目与模型交互调整.md)／[STORY-251 CR-201](../Plan/Story/STORY-251-工作区多项目会话树.md#cr-201默认项目2026-12-25仅需求设计)／[UI-CR196-v1.5 §16](../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)／[DB-CR201](../DB/DB-CR201-工作区默认项目数据设计.md)／[LLD-CR201 §1](LLD-CR201-默认项目与模型交互实现方案.md)。
- 详细方案见 [LLD-CR201 §1](LLD-CR201-默认项目与模型交互实现方案.md)：`project` 表固定行 `id='default'`（无 schema 变更），`storage_layout` 新分类 `default-project/`，启动/接口 `ensure_default_project` 幂等；`list_projects` 排除 default，新增只读/ensure 命令 `workspace_default_project`；`create/update/delete_project` 拒绝保留 ID；工作区前端合并默认项目（顶部置顶、12px 间距、徽标「默认」、仅「+ 新建会话」无项目菜单、头部计数 +1、搜索含默认项目、空态改内联提示），归档页遇到 `default` 分组显示「默认项目」。
- 设计验证：`node scripts/verify-cr201-design.mjs` 工作区部分 A1～A16 通过（总 70/70、0 页面异常；`docs/Test/cr201-design-results.json`、29 图 `docs/Test/screenshots/cr201-design/`）。
- 本次**未修改**任何正式源码、数据库、配置或构建产物；上述为未来编码方案与验证计划，正式实现须用户明确授权后在 FEAT-021 独立执行会话落地。
