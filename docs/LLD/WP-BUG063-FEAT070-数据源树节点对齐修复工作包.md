# WP-BUG063-FEAT070：数据源树展开数据库后节点对齐错位修复工作包

- 工作包编号：WP-BUG063-FEAT070-TREE-EMPTY-CLASS
- projectId：`D:\github\AI_Delelovelop`
- featureId：**FEAT-070**（EPIC-029 → FEAT-070 → STORY-242）
- 本次 Story / AC：STORY-242 **AC-STORY-242-10**（BUG-063）
- 任务类型：界面缺陷修复（宿主／dbkit 样式类冲突）
- 工作层级：**正式编码实现与验证**。授权依据：代理完成 BUG-063 根因复现与 UI-CR184-v29 设计（设计验证 26/26）并说明「正式软件未改，若确认按上述方向修复请明确回复授权编码」后，用户 2026-12-24 回复 **「授权修复」**；授权范围覆盖数据源树列对齐修复及已说明的同源裸 `empty` 类核对处理、对应验证与文档回写，不扩展到其它数据库功能、模块或发布。
- 状态：**实现与隔离验证完成（2026-12-24），待真实桌面与用户验收；未发布、未替换便携版**

## 1. 授权与边界

- 本工作包只修改下列允许文件，不覆盖、不回退工作区中其他未提交改动（CR-187/188/189/190/191 等）。
- 不改宿主 `src/theme/base.css` 的 `.empty` 全局规则与栖造空态组件；不改数据库业务逻辑、查询／表数据／连接行为、后端 Rust、依赖、数据或权限；无数据库变更。
- 不发布、不替换便携版、不提交 Git（除非用户另行要求）。

## 2. 必需源与版本（编码前核对）

