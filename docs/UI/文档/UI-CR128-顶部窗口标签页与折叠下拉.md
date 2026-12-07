# UI-CR128-v1：顶部窗口标签页移至 Logo 旁、移除面包屑与双向下折叠按钮

- 状态：**已实现（用户 2026-12-02「授权编码」，已按本版落地正式软件并通过类型检查、构建与隔离预览 13/13 验证），待用户验收**；可操作原型亦已 23/23 通过设计验证。
- 日期／版本：2026-12-03，`UI-CR128-v7`（v7：按用户要求首页页签在小房子图标后补「首页」文字；v6 无灰底 + 全量竖线 + 下划线选中、v5～v1 为历史，不再适用）
- 关联需求：[CR-128](../../PRD/CR-128-顶部窗口标签页内嵌与折叠导航.md)
- 唯一归属：[EPIC-001](../../Plan/Epic/EPIC-001-工作台导航与视觉体验.md) → [FEAT-001](../../Plan/Feature/FEAT-001-工作台框架与可操作评审.md) → [STORY-061 AC-13～18](../../Plan/Story/STORY-061-固定首页与独立窗口导航.md#cr-128顶部窗口标签页移至-logo-旁移除面包屑与折叠下拉2026-12-02)
- 方案链接：[LLD-CR128](../../LLD/LLD-CR128-顶部窗口标签页与折叠实现方案.md)
- 唯一公开原型入口：[仿真原型UI.html](../仿真原型UI.html)
  - 默认首页（仅小房子图标）：[仿真原型UI.html](../仿真原型UI.html)
  - 多标签展开演示：[仿真原型UI.html?design=top-tabs](../仿真原型UI.html?design=top-tabs)
  - 标签过多折叠与下拉展开演示：[仿真原型UI.html?design=top-tabs-overflow](../仿真原型UI.html?design=top-tabs-overflow)
- 滚动条义务：**UI-SCROLL-001**，采用 [UI-CR049-v1](UI-CR049-滚动条按需显示.md)（`700ms` 停止隐藏）。

## 1. 视觉与交互规格基准

| 要素 | 设计采用值 | 说明 |
| --- | --- | --- |
| 顶栏总高 | `56px`（`--topbar-h: 56px`） | 保持融合桌面顶栏高度不变；`--tabbar-h` 归零为 `0px`，释放原独立页签行 40px 高度 |
| 原顶栏面包屑 | **移除** | 删除原 `.top-context` / `.nc-context`（`🏠 / 页面名`） |
| 品牌与标签分隔 | `1px × 20px`（`--line`） | 位于 `栖造 NESTCRAFT` 右侧，分隔品牌与窗口标签区 |
| 首页标签（`.home-tab`） | 页签内 `15px` `home` 小房子图标 **+「首页」文字**（12.5px，与对象页签同字号），宽度随内容 | 常驻最左、无关闭按钮；`aria-label="首页"`、`title="首页"` |
| 对象标签（`.object-tab`） | 高 `32px`、圆角 `7px`、最大宽 `184px`（≤720px 为 `124px`） | 类型图标（`14px`，项目文件夹／知识库书本／服务器系统官方图标）+ 标题单行 `ellipsis` + `18×18px` 关闭按钮 `×` |
| 选中态（与分割线结合） | 选中：**无底色**，主色文字 + 600 字重 + 底部 `2px` 主色下划线（左右内缩 `7px`）；**所有相邻页签之间的竖线全部保留**（包括紧邻选中页签的两侧），竖线负责分隔、下划线负责选中，互不替代 | 未选中透明、`hover` 仅给 `--surface-3` 瞬时反馈；关闭按钮常显（默认 `opacity:.75`），悬停/选中/聚焦提到 1，悬停危险红底色 |
| **无底色页签条（v5）** | **不使用任何灰色标签槽底**；页签直接落在顶栏白底上，高 `32px`、上方圆角 `7px`、彼此贴合 `gap 0`、底边贴齐顶栏 | 相邻页签之间 `1px × 18px` 竖线（`--line-strong`，上下内缩 `7px`）；页签隐藏时自然收拢，不残留竖线或空位 |
| 窗口拖拽留白 | 桌面实际可拖拽约 `48–64px`，窄屏 `≤720px` 约 `14–24px` | 标签区右侧始终保留 `.window-drag-guide` / `.nc-window-drag` 拖拽热区；标签区宽度上限（收起边界）在计算时已扣除该预留 |
| 收起边界（固定位置） | 标签区可用宽度上限＝右侧操作区左缘 − 标签区起点 − 窗口拖拽预留宽度 | 随窗口宽度固定、不随标签数量变化；标签排到该边界后继续增加即折叠；未触发折叠时标签区收缩到内容实际宽度，边界占位与按钮都不存在 |
| 溢出折叠按钮 | `28×28px` 圆角 `6px`，图标 `chevronsDown`（`14px`，双层向下折线，即向下的 `》`），`margin-left: auto` | 全部标签放得下时 `hidden` 不占位；排到收起边界出现溢出时，按钮**固定贴在标签区右端边界处**（不居中漂浮、不随标签数量游走），`aria-label="显示折叠的 N 个标签页"` |
| 折叠下拉浮层（`.top-tabs-pop`） | 宽 `210–300px`、最大高 `320px`、`--surface` 底、`--shadow-pop` | 头部显示 `折叠的标签页` 与数量；**仅列出当前被折叠隐藏起来的标签页**，每行可点击切换（自动提升至顶栏可见区）或点击右侧 `×` 关闭 |

## 2. 场景与状态覆盖矩阵

| 场景编号 | 场景／状态 | 主题与视口 | 覆盖状态与证据 |
| --- | --- | --- | --- |
| SC-128-01 | 仅首页（0 打开对象）：无面包屑、无第二行页签条、仅小房子图标常驻 | 浅色 1440×900 | ✅ [01-home-only-light-topbar.png](../../Test/screenshots/cr128-design/01-home-only-light-topbar.png) |
| SC-128-02 | 打开 3 个对象（项目／知识库／服务器）：小房子右侧依次展开，全部在收起边界内 → 折叠按钮不出现、不占位；无灰色底槽；页签贴合、所有相邻位置均保留 1px 竖线；首页为小房子 + 「首页」文字；选中页签为主色文字 + 2px 下划线 | 浅色 1440×900 | ✅ [02-three-tabs-expanded-light.png](../../Test/screenshots/cr128-design/02-three-tabs-expanded-light.png)、[02b-tabs-home-label-zoom.png](../../Test/screenshots/cr128-design/02b-tabs-home-label-zoom.png) |
| SC-128-03 | 标签排到收起边界后溢出（收起态）：超出项隐藏，折叠按钮固定贴标签区右端边界（向下的 `》`，`chevronsDown`） | 浅色 1440×900 | ✅ [03-overflow-collapsed-button-light.png](../../Test/screenshots/cr128-design/03-overflow-collapsed-button-light.png) |
| SC-128-04 | 点击折叠按钮展开浮层：仅展示被折叠的标签页；点选切换、Escape 关闭、关闭保护 | 浅色 1440×900 | ✅ [04-overflow-dropdown-open-light.png](../../Test/screenshots/cr128-design/04-overflow-dropdown-open-light.png) |
| SC-128-05 | 深色主题下顶栏标签与折叠浮层 | 深色 1440×900 | ✅ [05-overflow-dropdown-dark.png](../../Test/screenshots/cr128-design/05-overflow-dropdown-dark.png) |
| SC-128-06 | 窄视口响应（900×720 与 390×844）：品牌字标窄屏自动收敛，小房子与折叠按钮完整可见、无横向溢出 | 浅色 900×720 / 390×844 | ✅ [06-narrow-900-dropdown.png](../../Test/screenshots/cr128-design/06-narrow-900-dropdown.png)、[07-narrow-390-dropdown.png](../../Test/screenshots/cr128-design/07-narrow-390-dropdown.png) |
| SC-128-07 | `UI-SCROLL-001` 折叠浮层超高滚动四态（静止透明 → 滚动显示 → 连续重置 → 停止 700ms 隐藏） | 浅色 1440×900 | ✅ [08-scroll-1-rest.png](../../Test/screenshots/cr128-design/08-scroll-1-rest.png) ～ [08-scroll-4-idle-hidden.png](../../Test/screenshots/cr128-design/08-scroll-4-idle-hidden.png) |

不适用状态说明：顶栏窗口标签基于已加载内存窗口列表同步渲染，不存在独立异步加载骨架或空数据报错卡片；被删除或未保存草稿关闭拦截复用既有确认模态框（已在 SC-128-04 断言验证）。

## 3. 设计资源与 SHA-256 指纹

| 资源路径 | SHA-256 | 职责 |
| --- | --- | --- |
| `docs/UI/workbench-v4/cr128-top-tabs.css` | `C7FC9D2F90B9143BB463D46F0D91D0AEFC781848485EC04FABC570E7952E488E` | 无底色相连页签、全量竖线分隔、主色下划线选中、`--tabbar-h: 0px`、折叠按钮与浮层、窄屏响应式 |
| `docs/UI/workbench-v4/cr128-top-tabs.js` | `AD5291DC2AFD8FC8E7DF3EF0ACD9D0448510D9E3A88A8F0A50F029CBF6D1657C` | 收起边界计算（含标签槽内边距扣减）、保序折叠算法、溢出时容器定宽与按钮右端定位、折叠下拉渲染与交互、演示夹具 |
| `docs/UI/workbench-v4/icon-sprite.svg` | `EDACF4E2FB1BBE53CA87BB5B0107CAE1436798E6601625595BCEEAA0BF25FA92` | 新增 `chevronsDown` 统一线性图标符号 |
| `docs/UI/workbench-v4/core.js` | `AFC84A8879831438590B18449B6361603B7793EBEBF70DAE2EF174AF7835C58E` | `topbar()` 接入 `topWindowTabs()`、移除面包屑与独立 `tabbar()`、同步内联图标 |
| `docs/UI/workbench-v4/index.html` | `3E1C28409021445FE92948E23F6720EE68C460122B602F73228C108595D462A9` | 挂载 `cr128-top-tabs.css` 与 `cr128-top-tabs.js` |
| `docs/UI/仿真原型UI.html` | `C27BD0BCFB1380788A2B3459EDDDFBD7960AF4549E6DFF752897AC632A28E9FD` | 登记 `top-tabs` 与 `top-tabs-overflow` 快捷查看参数 |

## 4. 正式软件实现记录（用户已授权编码）

- 授权：用户 2026-12-02 回复「授权编码」，范围限本设计 `UI-CR128-v1`。
- 实现文件与 SHA-256：
  - `src/App.tsx` — `90B68467F6DFC54349EEB7A082AC223A66751CF751DF795C43C0E5C23D2CE3A8`
  - `src/components/top-window-tabs.tsx` — `0ACBAE8C24DF1D18A9DB25B4CDB412C8FD27BBD45A03BB6C2DCB9FE9E1047538`（新增）
  - `src/theme/cr128.css` — `96D03C7F6758EE4E75CB12709F4B756310056AE69721DC460EB66D65892C7DE2`
  - `src/components/icons.tsx` — `9D46BBE67F5A37A1DB532CF27B12BB172B5F05713BA4399E33B9702B8E92BF44`
  - `public/ui/icon-sprite.svg` — `EDACF4E2FB1BBE53CA87BB5B0107CAE1436798E6601625595BCEEAA0BF25FA92`
  - `src/main.tsx` — `D0B2A35D0A14D62FEF8CEA87A4587185CA9B63ED0AE9A3C824C55F4353FF1A45`
- 构建与验证：`npx tsc --noEmit` exit 0、`npm run build` exit 0；`node scripts/verify-cr128-software.mjs` **13/13 通过、0 JS 异常**（隔离预览 `?preview=design`），含「标签贴合无间隙、相邻有 1px 竖线、选中页签两侧竖线消失且为白色卡片」断言。
- 设计与软件成对对照：同条件（仅首页／溢出折叠／折叠下拉／深色／390）结构、样式与交互一致；差异仅为两侧既有主题令牌与窗口控制样例，已说明排除。
- 软件截图：`docs/Test/screenshots/cr128-software/`（`02b-tabs-card-zoom.png` 为 v3 卡片页签放大核对）。
- 未验证：真实 Tauri／WebView2 原生窗口渲染与拖拽、软件侧折叠下拉超高滚动动态四态（夹具隐藏标签数有限，仅验计算样式与共享机制接入）。详见 [REPORT-CR128 §5](../Test/REPORT-CR128-顶部窗口标签页设计验证.md)。






