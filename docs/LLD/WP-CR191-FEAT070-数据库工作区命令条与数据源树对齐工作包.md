# WP-CR191-FEAT070：数据库工作区命令条右移与数据源树通栏对齐工作包

- 工作包编号：WP-CR191-FEAT070-CR191-UI-V28
- projectId：`D:\github\AI_Delelovelop`
- featureId：**FEAT-070**（EPIC-029 → FEAT-070 → STORY-242）
- 本次 Story / AC：STORY-242 **AC-STORY-242-09**（关联 STORY-243 查询工作区布局，不改其功能 AC）
- 任务类型：界面布局重构（局部壳层布局）
- 工作层级：正式编码实现与验证（2026-12-24 用户明确「授权编码实现」，在 UI-CR184-v28 设计审阅之后）
- 状态：**实现完成（2026-12-24），隔离真实组件与正式构建验证通过；待真实 Tauri／WebView2 桌面与用户验收（未发布、未替换便携版）**

## 1. 授权与边界

- 授权依据：用户 2026-12-24 先选择目标布局「树通栏到顶＋命令条只占右侧工作区上方」，随后在代理确认设计稿及「需另行授权编码」后回复「授权编码实现」。该授权仅覆盖 CR-191 / UI-CR184-v28 / STORY-242 AC-STORY-242-09 的正式布局实现与对应验证、文档回写，不扩展到其他 Feature、数据库功能、数据源类型或发布。
- 当前工作区存在其他未提交改动（CR-187/188/189/190 等相关文件与用户其他改动），本工作包只修改本工作包允许的文件，不覆盖、不回退其他改动。
- 不涉及数据库、后端 Rust、依赖、权限、业务数据或命令契约变更。

## 2. 必需源与版本（编码前核对）

