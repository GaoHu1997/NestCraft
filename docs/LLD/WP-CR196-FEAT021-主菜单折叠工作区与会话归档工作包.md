# WP-CR196：主菜单折叠、工作区会话树与归档会话工作包

- 工作包编号：WP-CR196；关联 CR-196／STORY-250（FEAT-001）／STORY-251（FEAT-021）／STORY-252（FEAT-011，跨 FEAT-013 设置入口）。
- 状态：**v1.1、v1.2 与 2026-12-25 两次增量（计数调整、新增项目入口）均已实现 · 隔离验证通过 · 待验收**（v1.1 2026-12-24；v1.2 2026-12-25；计数调整：去掉工作区项目行会话数与归档菜单数量徽标；新增项目入口：仅图标添加按钮 + 已有/新增选项 + 移除边界，获「授权编码」后实现，独立隔离 21/21、4 图）；未发布、未替换便携版。
- 授权依据：v1.1 用户 2026-12-24 对设计反馈后指令原文：「以上修改完成后，授权编码，但是不要重复造轮子，该复用的复用」；v1.2 用户 2026-12-25 回复「授权编码」。
- 执行范围说明：v1.1 由用户单次指令明确合并授权三个关联增量（FEAT-001 主菜单、FEAT-021 工作区、FEAT-011/013 归档），按 §7.2.1 记录为同一授权批次；v1.2 为同一 CR-196 的第三轮反馈增量（工作区会话行「…」菜单/浅灰/运行中无文字 + 归档页项目下拉/标题搜索/默认收起/懒加载，AC-CR196-24～29），用户回复「授权编码」授权本 CR 增量，未扩大到其它 CR 或其它 Feature。设计（v1.1、v1.2）与设计验证均先于对应正式源码变更完成。
- **v1.2 范围说明（2026-12-24 第三轮反馈，2026-12-25 授权编码实现）**：先形成 [UI-CR196-v1.2 §12](../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md) 并通过设计验证 146/146、37 图，再按「授权编码」实现并验证（软件隔离 90/90、23 图）。复用既有组件、会话 pin/fork/update/archive/delete API、剪贴板、归档表与设置壳，仅新增归档汇总/分页两个只读查询与模型；不新增持久化字段或第二套组件。详见 §4。
- **新增项目入口范围说明（2026-12-25，获用户「授权编码」后实现）**：先形成 [UI-CR196 §14](../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md) 并通过设计验证 192/192、58 图（`cr196-add-project-design-results.json`），再按「授权编码」复用 `ProjectFormModal`（导出，新增可选 `successToast`/`notice`）、`api.createProject`/`api.pickProjectDirectory`、`app:projects-changed` 实现；无新 API、无新表/字段/迁移。验证见下。

## 1. 必需义务账

