# WP-CR164：设置中心 · 能力管理统一重设计正式实现工作包

- **projectId**：AI_Delelovelop
- **授权**：2026-12-17 用户回复「授权编码」（对 `UI-CR164-v1` 可操作设计稿的正式编码授权）
- **特性归属**：
  - 主归属：EPIC-007 → **FEAT-013** → [STORY-078 CR-164 增量](../Plan/Story/STORY-078-能力管理评审调整.md#cr-164增量布局统一重设计2026-12-17待确认)（能力工作台统一壳 + Skill / MCP / Tools）
  - 跨域：EPIC-006 → **FEAT-027** → [STORY-177 CR-164 增量](../Plan/Story/STORY-177-搜索设置测试与响应保持.md#cr-164增量能力管理布局对齐2026-12-17待确认)（搜索页视觉与交互对齐）
- **有效设计**：`UI-CR164-v1` · [UI 设计说明](../UI/文档/UI-CR164-设置能力管理统一重设计.md) · [CR-164 需求](../PRD/CR-164-设置能力管理布局统一重设计.md) · [可操作原型](../UI/仿真原型UI.html?design=abilities-cr164)
- **执行说明**：同一作者按 §7.2.1 顺序执行两个单特性包（先 FEAT-013，再 FEAT-027），未并行派发、无工作树交叉写；共享文件为同一顺序修改。仅 `src/modules/settings/` 前端与相应文档/脚本，**未改 `src-tauri/` 后端**。
- **允许修改文件**：
  - `src/modules/settings/index.tsx`
  - `src/modules/settings/SettingsSkill.tsx`
  - `src/modules/settings/SettingsMcp.tsx`
  - `src/modules/settings/SettingsTool.tsx`
  - `src/modules/settings/SettingsSearch.tsx`
  - 新增 `src/modules/settings/abilityChrome.ts`、`AbilityDrawer.tsx`、`cr164-abilities.css`
  - 新增/更新：`scripts/verify-cr164-software.mjs`、`docs/Test/cr164-software-results.json`、`docs/Test/screenshots/cr164-software/`、相关 PRD/UI/Story/Feature/README/索引文档

## 验收义务清单（AC-CR164，源自 CR-164）

| AC | 义务摘要 | 实现位置 | 验证 |
| --- | --- | --- | --- |
| AC-CR164-01 | 统一固定双层头部（标题＋副标题＋上下文操作）；4 页签图标＋实时计数＋右侧筛选/状态 | `index.tsx`（`cr164-set-head`、`cap-toolbar`、`cap-tabs`、`cap-toolbar-right`）、`abilityChrome.ts` | 软件 29/29 第 1–4 项 |
| AC-CR164-02 | Skill 双列定高圆角卡、来源标签、统一 32×18 开关、内嵌右侧抽屉（编辑/文件夹/扫描） | `SettingsSkill.tsx`、`AbilityDrawer.tsx`、`cr164-abilities.css` | 软件 29/29 第 5–10 项 |
| AC-CR164-03 | MCP 双列结构化连接卡（STDIO/HTTP 徽章、等宽命令条、连接健康与 HTTP 认证分离）；抽屉表单/JSON/扫描，表单内无重复启停开关 | `SettingsMcp.tsx` | 软件 29/29 第 11–15 项 |
| AC-CR164-04 | Tools 默认全折叠、内置分类＋MCP 提供方、总开关告警/重新启用、风险筛选自动展开、三列对齐、空 MCP 组直达 | `SettingsTool.tsx` | 软件 29/29 第 16–22 项 |
| AC-CR164-05 | 搜索回退流水线（#序号、SVG 上下移、引擎徽章）、就近内联测试结果（2 路并发）、2×3 参数栅格、折叠安全条、规范停靠底栏 | `SettingsSearch.tsx` | 软件 29/29 第 23–26 项 |
| AC-CR164-06 | 浅/深主题与 390px 窄屏、空态/错误重试态 | `cr164-abilities.css` + 各组件 | 软件 29/29 第 27–29 项＋截图 |
| AC-CR164-07 | `UI-SCROLL-001` / `UI-CR049-v1`：主滚动区/抽屉动态显隐与嵌套隔离、输入选区保持 | 共享 `scrollbar.ts`；`.cap-scroll` 加 `set-scroll` 类；保留 `.drawer-scroll` 等 | 软件 29/29 的滚动检查＋设计验证 70/70 |

## 实现要点

- **统一壳**：`SettingsCenter` 新增 `AbilityChromeContext` 提供者，四子页通过 `setCount` / `setActions` / `setTools` / `setFoot` 写入页签实时计数（`3|3|4/5|2/3`）、头部上下文操作、右侧筛选搜索、搜索页底部停靠栏。
- **Skill**：2 列等高 `.skill-card`（`min-height:154px`）；来源标签 `s.builtin ? 内置 : 受管副本`；`.cap-switch` 统一 32×18；editor / folder / scan 三种 `AbilityDrawer`（`createPortal` 至 `#ability-drawer-root`，非第二 `<dialog>`）；Escape/关闭由 `requestClose` 优先点击 `.cap-drawer-close-proxy` 只收抽屉。
- **MCP**：`.mcp-card` 双列；`STDIO`/`HTTP` 胶囊与图标砖；`mcp-endpoint` 等宽条；连接健康（验证中/已连接·N 工具/连接失败/未验证）与 HTTP 认证状态（OAuth 各态/静态令牌/无认证）分列徽章；验证、授权/撤销、编辑、删除均在卡片底栏；删除用卡片内联确认。
- **Tools**：`.tool-group-card` 默认全折叠（不预置 open id），`全部展开/收起` 与 `master-pill` 总开关进头部；`isFiltering` 时只显示命中工具并自动展开；`tool-row` 三列 grid（等宽名+风险 / 说明 / 开关或 `MCP 托管`）；总开关关闭显示 `.cap-banner.warn` +「重新启用」。
- **搜索**：`.eng-card` 编号回退序列；`usePointerSort` 原样使用（`data-sort-head` 在 `.eng-card`）；上下移 `cap-icon-btn`；`.eng-test-bar` 紧贴 `.eng-wrap` 下方；`.param-grid` 3 列 ×2 行；`.disclosure-card` 默认折叠四条原说明；`.cap-dock-foot` 为 `cap-workspace` 内 flex 子项（无负边距），显示未保存变动，测试中禁用还原/保存。
- **滚动条**：不新增常显滚动条，复用 `scrollbar.ts` 700ms 按需显示；`.cap-scroll` 同时带 `set-scroll` 类以兼容既有排序自动滚动和焦点保持。

## 验证结果

| 项目 | 结果 |
| --- | --- |
| `npx tsc --noEmit` | 通过（exit 0） |
| `npm run build`（tsc + vite build） | 通过（exit 0） |
| `node scripts/verify-cr164-software.mjs` | **29/29 通过，0 pageError**（[cr164-software-results.json](../Test/cr164-software-results.json)） |
| 软件截图 | `docs/Test/screenshots/cr164-software/` 01–08（1440 浅色 4 页 + 2 抽屉 + 搜索就地结果 + 深色 + 390 窄屏）已逐张目视审查 |
| 设计验证（既有） | `scripts/verify-cr164-design.mjs` 70/70，0 页面异常，18 张设计截图 |
| `UI-SCROLL-001` | 软件 `.cap-scroll` 静止隐藏→滚动显现→连续保持→停止隐藏通过；设计版含抽屉嵌套/文本域选区验证 |

## 未验证与边界

- 未在真实 Tauri 桌面窗口 / WebView2 实机验证（使用 esbuild + Playwright Edge + mock IPC 的隔离 harness）；真实磁盘技能导入/真实 MCP 联通、真实供应商搜索未验证。
- 用户验收未执行（当前状态：**已实现，待验收**）。
- 与 `UI-CR164-v1` 原型的已登记差异：Skill 来源角标无独立「自建」数据来源，统一显示「受管副本」（`builtin` 时「内置」）；拖拽沿用既有 pointer 捕获 `usePointerSort`；原型仅用合成夹具。

## 2026-12-21 · CR-175 设计增量（不属于本已授权工作包）

用户后续反馈「设置->能力管理 的搜索/筛选等操作都放到了 tab 的位置，应该再 tab 的下面才对，不要放到一个区」→ [CR-175](../PRD/CR-175-能力管理页签与搜索筛选分行.md) / [UI-CR164-v2](../UI/文档/UI-CR164-设置能力管理统一重设计.md)。**本轮仅需求／设计，未授权编码；不纳入 2026-12-17「授权编码」范围，未修改正式软件。** 本工作包的 29/29 软件验证和 v1 设计证据保留为历史；待明确授权后另按单 Feature 工作包执行实施与成对验证。
- 2026-12-21 第二轮用户反馈「操作栏统一放到右侧，不要有分割线」：设计更新为 [UI-CR164-v3](../UI/文档/UI-CR164-设置能力管理统一重设计.md)（操作栏右对齐、无上下分割线），v3 设计验证 93/93。仍仅需求／设计，不属本工作包，未授权编码、未修改正式软件。
- 2026-12-21 第三轮用户反馈「tab 栏需要有分割线」：设计更新为 [UI-CR164-v4](../UI/文档/UI-CR164-设置能力管理统一重设计.md)（恢复 tab 栏底部 1px 分割线；操作栏仍右对齐、无上下分割线），v4 设计验证 93/93。仍仅需求／设计，不属本工作包，未授权编码、未修改正式软件。