| 义务源 | 版本 / 指纹 | 链接 |
| --- | --- | --- |
| 设计基准 | UI-CR184-v28；可操作原型 SHA-256 `3F06C3E8C1CD74A884CABF5A06661399EF3C27B6FEF708333A5E909D21104F5B` | [UI-CR184-v28](../UI/文档/UI-CR184-数据库管理工作区设计.md#ui-cr184-v28数据库管理工作区命令条右移与数据源树通栏到顶2026-12-24仅需求与设计) |
| 需求与 AC | CR-191；AC-STORY-242-09 | [CR-191](../PRD/CR-191-数据库管理工作区命令条与数据源树对齐调整.md)、[STORY-242](../Plan/Story/STORY-242-数据库数据源管理与连接.md#验收标准) |
| 滚动规范 | UI-SCROLL-001 / UI-CR049-v1（700ms；仅实际滚动显示目标滑块；不改宽度/布局；嵌套独立） | [UI-CR049-滚动条按需显示](../UI/文档/UI-CR049-滚动条按需显示.md) |
| 原型验证 | 28/28、0 页面异常 | [REPORT-CR191-设计验证](../Test/REPORT-CR191-设计验证.md) |

当前实现事实（只读核对）：
- `src/dbkit/core/App.ts` `buildSkeleton()`：`.app-shell` 内 DOM 顺序为隐藏的 `.titlebar`、隐藏的 `.menubar`、`.ribbon`、`.source-manager`（hidden 或管理页显示）、`.workarea`（子项依次为 `.sidebar`、树分隔条 `.splitter`、`.main-panel`、信息栏分隔条 `.splitter`、`.info-panel`）、`.statusbar`。
- `src/dbkit/styles/base.css`：`.app-shell` 为 `flex-direction: column`；`.workarea` 为 `display:flex`；`.ribbon` 高度 44px、`overflow:hidden`；`.sidebar` 宽 `var(--w-sidebar)=264px`、带右侧 1px 边框；`.info-panel` 宽 `var(--w-info)=292px`、带左侧 1px 边框；`.statusbar` 高 26px。
- `src/dbkit/core/App.ts`：`applyViewMode()` 在管理页/单数据源工作区之间切换 `.app-shell.source-manage-mode` / `.source-workspace-mode`；`setupSplitter()` 拖动时写 `sidebar.style.width`；`setupInfoSplitter()` 拖动时写 `infoPanel.el.style.width`；工具栏/侧栏/状态栏/信息栏显隐通过 inline `display` 或 `.hidden` 类控制；`setInfoPanelVisible` 同步 `.info-panel.hidden` 与信息栏分隔条。
- `src/dbkit/mount.ts` 在 `base.css` 之后导入 `embedded.css`；正式应用启动由 `src/main.tsx` 安装 `installScrollbarReveal()`（`src/components/scrollbar.ts`，700ms，为实际滚动容器加 `.scrollbar-active`）。
- 当前正式软件仍为 v24～v27 布局，v28 仅存在于设计原型和上述文档。

## 3. 必需义务与验证映射

| 编号 | 义务（UI-CR184-v28 / AC-09） | 实现位置 | 验证方法 |
| --- | --- | --- | --- |
| OBL-01 | 单数据源工作区：数据源树通栏到顶，顶线与命令条顶线齐平，底缘贴状态栏上缘，宽 264px（允许既有拖拽宽度与 200–420 约束） | `src/dbkit/embedded.css` `.app-shell.source-workspace-mode` 网格与 `.sidebar` 跨行；`App.ts` 分隔条语义类名 | 真实 `dbkit` DOM 几何断言：树 top = 根 top = 命令条 top；树 bottom = 状态栏 top；默认宽 264；拖拽/隐藏状态不破版 |
| OBL-02 | 命令条只占右侧工作区上方：左缘 = 数据源树右缘 = 主区左缘；右缘 = 根右缘；高 44px；不再跨树 | `embedded.css` `.ribbon` 网格列 2/4、行 1；`.workarea { display: contents }` | 1440×900 与 1100×700 几何断言；`ribbon.left === tree.right === mainPanel.left`、`ribbon.right === root.right`、高 44 |
| OBL-03 | 标签条/内容区顺延到命令条下方，标签条 left=命令条 left、top=命令条 bottom；信息栏打开时 292px 位于右侧工作区下方、命令条仍跨主区+信息栏上方；状态栏通栏底部 26px | `embedded.css` `.main-panel`、`.info-panel`、`.statusbar` 网格位置 | 1440×900 默认状态（信息栏隐藏/显示两种）；检查标签条、主区、信息栏、状态栏坐标；切换信息栏开关后几何更新 |
| OBL-04 | 既有显隐状态保持可用：隐藏命令条（查看→工具栏/专注模式）时右区上移至顶；隐藏左树时命令条与主区左移不保留空列；隐藏状态栏时底部不留空行；数据源管理卡片页不受影响（仍 flex） | `embedded.css` 行/列 `auto`、`:has(> .ribbon[style*="display: none"])` 折叠首行；仅 `source-workspace-mode` 启用网格 | 真实组件通过状态栏/`__APP__`/菜单切换命令验证：隐藏后几何与可见性、恢复后回归；数据源管理页卡片仍在全宽显示 |
| OBL-05 | UI-SCROLL-001：受影响滚动区为数据源树 `.tree-scroll`（纵向）与窄屏命令条 `.ribbon`（横向溢出）。初始透明、实际滚动仅目标显示、连续滚动保持、停止 700ms 隐藏、嵌套独立、不改容器宽高/位置、原生滚动与输入保持；1440 无溢出不制造滚动条；标签条保持既有隐藏横条 | `embedded.css` 对 `.ribbon` 的 overflow 与 scoped scrollbar 规则（透明→`.scrollbar-active` 着色）；共享 `src/components/scrollbar.ts` 提供状态 | 真实组件在 1440×900 树溢出与 1100×700 命令条溢出下，用真实滚动/滚轮（或页面内设置滚动位置触发原生 scroll）采集初始/滚动中/连续/停止 760ms 状态与几何，保存动态截图；不启动 `--hide-scrollbars` |
| OBL-06 | 既有功能不变：命令条按钮集合/顺序/分组、菜单、快捷键、右键、信息栏、标签页、SQL/表功能不改；不含数据库/后端/依赖变更 | 仅改布局 CSS 与分隔条类名（如需要），不触及命令/数据逻辑 | `npm run build`（含 `tsc --noEmit`）通过；隔离真实组件检查命令条按钮数量/标签未变、信息栏按钮仍工作；审查最终 diff 仅允许范围 |

不包含项：不验证真实数据库查询/表数据；不修改数据源管理卡片页视觉；不为 390px 移动视口承诺；不发布、不替换便携版；不提交 Git 除非用户另行要求。

## 4. 选定实现方案

1. 在 `src/dbkit/embedded.css` 新增「单数据源工作区壳层网格」段，限定 `.dbkit-root .app-shell.source-workspace-mode`，保留数据源管理页原 flex 布局：
   - `.app-shell.source-workspace-mode`：`display: grid; grid-template-columns: auto minmax(0, 1fr) auto; grid-template-rows: var(--h-command) minmax(0, 1fr) auto;`，覆盖 base 的 flex column。下拉/浮层由既有挂载点管理，不受影响。
   - `.workarea`：`display: contents`（在 source-workspace-mode 下把子项提升为网格项）。
   - `.ribbon`：`grid-column: 2 / 4; grid-row: 1; min-width: 0; width: auto; overflow-x: auto; overflow-y: hidden;` 保留原高度/padding/按钮规则；横向溢出时提供原生滚动并套用 UI-SCROLL-001。
   - `.sidebar`：`grid-column: 1; grid-row: 1 / 3; width: var(--w-sidebar);` 保留 base min/max 与边框，拖动内联 width 自然改变 `auto` 列宽；树区域高度增加 44px 至状态栏上缘。
   - `.main-panel`：`grid-column: 2; grid-row: 2; min-width: 0;`；`.info-panel`：`grid-column: 3; grid-row: 2;`（隐藏时 `.hidden`/`display:none` 使 `auto` 第三列为 0）。
   - `.statusbar`：`grid-column: 1 / 4; grid-row: 3;`（布局使用 `auto` 行高，状态栏隐藏时自然折叠）。
   - 两条分隔条保持 1px 并覆盖对应边框线：树分隔条 `grid-column:1; grid-row:1 / 3; justify-self:end; width:1px;`（覆盖树右边框）；信息栏分隔条 `grid-column:3; grid-row:2; justify-self:start; width:1px;`（覆盖信息栏左边框）；保留 `::after` 拖拽热区与 hover 颜色；拖动代码写同元素 width，位置自动跟随。
   - 工具栏隐藏折叠：`.app-shell.source-workspace-mode:has(> .ribbon[style*="display: none"]) { grid-template-rows: 0 minmax(0,1fr) auto; }`（工具栏显隐现有 4 处均写 inline `display:none`，该规则统一覆盖；若实测不可靠则在 `App.ts` 增加显式 shell class，不修改行为）。
   - 侧栏隐藏：`.sidebar` 与树分隔条同时被既有代码设 `display:none`，`auto` 第一列自然为 0，命令条/主区左移。
2. 在 `src/dbkit/core/App.ts` 只给两条分隔条增加稳定语义类名（`splitter splitter-tree`、`splitter splitter-info`），便于限定网格位置；不改变拖拽/显隐逻辑。
3. 在 `src/dbkit/embedded.css` 增加限定在单数据源工作区的 UI-SCROLL-001 规则：
   - `.ribbon` 与 `.tree-scroll` 的 `scrollbar-width: thin; scrollbar-color: transparent transparent;`；`.scrollbar-active` 时 `scrollbar-color: var(--muted-2, #a4abb5) transparent`；
   - WebKit 伪元素：宽/高 10px、thumb 透明 + 3px 透明边框 + `background-clip: content-box` + 圆角 8px；`.scrollbar-active::-webkit-scrollbar-thumb` 着色 `var(--muted-2, #a4abb5)`，hover `var(--muted, #86909c)`；track/corner 透明；只改着色不切宽度/display/overflow。
   - 依赖 `src/main.tsx` 已安装的共享 `installScrollbarReveal()`（700ms，捕获阶段监听，嵌套独立）；不新增第二套监听。
4. 不改动：`base.css`（保留参考工作台全部样式作为基础）、按钮/菜单/表/结果/对话/数据库逻辑、`src/modules/database`、后端与依赖。

### 风险与预案

- `:has` 兼容性：目标运行时为 Tauri 2 WebView2（Chromium 现代版本）且构建 target Chrome 105；若构建/实测不支持，改为在 `App.ts` 中集中维护 `.app-shell.toolbar-hidden` class 并在 4 处显隐调用同源辅助方法。
- 网格化后 `.workarea` 的 `overflow:hidden` 不再生效，依赖 `.app-shell` 的 `overflow:hidden` 与子项 `min-width/min-height:0` 防止溢出；验证窄屏无横向页面滚动条/内容外溢。
- 分隔条作为网格项参与 auto 列宽：其宽 1px 小于侧栏/信息栏宽度，不应改变列宽；验证拖拽后 ribbon.left=主区 left 始终相等。
- `.ribbon` 横向滚动条可能占用 44px 内 10px；验证按钮内容不裁切、高度/位置不变。若影响按钮垂直居中，可在实测后调整 padding/对齐，但不得改高度或隐藏滑块。

## 5. 允许修改的文件范围

- 正式代码：
  - `src/dbkit/core/App.ts`（仅分隔条 class 语义化，如实现需要）
  - `src/dbkit/embedded.css`
- 验证与文档：
  - `scripts/verify-cr191-software.mjs`（新增，真实 `src/dbkit` 组件 + 隔离 harness + mock IPC）
  - `docs/Test/REPORT-CR191-软件实现验证.md`、`docs/Test/screenshots/cr191-software/`
  - `docs/LLD/WP-CR191-FEAT070-数据库工作区命令条与数据源树对齐工作包.md`（本文件）
  - `docs/PRD/CR-191-...md`、`docs/Plan/Story/STORY-242-...md`、`docs/Plan/Feature/FEAT-070-...md`、`docs/UI/文档/UI-CR184-...md`、`docs/UI/文档/设计资源索引.html`、`docs/需求汇总.md`、`docs/README.md`（状态与验证结果回写；不回写历史事实）
  - 如失败需记录缺陷时，在本工作包或验证报告记录，不新建无关 Feature。

## 6. 验证与验收计划

1. `npm run build`（含 `tsc --noEmit`）通过；`git diff --check` 通过。
2. `node scripts/verify-cr191-software.mjs`：
   - 以 esbuild 打包真实 `src/dbkit/mount.ts`（实际 `base.css` + `embedded.css`）与真实 `installScrollbarReveal` 到隔离 harness；只 mock Tauri IPC 返回合成数据源连接（不连真实数据库），页面使用与设计稿相同的 1440×900 栖造外壳/工作区空间（应用侧栏 224 + 顶栏 56）。
   - 场景 A：单数据源工作区空态（信息栏隐藏/显示两种）→ 断言 OBL-01/02/03 几何与设计一致；标签页/空态/信息栏可见性。
   - 场景 B：显隐组合：隐藏命令条、隐藏左侧树、隐藏状态栏、信息栏切换及恢复 → OBL-04；数据源管理卡片页全宽不受影响。
   - 场景 C：1100×700 → 命令条横向溢出（scrollWidth > clientWidth），几何对齐保持；UI-SCROLL-001 动态（初始透明、滚动中目标 active、连续滚动重置、停止 760ms 后隐藏、嵌套隔离、宽高位置不变）。
   - 场景 D：1440×900 树纵向溢出同样做 UI-SCROLL-001 动态与真实滚动；保存浅色/深色/窄屏/滚动中/停止后截图到 `docs/Test/screenshots/cr191-software/`。
   - 检查既有命令条按钮集合（10 项，单数据源无「连接」）、标题/空态文案；无页面异常/控制台错误。
3. 与设计 UI-CR184-v28 逐项对照记录：实际坐标为真实组件/隔离 harness 证据，不宣称真实 Tauri 桌面整窗视觉完成。
4. 未验证项如实保留：真实 Tauri/WebView2 桌面、真实数据库连接、用户验收、发布/便携版替换。
5. 完成后回写：CR-191 状态、STORY-242 AC-09 验证结果（保持开发中/待验收口径，不冒充用户验收）、UI-CR184 设计文档状态与资源指纹、设计资源索引、需求汇总与 README 最新记录、验证报告。

## 7. 执行结果（2026-12-24）

- 正式源码改动：
  - `src/dbkit/core/App.ts`：`splitter` → `splitter splitter-tree`，`infoSplitter` → `splitter splitter-info`（仅类名；SHA-256 `3F8E96A7B6C75688A62BF1C91BD4C5D0912D6A12B56A1CD47779A3250F2C24C4`）。
  - `src/dbkit/embedded.css`：追加 `.app-shell.source-workspace-mode` 网格布局、`:has` 工具栏隐藏折叠行、两条分隔条定位、`.ribbon` 横向滚动与限定本工作区的 UI-SCROLL-001 着色规则（SHA-256 `9E4CB94D4E6C8BBD8D4BA37141D7F2576E7E83170C2873ED7D9E569E403821C4`）。未改 `base.css`、业务逻辑、接口、依赖或后端。
- 验证结果：
  - `npm run build`（`tsc --noEmit && vite build`）**exit 0**；vite 2482 modules，26.50s；仅既有动态导入/chunk 体积警告。
  - `node scripts/verify-cr191-software.mjs` **28/28 通过、0 页面异常**（新增，SHA-256 `68B3B52E9A7A4C07DEA62A59E3E020C4F6997B1631F892EB39A8FA6999181FFD`）。
  - `git diff --check -- src/dbkit/core/App.ts src/dbkit/embedded.css` 通过。
- 覆盖：管理页回归；单数据源工作区 10 个命令条按钮；1440×900 空工作区信息栏显示/隐藏几何；1100×700 窄屏；隐藏/恢复命令条、树、状态栏；树分隔条拖拽与恢复；数据源树纵向与命令条横向 UI-SCROLL-001（初始透明→滚动显示→连续滚动→停止 760ms 隐藏、嵌套隔离、宽高/位置不变）；全流程 0 pageErrors。
- 证据：[REPORT-CR191-软件实现验证](../../Test/REPORT-CR191-软件实现验证.md)、`docs/Test/screenshots/cr191-software/`（8 图 + results.json）。
- 未达成／待后续：真实 Tauri／WebView2 桌面整窗与用户验收；真实数据库连接/查询；正式 dbkit 深色主题（当前仅浅色，本次未扩展）；未发布、未替换便携版。执行过程中未出现需要改动的额外文件或阻塞（验证脚本一次补齐 `list_jobs` 与 `server_info` 合成 mock 后 0 异常）。