| 编号 | 来源（原文/AC） | 实现任务/文件 | 验证方法 | 结果 |
| --- | --- | --- | --- | --- |
| CR196-01 | AC-01 主菜单普通 224px、顺序 工作区紧跟概览、折叠按钮「收起主菜单」/aria | `src/App.tsx`、`src/theme/workbench.css` | 软件隔离 App 检查 ×2；设计 AC-01 | 通过 |
| CR196-02 | AC-02 极窄 64px、文字/计数隐藏、40px 图标、title/aria 含数量、内容区重排、偏好保存 | 同上 | 软件 App 检查；设计 AC-02 | 通过 |
| CR196-03 | AC-03 极窄切页/展开回 224、活动项不变；≤960 固定极窄 | 同上 | 软件 App 检查（1440 + 390）；设计 AC-03/20 | 通过（软件 390 仅 App 布局，未真实桌面） |
| CR196-04 | AC-04 工作区页三栏、辅助栏复用 ToolHome/FileManager/BrowserPane、开关 aria | `WorkspaceHome.tsx`、`workspace.css` | 软件辅助栏检查 2 项；设计 AC-04 | 通过（ChatPanel 为契约替身，辅助栏为真实组件） |
| CR196-05 | AC-05 项目/会话二级树、计数、折叠、0 会话、aria-current | `WorkspaceHome.tsx` | 软件工作区检查；设计 AC-05 | 通过 |
| CR196-06 | AC-06 默认最近 5 条 + 查看更多/收起；知识库 2 条不折叠 | `WorkspaceHome.tsx` `RECENT_LIMIT=5` | 软件检查 + 设计 AC-06 | 通过 |
| CR196-07 | AC-07 第 6 条运行中默认显示 6 条、role=status、按钮禁用 | `WorkspaceHome.tsx`（runningIds ∪ controller.runningIds） | 软件检查 + 设计 AC-07 | 通过 |
| CR196-08 | AC-08 当前选中保持可见、搜索按项目名/标题不折叠、无结果/清空 | `WorkspaceHome.tsx` | 软件搜索 4 项 + 设计 AC-08 | 通过 |
| CR196-09 | AC-09 添加项目弹窗仅列未加入、多选/禁用/计数/追加、空工作区 | `WorkspaceHome.tsx` + `Modal` | 软件添加 2 项 + 空工作区弹窗；设计 AC-09 | 通过 |
| CR196-10 | AC-10 移除菜单/确认、运行中不中断提示、取消/确认、当前会话不中断、可重新添加 | `WorkspaceHome.tsx` | 软件移除 5 项；设计 AC-10 | 通过 |
| CR196-11 | AC-11 与项目 AI 工作台同一数据源、在项目中打开/新建草稿/归档删除同步 | `WorkspaceHome.tsx`、`ChatPanel.tsx`、`sessionOpenIntent.ts`、`sessionEvents.ts` | 软件控制器互通/新建检查；设计互通场景 | 部分：真实 ChatPanel 联动 code review/TS 通过，隔离环境用契约替身验证工作区侧，真实项目窗口双实例桌面未验 |
| CR196-12 | AC-12 归档即时隐藏、撤销、计数重算 | `WorkspaceHome.tsx`、Rust `chat_session_archive/restore` | 软件归档/撤销检查（真实 mock IPC 命令名）；设计 AC-12 | 通过（前端 mock 后端） |
| CR196-13 | AC-13 删除确认框、取消/确认、当前会话切换、提示 | `WorkspaceHome.tsx` + `Modal` | 软件删除 4 项；设计 AC-13 | 通过（前端 mock 后端） |
| CR196-14 | AC-14 设置新增一级「归档会话」（通用后、徽标）、其他分类不变 | `settings/index.tsx`、`SettingsArchive.tsx` | 软件设置归档检查；设计 AC-14 | 通过 |
| CR196-15 | AC-15 按项目分组、未加入工作区标注、记录信息 | `SettingsArchive.tsx` | 软件分组检查；设计 AC-15 | 通过 |
| CR196-16 | AC-16 默认只显示可搜索记录列表；搜索标题/项目、无结果/清空；点击记录按需打开只读详情（复用 MessageList、无输入框） | `SettingsArchive.tsx`、`cr196-archive.css` | 软件搜索/详情/只读/布局 8 项；设计 AC-15/16/23 | 通过（详情为真实 MessageList + 合成消息） |
| CR196-17 | AC-17 查看对话框与列表行恢复、回原位置、徽标/汇总/空态更新、通知工作区 | `SettingsArchive.tsx`、`WorkspaceHome.tsx`、`sessionEvents.ts` | 软件恢复 2 项 + 空态；设计 AC-17 | 通过 |
| CR196-18 | AC-18 永久删除归档确认/取消/确认、从数据与列表移除、提示 | `SettingsArchive.tsx`、`chat_session_delete` 清理 | 软件删除归档 3 项；设计 AC-18 | 通过 |
| CR196-19 | AC-19 `UI-SCROLL-001`（UI-CR049-v1，700ms）：新增滚动容器按需显隐 | 全局 `installScrollbarReveal`；`workspace.css`/`cr196-archive.css` 不改隐藏机制 | 设计 24/25/26 动态帧与断言；软件未单独做动态三帧（依赖共享全局机制与滚动容器 overflow） | 设计通过；软件动态滚轮序列未重复验证（已知缺口，见 §3） |
| CR196-20 | AC-20 深浅主题、1100/390 视口、无横向溢出 | `workspace.css`、`cr196-archive.css`、`workbench.css` | 设计浅深/1100/390 全量；软件 390 App/工作区、桌面 1440 与无横向溢出检查；软件深色/1100 不全 | 部分：软件深色与 1100 辅助栏覆盖层未逐项实跑，设计已验 |
| CR196-21 | AC-21 语义与键盘（role/dialog/status/menu、Enter/Escape、可读名称） | 各新增组件 | 设计 AC-21 全量；软件 Escape 关闭归档详情、dialog/role 检查 | 部分：软件未重复跑完整键盘序列 |
| CR196-22 | AC-22 缩进对齐（v1.1 反馈 1）：文件夹中心=状态点中心=引导线、标题=项目名、查看更多对齐 | `workspace.css`、`WorkspaceHome.tsx` | 设计 + 软件几何断言（±1px） | 通过 |
| CR196-23 | AC-23 归档默认可搜索记录列表 + 按需只读对话框（v1.1 反馈 2） | `SettingsArchive.tsx`、`cr196-archive.css` | 设计 + 软件设置归档 16 项 | 通过 |
| CR196-24 | AC-24 行操作默认隐藏、悬停/聚焦显示「…」，触控/≤960 常显；移除内联 `.ws-act`；可读名称完整 | `WorkspaceHome.tsx`、`workspace.css` | 软件行操作显隐/颜色/无内联按钮检查；设计 AC-24 | 通过（`@media (hover:none)` 与 ≤960 规则为 CSS 声明，软件隔离未单独模拟触控） |
| CR196-25 | AC-25 行菜单 `role=menu` 六项顺序/文案；复制 ID、分叉并选中、置顶/取消置顶（首位+图标）、重命名（Enter/失焦提交、Esc 取消、空拒绝、同步当前标题）、归档撤销、删除确认；运行中禁用分叉/归档/删除并提示；底部 `.up` 向上展开不裁切；外点/Escape 关闭 | `WorkspaceHome.tsx`、`workspace.css`、`clipboard.ts`、`sessionEvents.ts`、`ChatPanel.tsx` | 软件 v1.2 行菜单 15 项（显隐、菜单结构、复制、置顶/取消置顶、重命名空/提交/Esc、分叉、运行中禁用与 `.up` 边界、归档撤销、删除取消）+ 设计对应断言 | 通过（mock IPC 验证命令调用与前端状态；真实 ChatPanel/剪贴板/运行中保护未验） |
| CR196-26 | AC-26 查看更多/加载更多/加载中/…/运行中旋转标记为中性浅灰；运行中行不渲染 `.ws-sess-meta`/`.ws-run-tag`（保留 role=status 旋转标记）；非运行行副行保留 | `workspace.css`、`WorkspaceHome.tsx`、`cr196-archive.css`、`SettingsArchive.tsx` | 软件计算色断言（`rgb(134,144,156)`/`rgb(164,171,181)`）、运行中行无 meta/run-tag；设计 AC-26 | 通过（浅色计算值；深色设计已验、软件未单独断言） |
| CR196-27 | AC-27 归档页项目下拉 7 项默认全部项目、仅标题关键字搜索、汇总按可见结果、无归档项目/无匹配空态与清空/查看全部项目 | `SettingsArchive.tsx`、`cr196-archive.css` | 软件归档默认/项目筛选/标题搜索/空态 6 项 + 设计 AC-27 | 通过 |
| CR196-28 | AC-28 默认 3 组收起 0 行；展开灰 spinner+「正在加载归档记录…」→ 首批 20 条 + 浅灰「加载更多 · 还有 N 条」→「正在加载更多…」追加；收起后再展开重载首批；筛选/关键字自动展开；无归档空态无工具条/徽标 | `SettingsArchive.tsx`、`cr196-archive.css`、`chat.rs`、`api/index.ts` | 软件展开/加载更多/收起再展开/全空态 6 项 + 设计 AC-28；Rust 分页单测编译 | 通过（前端 mock 分页延迟 120ms；真实 SQLite 分页运行时未验） |
| CR196-29 | AC-29 恢复/永久删除保留筛选与已展开组并重载首批、计数/徽标/汇总/空组更新、提示保持；取消无变更 | `SettingsArchive.tsx`、`settings/index.tsx`、`sessionEvents.ts`、`chat.rs` | 软件详情内恢复、永久删除取消/确认、徽标/汇总/重载 5 项 + 设计 AC-29 | 通过（mock IPC；真实数据库未验） |
| CR196-30 | 2026-12-25 增量：工作区项目行不显示会话数徽标；设置左栏「归档会话」不显示数量徽标；其余计数保留 | `WorkspaceHome.tsx`、`workspace.css`、`settings/index.tsx`、设计原型 `cr196.js`/`cr196.css` | 软件隔离 90/90（`.ws-proj-count`/归档 `.set-nav-badge` 均不存在、其余 90 项复跑）+ 设计聚焦检查 | 通过（真实桌面/用户验收未执行） |
| CR196-31 | AC-31 工作区添加按钮仅图标（26×26、无文字、可读名称「添加项目」、`aria-haspopup=menu`）；点击弹出 `role=menu` 两项：已有项目 / 新增项目；空工作区文字按钮打开同一菜单；外部点击/Escape 关闭 | `WorkspaceHome.tsx`、`workspace.css` | 独立软件隔离（图标按钮属性/无文字/尺寸；菜单两项及说明；Escape 关闭；空工作区入口）+ 设计 AC | 通过（前端 mock IPC） |
| CR196-32 | AC-32「已有项目」只列项目管理中未加入工作区项目（已加入不出现）；确认加入并保留原项目/会话；取消无变更；全部已加入空态 | `WorkspaceHome.tsx` 既有添加弹窗（`avail` 过滤）+ `.ws-add-menu` 入口 | 独立软件隔离（弹窗只列 p5/p6、不含已加入 p1..p4；取消保持 4 项目；移除后可重新选择含 event-checkin/p5/p6；空工作区列 6 项目；既有添加/空态断言）+ 设计 AC | 通过（前端 mock IPC） |
| CR196-33 | AC-33「新增项目」复用项目管理表单（`ProjectFormModal` 导出复用，不复制字段/校验/目录选择）；名称/目录校验符合项目管理；创建成功后新项目写入 `project` 数据、项目管理数据源与计数同步（`app:projects-changed`），并自动加入工作区、展开、滚动可见、暂无会话，当前会话保持；`create_project` 调用 ≥1 | `ProjectHome.tsx`（导出 `ProjectFormModal` + `successToast`/`notice` + `app:projects-changed` 重载）、`WorkspaceHome.tsx`（`createProjectOpen`、`addCreatedProjectToWorkspace`、`scrollToProjectId`、`app:projects-changed` 刷新）、`workspace.css` | 独立软件隔离（表单字段/类型/只读目录/浏览回填保留；名称空/目录未选校验；创建后工作区追加/展开/可见/计数 4→5/`workspace.projects.v1`/当前会话 s1 保持/toast/`db.projects`/`list_projects` 含新项目/事件派发；`npx tsc --noEmit`、`npm run build`）+ 设计 AC | 通过（隔离组件 + 共享 `ProjectFormModal` + mock IPC；真实项目页 DOM 与导航计数未实跑） |
| CR196-34 | AC-34 移除项目仅移出工作区显示；项目管理仍保留项目；会话记录与运行状态不变；确认框说明真正删除在项目管理中操作；重新添加后会话完整 | `WorkspaceHome.tsx` 移除确认文案（既有 `confirmRemove` 不改） | 独立软件隔离（移除新建项目：工作区/设置移除但 `db.projects` 保留；移除已有 p2：工作区余 p1,p3,p4、`db.projects` 仍含 p2、p2 8 条会话与总会话数不变、运行中提示保留；确认文案）+ 设计 AC | 通过（前端 mock IPC；真实数据库与运行中任务未验） |

