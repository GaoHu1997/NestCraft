# BUG-076：SQL 查询结果单元格无法选中文字复制，多列时没有可见的横向滚动

- 类型：缺陷（结果网格交互）
- 状态：**已修复（2026-12-30 用户授权在新工作区修复正式软件并选择「加常驻的横向滚动控件（推荐）」；隔离软件验证 36/36 通过、0 页面异常，`npx tsc --noEmit`、`npm run build` 通过；待真实桌面与用户验收；未发布、未替换便携版）**
- 来源／归属：用户 2026-12-30 反馈「sql查询结果页面，单元格结果需要可以复制，现在无法复制（选中文字 ctrl c 复制，不是指的右键复制功能，右键复制功能保留）。另外字段多时，无法看到后面的字段，没有横向滚动」，并授权修复正式软件。归属 [EPIC-029](../Plan/Epic/EPIC-029-数据库管理与查询工作台.md) → [FEAT-070](../Plan/Feature/FEAT-070-数据库管理与查询工作台.md) → [STORY-243](../Plan/Story/STORY-243-数据库表导航与SQL工作区.md)（新增 AC-STORY-243-28）；界面基线继承 [UI-CR184-v30](../UI/文档/UI-CR184-数据库管理工作区设计.md)，增量设计见 UI-CR184-v31。
- 优先级／负责人／依赖：P1 结果阅读与复制；主代理；涉及 `src/dbkit/styles/base.css`、`src/dbkit/ui/DataGrid.ts`、`src/dbkit/core/App.ts`（`setupKeyboard` 与 `QueryTabView` 结果区）；不改 Rust、数据库结构、结果数据或导出/复制编码。

## 1. 现象与影响

1. 在 SQL 查询结果网格中按住鼠标拖动选字，单元格文字选不中（松开后选区为空），Ctrl+C 无法复制所选文字。
2. 按下 Ctrl+C 时，即使界面看似有选区文本，实际写入剪贴板的是当前行整行 TSV（列名 + 全部列），不是用户选中的文字；用户无法从结果中复制某个字段值或片段。
3. 右键菜单的「复制 / 复制整行 / 复制单元格 / 复制含列名 / 安全粘贴到表格」功能存在且需保留。
4. 结果列很多时，后几列被截在网格可视区之外；界面上看不到任何横向滚动条或横向导航入口，普通鼠标无法到达后面的字段（只能依赖触控板横向手势或 Shift+滚轮，用户不知晓且无提示）。

## 2. 根因（源码核对与真实 dbkit 隔离实测）

隔离夹具：真实 `src/dbkit/mount` + 真实宿主 `src/theme/base.css` + `installScrollbarReveal()`，`.dbkit-root` 真实包裹，TiDB 合成连接，向真实查询页网格写入 30 列 × 6 行数据（不执行真实 SQL）。

1. **整棵 dbkit 根节点禁用了文本选择**：`src/dbkit/styles/base.css:173-186` `.dbkit-root { user-select: none; }`，结果网格单元格 `.grid-table tbody td` 未覆盖该属性，计算样式 `user-select: none`；鼠标拖选后 `window.getSelection().toString()` 为空。表头 `thead th` 另显式 `user-select: none`（表头不可选属于合理行为）。
2. **全局 Ctrl+C 被应用级快捷键拦截**：`src/dbkit/core/App.ts` `setupKeyboard()`（约 874–962 行）在 `document` 捕获 `keydown`，非可编辑控件内的 `Ctrl+C` 命中映射 `c → copy` 并 `preventDefault()`，走 `runCommand("copy") → cmdCopy()`；`cmdCopy()` 对活动查询页按网格复制（`encodeGridCopy` 输出选中行 TSV）。原生浏览器「复制当前文本选区」永远不会执行。实测拖选单元格后 Ctrl+C，剪贴板为「30 个列名 + 第 1 行 30 列值」的整行 TSV。
3. **横向滚动能力实际存在但无任何可见入口**：`.grid-scroll { overflow: auto }`，实测 `scrollWidth 2353 > clientWidth 884`，`scrollLeft` 可设置；`wheel(deltaX)` 与 `Shift+wheel` 均能滚动并在滚动期间由宿主 `scrollbar.ts` 加 `.scrollbar-active` 显示滑块。但宿主 `src/theme/base.css:26` `* { scrollbar-color: transparent transparent; }` 使静止时滑块全透明，而项目硬约束 `UI-SCROLL-001` 要求滚动条只在实际滚动时显示、停止 700ms 后隐藏，禁止常显或悬停唤醒；因此只用普通鼠标的用户既看不到可拖动的横向滚动条，也没有其它横向导航控件。`DataGrid.moveFocus()` 只调整纵向 `scrollTop`，方向键把焦点移到右侧不可见列时不会横向滚入视野。
4. 既有右键复制菜单（`GRID_CONTEXT_MENU` → `cmdCopy(mode, true)`）与结果视图复制/导出等逻辑本身正常，不属于缺陷来源。

