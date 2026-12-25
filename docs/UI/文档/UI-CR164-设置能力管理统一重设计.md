# UI-CR164-v4：设置中心 · 能力管理页面布局统一重设计

- **版本**：`UI-CR164-v4`（2026-12-21，CR-175 第三轮：tab 栏恢复底部分割线；操作栏仍右对齐、无分割线）。`UI-CR164-v3`（第二轮：操作栏右对齐、去分割线）、`UI-CR164-v2`（第一轮：页签与搜索/筛选分行）与 `UI-CR164-v1`（2026-12-17）保留为历史基线；v4 继承 v3 并恢复 tab 栏底部分割线，其余全部继承。
- **归属**：EPIC-007 → [FEAT-013 统一设置入口与菜单](../../Plan/Feature/FEAT-013-统一设置入口与菜单.md) → [STORY-078 能力管理评审调整](../../Plan/Story/STORY-078-能力管理评审调整.md#cr-164增量布局统一重设计2026-12-17待确认)；搜索页视觉对齐跨域关联 [FEAT-027 AI 搜索工具](../../Plan/Feature/FEAT-027-AI搜索工具.md) → [STORY-177 搜索设置测试与响应保持](../../Plan/Story/STORY-177-搜索设置测试与响应保持.md#cr-164增量能力管理布局对齐2026-12-17待确认)。
- **关联文档**：[CR-175 需求](../../PRD/CR-175-能力管理页签与搜索筛选分行.md) · [CR-164 需求](../../PRD/CR-164-设置能力管理布局统一重设计.md) · [v4 设计验证结果](../../Test/cr164-v4-design-results.json) · [v4 验证记录](../../Test/REPORT-CR175-v4-tab栏分割线设计验证.md) · [v4 设计验证脚本](../../../scripts/verify-cr175-v4-design.mjs) · [正式实现工作包](../../LLD/WP-CR175-能力管理页签与操作栏正式实现工作包.md) · [软件实现验证记录](../../Test/REPORT-CR175-软件实现验证.md) · [v3 设计验证结果（历史）](../../Test/cr164-v3-design-results.json) · [v3 验证记录（历史）](../../Test/REPORT-CR175-v3-能力管理操作栏右对齐与去分割线设计验证.md) · [v2 设计验证结果（历史）](../../Test/cr164-v2-design-results.json) · [v1 设计验证结果（历史）](../../Test/cr164-design-results.json)
- **当前状态**：**已授权编码 · 已实现，待验收（2026-12-21 13:02 用户「授权编码」）**；正式软件按 `UI-CR164-v4` 实现，组件隔离验证 39/39、`tsc --noEmit` 与 `npm run build` 通过；真实 Tauri/WebView2、真实数据与用户验收未执行。`UI-CR164-v1` 旧实现的历史验收记录保留。
- **唯一公开可操作入口**：[仿真原型UI.html?design=abilities-cr164](../仿真原型UI.html?design=abilities-cr164)
- **内部设计资源**：`docs/UI/abilities-cr164/index.html`、`abilities.css`、`abilities.js`（复用 `docs/UI/workbench-v4/tokens.css` 与 `docs/UI/workbench-v4/scrollbar.js`）
- **替代与继承关系**：
  - 替代既有 `UI-CR099-v2` 的四个裸文字 tab 壳、`UI-CR059 / CR-085` 的 Skill/MCP 平铺行与 Tools 单一手风琴、`UI-CR140-FEAT027` 的三张厚重卡片搜索页的**页面布局**；
  - 完整保留 `CR-059 / CR-085 / CR-099 / CR-138 / CR-140` 已验证的功能契约、字段、校验、权限隔离与安全检查，不删减配置项；
  - 完整继承设置中心 7 项左侧分类壳（通用 / 模型管理 / 模型路由 / 模型检测 / SDK 与 CLI / 能力管理 / 插件）与 `UI-CR049-v1`（`UI-SCROLL-001`）按需滚动条规范。

---

## 0. CR-175 / UI-CR164-v2 首轮增量：页签与搜索/筛选分行（2026-12-21，历史；已被 v3 修订）

- **诉求来源**：2026-12-21 用户反馈「设置->能力管理 的搜索/筛选等操作都放到了 tab 的位置，应该再 tab 的下面才对，不要放到一个区」。需求见 [CR-175](../../PRD/CR-175-能力管理页签与搜索筛选分行.md)，验收见 [STORY-078 CR-175 增量](../../Plan/Story/STORY-078-能力管理评审调整.md#cr-175增量页签与搜索筛选分行2026-12-21仅设计)。
- **替代范围**：仅替代 `UI-CR164-v1` 中 `.cap-toolbar` 同时承载页签与 `.cap-toolbar-right`（搜索/筛选/搜索页状态摘要）的同行、`flex-wrap` 布局；**其他 v1 设计全部继承、不改**。
- **新结构**：
  1. `.cap-toolbar` **只放页签**（4 个带图标与实时计数徽章的 `role=tab`），独占一行；`padding:0 24px`，页签高 42px，底部 1px `--set-line-soft`。
  2. 页签正下方新增独立同级区域 `.cap-filterbar`（`#toolbar-right` 移入其中）：`min-height:46px; padding:8px 24px; border-bottom:1px solid --set-line`，固定于正文滚动区 `.cap-scroll` 上方、不随正文滚动。Skill 为状态筛选＋搜索框；MCP 为协议筛选＋搜索框；Tools 为风险筛选＋搜索框；搜索页为测试状态摘要胶囊（`#search-summary-pill`）。**不与页签同排、不在 `.cap-toolbar` 内。**
  3. 390px 窄屏（`≤720px`）：页签行仍为独立一行；操作行 `padding:8px 14px 10px`，搜索框与筛选组可换行，不重叠、不横向溢出。
- **保持不变**：页头 `.set-head` 的上下文主/次操作位置（扫描导入 / 添加技能 / JSON 导入 / 全部展开收起 / 工作台工具总开关 / 测试全部引擎等）；四页签顺序与计数；所有筛选/搜索/测试/抽屉/卡片/参数/安全说明/底部停靠栏的 v1 视觉与交互；浅/深主题令牌。
- **覆盖场景**：SC-164-01（Skill 浅色）、SC-164-05（MCP）、SC-164-08/09（Tools 展开/总开关）、SC-164-10（搜索流水线/测试结果）、SC-164-11（空态/错误态）、SC-164-12（深色）、SC-164-13（390px 窄屏）全部以 v2 新结构回归；原抽屉/编辑/导入场景沿用继承规则并纳入回归。搜索子页「测试全部引擎」仍在页头，测试状态摘要下移到页签下方独立行。
- **工作层级与授权**：仅需求／设计增量（用户反馈范围为需求确认；设计待确认）。**本轮未授权编码、未修改正式软件、未做设计/软件成对对照与用户验收。** 不得将本设计更新称为软件已修复。

---

## 0A. UI-CR164-v3 第二轮修订：操作栏统一右对齐、无分割线（2026-12-21，历史；已被 v4 的 tab 栏分割线修订）

- **第二轮反馈**：2026-12-21 用户「操作栏统一放到右侧，不要有分割线」。沿用 [CR-175](../../PRD/CR-175-能力管理页签与搜索筛选分行.md)；验收补充见 [STORY-078 CR-175 第二轮](../../Plan/Story/STORY-078-能力管理评审调整.md#cr-175第二轮操作栏右对齐与去分割线2026-12-21仅设计)。
- **右对齐**：`.cap-filterbar` 设 `justify-content:flex-end`，四子页的搜索/筛选控件共用右边界（1440 下为 x=1215，即工作区右边减 24px 内边距）；Skill 筛选组＋搜索框、MCP 筛选组＋搜索框、Tools 筛选组＋搜索框、搜索子页状态摘要胶囊均整体靠右。390px 仍保留右对齐（`flex-end`），控件按需换行。
- **无分割线**：移除 `.cap-toolbar` 的 `border-bottom` 与 `.cap-filterbar` 的 `border-bottom`，页签行与操作行上下均无边框、无伪元素横线；不再用线条分隔操作栏与上方页签/下方正文。**保留**选中页签的 2px 主色下划线（状态指示，不是操作栏分割线）、切换时原有的其它既有控件/卡片边框不动。
- **保持不变**：v2 的“页签独立一行 → 搜索/筛选独立一行 → 正文”上下顺序、操作行固定不随正文滚动、操作行等宽、所有筛选/搜索/测试/抽屉/卡片/参数/底栏行为与页头上下文操作位置。
- **工作层级**：仅需求／设计增量，未授权编码、未修改正式软件。v2 设计及 85/85、v3 的 93/93 验证证据作为历史保留，不再对应当前设计。

---

## 0B. UI-CR164-v4 第三轮修订：tab 栏恢复底部分割线（2026-12-21，当前有效）

- **第三轮反馈**：2026-12-21 用户「tab 栏需要有分割线」。沿用 [CR-175](../../PRD/CR-175-能力管理页签与搜索筛选分行.md)；验收补充见 [STORY-078 CR-175 第三轮](../../Plan/Story/STORY-078-能力管理评审调整.md#cr-175第三轮tab栏恢复分割线2026-12-21仅设计)。
- **恢复 tab 栏分割线**：`.cap-toolbar` 恢复 `border-bottom:1px solid var(--set-line)`（`--set-line`：浅色 `#e6e8eb`／深色沿用同名令牌）；分隔线只位于 tab 栏底部，横贯工作区（1440 下 y=261、x=425、w=814，实测 `1px solid rgb(230, 232, 235)`）。页签行的「仅页签」内容与 42px 高度、选中页签的 2px 主色下划线均不变。
- **操作栏保持无分割线、统一右对齐**：`.cap-filterbar` 仍 `justify-content:flex-end`，其 `border-top-width` / `border-bottom-width` 均为 0（实测 1440 下 y=261 h=46，border 为 `0px`）；不再恢复 v3 已移除的操作行底边。
- **保持不变**：v3 的“页签独立一行 → 搜索/筛选独立一行 → 正文”上下顺序、操作行固定不随正文滚动、操作行等宽、页头上下文主操作位置、全部筛选/搜索/测试/抽屉/卡片/参数/底栏行为。
- **工作层级**：该轮设计交付发生于授权前；2026-12-21 13:02 用户「授权编码」后已按本设计完成正式实现（见 §10）。v3 设计及 93/93 验证证据作为历史保留，不再对应当前设计。

---

## 1. 设计目标与核心改动

针对用户反馈「设置 → 能力管理，这个需要重新设计页面布局，skill/mcp/tool/search 感觉不太协调，有点 low」，建立统一「能力工作台」视觉与交互语法，与 `CR-157 插件`、`CR-161 模型路由` 保持同一档次的现代设置中心质感。

| 维度 | 旧布局（实现前） | UI-CR164-v4 重设计（继承 v1/v2/v3） |
| --- | --- | --- |
| **页头＋页签行＋独立操作行** | 四个裸文字下划线 tab 无图标无计数，随正文滚走；各页按钮密挤在滚动区顶部 | 固定 `.set-head`（标题「能力管理」＋统一副标题＋按页签切换的上下文主/次操作）＋固定 `.cap-toolbar` 只放 4 项图标页签（实时数量/启用比徽章）；搜索/筛选与搜索页状态摘要位于其下独立 `.cap-filterbar` 行，不与页签同排；操作内容统一靠右、操作栏无上下分割线，tab 栏底部保留 1px 分割线（CR-175 / v4） |
| **统一控件规格** | 开关 30×17 与 34×20 混用；Search 使用 `9px` 的 Unicode `⠿ ▲▼ ⌄` 边框小方块 | 全四页唯一 `32×18` 胶囊开关；统一 18px 线性 SVG 图标、按钮 `sm/xs` 规格与 10px 圆角卡片（`--set-card-shadow`） |
| **Skill** | 单列 84px 平铺行；「编辑」按钮与整行点击重复 | 2 列等高圆角卡片（`min-height:154px`）：柔色图标砖＋标题＋`/slug` 等宽胶囊＋`受管副本`/`自建` 来源标签＋两行省略描述＋底栏元信息/编辑；编辑/添加/扫描导入改为设置弹窗内嵌右侧滑出抽屉（504px） |
| **MCP** | 单行挤 7 个控件：状态文本、授权、验证、编辑、开关、悬停删除混排 | 2 列结构化连接卡：按协议着色图标砖＋名称＋`STDIO`/`HTTP` 胶囊＋右上开关；中置等宽命令/URL 信息条；**连接健康**（已连接·N 工具 / 未验证 / 验证中 / 连接失败）与 **HTTP 认证状态**（OAuth 各态 / 静态令牌 / 无认证）拆为独立徽章；底栏分设验证/授权 与 编辑/删除 |
| **Tools** | 裸体总开关悬浮空白＋单一灰盒手风琴；无搜索、无风险筛选、无启用比；开关尺寸与其它页不一 | 头部集成「全部展开/收起」＋胶囊式总开关（含实时 `20/22`）；总开关关闭时显示琥珀色告警条与「重新启用」；5 个内置分类卡＋MCP 提供方组；默认全折叠；支持关键词、高/中/低风险筛选（自动展开命中组）；展开后三列对齐（等宽工具名＋风险徽章 / 完整说明 / 统一开关或 `MCP 托管`）；空 MCP 组一键直达 MCP 验证 |
| **搜索** | 三张厚重卡片＋大段四条说明＋`9px` 框线 Unicode 字符＋负外边距吸底条 hack | 编号回退流水线卡（`#1/#2/#3` 徽章＋SVG 6 点拖拽柄＋24px SVG 上下移）；Bing/DDG/Tavily 矢量徽章；每引擎下方紧贴内联测试结果（成功/失败/跳过/等待/运行中＋快捷「禁用」）；Tavily API 地址/Key 内联展开；6 项通用参数 2×3 栅格；原大段说明收束为默认单行可折叠安全说明条；Flex 底部停靠栏显示未保存改动计数与「还原 / 保存搜索配置」 |
| **状态与主题** | 深色与窄屏下多处拥挤/折行 | 浅/深双主题；1440×900 与 390×844 窄屏全页无横向溢出、四页签单行完整显示、单列卡片/单列参数栅格；错误重试、空态、搜索无结果态、总开关关闭态、连接失败态均完整 |

---

## 2. 统一工作台骨架与设计令牌

- **设置壳**：`1040 × 700px`（`--set-shadow`），左侧 `224px` 7 项导航（沿用 `CR-157` 最新结构，「能力管理」激活）。
- **顶部 `.set-head`**：`min-height:68px`，标题 `17px/650`，副标题 `11.5px --set-muted`；右侧 `#head-actions` 依当前页签渲染唯一主按钮与次要动作（离右上 `×` 保留 58px 安全区）。
- **固定 `.cap-toolbar`（仅页签）**：`padding:0 24px`，页签高 `42px`，**底部 1px `solid var(--set-line)` 分割线**；只放 4 个页签（图标 14px、文字 12.5px、数量徽章 18px tabular-nums，选中态 `--set-primary` 下边框＋`--set-primary-soft` 徽章），不含搜索/筛选控件。
- **页签下方独立 `.cap-filterbar`**：`padding:8px 24px`、`min-height:46px`、**无上下分割线**（仅 tab 栏底部有上述分割线）；`justify-content:flex-end` 将操作内容统一推到右侧（右边缘与内容区右边界对齐，距工作区右边 24px）；与 `.cap-toolbar` 同级紧邻、位于其下，承载上下文搜索框（`29px` 高，`width:196px`）＋分段筛选（Skill 状态 / MCP 协议 / Tools 风险）或搜索页测试状态摘要胶囊；固定在正文滚动区 `.cap-scroll` 上方、不随正文滚动。`≤720px` 时 `padding:8px 14px 10px`，仍为 `flex-end` 右对齐、控件可换行。
- **主滚动区 `.cap-scroll`**：`flex:1; min-height:0; overflow:auto; padding:18px 24px 26px`。
- **内嵌右侧滑出抽屉 `.cap-drawer`**：`width:504px`，无二级 `<dialog>`；遮罩 `rgba(17,24,39,.2)`；头部（面包屑 `能力管理 / Skill` 或 `能力管理 / MCP` ＋标题）、滚动正文 `.drawer-scroll`、粘底 `.drawer-foot`。
- **令牌**：全部取自 `tokens.css`／`settings.css` 的 `--set-*` 语义令牌，不自造色板；浅深自动切换。

---

## 3. 场景覆盖清单（UI-CR164-v1 历史验证；v2 见 §7、v3 见 §8、v4 见 §9）

| 场景编号 | 场景参数（`?design=abilities-cr164&scene=`） | 覆盖内容 | 验证结果 |
| --- | --- | --- | --- |
| SC-164-01 | `skill` | 1440 浅色 Skill 双列卡片总览（4 项含 1 停用）、来源标签、计数、筛选/搜索 | ✅ 70 项内自动断言＋目视审查 |
| SC-164-02 | `skill-edit` | 右侧滑出抽屉编辑受管副本、名称/标识/描述/正文、非法标识错误、删除确认 | ✅ 通过 |
| SC-164-03 | `skill-folder` | 添加技能：文件夹识别预览、缺少 SKILL.md 错误、手动填写切换 | ✅ 通过 |
| SC-164-04 | `skill-scan` | 跨 Agent 扫描导入（Claude Code / Codex / ZCode）、已导入锁定、批量导入 | ✅ 通过 |
| SC-164-05 | `mcp` | MCP 双列连接卡：STDIO/HTTP 协议徽章、命令/URL 条、连接健康与认证状态分离、各态按钮 | ✅ 通过 |
| SC-164-06 | `mcp-edit` | MCP 编辑抽屉：表单/JSON 分段、STDIO 三字段、HTTP 认证/loopback 自签开关、环境变量行号报错、JSON 解析回填 | ✅ 通过 |
| SC-164-07 | `mcp-scan` | MCP 扫描导入抽屉：环境变量只回显数量、JSON 次级入口 | ✅ 通过 |
| SC-164-08 | `tools` | Tools 3 组展开：内置分类「内置」标签、无 CLI 原生、含高风险提示、三列对齐、启用比 | ✅ 通过 |
| SC-164-09 | `tools-collapsed` | Tools 默认全折叠＋总开关关闭琥珀告警条＋重新启用 | ✅ 通过 |
| SC-164-10 | `search` | 搜索流水线卡（#1/#2）、就近结果（成功/失败/跳过）、Tavily 配置展开、2×3 参数、折叠安全条、停靠底栏 | ✅ 通过 |
| SC-164-11 | `empty-error` | 读取失败错误横幅＋「重新读取」恢复；搜索无匹配空态＋清除筛选；空列表态 | ✅ 通过 |
| SC-164-12 | `dark` | 深色主题 1440 对比度（MCP 双列卡） | ✅ 通过 |
| SC-164-13 | `narrow` | 390×844 窄屏：单列卡片、四页签单行完整显示、参数栅格单列、无横向溢出 | ✅ 通过 |

---

## 4. UI-SCROLL-001（`UI-CR049-v1`）滚动条按需显示义务

- **v4（2026-12-21 第三轮）**：采用版本仍为 `UI-CR049-v1`；本轮只恢复 tab 栏底部分割线，**未新增滚动容器**，`.cap-filterbar` 不设 overflow；受影响仍为 `.cap-scroll`、`.drawer-scroll`、`.set-nav-list` 与正文/JSON 文本域。v4 设计脚本复验 700ms 动态显隐、抽屉嵌套隔离与输入焦点/选区（见 §9、[v4 验证记录](../../Test/REPORT-CR175-v4-tab栏分割线设计验证.md)）。v3/v2 历史见 §8/§7。
- **v3（2026-12-21 第二轮，历史）**：当时对齐等证据见 §8；该版本操作栏与 tab 栏均无分割线，已被 v4 的 tab 栏分割线修订。
- **采用版本**：`UI-CR049-v1` 共享驱动 `docs/UI/workbench-v4/scrollbar.js`（停止滚动 700ms 隐藏，悬停/聚焦不唤醒，不改变轨道宽度）。
- **本次受影响滚动容器**：`.cap-scroll`（主滚动区）、`.drawer-scroll`（抽屉正文区）、`.set-nav-list`（设置左栏）、`.textarea` 等正文/JSON 文本域。
- **动态实测（Edge headless，未使用 `--hide-scrollbars`）**：
  - 主滚动区：静止隐藏 → 实际滚动显现 → 连续滚动保持 → 停止 900ms 后隐藏；
  - 嵌套隔离：打开编辑抽屉后滚动 `.drawer-scroll`，外层 `.cap-scroll` 不激活；滚动 `#sk-body` textarea 不激活抽屉滚动条；
  - 抽屉 `.drawer-scroll`：初始隐藏 → 滚动显现 → 连续保持 → 停止隐藏；
  - 输入焦点与选区保持：`#param-timeout` 输入不丢焦点；`#tavily-base-input` 输入保持同一节点与 `selectionStart/End` 选区（4→12）。
- **正式软件准入说明**：正式开发授权后须在真实软件中逐容器复测动态显隐并提交成对视觉证据。

---

## 5. 资源指纹（UI-CR164-v1 历史，已被 v2/v3/v4 修订替代）与验证记录

> 本节是 UI-CR164-v1 的历史证据，保留不改；当前设计资源指纹与验证见 §9。

| 资源路径 | SHA-256 |
| --- | --- |
| `docs/UI/abilities-cr164/index.html` | `B6B11762B357AC147AFF5C0CEBCE1CA2682056138879FF275BE6CCD0260A7BCA` |
| `docs/UI/abilities-cr164/abilities.css` | `169E9B3E871B5F67743930BBB601FB592B682340FA322D47CAAE099FB180EE21` |
| `docs/UI/abilities-cr164/abilities.js` | `305E904D177C5339BC6A59320E6906033F7FE527DCC100166418BD7A11BEEFF2` |
| `docs/UI/仿真原型UI.html` | `1333D7DC28676EFEC05A0413A5277415E23879C81E382A41975D6419F2081D53` |

- **设计验证**：`scripts/verify-cr164-design.mjs` → **70/70 通过，0 页面异常 / 0 console error**；18 张真实浏览器截图存于 `docs/Test/screenshots/cr164-design/`（含 01～13 交互场景与 20～24 标准场景），原始结果见 [cr164-design-results.json](../../Test/cr164-design-results.json)。
- **目视审查**：已逐张用图像工具审阅 18 张截图并修复 3 处观感缺陷：Tools 分组启用比取值错误（`0 / 4` → 正确 值）、390px 窄屏页签文字竖排换行、截图 Toast 堆叠与滚动残留（并补 5 张标准场景图）。
- **边界声明**：设计阶段完成需求、可操作 UI 设计与设计验证。2026-12-17 用户「授权编码」后已正式实现并在隔离 harness 做组件验证，见下方 §6；真实 Tauri 桌面窗口与用户验收未执行。
- **后续编码拆分**：如获用户明确「授权编码」，按 `AGENTS.md §7.2.1` 拆为 `FEAT-013`（能力工作台壳 + Skill / MCP / Tools，主归属）与 `FEAT-027`（搜索页视觉对齐）两个单特性执行工作包。

## 6. 正式实现记录（2026-12-17）

- 授权：用户 2026-12-17 回复「授权编码」后，按 `UI-CR164-v1` 正式实现（[WP-CR164 工作包](../../LLD/WP-CR164-能力管理统一重设计工作包.md)）。
- 实施文件：`src/modules/settings/index.tsx`、`SettingsSkill.tsx`、`SettingsMcp.tsx`、`SettingsTool.tsx`、`SettingsSearch.tsx`、新增 `abilityChrome.ts`、`AbilityDrawer.tsx`、`cr164-abilities.css`。
- 实际验证：`npx tsc --noEmit`、`npm run build` 通过；`scripts/verify-cr164-software.mjs` **29/29 通过、0 页面异常**；8 张真实组件截图见 `docs/Test/screenshots/cr164-software/`，原始结果 [cr164-software-results.json](../../Test/cr164-software-results.json)。
- 与原型差异登记：Skill 来源角标实际数据只有受管技能目录（无独立自建标记），实现按 `s.builtin ? '内置' : '受管副本'` 呈现，不虚构自建；拖拽排序沿用既有 pointer 捕获（`usePointerSort`）而非 HTML5 DnD；其余布局/交互同 UI-CR164-v1。
- 未验证：真实 Tauri 桌面窗口 / WebView2 实机、真实磁盘与网络（仅隔离 harness 合成 IPC）；用户验收未执行。
- **2026-12-21 状态**：正式软件仍为上述 `UI-CR164-v1` 已实现版本；CR-175 / `UI-CR164-v2` 仅设计增量，未修改源码、未授权编码，实施待明确授权。

## 7. CR-175 / UI-CR164-v2 首轮设计验证（2026-12-21，历史）

> 本节是 UI-CR164-v2 的首轮证据，保留不改；v3 第二轮证据见 §8，当前 v4 与验证见 §9。

- **可操作原型**：仍为唯一公开入口 [仿真原型UI.html?design=abilities-cr164](../仿真原型UI.html?design=abilities-cr164)（内部资源 `docs/UI/abilities-cr164/index.html`、`abilities.css`、`abilities.js`，本轮只改这三份设计资源与文档/验证脚本）。
- **执行**：`node scripts/verify-cr175-design.mjs` → **85 项通过，0 页面异常 / 0 failures，18 张截图，exit 0**；结果 [cr164-v2-design-results.json](../../Test/cr164-v2-design-results.json)；完整记录 [REPORT-CR175](../../Test/REPORT-CR175-能力管理页签与搜索筛选分行设计验证.md)；截图目录 `docs/Test/screenshots/cr164-design-v2/`。
- **v2 新增 15 项**：DOM 上 `.cap-tabs` 只有 4 个页签、无筛选/搜索控件；`.cap-filterbar` 是 `.cap-workspace` 直接子元素、紧邻 `.cap-toolbar` 之后（非其子元素）；四子页逐一验证操作行在页签下方独立整行、与工作区等宽、在 `.cap-scroll` 之上、无重叠；Tools 正文实际滚动后页签行/操作行 top 不变；390px 窄屏页签行/操作行/正文上下不重叠、四页签一行无横滚。原 70 项筛选/编辑/抽屉/滚动回归全部通过。
- **几何实测（1440×900）**：调整前 Skill/Tools 的 `.cap-toolbar` 自动折行高 94px、MCP/搜索仍单行 43px 且筛选/状态胶囊与页签同行；调整后四子页统一为页签行 y=218 h=43（含分隔线）、独立操作行 y=261 h=46、正文滚动区 top=307。
- **UI-SCROLL-001（UI-CR049-v1）**：主滚动区静止隐藏→实际滚动显现→连续保持→停止 700ms 隐藏通过；抽屉 `.drawer-scroll` 嵌套隔离、textarea 滚动不唤醒抽屉、输入焦点/选区保持通过；未使用 `--hide-scrollbars`、未新增滚动容器。**仅设计稿验证。**
- **目视审查**：已实际打开并检查 v2 的 `01-skill-grid-light-1440.png`、`09-search-tests-inline.png`、`12-skill-narrow-390.png`、`13-search-narrow-390.png`、`24-scene-dark-1440.png`：页签行只含页签，操作行在其下独立成行，搜索状态胶囊/筛选未再与页签同排，390px 无横溢；其余 13 张由脚本生成并通过断言，未逐张做完整视觉对照。
- **资源指纹（v2，SHA-256）**：

| 资源 | SHA-256 |
| --- | --- |
| `docs/UI/abilities-cr164/index.html` | `0ACDE154F31D731D82A7B0C5BB15F11E67F7FB107FFB62B10BC52C20A9C7E7FE` |
| `docs/UI/abilities-cr164/abilities.css` | `CBBF3D8DF73B9660DCCCCFA5CB4D6BA0B3D66A7CFDCD768691CDC0E9877498FC` |
| `docs/UI/abilities-cr164/abilities.js` | `44BE1A36AC0F17A6A6CC7937A597E834DE72A0DB9B60FE78F81D62C0474CAC1F` |
| `docs/UI/仿真原型UI.html`（未改） | `CEB711A3EB6C74C8172AA09C1F54BC9767A50D7CF7DBEB7A429C53261DFF992E` |

- **未验证 / 下一步**：真实 Tauri 桌面 WebView2、真实数据与网络、设计/软件成对视觉对照、正式软件动态滚动复测、用户验收均未执行。待用户确认设计并明确授权编码后，再按单 Feature 工作包调整正式软件并补成对证据。

## 8. CR-175 第二轮 / UI-CR164-v3 设计验证（2026-12-21，历史）

- **执行**：`node scripts/verify-cr175-v3-design.mjs` → **93 项通过，0 页面异常 / 0 failures，18 张截图，exit 0**；结果 [cr164-v3-design-results.json](../../Test/cr164-v3-design-results.json)；完整记录 [REPORT-CR175-v3](../../Test/REPORT-CR175-v3-能力管理操作栏右对齐与去分割线设计验证.md)；截图目录 `docs/Test/screenshots/cr164-design-v3/`。
- **新增 8 项断言**：`.cap-toolbar` / `.cap-filterbar` 的 border-top/bottom 均为 0；操作栏 `justify-content` 为右对齐且右沿 `rightAligned`；Skill 首个控件组距内容区左侧有留白（整体靠右而非左对齐）；四个子页右缘均对齐内容区右边界（1440 下 x=1215）；390px 仍右对齐且无分割线；选中页签 2px 状态下划线仍存在。v2 的 85 项回归全部通过。
- **实测（1440×900）**：操作行去掉边框后 y=260 h=46，正文滚动区 top=306；四个子页的最后控件 right=1215（Skill/MCP/Tools 搜索框、搜索子页状态胶囊一致）；`.cap-toolbar`/`.cap-filterbar` border-top/bottom-width 均为 `0px`；390×844：Skill/MCP/Tools 的筛选组＋搜索框右沿=367（页面 390 减右 14 内边距），搜索状态胶囊 right=367；无横向溢出。
- **UI-SCROLL-001 / UI-CR049-v1**：`scripts/verify-cr175-v3-design.mjs` 的 700ms 主滚动区、抽屉嵌套隔离与输入焦点/选区探针全部通过；无新增滚动容器，未使用 `--hide-scrollbars`。**仅设计稿验证。**
- **目视审查**：已实际打开并检查 v3 的 `01-skill-grid-light-1440.png`、`07-tools-expanded.png`、`12-skill-narrow-390.png`、`13-search-narrow-390.png`、`23-scene-search-1440.png`、`24-scene-dark-1440.png`：筛选/搜索与搜索状态胶囊统一靠右，页签行与操作行没有新增分割线，选中页签蓝色下划线保留，宽屏/390 无重叠、无横向溢出。
- **资源指纹（v3，SHA-256）**：

| 资源 | SHA-256 |
| --- | --- |
| `docs/UI/abilities-cr164/index.html` | `AFEED2BCE9D839F2AD0C11FBA2A794C50AB3909133ABDCA51046AC3D89366246` |
| `docs/UI/abilities-cr164/abilities.css` | `900912E8D89F9CBA6441B0951BF6DA1C3D557C05E579329A3E17BBC70D0BC88E` |
| `docs/UI/abilities-cr164/abilities.js` | `BB8274F2E42796E53440E717259B774B280111244E9D52332A056E3919B0ACD4` |
| `docs/UI/仿真原型UI.html`（未改） | `CEB711A3EB6C74C8172AA09C1F54BC9767A50D7CF7DBEB7A429C53261DFF992E` |

- **未验证 / 下一步**：真实 Tauri 桌面 WebView2、真实数据与网络、设计/软件成对视觉对照、正式软件动态滚动复测、用户验收均未执行。本轮仅设计增量；待用户确认设计并明确授权编码后，再按单 Feature 工作包调整正式软件（`index.tsx` 仅留页签；`cr164-abilities.css` 操作栏右对齐并去掉 `.cap-toolbar`/`.cap-filterbar` 下边框）并补成对证据。

## 9. CR-175 第三轮 / UI-CR164-v4 设计验证（2026-12-21，仅设计）

- **执行**：`node scripts/verify-cr175-v4-design.mjs` → **93 项通过，0 页面异常 / 0 failures，18 张截图，exit 0**；结果 [cr164-v4-design-results.json](../../Test/cr164-v4-design-results.json)；完整记录 [REPORT-CR175-v4](../../Test/REPORT-CR175-v4-tab栏分割线设计验证.md)；截图目录 `docs/Test/screenshots/cr164-design-v4/`。
- **本轮变更断言**：`.cap-toolbar` 的 `border-top-width=0`、`border-bottom-width=1px`（solid，`var(--set-line)`）；`.cap-filterbar` 的 `border-top-width=0`、`border-bottom-width=0`；390px 窄屏同样验证 tab 栏底部保留 1px 分割线、操作栏本行无上下分割线。操作内容四个子页统一右对齐（1440 下最后控件 right=1215；390 下 right=367）、选中页签 2px 下划线保留；其余 90 项结构/功能/滚动回归全部通过。
- **实测（1440×900）**：`.cap-toolbar` y=218 h=43（含 1px 底边），`.cap-filterbar` y=261 h=46（border-top/bottom `0px`，`justify-content: flow-end`），`.cap-scroll` top=307 h=541；四子页一致。390×844：tab 栏底线保留、操作栏无分割线、无重叠/溢出。`UI-SCROLL-001` 700ms 主滚动区、抽屉嵌套隔离、输入焦点/选区探针全部通过（设计稿，未使用 `--hide-scrollbars`）。
- **目视审查**：已实际打开并检查 v4 的 `01-skill-grid-light-1440.png`、`07-tools-expanded.png`、`12-skill-narrow-390.png`、`23-scene-search-1440.png`、`24-scene-dark-1440.png`：tab 栏下方 1px 浅灰横线可见（深色下为对应主题线），操作栏无横线、筛选/搜索/状态摘要统一靠右，选中页签下划线保留，宽屏/390 无重叠/横溢。
- **资源指纹（v4，SHA-256）**：

| 资源 | SHA-256 |
| --- | --- |
| `docs/UI/abilities-cr164/index.html` | `C132D5AA6B1FA7D9FD9295D993C652EE5E4A5EAF2DE8ACFDE46F710705782B8A` |
| `docs/UI/abilities-cr164/abilities.css` | `955B68BAE904F5D402E6241174D3DC30C5E87E1163D18B26F2AAD5C196F79405` |
| `docs/UI/abilities-cr164/abilities.js` | `8B1FD37E5B3BB38558D72FD1AF305F03C1328D46CF9253CAF1984E2F12AFD991` |
| `docs/UI/仿真原型UI.html`（未改） | `CEB711A3EB6C74C8172AA09C1F54BC9767A50D7CF7DBEB7A429C53261DFF992E` |

- **未验证 / 下一步**：真实 Tauri 桌面 WebView2、真实数据与网络、设计/软件成对视觉对照、正式软件动态滚动复测、用户验收均未执行。本轮仅设计；待用户确认设计并明确授权编码后，再按单 Feature 工作包调整正式软件（`index.tsx` 仅留页签；`cr164-abilities.css` 操作栏右对齐、tab 栏保留 `border-bottom`、操作栏不设上下边框）并补成对证据。

## 10. 正式实现记录（2026-12-21，已授权编码 · 已实现，待验收）

- **授权与归属**：2026-12-21 13:02（Asia/Shanghai）用户回复「授权编码」；[WP-CR175-FEAT013](../../LLD/WP-CR175-能力管理页签与操作栏正式实现工作包.md) 登记本次 `projectId=AI_Delelovelop`、`featureId=FEAT-013`（STORY-078 / CR-175）。FEAT-027 / STORY-177 仅共享壳的搜索子页状态摘要受同一布局影响；未修改 `SettingsSearch.tsx` 或搜索业务/字段。
- **正式实现文件**：
  - `src/modules/settings/index.tsx`：`#abilityTools[abilityTab]` 移到 `.cap-toolbar` 之后的独立兄弟 `<div className="cap-filterbar" role="region" aria-label="搜索与筛选">`；`.cap-toolbar` 仅保留 `.cap-tabs`（含 `role=tablist` 与四页签）。同时移除 `.cap-tabs` 上过期的 `cr099-ability-tabs` 类（`settings.css:114` 的 `margin-bottom:14px` 已无其它引用，且会把新页签行撑到 57px，偏离设计的 42px＋1px 底线）。
  - `src/modules/settings/cr164-abilities.css`：`.cap-toolbar` 独占页签行、`border-bottom:1px solid var(--set-line)`；新增 `.cap-filterbar` 独立操作行（`justify-content:flex-end; flex-wrap:wrap; gap:8px; min-height:46px; padding:8px 24px; border-top/bottom:0`）；≤720px 的 `.cap-toolbar` 只 `padding:0 14px`、`.cap-filterbar` 独立 `width:100%; min-height:0; padding:8px 14px 10px; gap:6px`；删除旧 `.cap-toolbar-right` 选择器。未新增/改变滚动容器。
  - 其它正式源码、后端、配置、依赖未改；未提交 Git、未推送、未发布/替换便携版。
- **验证实际**：
  - `node scripts/verify-cr175-v4-design.mjs`（正式实现前设计基线）→ 93/93，0 页面异常，18 张设计截图。
  - `node scripts/verify-cr175-software.mjs`（真实 `SettingsCenter` + 四个真实子页 + 实 CSS 的 esbuild 隔离 harness，Tauri IPC 与无关设置子页隔离桩）→ **39/39 通过，pageErrors=0，9 张软件截图**；结果 [cr175-software-results.json](../../Test/cr175-software-results.json)，截图在 `docs/Test/screenshots/cr175-software/`。
  - `npx tsc --noEmit` exit 0；`npm run build`（tsc + vite build）exit 0；vite 有既有的动态/静态混合导入提示，未被当作错误。
  - **软件实测几何（1440×900，四子页一致）**：`.cap-toolbar` 高 43px（42px 页签＋1px 底边），`.cap-filterbar` 高 46px、宽 814px，`justify-content:flow-end`，`border-top/bottom:0`；操作行顶 212、正文滚动区顶 258（无额外间距）；四页最后控件右沿均 1215 = 内容区右边界；Skill 首组 left=865（不再贴左）。390×844：页签行 39px、底边 1px；操作行 47px、宽 356px、右沿 359 = 内容区右边界；无横向溢出。与 v4 设计的 tab 分割线/右对齐/无操作行分割线一致；设计稿仅作为预期，软件截图仅作为实现证据。
  - **UI-SCROLL-001 / UI-CR049-v1**：`verify-cr175-software.mjs` 的 `.cap-scroll` 静止隐藏→实际滚动显现→连续保持→停止隐藏探针通过；滚动时 `.cap-toolbar` 与 `.cap-filterbar` top 不变；未使用 `--hide-scrollbars`、未改滚动条样式/宽度。设计 v4 的抽屉嵌套隔离/焦点选区证据保留于 §9，软件本轮回归覆盖既有抽屉/交互 39 项；真实桌面动态复测未执行。
  - **成对目视对照**：`cr164-design-v4/01-skill-grid-light-1440.png` ↔ `cr175-software/01-skill-grid-1440.png`（浅色 Skill，操作行右对齐、tab 底线 1px、操作行无上下线）；`21-scene-mcp-1440.png` ↔ `03-mcp-grid-1440.png`（MCP 协议筛选＋搜索靠右）；`07-tools-expanded.png` ↔ `05-tools-filter-1440.png`（Tools 风险筛选＋搜索）；`23-scene-search-1440.png` ↔ `06-search-inline-1440.png`（搜索状态摘要在独立操作行靠右、就近结果不变）；`24-scene-dark-1440.png` ↔ `09-mcp-dark-1440.png`（深色 MCP）；`12-skill-narrow-390.png` ↔ `08-skill-narrow-390.png`（390 窄屏 Skill）。差异仅为设计稿的顶部评审条/夹具数据量（设计 4 项 vs 软件 3 项等）、软件隔离 harness 外框内缩与字体渲染；结构、层级、间距关系与 v4 一致，未见操作栏分割线或错位/遮挡。
  - **缺陷回归**：初次软件验证在保留旧 `.cr099-ability-tabs` 类时量得 tab 行高 57px，而 v4 设计为 43px（42＋1px 底线）；移除该过期类后复核为 43px（1440）与 39px（390），重跑 39/39 通过。该缺陷闭合在本轮实现内；见工作包验证记录。
- **未验证 / 下一步**：真实 Tauri 桌面窗口 / WebView2、真实磁盘与网络、桌面系统缩放/字体差异、完整发布回归、用户验收均未执行。结论为“已实现，待验收”，不宣称用户验收通过或已发布。

## 11. CR-194 / UI-CR164-v5 搜索子页 Keenable 增量（2026-12-24，已授权编码 · 已实现待验收）

- 继承 v4 全部页面布局；仅在「能力管理 → 搜索」子页新增 Keenable 引擎卡（K 徽章、`API Key / 公共档` 徽标、`已启用 · 公共档` / `已启用` / `已停用` 三态）、按引擎分支的配置面板（Keenable API 地址 + API Key 与公共档说明）及对应场景；`UI-CR164-v4` 布局基线仍有效，v4 历史验证证据保留。
- 详细版本、覆盖场景、资源指纹与验证记录见 [UI-CR194-v1](UI-CR194-FEAT027-搜索接入Keenable.md)；需求 [CR-194](../../PRD/CR-194-搜索接入Keenable引擎.md)、Story [STORY-248](../../Plan/Story/STORY-248-搜索接入Keenable引擎.md)、方案 [LLD-CR194](../../LLD/LLD-CR194-搜索接入Keenable引擎实现方案.md)。
- 原型 `docs/UI/abilities-cr164/` 原地升级为 v5；旧 `verify-cr175-v4-design.mjs` 对 3 引擎的硬断言（`2/3`、3 张引擎卡）为历史版本断言，不再对应当前设计；本增量设计验证由 `scripts/verify-cr194-design.mjs` 承担（49/49）。