## 2. UI 与滚动义务登记

- 有效设计：**UI-CR196-v1.2**（[设计说明](../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)，资源 `docs/UI/workspace-cr196/index.html`、`cr196.css`、`cr196.js`；SHA-256：index `9705A20F62B7EC5B53978F110245BAC6D72E983F750AC9E51C5BC9163D4A3979`、css `EF4A243C4356D1D00DAA2387C84D6DBFF3DE0D8B2EBBF7774DDDFA19DAF1DB74`、js `4728804A39D71B040B76CC029C3C0DE4FCAA7555BC1AF79435ED3FD810A82404`；公开入口 `仿真原型UI.html` `412276338FB3C5106706E9987104822CFACA9B57FB585432AC00405834F58ECD`）；设计验证 **146/146、37 张截图**先于 v1.2 软件改动；v1.1 设计基线为 128/128、34 图。
- `UI-SCROLL-001`：采用 UI-CR049-v1（仅实际滚动时显示，停止 700ms 后隐藏，保留滚动占位，不切宽度/不禁用滚动）；本次涉及工作区左树 `.ws-tree-scroll`、会话消息 `.chat-msgs`（Workbench 既有）、归档列表 `.arch-list-scroll`、归档详情消息 `.chat-msgs`、FileManager/Browser 既有区域；均由全局 `installScrollbarReveal` 覆盖，未新增测试专用隐藏样式或 `--hide-scrollbars`。设计验证已覆盖 700ms 三态；**正式软件未单独录制动态滚轮三帧**，按规则该项不算完成，列入缺口。新增项目入口（2026-12-25）：`.ws-add-menu` 为弹出菜单（非滚动容器）；新建项目后只在既有 `.ws-tree-scroll` 内用 `scrollIntoView({ block: 'nearest' })` 滚动到新项目，不新增滚动条机制、隐藏样式或禁用滚动；软件隔离未单独录制动态滚轮三帧（与既有缺口一致），不按通过计。
- 禁止修改边界：未改概览/项目管理/知识库/服务器/数据库页面、AI 运行时与消息格式、图标 sprite、版本号、依赖、CI/发布产物；未触碰既有未提交的 CR-194/CR-195 源码改动（仅保留其工作区状态）。

