---
id: STORY-251
type: story
title: "工作区多项目会话树"
parent: FEAT-021
---

# STORY-251：工作区多项目会话树

- 类型：用户故事
- 所属 Feature / PRD：[FEAT-021 会话中心工作台](../Feature/FEAT-021-会话中心工作台.md) / [CR-196](../../PRD/CR-196-主菜单折叠工作区与会话归档.md)
- 来源与确认依据：2026-12-24 用户指令「2.增加一个主菜单，工作区，放到概览的下面，工作区与ai工作台基本一致，不同的是左侧的会话区，会话区是一个二级树，一级节点是项目，二级是会话记录。可以添加项目/移除项目，会话记录不受影响。工作区的会话历史和项目的互通。工作区每个会话默认显示最近的五条，其他的折叠，点击查看更多出现。但是如果正在执行中的会话有6条，就要显示6条」。首轮仅需求/设计（119/119）；用户反馈「历史记录会话的缩进有问题」等两点后先修订设计为 **UI-CR196-v1.1**（缩进对齐）并验证 128/128；随后用户回复「以上修改完成后，授权编码，但是不要重复造轮子，该复用的复用」，实施正式编码并完成 v1.1 软件验证（60/60）。第三轮用户反馈「工作区历史记录的操作按钮悬浮后出现，跟ai工作台的历史记录一样，操作按钮放到...里面，点击后下拉显示，工作台历史记录有的操作工作区也要有。加载很多的蓝色太亮了，换成浅灰色，执行中也不要下面的文字标识」——已先修订设计为 **UI-CR196-v1.2** 并通过设计验证（146/146、37 图）；2026-12-25 用户回复「授权编码」后按 v1.2 实现，软件隔离验证 **90/90、23 图**。
- 负责人 / 优先级 / 状态 / 依赖：主代理 / 高 / **已实现 · 待验收（v1.1／v1.2）** / 依赖 FEAT-021 真实 `ChatPanel` 与项目级会话数据、FEAT-011 运行态、`ToolHome/FileManager/BrowserPane`、CR-195 辅助栏样式、既有 `setting_default`、全局滚动条机制、既有会话置顶/分叉/重命名 API 与共享剪贴板 `copyText`。
- 目标：作为同时推进多个项目的用户，我希望在概览下方直接进入工作区，在左侧「项目 → 会话记录」树浏览并继续各项目会话，无需逐个进入项目窗口；可增减工作区项目而不影响任何已有会话；会话行操作与 AI 工作台历史一致并通过悬浮「…」下拉菜单完成。
- 本次包含（v1.1 已实现）：主菜单「工作区」（概览下方）与 `workspace` 路由/首页窗口懒加载；左侧 288px 二级树（项目折叠、文件夹图标砖、有效会话计数、0 会话提示；会话状态点/旋转 `role=status`、标题、元信息复用 `sessionRuntime`、当前选中、运行中保护）；**v1.1 缩进对齐**（状态点=文件夹中心=引导线，标题=项目名，查看更多对齐）；默认最近 5 条 + 「查看更多 · 还有 N 条」/「收起」，运行中会话/当前选中/搜索命中不折叠；搜索按项目名/会话标题；添加项目弹窗（仅未加入项目、多选、计数、空工作区）、移除确认（保留项目与会话、运行中不中断提示）、项目菜单「在项目中打开/从工作区移除」；中间复用真实 `ChatPanel`（同项目同数据、控制器选择/新建草稿、`intendedSessionRef` 防竞态）；与项目窗口会话互通（`requestOpenSession` 意图 + `app:chat-sessions-changed` 通知）；右侧复用 `ToolHome/FileManager/BrowserPane` 与 360px/覆盖层规则；≤960px 左树/会话单栏切换。
- v1.2 实现（2026-12-25 授权编码）：① 行右侧改为悬浮/聚焦才显示的 24px「…」更多按钮（触控/≤960 常显），移除内联 `.ws-act`；点击弹出 `role=menu` 下拉：复制会话 ID／分叉会话／置顶（已置顶显示取消置顶）／重命名／分隔线／归档会话／删除会话；复制复用 `clipboard.ts`、分叉 `chatSessionFork` 并选中、置顶 `chatSessionPin` 排项目首位+置顶图标且可取消、重命名原位 `#wsRenameInput`（Enter/失焦提交、Esc 取消、空标题拒绝、通知带 title 同步 ChatPanel 当前标题）、归档沿用撤销浮层、删除沿用确认框；运行中禁用分叉/归档/删除并提示，复制/置顶/重命名可用；底部行菜单空间不足加 `.up` 向上展开不被裁切；②「查看更多/收起」、行「…」、运行中旋转标记改中性浅灰（`--muted`/`--muted-2`）；运行中行不渲染 `.ws-sess-meta`/`.ws-run-tag`，保留旋转标记与可访问名称；③ 详见 [UI-CR196-v1.2 §12](../../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)、[LLD §9](../../LLD/LLD-CR196-主菜单折叠工作区与会话归档实现方案.md)。
- 本次不包含：正式软件发布/替换便携版；不改概览/项目管理/知识库/服务器/数据库页面；不改 AI 运行时、消息格式、发送/审批/权限；不做跨项目移动/复制会话或批量操作；辅助栏工具视图本体沿用 CR-195；v1.2 不新增工作区会话数据或第二套组件。
- 方案：[LLD-CR196 §2／§3.2／§3.3／§3.4](../../LLD/LLD-CR196-主菜单折叠工作区与会话归档实现方案.md)（v1.1 已实现）；v1.2 设计见 [UI-CR196-v1.2 §12](../../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)（正式编码需用户明确授权后增补 LLD 与工作包）；设计：[UI-CR196-v1.2 §3～§4、§12](../../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)；DB：[DB-CR196](../../DB/DB-CR196-会话归档与工作区成员数据设计.md)（`workspace.projects.v1` 复用 `setting_default`）；工作包：[WP-CR196](../../LLD/WP-CR196-FEAT021-主菜单折叠工作区与会话归档工作包.md)。
- 验收标准：AC-CR196-04～AC-CR196-11、AC-CR196-22，以及 AC-19／20／21 中工作区相关条款；**v1.2 新增 AC-CR196-24～26**（行操作入口与菜单、动作、运行中禁用、浅灰与执行中无下方文字；AC-27～29 的归档页部分归 STORY-252，工作区联动部分见 AC-29）；**2026-12-25 新增项目入口 AC-CR196-31～34**（图标添加菜单、已有项目仅未加入、新增项目复用表单并同步项目管理、移除仅移出工作区）（[CR-196 §3／§9](../../PRD/CR-196-主菜单折叠工作区与会话归档.md#3-验收标准)）。
- 实现位置：v1.1 `src/modules/workspace/WorkspaceHome.tsx`、`workspace.css`、`src/store/app.tsx`（Route workspace）、`src/App.tsx`、`src/modules/chat/sessionEvents.ts`、`sessionOpenIntent.ts`、`ChatPanel.tsx`、`src/api/index.ts`；v1.2 修改 `WorkspaceHome.tsx`、`workspace.css`，新增共享 `src/modules/chat/clipboard.ts`，并修改 `ChatPanel.tsx`（改导入与 title 同步）、`sessionEvents.ts`（`title?: string`）。
- 验证结果：**设计（v1.2）** `node scripts/verify-cr196-design.mjs` **146/146、0 页面异常**（37 图；行「…」显隐、菜单顺序、复制/分叉/置顶/取消置顶/重命名、运行中禁用与提示、底部向上展开、浅灰令牌、运行中无 meta/run-tag 等）；**正式软件（v1.2）** `node scripts/verify-cr196-software.mjs` **90/90、0 页面异常**（23 图；真实 `WorkspaceHome` + mock IPC，ChatPanel 为契约替身）；本故事相关 v1.2 软件断言：行操作默认隐藏/悬停显示、浅灰计算色、无内联按钮、运行中行无 meta/run-tag、六项菜单顺序、复制提示、置顶/取消置顶（首位+图标+回原位）、重命名（空拒绝/Enter 提交并同步当前会话标题/Esc 取消）、分叉并选中+计数 10、运行中菜单禁用与 `.up` 边界、通过菜单归档撤销与删除确认；v1.1 断言（4 项目/13 行/第 6 条运行中/缩进/查看更多/搜索/添加移除/新建草稿/辅助栏/空工作区）复跑通过；`npx tsc --noEmit`、`npm run build`、`cargo check --lib --offline`、`cargo check --lib --tests --offline` 通过。未验证：真实 Tauri/WebView2、真实 ChatPanel 渲染与双实例并发、真实剪贴板/运行中保护、软件深色/1100/动态滚动三帧、用户验收。
- 验收结论及依据：**待验收**（v1.1／v1.2 隔离组件与设计验证通过，不代表用户已验收或正式发布）。

- **2026-12-25 CR-200 联动（仅需求与设计，未授权编码）**：用户要求未发送新会话不保留、已输入草稿再次新建时恢复、新会话排在非置顶会话第一、置顶会话仍在前；经三项问答确认（未发送含输入草稿均不进入历史、按项目保留草稿；置顶在前、新会话非置顶第一；旧空白会话自动清理且迁移前备份）。工作区左侧项目→会话树在本 CR 范围内随之调整：未发送新会话不新增树行、不计入项目有效会话数；点击项目 `+` 进入该项目草稿态并恢复项目草稿；首条消息发送后正式会话出现在对应项目列表的非置顶第一位（置顶会话仍在前），计数与 5 条折叠/运行中强制显示沿用本故事规则。验收标准单源见 [STORY-021 CR-200 AC-STORY-021-CR200-01～10](STORY-021-多会话历史与后台任务.md#cr-200未发送新会话草稿与列表置顶2026-12-25仅需求设计)；需求 [CR-200](../../PRD/CR-200-未发送新会话草稿生命周期与列表排序.md)、设计 [UI-CR200-v1](../../UI/文档/UI-CR200-新会话草稿与列表排序设计.md)。本故事既有的「新建会话在项目顶部插入草稿会话行并计数」描述由 CR-200 替代；历史实现与验证不改写。**未修改正式软件源码或数据库，待用户确认设计与编码授权。**

- 2026-12-25 增量调整（已授权编码实现 · 待验收）：按用户确认去掉工作区左侧项目名后的会话数（`.ws-proj-count` 不渲染），项目节点只保留折叠箭头、文件夹图标与项目名；头部「N 个项目」、项目工作台历史计数与搜索提示等保留。软件隔离 90/90、23 图；详见 [UI-CR196 §13](../../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)、[LLD §9.6](../../LLD/LLD-CR196-主菜单折叠工作区与会话归档实现方案.md)、[REPORT-CR196-软件实现验证](../../Test/REPORT-CR196-软件实现验证.md)。

- 2026-12-25 新增项目入口增量（获用户「授权编码」后已实现 · 独立隔离验证 21/21、4 图 · 待验收）：用户要求添加项目按钮仅图标，点击弹出「已有项目／新增项目」；已有项目仅从项目管理未加入项目中选择；新增项目沿用项目管理新建流程（导出复用 `ProjectFormModal`，新增可选 `successToast`/`notice`）并同步出现在项目管理；移除仅移出工作区显示、真正删除在项目管理（确认文案补充说明）。实现：`WorkspaceHome.tsx`（`addMenu`/`createProjectOpen`/`addCreatedProjectToWorkspace`/`scrollToProjectId`、仅图标 `#addProjectBtn`、`.ws-add-menu` 两项菜单、空工作区文字按钮打开同一菜单、`app:projects-changed` 监听）、`workspace.css`、`ProjectHome.tsx`（导出表单 + `app:projects-changed` 重载）。设计见 [UI-CR196 §14](../../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)（设计验证 192/192、58 图，`cr196-add-project-design-results.json`）。软件验证：`node scripts/verify-cr196-add-project-software.mjs` **21/21、0 页面异常、4 图**（`cr196-add-project-software-results.json`，截图 `docs/Test/screenshots/cr196-add-project-software/`）；`npx tsc --noEmit`、`npm run build` 通过；共享全量脚本因并行 CR-197 改造未作为本轮通过依据。未验证：真实 Tauri/WebView2、真实 SQLite `create_project` 与目录选择、真实 App 项目页/导航计数、用户验收。详见 [LLD §9.7](../../LLD/LLD-CR196-主菜单折叠工作区与会话归档实现方案.md)、[REPORT-CR196-软件实现验证 §7](../../Test/REPORT-CR196-软件实现验证.md)。

<a id="cr-201默认项目2026-12-25仅需求设计"></a>

## CR-201：工作区默认项目（2026-12-25，首轮仅需求与设计；获「授权编码」后已实现 · 隔离验证 29/29 · 待验收）

- 来源：用户 2026-12-25 原文「1. 工作区需要一个默认的项目，这个项目不在项目管理中显示，文件在默认路径 data 中新建一个存储，这里主要是这用户临时的任务使用。默认项目指定，且需要跟普通项目有一定的间距。」复用 FEAT-021／STORY-251，不新建业务层级。
- 范围：系统固定项目「默认项目」（id `default`）始终置顶在工作区左树，不在项目管理/添加项目候选中显示、不可移除/删除/改名；文件保存在数据根的独立新存储目录 `default-project/`（默认 `data/default-project/`，随数据根迁移）；默认项目与普通项目列表间距 12px（普通项目之间 2px）；行内仅有「+ 新建会话」，会话能力与普通项目一致；工作区头部计数含默认项目；工作区不再出现空项目整页空态，改为默认项目 + 内联添加提示。
- 设计：[UI-CR196-v1.5 §16](../../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)；唯一原型 [仿真原型UI.html?design=workspace-cr196](../../UI/仿真原型UI.html?design=workspace-cr196)（`scene=workspace-empty` 同「仅默认项目」场景）。
- 方案与数据：[LLD-CR201 §1](../../LLD/LLD-CR201-默认项目与模型交互实现方案.md)（并见 LLD-CR196 增量）、[DB-CR201](../../DB/DB-CR201-工作区默认项目数据设计.md)。
- 验收标准（单源）：[AC-CR201-01～07](../../PRD/CR-201-工作区默认项目与模型交互调整.md#22-验收标准部分-a)（工作区置顶与空态、会话操作、12px 间距与计数、项目管理隐藏、存储目录、主题/窄屏/滚动、越界）。
- 设计验证：`node scripts/verify-cr201-design.mjs` 覆盖默认项目置顶/徽标/无项目菜单、12px 间距、计数含默认项目、项目管理与已有项目候选不含默认项目（设计验证结果见 [REPORT-CR201-设计验证](../../Test/REPORT-CR201-设计验证.md)）。

### CR-201 实现结果（2026-12-25，获用户「授权编码」后 · 隔离验证 29/29 · 待验收）

- 授权与范围：2026-12-25 用户回复「授权编码」；单特性执行会话仅执行 FEAT-021／STORY-251 的 CR-201 增量（WP-201-A），按 [UI-CR196-v1.5 §16](../../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)、[LLD-CR201 §1](../../LLD/LLD-CR201-默认项目与模型交互实现方案.md)、[DB-CR201](../../DB/DB-CR201-工作区默认项目数据设计.md) 实现；未修改 CR-201 部分 B/C（STORY-247/128）或其它特性文件。
- 实现位置：
  - 后端：`src-tauri/src/storage_layout.rs`（`DEFAULT_PROJECT_CATEGORY = "default-project"` 追加进 `CATEGORIES`）；`src-tauri/src/commands/projects.rs`（`DEFAULT_PROJECT_ID = "default"`；`ensure_default_project(conn, root)` 幂等创建 `<数据根>/default-project` 目录与固定 `project` 记录，已存在时仅同步 `name/type/rootUri`、空 `icon/iconColor` 补 `sparkles/blue`，不动 `owner/description/tags/createdAt/updatedAt` 与会话；`list_projects_inner` 以 `WHERE id <> 'default'` 排除默认项目；`resolve_project_id` 拒绝创建 `id='default'`；`update_project_inner`／`delete_project_inner` 对 `default` 返回「默认项目为系统内置，不能修改/删除」；新增命令 `workspace_default_project()`）；`src-tauri/src/lib.rs`（`db::init` 后调用一次 ensure，失败仅 `eprintln!` 不阻断启动；`generate_handler!` 注册 `workspace_default_project`）；新增 Rust 单测 7 个（`projects.rs` 5 个、`storage_layout.rs` 2 个）。
  - 前端：`src/api/index.ts`（`workspaceDefaultProject()`）；`src/modules/workspace/WorkspaceHome.tsx`（并行加载默认项目并支持常量降级；`.ws-default-group` 置顶渲染 `.ws-proj--default`：名称「默认项目」、徽标「默认」、`sparkles` 图标、`data-project="default"`/`data-default-project="true"`/`aria-controls="ws-sess-default"`、仅「+ 新建会话」无项目「…」菜单；头部计数 = 普通项目数 + 1、会话数含默认项目；搜索含默认项目名称与会话标题并命中置顶/无命中隐藏/清空恢复；无普通项目时显示默认项目 + `.ws-empty--inline`「尚未添加常用项目」与添加项目入口，不再出现「工作区还没有项目」整页空态；未选会话引导改为默认项目/添加项目说明；默认项目会话纳入 `loadSessions`/刷新/恢复/撤销归档/`nextAfterRemoval`；移除逻辑与移除弹窗防御 `default`；默认项目新建 toast「已在「默认项目」新建临时会话（草稿），文件存放在 data/default-project」）；`src/modules/workspace/workspace.css`（`.ws-default-group` 12px、`.ws-proj.ws-proj--default .ws-proj-ico` 主色浅底/主色、`.ws-proj-badge`、`.ws-empty--inline` 按设计有效计算值对齐）；`src/modules/settings/SettingsArchive.tsx`（`default` 分组/下拉/恢复 toast/查看器映射为「默认项目」；`inWorkspace('default')` 为真不显示「未加入工作区」）。
- 验证结果：
  - 隔离软件验证：`node scripts/verify-cr201-workspace-software.mjs` **29/29 通过、11 张截图、0 页面异常**（`2026-12-25T08:50:35.689Z`；结果 [cr201-workspace-software-results.json](../../Test/cr201-workspace-software-results.json)、截图 `docs/Test/screenshots/cr201-workspace-software/`）；覆盖 A1～A28（置顶/徽标/无菜单/仅新建/12px/计数/搜索/空态/会话菜单·置顶·重命名·分叉·归档撤销·删除/新建项目与移除回归/归档页映射/`UI-SCROLL-001` 左树动态三态/1440×900 浅深·1100×700·390×844/设计同条件计算样式对照）。
  - 静态与构建：实现完成时 `npx tsc --noEmit`、`npm run build`、`cargo check --lib --offline` 通过；最终复跑 `npx tsc --noEmit` 与 `npm run build` 因并行 CR-200 正在修改 `src/modules/chat/ChatPanel.tsx`（TS2339 第 324 行、TS2322 第 2505 行）失败，`npx vite build` 通过；`cargo test --lib --offline --no-run` 因并行 CR-200 测试文件编译错误（`chat_cr130_tests.rs:140` E0425、`chat_cr200_tests.rs:266` E0507）未生成测试二进制，**Rust 单测未执行**（编译日志未涉及本工作包文件）。
  - 详见 [REPORT-CR201-工作区软件实现验证](../../Test/REPORT-CR201-工作区软件实现验证.md)。
- 未验证边界：真实 Tauri/WebView2 整窗、真实 SQLite 记录写入与 `<数据根>/default-project` 目录创建、数据根切换迁移、真实 ChatPanel 渲染与默认项目会话、真实项目管理页/主导航角标（隔离验证以 `list_projects` 排除 default 的 mock 与候选用例覆盖数据语义）、Rust 单测执行、用户验收。窄屏 `+` 新建后保持左树视图并选中新会话，沿用既有普通项目行为（设计原型会切到会话视图），未在本次扩大范围调整。
- 状态：**已授权编码并实现 · 隔离验证 29/29 · 待验收**（非用户已验收；未 commit／push／打包／替换便携版）。

<a id="cr-202已读不显示灰点仅未读显示状态点2026-12-25"></a>

## CR-202：已读会话不显示灰点，仅未读显示状态点（2026-12-25，已授权编码并实现）

- 类型：界面行为调整；复用 FEAT-021／STORY-251；来源用户 2026-12-25 指令「授权编码，有个地方需要调整，已读的会话前面不要出现灰色的小圆点，只有未读的会话才需要」；需求 [CR-202](../../PRD/CR-202-已读会话不显示灰点仅未读显示状态点.md)、设计 [UI-CR202-v1](../../UI/文档/UI-CR202-未读状态点设计.md)／[UI-CR196-v1.6 §17](../../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)。
- 范围：工作区树会话行与项目 AI 工作台历史列表统一为「已读不显示状态点（无灰点）；仅未读显示绿色/红色/橙色状态点（role=img、aria-label/title 可读）；运行中优先显示旋转标记（role=status）」；项目历史 `HistoryBody` 已按 CR-065 符合，本次设计原型同步、正式代码回归核对不改。
- 验收标准（单源）：

| 编号 | 验收标准 |
| --- | --- |
| AC-CR202-01 | 给定工作区树，对应为已读（`unread` 空/`none`）且非运行中的会话行，不渲染可见状态点（无灰色 `.ws-mk`），标题/缩进/引导线与未读行对齐一致。 |
| AC-CR202-02 | 给定会话为未读（`success/green/done`、`failed/failure/error/red`、其余非空如 `pending`），工作区树显示对应绿/红/橙状态点，带可读 `role="img"`、`aria-label`/`title`；进入会话清空 unread 后点消失。 |
| AC-CR202-03 | 给定会话运行中，显示旋转标记（`role="status"`、`aria-label="运行中"`），优先于未读状态点；项目 AI 工作台历史列表与工作区树显示规则一致；已读/当前会话无状态点。 |
| AC-CR202-04 | 浅/深主题、1100×700/390×844、`UI-SCROLL-001` 与置顶/选中/菜单/归档/删除等既有工作区行为不回归；先更新可操作设计与设计验证，再改正式前端。 |

- 设计验证：`node scripts/verify-cr202-design.mjs` **21/21、0 页面错误、5 图**（`2026-12-25T10:12:21.410Z`；[REPORT-CR202-设计验证](../../Test/REPORT-CR202-设计验证.md)）。
- 软件实现：`WorkspaceHome.tsx`（仅 running/unread 条件渲染 `.ws-mk`，已读行不渲染点元素；未读带 role/aria/title）、`workspace.css`（`.ws-mk.dot-good/.dot-bad/.dot-warn` 语义色，保留运行中环与选中外圈）；`HistoryBody.tsx` 未改（已符合）。
- 验证结果：隔离软件 `node scripts/verify-cr200-software.mjs` **22/22、0 页面错误**（`2026-12-25T10:46:54.035Z`，CR-202 相关 10 项通过；[REPORT-CR202-软件验证](../../Test/REPORT-CR202-软件验证.md)／[cr200-software-results.json](../../Test/cr200-software-results.json)／截图 `docs/Test/screenshots/cr200-software/`）。
- 状态：**已授权编码并实现 · 隔离验证通过 · 待验收**；真实 Tauri/WebView2、真实未读后端写入/清除与用户验收未执行；未打包/未发布/未提交。

<a id="cr-209默认项目与办公项目纳入未发送新会话草稿2026-12-28确认修复"></a>

## CR-209：默认项目与办公项目纳入未发送新会话草稿（2026-12-28，确认修复）

- 类型：需求变更（工作区默认项目与 `work` 办公项目的新会话草稿联动）；所属 [FEAT-021 会话中心工作台](../Feature/FEAT-021-会话中心工作台.md) / [STORY-251](STORY-251-工作区多项目会话树.md)，验收标准单源引用 [STORY-021 AC-STORY-021-CR209-01～06](STORY-021-多会话历史与后台任务.md#cr-209默认项目与办公项目纳入未发送新会话草稿2026-12-28确认修复)，需求见 [CR-209](../../PRD/CR-209-默认项目与办公项目纳入新会话草稿.md)。
- 来源与确认依据：2026-12-28 用户在工作区多次点击创建仍出现多个新会话并追问原因；只读核查确认默认项目（`default`，`type=work`，见 CR-201）与办公项目在 `ChatPanel` 被 `!props.office` 排除出 `ordinaryProjectDraft`，点击项目 `+` 走旧 `createSession` 立即写入空会话，且 CR-201 默认项目提示语「新建临时会话（草稿）」与实际不一致。用户回复「确认修复」授权修订并修复。
- 目标：工作区默认项目与 `work` 办公项目的项目 `+` 与普通编码项目一致，进入该项目唯一草稿态、不新增树行/不计数；空白离开丢弃、有内容按项目保留恢复；发送首条消息后才在置顶之后非置顶第一生成唯一正式会话行并同步选中/计数/折叠；残余空白「新会话」行由 v2 启动迁移备份后清理。
- 本次包含：工作区默认项目/办公项目行 `+` 复用 `ChatPanel` 草稿态（去掉 `office` 对草稿生命周期的排除）；默认项目 toast 与真实草稿行为一致；工作区树选中/计数/折叠/排序既有规则沿用；`verify-cr200-software.mjs` 增加默认/办公项目夹具与断言；`migration.cr200.v2` 残余空白清理（含默认/办公项目）先备份校验、失败中止、幂等、可恢复。
- 本次不包含：CR-201 默认项目置顶/徽标/12px 间距/无项目菜单/项目管理排除等改动；CR-196 归档/删除/行菜单/搜索/折叠规则改动；办公项目文档编辑/审阅/成果能力改动；真实 Tauri/WebView2 与用户验收；打包/发布/替换便携版。
- 实现位置：`src/modules/chat/ChatPanel.tsx`（`ordinaryProjectDraft` 移除 `!props.office`，工作区 `ChatPanel office={chatProject.kind === "work"}` 传参保持，仅草稿资格不再排除办公项目）；`src/modules/workspace/WorkspaceHome.tsx`（跨项目切换/新建修复：显式目标会话不被首屏瞬时空草稿态清空；`handleController` 增加项目身份守卫与 `controllerLiveRef`，旧 ChatPanel 卸载通知不清新项目控制器，pending 新建只调用目标项目控制器）；`src-tauri/src/commands/chat_cr200.rs`（迁移标记 `migration.cr200.v2`，候选查询本身不按项目类型过滤，含 `default`/`work` 项目残余空行）；`scripts/cr200-harness/mock-ipc.js`（默认项目 `kind=work`、`p2` 办公项目夹具）；`scripts/verify-cr200-software.mjs`（默认/办公项目草稿、重复点击、恢复、提升断言与截图）。其他工作区 UI 规则未改。
- 验证结果：见 [REPORT-CR209-默认项目办公项目草稿修复验证](../../Test/REPORT-CR209-默认项目办公项目草稿修复验证.md)（含隔离软件验证结果与截图、构建/测试结果及未验证项）；设计沿用 [UI-CR200-v1](../../UI/文档/UI-CR200-新会话草稿与列表排序设计.md)（未改视觉资源）与 [UI-CR196-v1.5 §16](../../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)。
- 状态：**已实现 · 隔离验证通过 · 待验收**；真实桌面/WebView2、真实 SQLite 迁移/备份执行与用户验收未执行；未打包/未发布、未替换便携版（需另行授权）。

<a id="cr-210工作区临时新会话行联动2026-12-28仅需求设计"></a>

## CR-210：工作区临时新会话行联动（2026-12-28，仅需求与设计）

- 类型：需求变更（工作区树对 CR-210 临时「新会话」行的联动展示）；所属 [FEAT-021 会话中心工作台](../Feature/FEAT-021-会话中心工作台.md) / [STORY-251](STORY-251-工作区多项目会话树.md)，验收标准单源引用 [STORY-021 AC-STORY-021-CR210-01～05](STORY-021-多会话历史与后台任务.md#cr-210新会话临时列表项2026-12-28仅需求设计)，需求见 [CR-210](../../PRD/CR-210-新会话临时项项目标识与空会话欢迎态.md)。
- 范围：工作区左侧「默认项目」与普通项目点击 `+` 进入草稿态时，自动展开所属项目并在该项目置顶会话之后、非置顶会话之前即时渲染一条选中的临时「新会话」行（带「草稿」轻标签、无灰点、无「…」操作菜单、不计入计数、不受 5 条折叠隐藏）；切走其他会话或切到其他项目新建时原临时行立即消失；发送首条消息后原地转为正式会话并保持非置顶第一。其余工作区树缩进（v1.1）、行操作菜单（v1.2）、默认项目间距（CR-201）与未读点（CR-202）保持不变。
- 设计与方案：[UI-CR210-v1](../../UI/文档/UI-CR210-新会话临时项项目标识与空会话欢迎态设计.md)（唯一原型 [仿真原型UI.html?design=chat-new-cr210](../../UI/仿真原型UI.html?design=chat-new-cr210)）、[LLD-CR210](../../LLD/LLD-CR210-新会话临时项项目标识与空会话欢迎态实现方案.md)。
- 状态：**已实现 · 隔离验证通过 · 待验收**；2026-12-28 获用户「授权编码」后已在 `WorkspaceHome.tsx`、`workspace.css` 与 `ChatPanel.tsx` 实现并通过 `verify-cr210-software.mjs` 25/25 与 `verify-cr200-software.mjs` 35/35（见 [REPORT-CR210-软件实现验证](../../Test/REPORT-CR210-软件实现验证.md)）；真实桌面与用户验收未执行，未打包/发布。

<a id="bug-069点击打开未读会话后小圆点立即消失2026-12-28授权编码"></a>

## BUG-069：点击打开未读会话后小圆点立即消失（2026-12-28，已授权编码）

- 类型：缺陷修复（复用 FEAT-021／STORY-251，联动 FEAT-011／STORY-021）；需求与精简方案见 [BUG-069](../../PRD/BUG-069-工作台已读会话未读点延迟消失.md)；设计见 [UI-CR202-v1.1](../../UI/文档/UI-CR202-未读状态点设计.md)；滚动条义务 `UI-SCROLL-001`（[UI-CR049-v1](../../UI/文档/UI-CR049-滚动条按需显示.md)，本次不改动滚动容器，回归核对无溢出与按需显隐不回归）；DB 不适用。
- 来源与授权：2026-12-28 用户反馈「工作台，已读的会话前面的小圆点提示，很久才会消失，需要在点击打开该会话后，立即消失」，只读定位根因并确认方案后用户回复「授权编码」。
- 验收标准（单源）：

| 编号 | 验收标准 |
| --- | --- |
| AC-BUG069-01 | 工作区树中点击任一未读会话（成功绿/失败红/待处理橙）后，该会话前小圆点立即消失（不等待消息加载或窗口 `focus`），并持久化 `chat_session_update({ id, unread: "" })`。 |
| AC-BUG069-02 | 点击打开并已读后切走至其他会话，原会话不再反弹未读点；运行中旋转标记优先显示且不受影响。 |
| AC-BUG069-03 | 项目 AI 工作台历史列表与工作区树跨入口轻量同步已读（`read: true`），已读清除不触发整树重拉闪烁。 |
| AC-BUG069-04 | 后端 `chat_session_update({ unread: "" })` 失败时不假装已读，回滚恢复原未读状态点。 |
| AC-BUG069-05 | 先更新并验证可操作设计原型（`UI-CR202-v1.1`），再修改正式前端；`tsc`、`npm run build`、隔离软件回归（含慢消息加载与失败回滚用例）通过，0 页面错误；CR-200/202/209 与 `UI-SCROLL-001` 不回归。 |

<a id="cr-212工作区新建会话入口去成功提醒联动2026-12-29仅需求设计"></a>

## CR-212：工作区新建会话入口去成功提醒联动（2026-12-29，已授权编码并实现 · 隔离验证 14/14 · 待验收）

- 类型：界面行为调整（工作区项目树与项目 AI 工作台／AI 侧栏新建入口不再弹成功提醒）；所属 [FEAT-021 会话中心工作台](../Feature/FEAT-021-会话中心工作台.md) / [STORY-251](STORY-251-工作区多项目会话树.md)，验收标准单源引用 [STORY-021 AC-STORY-021-CR212-01～03](STORY-021-多会话历史与后台任务.md#cr-212新建-ai-会话不弹成功提醒2026-12-29仅需求设计)，需求见 [CR-212](../../PRD/CR-212-AI会话框四项体验调整.md)。
- 来源与确认依据：2026-12-29 用户反馈「新建 AI 会话时，不要弹出提醒」，确认移除所有新建成功提醒。本段仅登记工作区侧联动，不重复维护 AC。2026-12-29 获「授权编码」后由 FEAT-011 执行上下文在 `WorkspaceHome.tsx` 删除默认项目新建成功 toast（工作区项目树与 AI 工作台／AI 侧栏新建入口核查均无成功提示），隔离验证 `node scripts/verify-cr212-software-a.mjs` **14/14、0 页面异常**（详见 [REPORT-CR212-软件实现验证](../../Test/REPORT-CR212-软件实现验证.md)）。
- 范围与替代：工作区左侧树普通编码项目、办公项目与默认项目行点击 `+` 成功后不弹 toast（替代 [CR-201](../../PRD/CR-201-工作区默认项目与模型交互调整.md) 默认项目新建提示「已在「默认项目」新建临时会话（草稿），文件存放在 data/default-project」与 [UI-CR196](../../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md) 普通项目新建成功提示；旧设计原型 `workspace-cr196/cr196.js` 保留为历史，不修改旧稿）；临时「新会话」行出现并选中、草稿欢迎态、计数与折叠、新建失败错误提示、归档撤销等非新建类提示均沿用既有设计（[UI-CR210-v1](../../UI/文档/UI-CR210-新会话临时项项目标识与空会话欢迎态设计.md)、[UI-CR196](../../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)）。
- 设计与验证：可操作原型见 [UI-CR212-v1](../../UI/文档/UI-CR212-AI会话框四项体验调整设计.md)（唯一入口 [仿真原型UI.html?design=chat-composer-cr212](../../UI/仿真原型UI.html?design=chat-composer-cr212)，`view=workspace` 覆盖工作区项目树 `+`，`view=workbench` 覆盖项目 AI 工作台历史 `+`，`view=sidebar` 覆盖项目页 AI 侧栏 `+`）；场景 `SC-212-01／02` 由 `scripts/verify-cr212-design.mjs` 验证。
- 状态：**已实现 · 隔离验证通过 · 待验收**（2026-12-29 获「授权编码」；仅改 `src/modules/workspace/WorkspaceHome.tsx`；临时行即时出现与选中保留，失败提示与非新建提示保留；`npx vite build` exit 0，`npx tsc --noEmit` 因他人未提交的 `ChatPanel.tsx:2406` 既有类型错误失败，非本次改动；真实 Tauri/WebView2 与用户验收未执行，未提交／未打包／未发布）。

- 实现位置：`src/modules/chat/sessionEvents.ts`（`read?: boolean` / `unread?: string | null`）；`src/modules/workspace/WorkspaceHome.tsx`（`patchSessionUnread`、`markSessionReadImmediate`、`pendingReadIdsRef`、`selectSession` 点击同步清未读并持久化、`onChatSessionsChanged` 轻量已读就地同步、`loadSessions` 在途已读保护）；`src/modules/chat/ChatPanel.tsx`（`openSession` 点击未读会话立即乐观清除并并发持久化、`markRead`/轮次清未读广播 `read: true`、失败回滚广播、`onChatSessionsChanged` 轻量已读不重拉分页）；`docs/UI/workspace-cr196/cr196.js`（`selectSession` 清未读、当前选中非运行不渲染点）；`scripts/cr200-harness/harness.tsx`、`scripts/cr200-harness/mock-ipc.js`、`scripts/verify-cr200-software.mjs`。
- 验证结果：设计 `node scripts/verify-cr202-design.mjs` **23/23、0 页面错误、5 图**（`UI-CR202-v1.1`，`2026-12-28T11:45:39.566Z`）；软件 `npm run build`（`tsc --noEmit && vite build`）通过（24.26s）；`node scripts/verify-cr200-software.mjs` **44/44 通过、0 页面错误**（`2026-12-28T13:32:32.552Z`，含 BUG-069 8 项：工作区 s3/s2/o1 点击立即消失、不重拉、切走不反弹、后端失败原地恢复、真实 ChatPanel 历史浮层慢消息加载 900ms 下立即消失且加载后不反弹、失败回滚）；详见 [REPORT-BUG069](../../Test/REPORT-BUG069-工作台已读会话未读点即时消失验证.md)。未验证：真实 Tauri/WebView2、真实 SQLite 与后端写入、用户验收；未打包/未发布/未替换便携版。
- 状态：**已授权编码并实现 · 设计/隔离验证通过 · 待验收**。