## 3. 目标与范围

- 本次包含：
  - SQL 查询结果网格正文单元格允许鼠标拖选文字并可用原生 Ctrl+C（含 Ctrl+Insert 以外的系统原生复制快捷键与选区复制语义）复制所选文字；多单元格选区按原生选区文本复制。表头、行号列保持不可选。
  - 仅在结果网格内存在非折叠的原生文本选区时，放行原生 Ctrl+C；没有文本选区时保持既有 Ctrl+C 行为（活动网格整行 / 编辑器选区 / 其它页面既有语义）。右键复制菜单与各项复制模式保持原有行为与文案。
  - 新增常驻的横向滚动控件（列导航）：当结果网格列宽超出现有可视宽度时，在结果区显示一行轻量控件「‹ 列 a–b / 共 N 列 ›」；点击左右按钮按可视宽度横向滚动，对应方向到头时按钮禁用；滚动/缩放/换数据/切列宽后状态同步；无横向溢出时隐藏且不占位。原生滚动条继续遵循 UI-SCROLL-001（仅实际滚动时显示、700ms 后隐藏，不改宽度/布局）。
  - 键盘在网格内移动焦点单元格时同步横向滚动，使目标列进入可见区域。
- 不包含：不改变结果数据的只读性、排序/筛选/分页/导出与复制编码；不把结果网格改成可编辑；不修改 `UI-SCROLL-001` 或宿主全局滚动条样式；不给表头文字加选择；不涉及表数据页/对象页等其它网格的既有交互语义（新增能力通过结果网格选项启用）。

## 4. 验收标准（AC-STORY-243-28）

1. 给定 SQL 查询结果网格已显示数据，当在单元格正文内按下鼠标拖动选字时，选区文本即为拖选到的文字（`window.getSelection()` 非空且包含所选值）；表头与行号列仍不可选。
2. 给定结果网格内存在非折叠的原生文本选区，当按 Ctrl+C（macOS 为 ⌘C）时，则系统剪贴板内容等于该原生选区文本（单格内片段、跨格多行选区均如此），不再是整行 TSV；不出现「已复制 N 行」网格复制提示。
3. 给定结果网格内没有任何原生文本选区（或焦点不在带选区的网格内），当按 Ctrl+C 时，则保持修复前的应用级复制行为；右键菜单的复制/复制整行/复制单元格/复制含列名/安全粘贴到表格仍可用且结果不变。
4. 给定结果网格的列总宽超过可视宽度，则结果区常驻显示横向滚动控件（含左移按钮、当前可见列范围与总列数、右移按钮）；点击右移/左移一次滚动约一个可视宽度，范围文字同步更新，处于最左/最右时对应按钮禁用；在中间位置时两侧按钮均可点。
5. 给定结果网格列未超出可视宽度（含窄列/少列/空结果），则横向滚动控件隐藏且不占据额外行高；列数或可视宽度变化导致溢出状态改变时控件随之显隐。
6. 给定鼠标在结果网格上实际滚动，原生横向滚动条仍遵循 UI-SCROLL-001：初始/静止透明，实际滚动时显示，连续滚动保持，停止 700ms 后隐藏，且容器宽度/列宽/行高不因显隐变化；横向滚动控件本身不在悬停时假装滚动。
7. 给定网格获得焦点，当用方向键把焦点移到右侧当前不可见的列时，则网格横向滚动使目标列进入可见区域。
8. 验收依据：UI-CR184-v31 设计及设计验证通过；正式软件隔离验证 `node scripts/verify-bug075-077-software.mjs` 覆盖上述真实 dbkit 交互与 UI-SCROLL-001 动态三态（截图/序列证据见验证报告）；`npx tsc --noEmit`、`npm run build` 通过。真实 Tauri／WebView2 桌面与系统剪贴板环境、用户验收未执行时保持待验收口径。