## 3. 验证记录与缺口

- 设计（v1.2 最终）：`node scripts/verify-cr196-design.mjs` → **146/146 通过、0 页面异常**，37 图（`docs/Test/screenshots/cr196-design/`、`docs/Test/cr196-design-results.json`、[REPORT-CR196-设计验证](../Test/REPORT-CR196-设计验证.md)）。
- 软件隔离（v1.2）：`node scripts/verify-cr196-software.mjs` → **90/90 通过、0 pageerror**，23 图（`docs/Test/screenshots/cr196-software/`、`docs/Test/cr196-software-results.json`、[REPORT-CR196-软件实现验证](../Test/REPORT-CR196-软件实现验证.md)）。验证栈：esbuild + Edge headless；真实 `App`（概览以轻量夹具替换）、真实 `WorkspaceHome`（`ChatPanel` 替换为契约替身）、真实 `SettingsCenter` + 真实 `SettingsArchive` + 真实 `MessageList`，mock `__ipc` 内存后端（v1.2 支持汇总/分页/置顶/分叉/重命名与 25 条归档夹具）；**2026-12-25 增量调整后复跑 90/90、23 图**（项目行 `.ws-proj-count` 与归档菜单 `.set-nav-badge` 均不存在，其余计数与流程保持）。
- 构建：`npx tsc --noEmit` 通过；`npm run build` 通过（tsc + vite，仅既有 chunk/动态导入告警）；`cargo check --lib --offline` 通过；`cargo check --lib --tests --offline` 通过（`chat_cr196_tests` 共 5 项编译通过）。`cargo test --lib chat_cr196_tests --offline` 运行时未执行（沿用 v1.1 已知本机链接/启动超时限制），不按通过计。
- 新增项目入口（2026-12-25，获「授权编码」后）：独立脚本 `node scripts/verify-cr196-add-project-software.mjs` → **21/21 通过、0 页面异常、4 图**（`docs/Test/screenshots/cr196-add-project-software/`、`docs/Test/cr196-add-project-software-results.json`、[REPORT-CR196-软件实现验证 §7](../Test/REPORT-CR196-软件实现验证.md)）；`npx tsc --noEmit`、`npm run build` 通过；无 Rust 变更，沿用此前 `cargo check --lib --offline`／`cargo check --lib --tests --offline` 通过结果。共享全量 `scripts/verify-cr196-software.mjs` 在本轮并行 CR-197 改造期间未作全量通过依据。
- 未验证/缺口：真实 Tauri/WebView2 整窗；真实 SQLite 迁移、归档汇总/分页查询运行时与性能；真实 `ChatPanel` 在工作区与项目窗口并发实例及重命名即时刷新；真实系统剪贴板内容；真实运行中保护；正式软件 `UI-SCROLL-001` 动态滚轮三帧；软件深色主题、1100px 辅助栏覆盖层、390 归档设置页的独立断言；真实读屏；用户验收。以上不按通过计。新增项目入口另有：真实 SQLite `create_project`/`pick_project_directory`、真实 App 项目页 DOM 与导航计数、真实项目管理删除流程联动未验证。
