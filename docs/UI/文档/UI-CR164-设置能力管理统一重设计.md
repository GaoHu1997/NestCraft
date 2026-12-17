# UI-CR164-v1：设置中心 · 能力管理页面布局统一重设计

- **版本**：`UI-CR164-v1`（2026-12-17）
- **归属**：EPIC-007 → [FEAT-013 统一设置入口与菜单](../../Plan/Feature/FEAT-013-统一设置入口与菜单.md) → [STORY-078 能力管理评审调整](../../Plan/Story/STORY-078-能力管理评审调整.md#cr-164增量布局统一重设计2026-12-17待确认)；搜索页视觉对齐跨域关联 [FEAT-027 AI 搜索工具](../../Plan/Feature/FEAT-027-AI搜索工具.md) → [STORY-177 搜索设置测试与响应保持](../../Plan/Story/STORY-177-搜索设置测试与响应保持.md#cr-164增量能力管理布局对齐2026-12-17待确认)。
- **关联文档**：[CR-164 需求](../../PRD/CR-164-设置能力管理布局统一重设计.md) · [设计验证结果](../../Test/cr164-design-results.json) · [设计验证脚本](../../../scripts/verify-cr164-design.mjs)
- **当前状态**：**已授权编码 · 已实现，待验收（2026-12-17）**
- **唯一公开可操作入口**：[仿真原型UI.html?design=abilities-cr164](../仿真原型UI.html?design=abilities-cr164)
- **内部设计资源**：`docs/UI/abilities-cr164/index.html`、`abilities.css`、`abilities.js`（复用 `docs/UI/workbench-v4/tokens.css` 与 `docs/UI/workbench-v4/scrollbar.js`）
- **替代与继承关系**：
  - 替代既有 `UI-CR099-v2` 的四个裸文字 tab 壳、`UI-CR059 / CR-085` 的 Skill/MCP 平铺行与 Tools 单一手风琴、`UI-CR140-FEAT027` 的三张厚重卡片搜索页的**页面布局**；
  - 完整保留 `CR-059 / CR-085 / CR-099 / CR-138 / CR-140` 已验证的功能契约、字段、校验、权限隔离与安全检查，不删减配置项；
  - 完整继承设置中心 7 项左侧分类壳（通用 / 模型管理 / 模型路由 / 模型检测 / SDK 与 CLI / 能力管理 / 插件）与 `UI-CR049-v1`（`UI-SCROLL-001`）按需滚动条规范。

---

## 1. 设计目标与核心改动

针对用户反馈「设置 → 能力管理，这个需要重新设计页面布局，skill/mcp/tool/search 感觉不太协调，有点 low」，建立统一「能力工作台」视觉与交互语法，与 `CR-157 插件`、`CR-161 模型路由` 保持同一档次的现代设置中心质感。

| 维度 | 旧布局（实现现状） | UI-CR164-v1 重设计 |
| --- | --- | --- |
| **统一双层头部** | 四个裸文字下划线 tab 无图标无计数，随正文滚走；各页按钮密挤在滚动区顶部 | 固定 `.set-head`（标题「能力管理」＋统一副标题＋按页签切换的上下文主/次操作）＋固定 `.cap-toolbar`（4 项图标页签＋实时数量/启用比徽章＋右侧摘要搜索与分段筛选） |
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
- **固定 `.cap-toolbar`**：`padding:0 24px`，高 `42px`，底 `1px solid --set-line`；左侧 4 个页签（图标 14px、文字 12.5px、数量徽章 18px tabular-nums，选中态 `--set-primary` 下边框＋`--set-primary-soft` 徽章）；右侧为上下文搜索框（`29px` 高，`width:196px`）＋分段筛选。
- **主滚动区 `.cap-scroll`**：`flex:1; min-height:0; overflow:auto; padding:18px 24px 26px`。
- **内嵌右侧滑出抽屉 `.cap-drawer`**：`width:504px`，无二级 `<dialog>`；遮罩 `rgba(17,24,39,.2)`；头部（面包屑 `能力管理 / Skill` 或 `能力管理 / MCP` ＋标题）、滚动正文 `.drawer-scroll`、粘底 `.drawer-foot`。
- **令牌**：全部取自 `tokens.css`／`settings.css` 的 `--set-*` 语义令牌，不自造色板；浅深自动切换。

---

## 3. 场景覆盖清单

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

- **采用版本**：`UI-CR049-v1` 共享驱动 `docs/UI/workbench-v4/scrollbar.js`（停止滚动 700ms 隐藏，悬停/聚焦不唤醒，不改变轨道宽度）。
- **本次受影响滚动容器**：`.cap-scroll`（主滚动区）、`.drawer-scroll`（抽屉正文区）、`.set-nav-list`（设置左栏）、`.textarea` 等正文/JSON 文本域。
- **动态实测（Edge headless，未使用 `--hide-scrollbars`）**：
  - 主滚动区：静止隐藏 → 实际滚动显现 → 连续滚动保持 → 停止 900ms 后隐藏；
  - 嵌套隔离：打开编辑抽屉后滚动 `.drawer-scroll`，外层 `.cap-scroll` 不激活；滚动 `#sk-body` textarea 不激活抽屉滚动条；
  - 抽屉 `.drawer-scroll`：初始隐藏 → 滚动显现 → 连续保持 → 停止隐藏；
  - 输入焦点与选区保持：`#param-timeout` 输入不丢焦点；`#tavily-base-input` 输入保持同一节点与 `selectionStart/End` 选区（4→12）。
- **正式软件准入说明**：正式开发授权后须在真实软件中逐容器复测动态显隐并提交成对视觉证据。

---

## 5. 资源指纹（SHA-256）与验证记录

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