---
id: FEAT-070
type: feature
parent: EPIC-029
title: 数据库管理与查询工作台
status: 开发中
---

- 类型：Feature
- 目标用户与价值：使用者能新增与管理数据库数据源，进入独立数据库工作区浏览表/视图并查看查询、数据与字段结构。
- 范围 / 不包含：用户指定的七种类型；项目主菜单入口、数据源列表/表单、密码本机加密、ODBC 连接、每数据源窗口、表目录、SQL 执行、表数据预览、字段元数据、多 SQL 标签、选区执行、当前已加载结果筛选/排序、TSV 视图复制与轻量 SQL 格式化；目标能力还包括事务、表数据编辑/撤销、结构设计、对象/例程、查询辅助、全量导入导出、同步/备份、驱动等，当前未全部实现。
- 优先级 / 依赖 / 负责人：P0；需要目标环境安装对应 ODBC 驱动；主代理。
- 状态：开发中（当前是未完成切片）。
- 子项：[STORY-242 数据源管理与连接](../Story/STORY-242-数据库数据源管理与连接.md)、[STORY-243 表导航与 SQL 工作区](../Story/STORY-243-数据库表导航与SQL工作区.md)、[STORY-244 对象管理与高级操作](../Story/STORY-244-数据库对象管理与高级操作.md)、[STORY-245 数据交换与连接工具](../Story/STORY-245-数据库数据交换与连接工具.md)。
- 关联： [CR-184](../../PRD/CR-184-数据库管理模块.md) / [LLD-CR184](../../LLD/LLD-CR184-数据库管理实现方案.md) / [UI-CR184-v6](../../UI/文档/UI-CR184-数据库管理工作区设计.md) / [TEST-CR184](../../Test/TEST-CR184-数据库管理验证方案.md)。DB：不新增专用表，首期配置复用 `setting_default`；新数据结构评审由 LLD 说明。
- 整体验收：所有子故事 AC 与 7 类数据源真实驱动矩阵均通过；当前未达成，不能标记完成。

- 2026-12-23 记录：第二批已实现表数据服务端分页、新增行草稿、更新草稿单事务原子批量保存、CSV 导入真实写入与查询构造器（AC-STORY-243-24～27、AC-STORY-245-08）；前端定向测试 72/72、Rust 数据库测试 18 passed/1 ignored、构建通过。真实数据库、正式视觉/滚动、表设计器与其余高级能力未完成，状态维持开发中。设计说明见 UI-CR184-v21～v23（原型可视页未更新）。

- 2026-12-23 第三阶段：数据库管理界面与后端改为直接复制参考项目 NavKit（dbkit），旧自写切片保留但不再路由；数据源仅七种；dev 实机验证默认值保存连接成功。状态维持开发中（release 便携版与真实连接待验证）。

- 2026-12-23 优化：数据源管理卡片页 + 点击进入单数据源（左侧仅当前数据源）+ 新建数据源只在管理页；UI-CR184-v25 / LLD §29 / REPORT Round 28。
- 2026-12-24 记录（CR-191，已授权编码并实现，待真实桌面与用户验收）：用户反馈数据库管理工作区命令条需右移、左侧数据源树需上移并设计对齐；确认目标「数据源树通栏到顶＋命令条只占右侧工作区上方」，新增 STORY-242 AC-09 与 UI-CR184-v28 设计原型（设计验证 28/28）。用户「授权编码实现」后已修改 `src/dbkit/embedded.css`（限定 source-workspace-mode 的网格与 UI-SCROLL-001 规则）与 `src/dbkit/core/App.ts`（仅分隔条语义类名）；`npm run build` 通过，隔离真实 dbkit 组件验证 28/28、0 页面异常（[REPORT-CR191-软件实现验证](../../Test/REPORT-CR191-软件实现验证.md)）。真实 Tauri/WebView2 桌面、真实数据库查询与用户验收未执行；Feature 状态维持开发中，未发布、未替换便携版。

