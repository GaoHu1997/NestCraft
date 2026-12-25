# WP-CR199-FEAT070：数据源点击以顶部对象标签页打开（实现工作包）

- 关联：CR-199／STORY-242 AC-STORY-242-11／FEAT-070／EPIC-029；设计 [UI-CR184-v30](../UI/文档/UI-CR184-数据库管理工作区设计.md#ui-cr184-v30数据源卡片以顶部对象标签页打开cr-1992026-12-25仅需求与设计)（原型 SHA-256 `6D4F621007613D19331EDB94313AF5C2DC9832858FE5C8F4128A63237C0E0B43`）；需求 [CR-199](../PRD/CR-199-数据源以对象标签页打开.md)。
- 授权与口径：2026-12-25 用户选择「**授权按设计编码实现**」「**移除返回按钮**」（数据源标签页内不再显示「← 数据源管理」，仅通过首页与顶部数据源标签切换）「**沿用现有确认框并断开连接**」。工作层级：正式编码实现（单一 Feature：FEAT-070；本会话仅实现 CR-199 范围内 Story/AC）。
- 工作边界（允许修改文件）：`src/App.tsx`、`src/dbkit-mount/DbKitPage.tsx`、`src/dbkit/mount.ts`、`src/dbkit/core/App.ts`；设计/验证资源：`docs/UI/database-cr184/v30/index.html`、`docs/UI/仿真原型UI.html`、`scripts/verify-cr199-design.mjs`、`scripts/verify-cr199-software.mjs` 及对应文档/报告。不改 `src/store/app.tsx`、`src/api/index.ts`、Rust 后端、数据库表结构、依赖与运行配置。

## 现状与目标

- 现状：宿主顶栏已有对象标签页与 `database:<sourceId>` 键，`closeWindow`/`discardWindow` 已对 `database:*` 调 `api.databaseSourceDisconnect`；但 `DbKitPage` 不通知宿主，dbkit `enterSource()` 只在同一实例内把 `viewMode` 从 `manage` 原地切到 `source`，点卡片后仍停留首页、无对象标签、不能保留多个数据源工作区。
- 目标：首页「数据库管理」保持数据源管理卡片页；点击数据源卡片 → 宿主 `openObject({ page: "database-source", sourceId, sourceName })` → 顶部新增/复用对象标签（键 `database:<sourceId>`、数据库图标、标题=数据源名称、带关闭按钮）；每个数据源标签挂载独立 dbkit 实例并以该 `sourceId` 直接进入单数据源工作区；「← 数据源管理」返回按钮按用户口径移除；关闭标签沿用宿主「关闭对象 Tab？」确认框与既有断连/保活/LRU 机制。

## 实现方案（已落地）

1. `src/App.tsx`
   - `WindowContent`：新增 `const { openObject } = useApp();`；`database-source` 路由渲染 `<DbKitPage mode="source" sourceId={route.sourceId} />`；`database` 路由渲染 `<DbKitPage mode="manager" onOpenSource={source => openObject({ page: "database-source", sourceId: source.id, sourceName: source.name })} />`；`HomeWindow` 内数据库 section 同样传 manager + onOpenSource（保持分支一致）。
   - 关闭确认 `Modal`：对 `database:` 标签追加说明「关闭数据源工作区页签会断开该数据源的连接。」；`server:` 保持「关闭服务器工作台页签会断开该主机的连接。」；项目/其它标签不追加该句。
2. `src/dbkit-mount/DbKitPage.tsx`
   - 新增 props：`mode?: "manager" | "source"`、`sourceId?: string`、`onOpenSource?: (source: { id: string; name: string }) => void`。
   - 通过 ref 持有回调避免 inline 回调导致重挂；挂载选项 `{ initialSourceId: mode === "source" ? sourceId : undefined, showSourceBack: false, onOpenSource }`；effect 依赖 `[mode, sourceId, hasOpenSource]`（每个数据源标签组件实例常驻，切换仅由宿主隐藏/显示，不重建）。
3. `src/dbkit/mount.ts`
   - `mountDbkit(container, options: AppMountOptions = {})` 透传给 `new App(container, options)`。
4. `src/dbkit/core/App.ts`
   - 新增 `export interface AppMountOptions { initialSourceId?: string; showSourceBack?: boolean; onOpenSource?: (source: { id: string; name: string }) => void; }`。
   - `constructor(root, options = {})`：保存 `mountOptions`；当 `options.initialSourceId` 存在时在骨架构建前设置 `viewMode = "source"` 与 `activeSourceId = options.initialSourceId`，首帧即为单数据源工作区（不渲染卡片页内容）。
   - `init()` 末尾在 `applyViewMode/refreshTree/renderTabs/renderStatus` 之后，如有 `initialSourceId` 则调用既有 `enterSource(initialSourceId)`（复用树过滤、自动选中并展开连接根）。
   - `backBar`：仅当 `mountOptions.showSourceBack !== false` 时插入侧栏；`applyViewMode` 同时按 `showSourceBack === false` 保持隐藏；栖造嵌入路径（`DbKitPage`）传 `false`，DOM 中不存在返回按钮；独立运行 `src/dbkit/main.ts` 不传该选项，保持原有行为。
   - 卡片点击：新增 `openSourceFromManager(connId)`——找不到配置时沿用「数据源不存在或已移除」错误提示；存在 `mountOptions.onOpenSource` 时回调宿主 `{ id, name }`（由宿主 `openObject` 打开/复用标签，不原地切换）；未提供回调时回退 `enterSource(connId)` 保持独立运行行为。
5. 复用未改：`src/store/app.tsx` 的 `openObject`/`routeKey`/`closeWindow`/`discardWindow` 已支持 `database:<sourceId>` 与 `api.databaseSourceDisconnect`，本次未修改；窗口保活/Warm LRU 沿用既有实现；数据库后端、ODBC、SQL/结果/导入导出等业务功能均未改。

## 验收对照（AC-STORY-242-11）

| AC 要点 | 实现/证据 |
| --- | --- |
| 首页保持卡片管理页、仅首页标签活动、无数据源标签 | 软件隔离 S01/S02：真实 App 进入数据库管理后 6 卡片、标题数据源管理、仅 home 活动 |
| 点击卡片新增对象标签（database:<id>、数据库图标、名称、关闭按钮）并显示单源工作区 | 软件隔离 S03/S04：标签 `database:orders`/生产订单库/关闭按钮、首页非活动；真实单源工作区仅当前数据源树根并自动选中 |
| 重复点击复用标签 | S06：再次点击 orders 卡片，数据源标签仍 1 个、无重复 |
| 多数据源并存/切换/状态保留 | S07/S08：orders 与 analytics 各占独立标签与独立 dbkit 实例（3 pane，仅活动可见），切换树根互不覆盖 |
| 首页标签返回、数据源标签保留非活动、工作区隐藏不销毁 | S05/S07：点击首页后 manager 可见、数据源 pane 隐藏但保留 |
| 工作区内不显示返回按钮（用户确认口径） | S02/S04/S15：`.source-back-btn` 计数 0（不插入 DOM） |
| 长名称标签省略与 title | S09：标签宽 184 ≤196、label scrollWidth 211 > clientWidth 128、title=完整名称 |
| 关闭确认框、取消、关闭激活/非激活标签与断开连接 | S10～S13：真实 `dialog.modal` 标题/三按钮/数据源断开说明；取消不变；「保留状态并关闭 Tab」移除激活标签并回首页、`database_source_disconnect` 收到 east-backup；关闭非激活 analytics（释放内存并关闭）保持 orders 工作区、disconnect 收到 analytics、analytics pane 从 DOM 释放 |
| 窄屏与 UI-SCROLL-001 | S14/S15：1100×400 管理卡片 2 列可滚动、滚动条按需显隐（初始隐藏→滚动显示→停止 700ms 隐藏、宽度/位置不变，原生滚动条不隐藏）；对象标签页继承 v28 壳层几何（树 264、命令条 44/left 264、状态栏贴底） |

## 验证命令与结果

- `npx tsc --noEmit`：通过（exit 0）。
- `npm run build`（`tsc --noEmit && vite build`）：通过（最终复跑约 56.9s；Vite 既有动态/静态混合导入与 chunk 体积警告与本次无关）。
- 设计验证：`node scripts/verify-cr199-design.mjs` **29/29 通过、0 页面异常**（`docs/Test/screenshots/cr199-design/`，10 图 + `results.json`）。
- 软件隔离验证：`node scripts/verify-cr199-software.mjs`（esbuild 真实 `App`/`DbKitPage`/`src/dbkit/mount` + 真实 CSS + 合成 IPC/合成数据源，无真实数据库）**15/15 通过、0 页面异常**（`docs/Test/screenshots/cr199-software/`，9 图 + `results.json`）；详见 [REPORT-CR199-软件实现验证](../Test/REPORT-CR199-软件实现验证.md)。
- 本次未运行 Rust 侧测试：未修改任何 Rust 代码；不声称 Rust 测试通过。

## 未验证／遗留与下一步

- 真实 Tauri／WebView2 桌面整窗（真实宿主顶栏溢出折叠菜单 `useTopWindowTabs`、真实关闭确认框/关闭守卫、窗口保活与 LRU 内存回收、真实滚动条外观与触控）未验证。
- 真实数据库连接/查询、多数据源真实会话隔离、`databaseSourceDisconnect` 真实断连效果未验证（隔离中仅验证调用参数）。
- 数据源改名后的标签标题同步未实现：标签标题取打开时 `sourceName` 快照；改名后重新点击卡片会以新名称更新标题，已打开的旧标签不会自动刷新，留作后续改进并记录为遗留项。
- 数据源删除后已开标签：dbkit 现有 `refreshTree`/`enterSource` 会退回到该实例的管理卡片页并提示「数据源不存在或已移除」；是否为数据源标签改为专用错误态未另做界面，列为后续待评估。
- 未发布、未替换便携版、未提交；待真实桌面验收与用户验收。