| 义务源 | 版本 / 指纹 | 链接 |
| --- | --- | --- |
| 缺陷与根因 | BUG-063（2026-12-24 更新）；根因：宿主 `src/theme/base.css:139-140` 全局 `.empty` 命中 dbkit `.tree-arrow.empty`，16px 占位被撑为 32px 宽/80px 高 | [BUG-063](../../PRD/BUG-063-数据源树展开数据库后同级节点对齐错位.md) |
| 需求与 AC | STORY-242 AC-STORY-242-10 | [STORY-242](../Plan/Story/STORY-242-数据库数据源管理与连接.md#验收标准) |
| 设计基准 | UI-CR184-v29；可操作原型 `docs/UI/database-cr184/v29/index.html`，SHA-256 `5B3BE53054C623F4716638D28FECD5FC8ACF6436DC7C0FD8DAACE51063801300` | [UI-CR184-v29](../UI/文档/UI-CR184-数据库管理工作区设计.md#ui-cr184-v29数据源树展开数据库后的节点列对齐bug-0632026-12-24仅需求与设计) |
| 设计验证 | `node scripts/verify-bug063-design.mjs` **26/26 通过、0 页面异常** | [REPORT-BUG063](../Test/REPORT-BUG063-根因复现与设计验证.md) |
| 滚动规范 | UI-SCROLL-001 / UI-CR049-v1（700ms，仅实际滚动显示目标容器滑块，不改宽度/布局，嵌套独立） | [UI-CR049-滚动条按需显示](../UI/文档/UI-CR049-滚动条按需显示.md) |
| 继承壳层基线 | UI-CR184-v28（数据源树通栏到顶、命令条右移到右侧工作区上方、状态栏通栏）；v29 全部继承 | [UI-CR184-v28](../UI/文档/UI-CR184-数据库管理工作区设计.md#ui-cr184-v28数据库管理工作区命令条右移与数据源树通栏到顶2026-12-24仅需求与设计) |

当前实现事实（2026-12-24 只读核对）：
- `src/dbkit/ui/TreePanel.ts:125` `arrow.classList.toggle("empty", !node.expandable)`；`:252` `arrow.classList.add("empty")`。
- `src/dbkit/styles/base.css:785` `.dbkit-root .tree-arrow.empty { visibility: hidden; }`；`:766-776` `.tree-arrow { width:16px; min-width:16px; height:16px; margin-left:6px; … }`。
- 同源裸 `empty` 修饰类：`src/dbkit/ui/TableFilterControls.ts:22`（`.fb-val.empty`，`base.css:4036`）；`src/dbkit/ui/TableDesigner.ts:357/358/369/524`（`.designer-key.empty`、`table-designer.css:67-69`；`.designer-picker-text.empty`、`:163`；`.designer-ext-text.empty`、`:189`）。宿主 `.empty` 同样会向这些元素注入 `display:flex; flex-direction:column; gap:8px; padding:40px 16px; text-align:center`。
- dbkit 已有 `is-empty` 命名先例：`ImportExportDialog.ts:248` `.is-empty` 与 `base.css:5626`。
- 宿主 `src/theme/base.css:139-140` `.empty { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px; color:var(--muted); padding:40px 16px; text-align:center; }`；宿主 `src/components/ui.tsx:116` `<div className="empty">` 使用该规则。

## 3. 必需义务与验证映射

| 编号 | 义务（BUG-063 AC-10 / UI-CR184-v29） | 实现位置 | 验证方法 |
| --- | --- | --- | --- |
| OBL-01 | 同级数据库统一列：已打开与未打开数据库行箭头槽 left=22、图标槽 left=38（宽 20）、标签 left=64、行高 24；数据库展开/折叠、打开/关闭后保持 | `TreePanel.ts` 箭头占位类改名 `empty`→`is-empty`；`base.css` `.tree-arrow.is-empty` 只 `visibility:hidden` 保留 16px 占位 | 隔离真实 dbkit + 宿主 `src/theme/base.css`：打开 `dbswitch` 后量测各节点 arrow/icon/label 矩形；折叠/展开切换后复测 |
| OBL-02 | 未打开/不可展开数据库箭头占位隐藏但保留 16×16px、padding=0、无 gap；不受宿主全局 `.empty` 影响 | `TreePanel.ts:125,252`；`base.css:785` | 计算样式断言：`visibility:hidden`、width/height=16px、padding=0px、gap=normal；确认树内无 `.empty` 元素 |
| OBL-03 | 已打开数据库的 5 个子分组（表/视图/函数/查询/备份）相对数据库行精确缩进 14px：箭头 left=36、图标 left=52、标签 left=78、行高 24；不与同级数据库列（38/64）近似重合 | `TreePanel.ts` 缩进逻辑不改；验证改名后几何 | 真实组件量测 5 个子分组矩形 |
| OBL-04 | 长库名省略号截断、树无横向溢出（scrollWidth=clientWidth），行右缘/标签右缘 ≤264px | 既有 `base.css` 树样式保持；验证不被宿主样式破坏 | 真实组件量测树容器与行/标签右缘 |
| OBL-05 | 深色（设计原型范围）与 1100×700 窄屏列关系不变；继承 v28 壳层对齐 | 不改壳层网格与 `embedded.css`；`base.css` 仅改选择器名 | 1440×900 与 1100×700 几何断言、截图；深色仍仅设计原型声明（正式 dbkit 浅色基线） |
| OBL-06 | UI-SCROLL-001：数据源树纵向滚动初始隐藏、实际滚动显示、连续滚动保持、停止 700ms 隐藏、不改宽度/位置/节点列；命令条窄屏横向滚动独立 | 不改 `embedded.css` 滚动规则；验证改名不影响 `.tree-scroll` | 真实组件动态滚动断言与滚动中/停止后截图 |
| OBL-07 | 同源裸 `empty` 修饰类全部改为 `is-empty`，消除宿主 `.empty` 对 dbkit 其它区域的 padding/gap/flex 污染：`TableFilterControls.ts` `.fb-val.empty`→`.fb-val.is-empty`；`TableDesigner.ts` `.designer-key.empty`／`.designer-picker-text.empty`／`.designer-ext-text.empty` → `.is-empty`；同步 `base.css`、`table-designer.css` | `TableFilterControls.ts:22`、`TableDesigner.ts:357,358,369,524`、`base.css:4036`、`table-designer.css:67-69,163,189` | 隔离真实 dbkit + 宿主样式：确认源码无裸 `empty` 修饰类残留；在 `.dbkit-root` 内合成 `.fb-val.is-empty`、`.designer-picker-text.is-empty`、`.designer-ext-text.is-empty` 检查无宿主 padding/flex 注入（padding 不为 40px 16px） |
| OBL-08 | 既有功能/视觉不回归：树搜索、展开/折叠、右键菜单入口、数据源管理卡片页、命令条按钮集合、信息栏/标签条/状态栏/树拖拽、UI-SCROLL-001 保持；仅类名变化不改变树排版与交互 | 仅 class 名与 CSS 选择器；不改行为代码 | 隔离真实组件回归断言（管理页、进入、打开数据库、树折叠/展开、命令条按钮 10 项、树拖拽、信息栏切换）；`npm run build`（含 `tsc --noEmit`）通过；`git diff --check` |
| OBL-09 | 设计/软件对照：采用 UI-CR184-v29 同条件（1440×900 浅色，打开 dbswitch 状态）保存软件截图并与设计原型截图逐项记录差异；真实 Tauri/WebView2 桌面未执行须如实标注 | 验证脚本与报告 | 软件截图 `docs/Test/screenshots/bug063-software/`；报告记录设计版本/实现版本/差异结论；不把隔离 harness 当作真实桌面 |
| OBL-10 | 宿主全局类污染隔离（视觉对照时发现）：宿主 `src/theme/base.css:120` `.sidebar { padding:16px 10px 10px; gap:2px }` 渗入 `.dbkit-root .sidebar`，使树整体相对设计右移 10px、下移 16px；dbkit 侧显式 `padding:0; gap:0` 复位，不改宿主规则 | `src/dbkit/styles/base.css` `.dbkit-root .sidebar` 增加 `padding:0; gap:0` | 真实组件 + 宿主样式：computed padding/gap=0；设计/软件树区域并排截图对照（树滚动区宽 253、内容贴顶贴左） |

不包含：不改宿主 `src/theme/base.css`、不改 `App.ts` 树构建/打开逻辑、不改数据库功能、后端、依赖、深色主题（dbkit 无深色令牌）、发布与便携版。

## 4. 选定实现方案

1. 统一 dbkit 内裸 `empty` 修饰类为 `is-empty`（与 dbkit 既有 `is-empty` 约定一致，且不与宿主 `.empty` 冲突）：
   - `src/dbkit/ui/TreePanel.ts`：两处 `classList` 的 `"empty"` → `"is-empty"`。
   - `src/dbkit/styles/base.css`：`.dbkit-root .tree-arrow.empty` → `.dbkit-root .tree-arrow.is-empty`；`.dbkit-root .fb-val.empty` → `.dbkit-root .fb-val.is-empty`。
   - `src/dbkit/ui/TableFilterControls.ts`：`button.classList.add("empty")` → `"is-empty"`。
   - `src/dbkit/ui/TableDesigner.ts`：`text.classList.add/remove("empty")`（357/358/524）→ `"is-empty"`；`designer-key` 拼接 `" empty"` → `" is-empty"`（369）。
   - `src/dbkit/styles/table-designer.css`：`.designer-key.empty`（3 处）、`.designer-picker-text.empty`、`.designer-ext-text.empty` → `.is-empty`。
2. 不改树缩进算法（`padding-left = depth*14+2`）、箭头槽尺寸（16+6）、图标槽（20+6）、行高、图标、文案、交互；不改宿主 `.empty`。
3. 不改 `src/dbkit/embedded.css` 的 CR-191 壳层网格与 `UI-SCROLL-001` 规则；不改 `App.ts` 业务逻辑。
4. 风险与预案：改名若遗漏 CSS 对应选择器会导致占位可见/样式丢失 → 用源码检索确认 `empty` 裸类清零，并在真实组件断言计算样式；`TableDesigner`／`TableFilterControls` 界面较少覆盖，加入合成元素计算样式检查与既有构建回归。

## 5. 允许修改的文件范围

- 正式代码：
  - `src/dbkit/ui/TreePanel.ts`
  - `src/dbkit/ui/TableDesigner.ts`
  - `src/dbkit/ui/TableFilterControls.ts`
  - `src/dbkit/styles/base.css`
  - `src/dbkit/styles/table-designer.css`
- 验证与文档：
  - `scripts/verify-bug063-software.mjs`（新增）
  - `docs/Test/REPORT-BUG063-软件实现验证.md`、`docs/Test/screenshots/bug063-software/`、必要时更新 `docs/Test/REPORT-BUG063-根因复现与设计验证.md` 的后续结论
  - 本工作包；`docs/PRD/BUG-063-...md`、`docs/Plan/Story/STORY-242-...md`、`docs/Plan/Feature/FEAT-070-...md`、`docs/UI/文档/UI-CR184-数据库管理工作区设计.md`、`docs/UI/文档/设计资源索引.html`、`docs/需求汇总.md`、`docs/README.md`（状态与验证结果回写；不回写历史事实）

## 6. 验证与验收计划

1. `npm run build`（含 `tsc --noEmit`）通过；`git diff --check` 通过。
2. `node scripts/verify-bug063-design.mjs` 复跑确认设计仍 26/26。
3. `node scripts/verify-bug063-software.mjs`：esbuild 打包真实 `src/dbkit/mount.ts`（真实 dbkit 样式）与宿主 `src/theme/base.css`（模拟正式桌面同页生效的宿主主题），隔离 harness + `__PREVIEW_MOCK__` 合成数据，Edge headless 1440×900 / 1100×700（DPR=1，不禁用滚动条），断言：
   - 打开 `dbswitch` 后 `dbswitch` 与全部未打开数据库图标 left=38、标签 left=64、行高 24；未打开箭头占位隐藏、16×16、padding=0、gap=normal、left=22；5 个子分组箭头 36、图标 52、标签 78；列不混淆；无横向溢出；长库名省略号截断；
   - 折叠/展开数据库、全部数据库未打开、树搜索/刷新等状态下列一致（可实现范围内）；
   - 树内无 `.empty` 类元素；`.fb-val.is-empty` 等合成元素不被宿主 `.empty` 注入 padding/flex；
   - 壳层与既有回归：命令条 10 按钮、管理页返回/进入、树分隔条拖拽、信息栏切换、UI-SCROLL-001 树滚动三态动态与截图；
   - 1100×700 窄屏列对齐与壳层；
   - 保存打开/未打开/滚动中/停止后/窄屏/查询+信息栏等软件截图并与 UI-CR184-v29 同条件设计截图对照，记录允许差异（真实组件有对象页标签/信息栏内容，原型为布局演示）。
4. 未验证项如实保留：真实 Tauri/WebView2 桌面整窗、真实数据库连接/查询、用户验收未执行；不宣称已发布。
5. 完成后回写：工作包执行结果、BUG-063 状态（实现待验收）、STORY-242 AC-10 验证结果（保持待验收口径，不冒充用户验收）、FEAT-070、UI 设计文档状态、设计资源索引、需求汇总、README 与软件验证报告。

## 7. 执行结果（2026-12-24）

- 正式源码改动（`git diff --stat`：5 文件 +16/−14，均在允许范围）：
  - `src/dbkit/ui/TreePanel.ts`（SHA-256 `D13070365B74C200DF45145563FA95AFE5B5C64084773F5690880AD14A43B9B0`）：箭头占位类 `empty` → `is-empty`（`:125`、`:252`）。
  - `src/dbkit/styles/base.css`（`3DF36082614F39757715775FE5CCCFDF807DADBE002D69D825DA21B4597A885F`）：`.tree-arrow.empty` → `.tree-arrow.is-empty`；`.fb-val.empty` → `.fb-val.is-empty`；`.dbkit-root .sidebar` 增加 `padding:0; gap:0`（隔离宿主全局 `.sidebar` 内边距/间距渗入，视觉对照发现，见 OBL-10）。
  - `src/dbkit/ui/TableDesigner.ts`（`BCCC8F60689ECCFC707DAB87D5EE091A20DFD225CC4B70397A1A19BE7A41C3B6`）：4 处裸 `empty` → `is-empty`。
  - `src/dbkit/ui/TableFilterControls.ts`（`22EDEDCAEA9A3AE7BEC6931B8272A1CDE33966030D8AB57A4091EB9A6A64665A`）：1 处裸 `empty` → `is-empty`。
  - `src/dbkit/styles/table-designer.css`（`2B533C3B2A7179648679EBE865FC8BA4B94BA5B6FA0301E003E22616D20B8478`）：5 处裸 `.empty` 选择器 → `.is-empty`。
  - 未改：宿主 `src/theme/base.css`、`src/dbkit/embedded.css`、`src/dbkit/core/App.ts`、后端、依赖、业务数据。
- 验证结果：
  - `npm run build`（`tsc --noEmit && vite build`）**exit 0**（1m 20s；仅既有动态导入/chunk 体积警告）。
  - `node scripts/verify-bug063-design.mjs` **26/26 通过、0 页面异常**。
  - `node scripts/verify-bug063-software.mjs`（新增，SHA-256 `01B409F5E5C431D24531ECF64DDC3DD0557B8B73845D480D049F639075FBB547`）**29/29 通过、0 失败、pageErrors=0**（真实 `src/dbkit` + 真实宿主 `src/theme/base.css` + 隔离 harness 合成数据，1440×900/1100×700，Edge headless，不禁用滚动条）。
  - `git diff --check` 通过（仅既有 LF/CRLF 提示）。
- 义务覆盖：OBL-01～09 全部通过；OBL-10 在设计与软件对照时新增并已实现/验证（computed `.sidebar` padding/gap=0，树滚动区宽 253，与设计 v29 一致）。
- 关键实测：未打开数据库 37 行与打开 dbswitch 后 42 行；dbswitch 与 35 个未打开同级数据库 icon.left=38、label.left=64、行高 24；未打开占位 `tree-arrow is-empty` 隐藏、16×16、padding=0、gap=normal、left=22；5 个子分组 arrow 36 / icon 52 / label 78 / h 24；无横向溢出（scrollWidth=clientWidth=253）、长库名截断；折叠再展开保持；同源 `is-empty` 控件与基类计算样式一致；UI-SCROLL-001 树滚动三态通过；1100×700 窄屏对齐保持；命令条 10 按钮/信息栏切换/树分隔条拖拽回归通过。
- 证据：[REPORT-BUG063-软件实现验证](../../Test/REPORT-BUG063-软件实现验证.md)、`docs/Test/screenshots/bug063-software/`（5 张软件截图 + `compare-tree-design-vs-software.png` 设计/软件树区域并排对照 + `results.json`）。
- 未达成／待后续：真实 Tauri／WebView2 桌面整窗、真实数据库连接/查询、`TableDesigner`／`TableFilterControls` 真实交互完整视觉回归、用户验收未执行；未发布、未替换便携版。状态保持**待验收**，不宣称用户已验收。