- 2026-12-24 记录（BUG-063／STORY-242 AC-10，用户「授权修复」后已实现，隔离验证通过、待真实桌面与用户验收）：用户截图反馈数据源树打开数据库后整棵树对齐异常。只读隔离复现确认根因是宿主 `src/theme/base.css` 全局 `.empty` 空态样式命中 dbkit `.tree-arrow.empty` 占位，将 16px 占位撑为 32px 宽/80px 高，使未打开数据库行右移 16px，与已打开数据库及子分组错列；视觉对照另发现宿主全局 `.sidebar` 的 padding/gap 渗入 dbkit 侧栏。已新增 [BUG-063](../../PRD/BUG-063-数据源树展开数据库后同级节点对齐错位.md)、[UI-CR184-v29](../../UI/文档/UI-CR184-数据库管理工作区设计.md#ui-cr184-v29数据源树展开数据库后的节点列对齐bug-0632026-12-24仅需求与设计) 可操作原型（唯一入口 `仿真原型UI.html?design=database-cr184`）与 [REPORT-BUG063 根因复现与设计验证](../../Test/REPORT-BUG063-根因复现与设计验证.md)（设计验证 26/26）。用户回复「授权修复」后已修改 `src/dbkit/ui/TreePanel.ts`、`src/dbkit/ui/TableDesigner.ts`、`src/dbkit/ui/TableFilterControls.ts`、`src/dbkit/styles/base.css`、`src/dbkit/styles/table-designer.css`（裸 `empty` 修饰类统一改 `is-empty`；`.dbkit-root .sidebar` 复位 `padding:0; gap:0`）；`npm run build` 通过，`node scripts/verify-bug063-software.mjs`（真实 dbkit + 宿主 `src/theme/base.css`）**29/29 通过、0 页面异常**，设计/软件树区域并排对照一致（[REPORT-BUG063 软件实现验证](../../Test/REPORT-BUG063-软件实现验证.md)／[工作包](../../LLD/WP-BUG063-FEAT070-数据源树节点对齐修复工作包.md)）。真实 Tauri/WebView2 桌面整窗、真实数据库连接/查询、`TableDesigner`／`TableFilterControls` 真实交互视觉回归与用户验收未执行；状态保持待验收，未发布、未替换便携版。

- 2026-12-30 记录（BUG-075/076/077，用户在新对话选择「授权修复正式软件（推荐）」、横向滚动选择「加常驻的横向滚动控件（推荐）」并确认第③项为「自动补全列表里没有 ORDER BY」；已实现并隔离验证，待真实桌面与用户验收）：在新工作区 `D:\github\worktrees\AI_Delelovelop-db-20261230`（分支 `fix/db-issues-20261230`）完成三项修复。① [BUG-075](../../PRD/BUG-075-数据源管理页首次打开耗时较长.md)／AC-STORY-242-13：宿主空闲预取数据库模块；`dbIcons.ts` 收敛为开放 7 种数据源品牌图（vite 入口 JS 2,256,968 B → 1,306,726 B，−42.1%）；`App.init()` 并行发起只读 IPC、后台数据源同步非阻塞；`DbKitPage` 挂载前显示「正在加载数据源…」轻量提示。② [BUG-076](../../PRD/BUG-076-SQL结果单元格无法选字复制与多列无横向滚动.md)／AC-STORY-243-28：结果网格正文可选字（表头/行号不可选），存在原生文本选区时 Ctrl+C 放行浏览器原生复制、无选区保持既有整行 TSV 复制与右键复制菜单；新增常驻列导航「‹ 列 a–b / 共 N 列 ›」按可视宽度横向滚动、两端禁用、无溢出隐藏不占位，原生滚动条继续 UI-SCROLL-001 700ms 按需显隐且宽度不变；方向键焦点横向滚入（并修复 DataGrid 键盘监听挂在不可聚焦节点的问题）。③ [BUG-077](../../PRD/BUG-077-SQL自动补全缺少ORDER-BY关键字.md)／AC-STORY-243-29：确认 TiDB 已按 MySQL 协议适配且高亮/查询创建工具排序均含 ORDER BY，真实缺口为通用补全在 `ORDER`/`GROUP` 后不提示 `BY` 且空条件/待选表名等位置无关键字候选；已补 `BY` 高优先候选与低优先级关键字候选并加单元测试 6/6。设计基准 [UI-CR184-v31](../../UI/文档/UI-CR184-数据库管理工作区设计.md)（原型 `docs/UI/database-cr184/v31/index.html`，开放入口 `?design=database-cr184`，设计验证 18/18）；工作包 [WP-BUG075-077-FEAT070](../../LLD/WP-BUG075-077-FEAT070-数据库三项修复工作包.md)；隔离软件验证 `node scripts/verify-bug075-077-software.mjs` **36/36 通过、0 页面异常**（12 图），`npx tsc --noEmit`、`npm run build` 通过，证据见 [REPORT-BUG075-077-软件实现验证](../../Test/REPORT-BUG075-077-软件实现验证.md)。真实 Tauri/WebView2 冷启动耗时、真实系统剪贴板、真实数据库连接与用户验收未执行；未发布、未替换便携版、未提交推送。
