# UI-CR194-v1（原型 UI-CR164-v5）：设置 → 能力管理 · 搜索接入 Keenable 引擎

- **版本**：`UI-CR194-v1`（2026-12-24，CR-194 搜索接入 Keenable）；原型内部标识升级为 `UI-CR164-v5`，页面布局继承 [UI-CR164-v4](UI-CR164-设置能力管理统一重设计.md) 的页签/操作行/停靠底栏/令牌，仅「搜索」子页增量。
- **归属**：EPIC-006 → [FEAT-027 AI 搜索工具](../../Plan/Feature/FEAT-027-AI搜索工具.md) → [STORY-248 搜索接入 Keenable 引擎](../../Plan/Story/STORY-248-搜索接入Keenable引擎.md#验收标准)；需求见 [CR-194](../../PRD/CR-194-搜索接入Keenable引擎.md)；方案见 [LLD-CR194](../../LLD/LLD-CR194-搜索接入Keenable引擎实现方案.md)。
- **当前状态**：**已授权编码 · 设计验证通过 · 已实现，待验收**（2026-12-24 用户「可以，按推荐执行，授权编码」）；真实 Tauri/WebView2、真实 Keenable 网络与用户验收未执行，未发布。
- **唯一公开可操作入口**：[仿真原型UI.html?design=abilities-cr164](../仿真原型UI.html?design=abilities-cr164)（场景选择器可选 `search` / `search-keenable-key` / `search-keenable-off` / `search-tavily-config` 及既有场景）。
- **内部设计资源**：`docs/UI/abilities-cr164/index.html`、`abilities.css`、`abilities.js`（原地升级，旧 v4 证据保留于 `docs/Test/cr164-v4-design-results.json` 与 `docs/Test/screenshots/cr164-design-v4/`）。
- **继承与替代**：页面壳、四页签、操作行、参数栅格、安全说明条、停靠底栏、浅/深令牌与 `UI-SCROLL-001` 行为全部继承 UI-CR164-v4；本稿只新增 Keenable 引擎卡、其状态语义与配置面板，以及对应场景。既有 Keenable 无关的 Skill/MCP/Tools 场景未改。

## 1. 资源与指纹（SHA-256）

| 资源 | 作用 | SHA-256 |
| --- | --- | --- |
| `docs/UI/abilities-cr164/index.html` | 设计壳、场景选择器（新增 4 个搜索场景）、页面标题 v5 | `BF5E70BE986D4B17934AEC1D959D8E65FE80D0654CB572BE4E928B5DCC958A9C` |
| `docs/UI/abilities-cr164/abilities.css` | 新增 `.eng-emblem.keenable` 浅/深色令牌，其余未改 | `B0A377F071D5CB5D975C3BF22C31A2B34B49B1A66D46CA81D5F25005FBC1B83B` |
| `docs/UI/abilities-cr164/abilities.js` | 第 4 引擎元数据、密钥状态函数、状态/配置面板/测试/保存还原与场景数据 | `39AA81FFC1FD7297A3C15D3C060817984B5A18D8BF3628F047E46F2045603F70` |
| `docs/UI/仿真原型UI.html` | 唯一公开入口，未改逻辑（仅保持既有 design 参数路由） | `BA7C77AF6D28AB97F01153872C6EA2BE3B17D9E4D47224F254CD367B00ACC922` |
| 证据 | 设计验证结果 | `docs/Test/cr194-design-results.json`、`docs/Test/screenshots/cr194-design/`（9 张） |

## 2. 场景覆盖

| 场景编号 | 场景（`?design=abilities-cr164&scene=`） | 覆盖内容 | 结果 |
| --- | --- | --- | --- |
| SC-194-01 | `search`（1440×900 浅色） | 4 张引擎卡（bing #1、ddg #2、keenable #3、tavily 停用 —）、页签 `3/4`；Keenable 的 K 徽章、`API Key / 公共档` 徽标、蓝色状态 `已启用 · 公共档`、说明文案；Keenable 配置面板（API 地址默认 `https://api.keenable.ai`、API Key 密码框、未配置 hint 与公共档占位、说明）；就近内联测试结果 Bing 成功 / DDG 失败 / Keenable 公共档成功；停靠底栏无未保存改动 | 通过（设计验证） |
| SC-194-02 | `search` 交互：切到 Tavily 配置 | Tavily 配置面板保持（`https://api.tavily.com`、`填写 Tavily API Key`、说明），Keenable 面板收起；再切回 Keenable | 通过 |
| SC-194-03 | `search` 交互：启用 Tavily + 测试全部 | 计数 `4/4`；Tavily 未配置显示 `未配置，将跳过`（warn）且徽标仍为 `API Key`；四引擎测试结果就近显示：Keenable `成功 · 公共档`、Tavily `已跳过`、Bing 成功、DDG 失败 | 通过 |
| SC-194-04 | `search` 交互：输入 / 还原 / 保存 | Keenable 地址输入保持节点/焦点/选区并触发未保存态；Key 草稿输入保持节点与焦点，重绘后状态为 `已启用`；还原清空草稿恢复默认且未保存标记消失；填写 Key 保存后状态 `已启用`、hint `已配置`、占位 `已配置（留空保持不变）`、输入框不回显、未保存标记消失 | 通过 |
| SC-194-05 | `search-keenable-key` | 已配置 API Key：状态 `已启用`（ok 绿）、徽标仍 `API Key / 公共档`、hint `已配置`、占位 `已配置（留空保持不变）`、输入不回显、测试结果 `成功 · API Key` | 通过 |
| SC-194-06 | `search-keenable-off` | 停用态：位于停用区、序号 `—`、状态 `已停用`（muted）、开关 `aria-checked=false`、K 徽章与徽标保留、无测试条、配置面板仍可展开；打开开关后回到回退链并显示 `已启用 · 公共档` | 通过 |
| SC-194-07 | `search&theme=dark`（1440×900） | 深色主题：Keenable 徽章深色令牌（背景 rgb(20,49,40)、前景 rgb(95,211,174)）、状态与配置面板可见、卡片/输入框/说明对比度可读 | 通过 |
| SC-194-08 | `search`（390×844 窄屏） | 无横向溢出；4 卡完整；Keenable 徽标/状态/配置面板可见；配置栅格单列；Keenable 卡片无内部横向溢出 | 通过 |
| SC-194-09 | `search`（1440×700，UI-SCROLL-001 动态） | `.cap-scroll` 溢出：初始隐藏 → 实际滚动显现 → 连续滚动保持 → 停止 900ms 隐藏；期间 Keenable Key 输入框焦点与选区保持；未使用 `--hide-scrollbars` | 通过 |
| 不适用 | 真实 Tauri/WebView2 字体/输入法/缩放、真实网络测试耗时与失败分类、真实密钥读写 | 正式软件隔离验证与真实环境另行记录，见 §5 | 未执行 |

## 3. UI-SCROLL-001 / UI-CR049-v1 义务清单

| 项 | 结论 |
| --- | --- |
| 适用规范 | [UI-CR049 滚动条按需显示](UI-CR049-滚动条按需显示.md)，`UI-SCROLL-001`，采用版本 `UI-CR049-v1`（停止 700ms 隐藏） |
| 本次受影响滚动容器 | 仅既有 `.cap-scroll`（主滚动区，宽 1440 高 700 时因 4 引擎卡 + Keenable 配置面板展开而溢出）；`.set-nav-list` 未改；未新增滚动容器、未改 `overflow`/轨道宽度 |
| 覆盖状态 | 初始隐藏 → 实际滚动显现 → 连续滚动保持 → 停止 700ms 后隐藏；Keenable 输入框滚动期间保持焦点与选区（2→5） |
| 嵌套隔离 | Skill 编辑抽屉等既有容器属 v4 继承行为，本增量未改 DOM 层级；共享 `workbench-v4/scrollbar.js` 驱动不变 |
| 实现文件 | 设计侧：`abilities.css` 仅追加 `.eng-emblem.keenable`（不触碰滚动样式）；软件侧：`cr164-abilities.css` 同值追加，`SettingsSearch.tsx` 不新增滚动容器 |
| 验证方法 | 设计：`scripts/verify-cr194-design.mjs` SC-194-09；软件：`scripts/verify-cr194-software.mjs` 同条件动态检查（真实 `SettingsSearch` + `installScrollbarReveal` + 无头 Edge） |

## 4. 关键设计决策

### 4.1 Keenable 的状态语义

Keenable 同时提供 API Key 与无 Key 公共档，因此不能用 Tavily 的「未配置，将跳过」表达：

| 状态 | 徽标 | 状态胶囊 | 含义 |
| --- | --- | --- | --- |
| 启用 + 已配置 Key | `API Key / 公共档`（warn） | `已启用`（ok 绿） | 调用 `/v1/search`，使用 `X-API-Key` |
| 启用 + 未配置 Key | `API Key / 公共档`（warn） | `已启用 · 公共档`（blue） | 调用 `/v1/search/public`，带 `X-Keenable-Title`，按 IP 限流 |
| 停用 | `API Key / 公共档`（warn） | `已停用`（muted） | 不参与回退链；配置面板仍可展开填写后启用 |
| 启用 + 测试失败 | 同上 | `上次测试失败`（bad） | 就近测试条给出失败类与原因，可快捷禁用 |

Tavily 保持既有语义（`API Key` 徽标；未配置 Key 时 `未配置，将跳过` 且测试跳过），Bing/DuckDuckGo 保持 `免费`。

### 4.2 配置面板按引擎分支

沿用 UI-CR138 的「仅需密钥引擎可展开配置」与字段（API 地址 + API Key 密码框、已配置只显示占位不回显），按引擎渲染对应字段：

- Tavily：API 地址（默认 `https://api.tavily.com`）+ API Key + 既有说明（未改）。
- Keenable：API 地址（默认 `https://api.keenable.ai`）+ API Key；未配置时 field-hint 为「未配置（将使用公共档）」、占位「填写 Keenable API Key（可留空使用公共档）」；说明为「未填写 API Key 时自动使用 Keenable 公共档（按 IP 限流、额度较低，请求携带应用标识）；密钥仅写入本机受管密钥文件，界面与日志均不回显明文；留空保存表示不改动。」
- 输入控件沿用 `.cap-input` / `.cap-input.mono`、`type=password`、`autocomplete=off`，进入底栏脏状态而不重绘输入节点，保留焦点与选区。

### 4.3 尺寸与窄屏

引擎卡沿用既有 `.eng-card` 结构与 `.eng-emblem` 34×34 规格；标题行 `flex-wrap` 允许 `API Key / 公共档` 与状态胶囊在窄屏换行；390px 下配置栅格单列且无横向溢出。K 徽章配色：浅色背景 `#e6f7f1`/前景 `#0f7a5a`/边框 `#bde6d6`，深色背景 `#143128`/前景 `#5fd3ae`/边框 `#225244`（与软件 `cr164-abilities.css` 同值）。

### 4.4 设计稿与软件证据分开

本文件与原型是设计基准；软件实现截图和组件验证另存 `docs/Test/screenshots/cr194-software/` 与验证报告，不用软件截图反向替代设计；共享令牌只在两处按同值明确追加。

## 5. 验证记录

### 5.1 设计验证（2026-12-24）

- 脚本：`node scripts/verify-cr194-design.mjs`（无头 Edge，file:// 唯一入口，未使用 `--hide-scrollbars`）。
- 结果：**49/49 通过，0 页面异常**，9 张截图（`docs/Test/screenshots/cr194-design/01～09`），原始结果 [cr194-design-results.json](../../Test/cr194-design-results.json)。
- 目视审查：已查看 `01-search-keenable-public-1440.png`、`07-search-keenable-dark-1440.png`、`08-search-keenable-narrow-390.png`：引擎卡层级、Keenable 徽章/状态/配置面板、深色对比度与 390px 单列均符合预期；底部说明长文本随 `.cap-scroll` 正常裁切并可滚动查看。
- 边界：仅设计稿验证。旧 `UI-CR164-v4` 脚本对 3 引擎（`2/3`、3 张引擎卡）的断言属于历史设计版本，按规则保留不伪装通过；本增量以 `verify-cr194-design.mjs` 覆盖新设计。

### 5.2 软件实现与验证（2026-12-24）

- 实现文件：`src/modules/settings/SettingsSearch.tsx`（`ENGINE_META.keenable`、`keenableBase`/`hasKeenableKey`/`keenableKey` 状态、状态胶囊与配置面板分支、脏状态与保存载荷、`saveRef` 修复）、`src/api/index.ts`（`SearchConfig` 增 `keenableBase`/`hasKeenableKey`；`searchConfigSet` 增 `keenableBaseUrl`/`keenableKey`）、`src/modules/settings/cr164-abilities.css`（`.set-modal .eng-emblem.keenable` 浅/深色，值同设计）；后端 `src-tauri/src/commands/{search_web,search_tools,ai_tools,capabilities}.rs`。
- 软件验证：`node scripts/verify-cr194-software.mjs`（真实 `SettingsCenter` + `SettingsSearch` + 真实 CSS，esbuild 隔离、mock IPC、无头 Edge）→ **31/31 通过，0 页面异常，6 张截图**（`docs/Test/screenshots/cr194-software/01～06`），结果 [cr194-software-results.json](../../Test/cr194-software-results.json)；`npm run build`（`tsc --noEmit` + `vite build`）exit 0；`cargo check --lib --offline` exit 0；`cargo test --lib --offline --no-run` 测试编译 exit 0；既有共享壳回归 `node scripts/verify-cr175-software.mjs` **39/39**（旧 3 引擎夹具，向后兼容）。
- 验证中发现并修复缺陷 CR194-V01：停靠底栏保存按钮在 `dirty` 保持 true 期间继续编辑后仍提交旧闭包状态（引擎启停后填写的 Keenable 地址/Key 丢失）；以 `saveRef` 取最新 `save` 修复，修复后载荷断言通过。
- 成对视觉对照（代表帧）：设计 `01`/`05`/`07`/`08` 对软件 `02`/`03`/`04`/`06`，结构、层级、令牌、状态与配置面板一致；差异仅为评审工具条/舞台、夹具数据与测试结果文案格式（沿用 CR-140 格式）及聚焦态，无结构/样式/控件缺失。详细逐项对照见 [REPORT-CR194](../../Test/REPORT-CR194-搜索接入Keenable验证.md) §5。
- 未验证：真实 Tauri/WebView2 桌面整窗与缩放/字体、真实 Keenable 网络（公共档/API Key）、真实密钥文件读写、Rust 单测断言运行（本机 `0xC0000139` 阻断）、用户验收；未发布、未替换便携版。
