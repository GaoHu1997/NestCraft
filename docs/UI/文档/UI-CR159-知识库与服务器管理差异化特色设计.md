# UI-CR159：知识库与服务器管理页面差异化特色设计（宽高统一与领域辨识度）

- 版本：**UI-CR159-v1**（2026-12-17；子版本标识 `UI-CR159-KB-v1` / `UI-CR159-SRV-v1`）
- 关联需求与分域归属：
  - 需求规格：[CR-159](../../PRD/CR-159-知识库与服务器管理差异化特色重设计.md)
  - 知识库管理首页：[FEAT-008 项目知识授权与只读检索](../../Plan/Feature/FEAT-008-项目知识授权与只读检索.md) ／ [STORY-138 CR-159 增量（AC-CR159-KB-01～05）](../../Plan/Story/STORY-138-知识库卡片布局与快捷进入.md#cr-159-知识库典藏书册特色重设计与宽高统一2026-12-17)
  - 服务器管理首页：[FEAT-016 主机列表与连接工作台](../../Plan/Feature/FEAT-016-主机列表与连接工作台.md) ／ [STORY-035 CR-159 增量（AC-CR159-SRV-01～05）](../../Plan/Story/STORY-035-服务器管理正式实现.md#cr-159-服务器机架遥测特色重设计与宽高统一2026-12-17)
- 状态：**UI-CR159-v1 已获「授权编码」并落地；知识库 UI-CR159-v1.1（CR-186）现为新设计待查看/验证，尚无本轮正式软件编码授权。服务器管理仍沿用 UI-CR159-SRV-v1。**
- 唯一公开入口：
  - 知识库（8 库装帧混排对照）：[仿真原型UI.html?design=knowledge-cr159](../仿真原型UI.html?design=knowledge-cr159)
  - 服务器管理（9 台多系统遥测对照）：[仿真原型UI.html?design=servers-cr159](../仿真原型UI.html?design=servers-cr159)
  - 默认工作台导航：打开 [仿真原型UI.html](../仿真原型UI.html) 切换左侧「知识库」或「服务器管理」
- 设计资源：`docs/UI/workbench-v4/cr159-kb-servers.css`、`docs/UI/workbench-v4/cr159-kb-servers.js`（挂载于 `workbench-v4/index.html`）
- 正式实现位置与方案：
  - `FEAT-008` 工作包（[WP-CR159-FEAT008](../../LLD/WP-CR159-FEAT008-知识库典藏书册重设计.md)）：`src/modules/knowledge/KnowledgeHome.tsx`、`src/modules/knowledge/knowledge.css`
  - `FEAT-016` 工作包（[WP-CR159-FEAT016](../../LLD/WP-CR159-FEAT016-服务器机架遥测重设计.md)）：`src/modules/servers/HostList.tsx`、`src/modules/servers/servers.css`
  - 成对视觉与集成验证报告：[REPORT-CR159](../../Test/REPORT-CR159-知识库与服务器差异化重设计验证.md)

## 1. 三页差异化领域母题对比

| 维度 | 项目管理（`UI-CR158-v1`） | 知识库管理（`UI-CR159-KB-v1`） | 服务器管理（`UI-CR159-SRV-v1`） |
| --- | --- | --- | --- |
| **领域隐喻** | 研发交付推进卡 | **典藏书册 / 档案卷宗卡** | **机架刀片 / 硬件遥测仪表台** |
| **定高与栅格** | 定高 **`196px`** · 桌面 3 列 / 超宽 5 列 | 定高 **`172px`** · **桌面 3 列 / 中屏 2 列 / 窄屏 1 列（CR-186；v1 两列规则已替代）** | 定高 **`212px`** · **桌面 3 列 / 超宽 4 列** |
| **标志性形态** | 彩色编码/办公胶囊 + 短项目号 | **左侧 `6px` 彩色装帧书脊 + 书沟线 + 右缘双层书页叠影** | **顶部状态色导轨（蓝青正常 / 橙红高载 / 灰未采样）+ 纯白官方 OS 铭牌** |
| **核心中段构件** | 单条「需求进度」完成率槽 | **右上角虚线票据「`N 篇` / `索引 vX`」藏书章 + 中段盾牌「AI 授权项目带」** | **等宽 `user@ip:port` 终端胶囊 + 三联「CPU / 内存 / 磁盘」阈值变色水位仪表舱** |
| **主交互方式** | 单击整卡或点「打开」 | **双击非交互区或点「进入」；正面仅「授权 / 进入 / ···」**（CR-123） | **单击整卡直接进入工作台自动连接，无连接/断开开关**（CR-075） |

## 2. 几何规格与存量规则兼容

### 2.1 知识库管理（`UI-CR159-KB-v1`）
1. **卡片固定高度 `172px`**：`padding: 14px 18px 14px 22px; border: 1px solid var(--line)`，内部 `grid-template-rows: 50px 34px 38px; row-gap: 10px`。
   - **书册头部（`50px`）**：`44×44px` 书册图标砖（点击触发 CR-070 锚定配色浮层，保存后书脊色带同步联动）+ 单行标题与单行内容摘要 + 右侧 `82×46px` 虚线边框馆藏章（大号等宽篇数 + `索引 v{revision}`）。
   - **AI 授权印记带（`34px`）**：左盾牌 `AI 授权`，右单行展示 `全部项目可读`（绿）、按项目授权蓝色胶囊（超出自动收拢为 `+K`）或 `仅本人可读（未授权项目）`（灰）/ `库已停用 · 暂停 AI 检索`。
   - **底栏（`38px`）**：左启停状态点 + 来源目录类型 + 维护人；右固定 `授权`、`进入` 与 `···` 更多菜单（菜单内收纳 `编辑 / 重新扫描 / 删除`），100% 兼容 CR-123。
2. **栅格与筛选**：当前基线为 CR-186 的 `≥1181px` 3 列、`721～1180px` 2 列、`≤720px` 1 列（仅更新列数与宽度，172px 高度及卡片内容不变）；旧版 `≥2160px` 3 列、`981～2159px` 2 列、`≤980px` 1 列规则由 UI-CR159-v1.1 替代。顶部保持 `知识库 | 记忆` 书签栏，控制栏按 `全部馆藏 / 已授权项目 / 仅本人 / 已停用` 分段计数。

### 2.2 服务器管理（`UI-CR159-SRV-v1`）
1. **卡片固定高度 `212px`**：`padding: 16px 16px 14px; border: 1px solid var(--line)`，内部 `grid-template-rows: 48px 78px 32px; row-gap: 11px`。
   - **机架铭牌头（`48px`）**：`42×42px` 纯白底座官方 OS 标志（右下角 `11px` 采样指示灯：有采样快照为绿灯、未采样为灰灯，不伪造常驻连接态）+ 主机名与分组徽章 + 等宽终端端点胶囊 `user@host:port` 及认证方式标识（`密钥 / 密码 / 免密`）+ 右侧编辑/删除图标按钮。
   - **三联硬件遥测仪表舱（`78px`）**：独立浅底内嵌舱，三等分展示 `CPU`、`内存`、`磁盘`；每格含大号等宽百分比 + 底部 `5px` 阈值水位条（`<70%` 正常蓝、`70%～84%` 琥珀预警色、`≥85%` 珊瑚红高载色、未采样 `null` 为 `—` 与分段虚线空轨）。任一指标 `≥85%` 时卡片顶导轨同步转为橙红高负载警示色。
   - **底栏（`30px`）**：左系统发行版全称（或 `系统未知`），右最近采样时戳与悬停浮现的 `终端 →` 进入提示。
2. **栅格与筛选**：`≥2160px` 4 列、`1181～2159px` 3 列、`721～1180px` 2 列、`≤720px` 1 列；顶栏不加冗余解释副标题（遵守 CR-075），控制栏提供动态环境分组筛选、终端搜索框及「高负载 / 已采样台数」机群态势徽章。

## 3. 场景覆盖与截图证据

| 页面与场景 | 入口参数 | 实测几何结果 | 截图证据 |
| --- | --- | --- | --- |
| 知识库 · `2560×1233` 超宽浅色 | `?design=knowledge-cr159` | 3 列宽幅书册 · `746px × 172px`（高宽差 `0px`） | `docs/Test/screenshots/cr159-design/kb-01-ultrawide-2560-light.png` |
| 知识库 · `1440×900` 标准浅色 | `?design=knowledge-cr159` | 2 列宽幅书册 · `567px × 172px`（高宽差 `0px`） | `docs/Test/screenshots/cr159-design/kb-02-desktop-1440-light.png` |
| 知识库 · 筛选剩 1 库宽度保持 | 切「已停用 1」 | 保持 `567px × 172px` 半幅轨道宽 | `docs/Test/screenshots/cr159-design/kb-03-filter-1card-width-kept.png` |
| 知识库 · `1440×900` 深色主题 | `?design=knowledge-cr159&theme=dark` | 2 列 · `567px × 172px` | `docs/Test/screenshots/cr159-design/kb-04-desktop-1440-dark.png` |
| 知识库 · `390×844` 窄屏 & 骨架态 | 窄屏 / `&state=loading` | 单列 `352px × 172px` 零横溢；4 张 `172px` 骨架卡 | `kb-05-narrow-390-light.png`、`kb-06-loading-skeleton.png` |
| 服务器 · `2560×1233` 超宽浅色 | `?design=servers-cr159` | 4 列机架卡 · `556px × 212px`（高宽差 `0px`） | `docs/Test/screenshots/cr159-design/srv-01-ultrawide-2560-light.png` |
| 服务器 · `1440×900` 标准浅色 | `?design=servers-cr159` | 3 列机架卡 · `373px × 212px`（高差 `0px`） | `docs/Test/screenshots/cr159-design/srv-02-desktop-1440-light.png` |
| 服务器 · 分组筛选 2 台宽度保持 | 切「生产环境 2」 | 保持 `373px × 212px` 单列轨道宽 | `docs/Test/screenshots/cr159-design/srv-03-filter-2hosts-width-kept.png` |
| 服务器 · `1440×900` 深色主题 | `?design=servers-cr159&theme=dark` | 3 列 · `373px × 212px` | `docs/Test/screenshots/cr159-design/srv-04-desktop-1440-dark.png` |
| 服务器 · `390×844` 窄屏 & 骨架态 | 窄屏 / `&state=loading` | 单列 `352px × 212px` 零横溢；6 张 `212px` 骨架卡 | `srv-05-narrow-390-light.png`、`srv-06-loading-skeleton.png` |

## 4. UI-SCROLL-001（滚动条按需显示）登记与验证

- 采用规范：[UI-CR049-v1](UI-CR049-滚动条按需显示.md)（`UI-SCROLL-001`），沿用 `workbench-v4/scrollbar.js`（700ms 停止隐藏）与 `scrollbar-gutter: stable`。
- 动态实测：在非 `--hide-scrollbars` Edge 浏览器下分别对知识库与服务器列表容器执行「初始静止隐藏 → 实际滚动激活 `scrollbar-active` 且 `clientWidth` 不变 → 停止 `>700ms` 自动恢复隐藏」验证，全部通过。

## 5. 设计资源指纹（SHA-256）与验证摘要

| 资源路径 | SHA-256 |
| --- | --- |
| `docs/UI/workbench-v4/cr159-kb-servers.css` | `C236632D59D8D4E231419C25B1EEDE44B35C4B83B42907352011F348088AC747` |
| `docs/UI/workbench-v4/cr159-kb-servers.js` | `F5D68019AA5F0C2D3A8CD0E37FF03FC00EC441413BBBE7E657B1D685C3D7E3E0` |
| `docs/UI/workbench-v4/index.html` | `3E52D1C86817129CF8F80BA052C5DE6C1C4DBA8DF790CD18581737A5362E5547` |
| `docs/UI/仿真原型UI.html` | `D313C0E1FEC480CA77EB6E02911B94EA47F1DFB508A75B6C7174C6BA8C1A402A` |

- 设计侧验证：**29 / 29 项几何、交互契约与 `UI-SCROLL-001` 动态滚动断言通过，0 页面错误**（[cr159-design-results.json](../../Test/cr159-design-results.json)）。
- 正式软件侧验证（`tsc --noEmit` + `vite build` 生产包）：**25 / 25 项同条件几何、契约保持与 `UI-SCROLL-001` 动态滚动断言通过，0 页面错误**（[cr159-software-results.json](../../Test/cr159-software-results.json)），12 组设计—软件成对截图人工读图核对一致，详见 [REPORT-CR159](../../Test/REPORT-CR159-知识库与服务器差异化重设计验证.md)。
- 未执行范围：真实 Tauri 桌面宿主、真实本地库与真实远端 SSH 端到端目视验收，便携版未替换。

## 6. UI-CR159-v1.1：知识库卡片三列紧凑布局（CR-186，2026-12-22）

- 来源：用户要求「知识库页面卡片改为一行放三个，缩小卡片的长度」。本增量只调整知识库管理首页卡片布局设计；不涉及服务器卡片、知识库阅读器、卡片数据或授权行为。用户于 2026-12-22 明确回复「授权编码」；已授权实现此设计，编码准入仍需完成实际原型渲染核查。
- 可视设计：继续沿用典藏书册卡片的 `172px` 定高、书脊、馆藏章、授权带与底栏；栅格调整为桌面 `≥1181px` 每行 3 张，中屏 `721～1180px` 每行 2 张，窄屏 `≤720px` 每行 1 张。容器宽度不变时，桌面卡片列宽相较旧双列规则约减少三分之一（精确值随内容槽宽度及16px间距变化），同一行等宽。
- 紧凑性约束：只缩短卡片横向宽度，不压缩卡片高度和既有三段内容；长名称、描述与维护人保持单行省略，授权项目保持单行并收拢为 `+K`，右侧篇数/索引章与「授权 / 进入 / 更多」操作不得被挤出、遮挡或换行。筛选/搜索剩余卡片仍保留原网格列宽，不拉伸为整行。
- 场景覆盖：`1440×900` 浅/深主题三列；`1280×720` 三列；`1100×700` 两列；`720px` 及以下单列；空结果、单卡筛选、长标题、多个授权项目和停用态。保持零水平溢出与原交互契约。
- 可操作设计资源：`workbench-v4/cr159-kb-servers.css` 已更新网格规则；唯一公开入口仍为 [知识库 CR-159 原型](../仿真原型UI.html?design=knowledge-cr159)。此处尚未对原型渲染作截图/动态视觉验证，状态为**设计已更新、待查看与验证**。
- `UI-SCROLL-001`：列表仍使用原主滚动区及稳定滚动槽；适用场景为三列列表满屏滚动，验证初始隐藏、实际滚动显示、停止 `700ms` 隐藏，三列断点变化不得改变滚动容器宽度或造成横向溢出。该动态验证尚未执行。
- 软件实现位置：`src/modules/knowledge/knowledge.css`（知识库首页 `.kb-cards.kb-list` 响应式网格）；预期只调整该网格规则，不改 `KnowledgeHome.tsx` 与其他知识库界面。
- 授权记录：2026-12-22 用户明确「授权编码」，范围限 FEAT-008／STORY-138 的卡片列数与宽度；不包括服务器页、知识阅读器、业务数据、授权流程或后端。
- 实施状态：已完成原型可视核查（2026-12-22，独立 Chrome、浅色、2560×1380 截图可见三列且卡片主要内容和操作完整）；已按稿修改 `src/modules/knowledge/knowledge.css`。完整断点几何、正式软件成对截图和滚动动态验证仍待执行。