## 5. 修复实现（2026-12-30 已落地）

- 设计基准：UI-CR184-v31（设计验证 18/18）；工作包见 `docs/LLD/WP-BUG075-077-FEAT070-数据库三项修复工作包.md`。
- 选字：`DataGrid` 选项 `textSelectable`（`QueryTabView` 与 `QueryResultPanel` 的 `setData` 均传 `true`）在 `.grid-wrap` 加 `grid-text-selectable`；`src/dbkit/styles/base.css` 仅对该类 `tbody td` 设 `user-select:text; cursor:text`，`.grid-row-header` 与 `thead th` 保持不可选。
- Ctrl+C：`src/dbkit/core/App.ts` `setupKeyboard()` 在 `key==="c" && !e.shiftKey` 且存在非折叠、文本非空的 `window.getSelection()`、锚点在 `.grid-wrap` 内时直接返回，放行浏览器原生复制（不 `preventDefault`、不触发网格复制/toast）；无原生文本选区时保持既有应用级复制；`GRID_CONTEXT_MENU` 全部复制项与 `cmdCopy` 编码不变。
- 常驻横向滚动控件：`DataGrid` 选项 `columnNavigator` 在 `.grid-wrap` 内、`.grid-scroll` 上方渲染 30px `.grid-col-nav`（`‹`、`列 a–b / 共 N 列`、`›`、灰字提示）；仅在列总宽超出可视宽度时显示，未溢出时 `hidden`/不占高；按钮按 `max(120, 0.8×clientWidth)` 横向滚动，范围按表头与视口实际交集（避让粘性行号列）计算，滚动/列宽变化/容器缩放/换数据时同步，两端禁用对应按钮；原生滚动条继续由宿主 `scrollbar.ts` 按 UI-SCROLL-001 700ms 按需显隐，不改宿主样式与滚动宽度。
- 键盘：`DataGrid` 键盘监听从不可聚焦的 `.grid-scroll` 改挂可获得焦点的 `.grid-wrap`（修复方向键/Enter/F2 原本不触发的问题，排除 `.grid-col-nav, input, textarea, select`）；`moveFocus()` 同步横向 `scrollLeft` 使目标列进入可见区。
- 实测（隔离真实查询页 30 列，见 [REPORT-BUG075-077-软件实现验证](../Test/REPORT-BUG075-077-软件实现验证.md)）：拖选得 `value-1`、Ctrl+C 剪贴板 `value-1`；无选区 Ctrl+C 仍复制整行 TSV；右键「复制单元格」得 `value-1-2`；列导航初始 `列 1–12 / 共 30 列`、右移→`列 10–21`、到底 `列 20–30` 右移禁用、回起点左移禁用；UI-SCROLL-001 三态类与计算色正确且 `clientWidth` 不变（截图 b075-05/06/07）；方向键第 12 列横向滚入；3 列时导航隐藏高度 0。真实系统剪贴板与用户验收未验证；未发布、未替换便携版。

## 6. 变更记录

| 日期 | 编号 | 原因与影响 |
| --- | --- | --- |
| 2026-12-30 | BUG-076 | 用户反馈 SQL 结果单元格无法选中文字 Ctrl+C 复制、字段多时无横向滚动并授权修复；就横向滚动方案选择「加常驻的横向滚动控件（推荐）」。定位为 `.dbkit-root` 全局 `user-select:none` 继承到单元格、应用级 Ctrl+C 拦截覆盖原生文本复制、原生横向滚动条因 UI-SCROLL-001 静止隐藏且无其它导航入口。已实现结果网格正文可选字、选区 Ctrl+C 放行原生复制、右键复制保持不变、常驻列导航与方向键横向滚入；隔离软件验证 36/36、`tsc`/`npm run build` 通过，待真实桌面与用户验收。 |
