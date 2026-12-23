# WP-CR175-FEAT013：能力管理页签与操作栏布局正式实现工作包

- **projectId**：AI_Delelovelop
- **featureId**：`FEAT-013`（统一设置入口与菜单）——本执行会话只落这个 Feature 的 [STORY-078 CR-175 第三轮](../Plan/Story/STORY-078-能力管理评审调整.md#cr-175第三轮tab栏恢复分割线2026-12-21仅设计) 共享设置中心壳改动。
- **跨域验收说明**：`FEAT-027` → STORY-177 的搜索子页状态摘要只随同一共享壳受影响；本工作包**不修改** `SettingsSearch.tsx`、不修改搜索业务或字段。验收引用 `AC-STORY-078-CR175-01～05`（05 以第三轮修订文本为准），不另建业务 Feature 工作包。
- **授权**：2026-12-21 13:02（Asia/Shanghai）用户原话「授权编码」（承接设计 `UI-CR164-v4` 交付后）。授权范围：按 `UI-CR164-v4` 对能力管理页签/操作行布局做正式编码实现、测试与文档同步；不含 Git 提交/推送、发布、便携版替换或部署。
- **有效设计**：`UI-CR164-v4` · [UI 设计说明](../UI/文档/UI-CR164-设置能力管理统一重设计.md) · [CR-175 需求](../PRD/CR-175-能力管理页签与搜索筛选分行.md) · 唯一公开原型 [仿真原型UI.html?design=abilities-cr164](../UI/仿真原型UI.html?design=abilities-cr164) · [v4 设计验证](../Test/cr164-v4-design-results.json)。
- **就绪状态**：需求已获用户直接反馈并明确编码授权；设计已更新、覆盖核对、v4 设计验证 93/93（2026-12-21）通过。允许进入开发中。

## 允许修改文件

- `src/modules/settings/index.tsx`（仅把 `abilityTools[abilityTab]` 从 `.cap-toolbar` 内移出，置于页签行正下方的独立 `.cap-filterbar`；四子页、Action、抽屉、滚动区保持不变）
- `src/modules/settings/cr164-abilities.css`（仅页面级 `.cap-toolbar` / `.cap-filterbar` 及 ≤720px 规则：页签独占一行、底部 1px `var(--set-line)` 分割线；操作栏独立整行、右对齐、无上下边框）
- 新增 `scripts/verify-cr175-software.mjs`（基于 `verify-cr164-software.mjs` 的真实组件隔离 harness，更新 4 页结构/几何/右对齐/底线断言并保留 v1 旧脚本不覆盖）
- `docs/Test/cr175-software-results.json`、`docs/Test/screenshots/cr175-software/`、`docs/Test/REPORT-CR175-软件实现验证.md`
- 相关需求/设计/Story/导航/索引记录（含本工作包）；不改其他源码、配置、依赖、构建或发布产物。

## 必须履行义务清单

| 编号/源 | 义务（来源原文） | 实现落点 | 验证 |
| --- | --- | --- | --- |
| AC-STORY-078-CR175-01（[Story](../Plan/Story/STORY-078-能力管理评审调整.md#cr-175增量页签与搜索筛选分行2026-12-21仅设计)） | 页签行只含四个带实时计数的页签；搜索/筛选/搜索状态摘要位于下方独立整行，不与页签同排、互相不重叠 | `index.tsx` 将 `.cap-filterbar` 移出 `.cap-toolbar`；CSS 保持独立 flex 子项 | 软件组件几何 + DOM 计数（1440/390） |
| AC-STORY-078-CR175-02 | 四子页切换后操作行内容仍固定在页签下方；筛选命中/空态/清除、计数、搜索测试状态不回归；页头上下文操作不回归 | `abilityTools[abilityTab]` 原样迁入新容器；不改 `abilityChrome.ts`/各子页 | 沿用 v1 的 Skill/MCP/Tools/搜索功能、抽屉、页头操作等 29 项组件回归 + 四页检查 |
| AC-STORY-078-CR175-03 + [UI-SCROLL-001](../UI/文档/UI-CR049-滚动条按需显示.md)（`UI-CR049-v1`） | 1440/390、浅/深无重叠不横溢；`.cap-scroll` 保持 700ms 按需显隐、嵌套隔离与输入焦点/选区；页签/操作行固定不随正文滚动 | CSS 不新增滚动容器/overflow；`.cap-filterbar` flex 子项，不改变 `.cap-scroll` | 软件组件真实 CSS/实际滚动探针；保留 `cap-scroll` 类，不覆盖滚动条宽度；设计 v4 已动态验 |
| AC-STORY-078-CR175-04 | 四子页操作栏内容统一右对齐、最后控件右沿贴齐内容区右边界；390 窄屏仍右对齐可换行 | `.cap-filterbar { justify-content:flex-end }`；≤720px `padding:8px 14px 10px` 保持 flex-end；搜索框 `flex:1 1 150px` | 四页组件右沿测量（1440 右边界 x=1215、390 x=367，四页一致） |
| AC-STORY-078-CR175-05（第三轮修订） | tab 栏底部保留 1px `solid var(--set-line)` 分割线；操作行本行无上下分割线；选中页签 2px 主色下划线保留，其它既有边框不改 | `.cap-toolbar{border-bottom:1px solid var(--set-line)}`；`.cap-filterbar` 无 border；不改 `.cap-tab[aria-selected]` 及卡片边框 | 计算样式 border 值 + 截图目视对照（1440/390/深色） |
| [CR-175](../PRD/CR-175-能力管理页签与搜索筛选分行.md) §2 | 不改业务逻辑/字段/状态/权限/后端/DB；不改设置左栏/统一壳/其他设置页；页头主次操作位置不变 | 仅改两个允许文件 | 构建 + 完整组件回归；无后端/DB 改动 |

## 实现步骤与验证计划

1. 修改 `index.tsx`：`.cap-toolbar` 内仅保留 `.cap-tabs`；在其后新增兄弟 `<div className="cap-filterbar" role="region" aria-label="搜索与筛选">{abilityTools[abilityTab]}</div>`（不包裹 `.cap-toolbar`，不改内容）。保留四页签、计数载入、状态上下文各字段与底部停靠栏。
2. 修改 `cr164-abilities.css`：桌面 `.cap-toolbar` 单行页签、`border-bottom:1px solid var(--set-line)`；新增 `.cap-filterbar { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:8px; flex:0 0 auto; min-width:0; min-height:46px; padding:8px 24px; background:var(--set-surface) }`；≤720px：`.cap-toolbar` 仅 `padding:0 14px`，`.cap-filterbar` 独立 `width:100%; min-height:0; padding:8px 14px 10px; gap:6px`，搜索框仍 `flex:1 1 150px; width:auto`。删除旧 `.cap-toolbar-right` 选择器（其字段由新类接替）。
3. 复制/更新隔离 harness 到 `scripts/verify-cr175-software.mjs`：调出真实 `SettingsCenter` + 四个真实子页 + 实际 CSS，Tauri IPC 与无关子页用隔离桩；断言四页 DOM/几何、右对齐、tab 底线 1px、操作栏 border 0、页签下划线、筛选/开关/抽屉/搜索/窄屏/暗色/`UI-SCROLL-001` 700ms 动态；保存 8+ 张软件截图与 `cr175-software-results.json`。
4. 验证：`npx tsc --noEmit`、`npm run build`、`node scripts/verify-cr175-software.mjs`；目视核对 1440/390 浅深与主要交互截图，与 v4 设计作同视口/主题对照（标注隔离 harness 限制：真实 Tauri/WebView2 与真实磁盘/网络仍未测）。
5. 更新 CR-175、STORY-078（/STORY-177 跨域说明）、设计说明状态与导航/索引、验证报告；不把“构建通过”当作真实桌面或用户验收。最终状态：已实现，待验收。

## 实施前边界检查

- 设计版本 `UI-CR164-v4` 最新可操作原型与验证 93/93 已在前序设计阶段完成（用户反馈前），本轮不先改代码后补稿。
- 既有 `scripts/verify-cr164-software.mjs`、`docs/Test/cr164-software-results.json`、v1/v2/v3 设计证据保持不动，作为历史；`UI-SCROLL-001` 规范及 700ms 动态证据要求已读并纳入。
- DB 无变更，不适用 DB 设计/迁移。
- 不得改动用户/其他代理未提交的工作区改动（包括 `src/modules/settings/cr168-unified.css` 等已有修改）；本轮只在允许文件内做局部变更。

## 实施结果（2026-12-21，已授权编码 · 已实现，待验收）

- **授权**：2026-12-21 13:02（Asia/Shanghai）用户「授权编码」。已按 `UI-CR164-v4` 完成正式实现；未提交/推送/发布/替换便携版。
- **实际修改**：`src/modules/settings/index.tsx`（`abilityTools[abilityTab]` 移入新兄弟 `.cap-filterbar`；`.cap-toolbar` 仅留四页签；移除 `.cap-tabs` 上过期 `cr099-ability-tabs` 类）；`src/modules/settings/cr164-abilities.css`（tab 行底部 1px `var(--set-line)`、操作行独立右对齐无上下 border、≤720px 样式、旧 `.cap-toolbar-right` 选择器删除）。
- **实现偏差与修复**：首次软件组件验证量得 tab 行高 57px（设计 43px）；定位 `settings.css:114` `.cr099-ability-tabs { margin-bottom:14px; }` 遗留规则（唯一使用点为本壳），移除类后实测 43px（1440）/39px（390）并重跑 39/39。
- **验证结果**：`npx tsc --noEmit` exit 0；`npm run build` exit 0；`node scripts/verify-cr175-software.mjs` **39/39 通过、pageErrors=0、9 张软件截图**；[结果](../Test/cr175-software-results.json)／[软件实现验证记录](../Test/REPORT-CR175-软件实现验证.md)。硬件面/设计成对目视：design v4 01/21/07/23/24/12 ↔ software 01/03/05/06/09/08，布局、边界、右对齐一致（差异仅为评审条/夹具数据/字体/外框）。设计 v4 验证 93/93 维持。
- **UI-SCROLL-001 / UI-CR049-v1**：未新增滚动容器、未改滚动条宽度/显隐；软件组件 700ms 主滚动区探针、页签行/操作行滚动固定通过；设计 v4 的抽屉嵌套隔离与焦点选区证据保留。未执行真实 Tauri/WebView2、真实数据/网络、完整发布回归与用户验收；**状态：已实现，待验收**。
- **未改文件**：后端、`SettingsSearch.tsx`、搜索字段/业务、其它设置页、依赖均未改；`cr168-unified.css` 的他人未提交改动未触碰。
