# LLD-CR128：顶部窗口标签页移至 Logo 旁与折叠下拉实现方案

- 关联需求：[CR-128](../PRD/CR-128-顶部窗口标签页内嵌与折叠导航.md)
- 唯一归属：[EPIC-001](../Plan/Epic/EPIC-001-工作台导航与视觉体验.md) → [FEAT-001](../Plan/Feature/FEAT-001-工作台框架与可操作评审.md) → [STORY-061（AC-STORY-061-13～18）](../Plan/Story/STORY-061-固定首页与独立窗口导航.md#cr-128顶部窗口标签页移至-logo-旁移除面包屑与折叠下拉2026-12-02)
- UI 基准：[UI-CR128-v1](../UI/文档/UI-CR128-顶部窗口标签页与折叠下拉.md)（唯一原型入口 [仿真原型UI.html](../UI/仿真原型UI.html)）
- 当前工作层级：**用户 2026-12-02「授权编码」后已实现正式软件**（`tsc`／`npm run build` 通过、隔离预览 12/12，见 §5）；真实 Tauri 原生窗口未验。

## 1. 当前实现与受影响模块

### 1.1 仿真原型（本次更新范围）
- `docs/UI/workbench-v4/core.js`：`topbar()` 原先渲染 `.top-sep` + `.top-context` 面包屑；`tabbar()` 原先在有对象时于 `.main` 顶部渲染独立 40px `.tabbar`。
- `docs/UI/workbench-v4/window-tabs.css` / `window-tabs.js`：原 CR-050 方案 E 的独立条带与「全部窗口」下拉。
- `docs/UI/workbench-v4/tab-overflow.js`：原 `BARS` 第 1 项匹配 `.tabbar` 并注入单箭头 `.tab-more` 列出全部页签。
- 新增增量覆盖资源：`docs/UI/workbench-v4/cr128-top-tabs.css` 与 `docs/UI/workbench-v4/cr128-top-tabs.js`，并在 `docs/UI/workbench-v4/index.html` 挂载、在 `docs/UI/仿真原型UI.html` 增加 `top-tabs` / `top-tabs-overflow` 快捷演示入口（不改变默认打开入口）。

### 1.2 正式软件（待后续编码授权后修改）
- `src/App.tsx`：
  - 移除 `<header className="topbar nc-topbar">` 中的 `.nc-context` 面包屑；
  - 将原 `<header>` 下方的 `<nav className="nc-window-tabs">` 移入 `<header>` 内 `.nc-top-sep` 与 `.nc-window-drag` 之间；
  - 首页页签只渲染 `<Icon name="home" size={15} />`，去掉可见文字「首页」，保留 `aria-label="首页"` 与 `title="首页"`；
  - 接入顶栏窗口标签专用折叠测量与下拉（双向下箭头 `chevronsDown` 图标，仅展示被隐藏的 `hiddenItems`）。
- `src/components/icons.tsx` 与 `public/ui/icon-sprite.svg`：新增 `chevronsDown` 线性图标符号（24×24，1.6px round stroke：双层向下折线 `m7 7 5 5 5-5` + `m7 13 5 5 5-5`），与设计侧 `icon-sprite.svg` 同源。
- `src/components/tab-overflow.tsx`（或顶栏窗口标签专用分支）：支持 `hiddenOnly` 模式及返回 `hiddenKeys`，使顶栏折叠浮层仅渲染被折叠隐藏的窗口标签并支持行内关闭按钮；其余四条页签条（项目页签、需求内部页签、办公文件页签、编码文件页签）保持原 `UI-CR052` 全量列表行为不变。
- `src/theme/workbench.css`、`src/theme/cr044.css`：移除独立 40px `.nc-app > .nc-window-tabs` 布局，新增 `.nc-topbar .nc-window-tabs` 内联紧凑胶囊样式，核查 `.nc-chat-host` 窄屏 `top` 偏移（由 `96px` 收敛为 `56px`）。

## 2. 核心布局与折叠算法设计

### 2.1 顶栏弹性宽度分配
顶栏采用单行 `display: flex; align-items: center; height: 56px`：
1. `.brand`：`flex: 0 0 auto`
2. `.top-sep`：`flex: 0 0 1px; height: 20px`
3. `.top-window-tabs`：`flex: 0 1 auto; min-width: 0; display: flex; align-items: center; gap: 4px; overflow: hidden`
   - **收起边界**＝`boundary = 右侧操作区左缘 − 标签区起点 − 窗口拖拽热区预留宽度`（桌面预留约 `64px` 计算，实际可拖拽约 `48px`；窄屏 `≤720px` 预留约 `14px`）。该边界随窗口宽度固定、不随标签数量变化。
   - 未溢出：`.top-window-tabs` 宽度收缩为内容实际宽度（`flex: 0 1 auto`），折叠按钮隐藏且不占位。
   - 溢出：将 `.top-window-tabs` 固定为 `flex: 0 0 auto; width: boundary`，折叠按钮 `margin-left: auto` 固定在右端边界处。
4. `.window-drag-guide` / `.nc-window-drag`：`flex: 1 1 48px; min-width: 24px`（自动吸收剩余空白作为系统标题栏拖拽热区）。
5. 右侧操作区与窗口控制按钮：`flex: 0 0 auto`。

### 2.2 标签项规格
- **首页标签（`.wtab.home-tab`）**：固定 `32×32px`，圆角 `7px`，仅居中展示 `15px` `home` 图标，不可关闭；激活态主色图标与柔和底色（`--primary-soft` + `--primary-strong`，或在扁平顶栏中清晰可辨的轻量胶囊选中态），悬停 `--surface-3`。
- **对象标签（`.wtab.object-tab`）**：高度 `32px`，最小宽度 `84px`、最大宽度 `188px`（窄屏 `140px`），内含类型图标（项目／知识库／服务器官方系统图标，`14px`）+ 标题单行省略 + `18×18px` 关闭按钮 `×`。
- **折叠按钮（`.top-tabs-more`）**：固定 `28×28px`（或 `30×32px`），`margin-left: auto` 使其**固定贴在标签区右端边界处**（不居中漂浮、不随标签数量左右移动），内含 `chevronsDown` 图标（视觉即向下的 `》`）；仅当 `hiddenTabs.length > 0` 时显示，未溢出时隐藏且不占据宽度。

### 2.3 保序优先测量算法
每次渲染、窗口尺寸变化（`ResizeObserver` / `resize`）或窗口列表变化时执行：
1. 临时解除所有 `.wtab` 的 `hidden` 并隐藏 `.top-tabs-more`，测量每个 `.wtab` 的自然像素宽度 `widths[i]`（含 `gap: 4px`）。
2. 计算顶栏中标签区最大可用宽度 `avail`。
3. 若所有标签总宽 `sum <= avail`：全部显示，`hiddenIndices = []`，折叠按钮隐藏。
4. 若 `sum > avail`：
   - 预留折叠按钮宽度（`32px`），得到 `usable = Math.max(widths[0], avail - 32)`；
   - 索引 `0`（首页小房子）强制保留：`keep.add(0)`；
   - 若当前激活窗口 `activeIdx > 0` 且 `used + gap + widths[activeIdx] <= usable`，优先保留 `keep.add(activeIdx)`；
   - 按原顺序 `i = 1 .. n-1` 依次遍历未保留项，只要 `used + gap + widths[i] <= usable` 即加入 `keep`；
   - 未在 `keep` 中的索引记为 `hiddenIndices`，对应 DOM 节点设置 `hidden = true`；
   - 折叠按钮显示，设置 `aria-label="显示折叠的 ${hiddenIndices.length} 个标签页"` 与 `data-hidden-count`。

### 2.4 折叠下拉浮层与无障碍／滚动契约
- 触发：点击 `.top-tabs-more` 切换展开／收起，`aria-expanded` 同步为 `"true"` / `"false"`。
- 内容：**只渲染 `hiddenIndices` 对应的被折叠标签页**（满足用户“点击之后出现折叠起来的标签页”的精确语义）。每行包含对象图标、完整标题、右侧关闭按钮 `×`。
- 交互：
  - 点击某行主体：调用 `switchWindow(id)` 激活该窗口并关闭浮层；重排后该窗口因处于 `active` 自动进入顶栏可见标签区，原末尾放不下者自动折叠；
  - 点击某行 `×`：调用原有 `closeWindow(id)`（含草稿／运行保护弹窗）；若无拦截直接关闭，浮层实时更新剩余折叠项，若剩余为 0 则自动关闭浮层；
  - 点击外部、`Escape`、窗口 `resize` 关闭浮层；`Escape` 冒泡拦截，避免误关底层其它面板。
- 定位：挂入 `document.body`（固定定位 `z-index: 95`），默认对齐折叠按钮右边缘（若左越界则夹紧 `8px`），纵向 `rect.bottom + 6px`。
- **UI-SCROLL-001 义务**：浮层列表区设 `max-height: 320px; overflow-y: auto`，不覆盖全局滚动条透明样式；实际滚动时由全局 `scrollbar.js` / `scrollbar.ts` 添加 `.scrollbar-active` 显示滑块，停止滚动 `700ms` 后自动恢复透明；静止悬停不唤醒。

## 3. 数据、权限与兼容性

- **数据库（DB）**：不适用。窗口标签页列表及当前激活项均为现有前端会话状态，无需新增表或迁移。
- **高度变量兼容**：将 `:root` 与 `.nc-app` 下的 `--tabbar-h` 设为 `0px`。原型中沿用 `calc(100vh - var(--topbar-h) - var(--tabbar-h))` 的模块随之获得完整剩余高度；正式软件当前未引用 `--tabbar-h`，置 `0px` 仅保持变量语义与原型一致，无副作用。
- **与其他 CR 兼容**：不触碰 AI 会话侧栏、编码目录树、任务派发／编排等并行未提交模块。

## 4. 验证计划

1. **设计原型验证（本轮执行）**：
   - 场景 1（仅首页）：顶栏无面包屑、顶栏下方无独立 `.tabbar`；Logo 旁仅显示 1 个小房子图标标签（无「首页」文字，`aria-label="首页"`），无折叠按钮。
   - 场景 2（展开少量标签，1440×900）：打开 3 个对象（项目／知识库／服务器），小房子右侧依次横向展开 3 个标签，全部可见，无折叠按钮，顶栏保留充足拖拽区。
   - 场景 3（标签过多溢出，1440×900 打开 9+ 个标签 & 900×720 / 390×844 窄视口）：末尾出现向下的 `》`（`chevronsDown`）折叠按钮，无横向滚动条；点击按钮弹出浮层，仅列出被折叠的标签页；点击其中一个折叠标签，切换至该对象且其在顶栏可见。
   - 场景 4（深色主题 & 关闭保护）：1440 深色主题对比度与对齐正常；关闭有草稿／运行态标签时继续弹出确认框。
   - 场景 5（`UI-SCROLL-001` 动态验证）：在窄视口或大量折叠标签（>12 个）下使折叠浮层超出 `320px` 高度，验证初始无 `.scrollbar-active`、真实滚轮／滚动触发 `.scrollbar-active`、停止后 `>750ms` 自动移除 `.scrollbar-active`。
2. **正式软件验证（已执行）**：
   - `npx tsc --noEmit` exit 0、`npm run build` exit 0；`node scripts/verify-cr128-software.mjs` 隔离预览 **12/12 通过、0 JS 异常**（无面包屑、顶栏内嵌标签、首页仅小房子、未溢出不显示折叠、溢出折叠按钮右端边界、下拉仅列折叠项、点选提升、深色、390 无横溢、下拉可滚动、0 异常）。

## 5. 正式实现记录（用户 2026-12-02「授权编码」）

| 文件 | SHA-256 | 说明 |
| --- | --- | --- |
| `src/App.tsx` | `560B9C77FE56D01EAFA09013573AD57049E709B22B943C7B84B09F0F552E2D52` | 删除 `.nc-context`；`.nc-window-tabs` 移入 `.nc-topbar`；首页仅小房子；右侧操作收进 `.nc-topbar-actions`；接入 `useTopWindowTabs` 与下拉 |
| `src/components/top-window-tabs.tsx` | `0BC173C49A205ECE12144A05A0ACFD674D089B5E0AB2BB528BBFAA4FBE58CBC2` | 新增：收起边界测量、保序折叠、溢出定宽与右端按钮、仅列折叠项下拉 |
| `src/theme/cr128.css` | `E7C75C7FCA24970A82F7E458FA7F4A79F1CF6BEE3AC133AA1922E5476BF728D8` | 新增：顶栏内嵌标签、折叠按钮右端、下拉、窄屏；`--tabbar-h:0` |
| `src/components/icons.tsx` | `9D46BBE67F5A37A1DB532CF27B12BB172B5F05713BA4399E33B9702B8E92BF44` | 新增 `chevronsDown` |
| `public/ui/icon-sprite.svg` | `EDACF4E2FB1BBE53CA87BB5B0107CAE1436798E6601625595BCEEAA0BF25FA92` | 新增 `chevronsDown`（与设计同源） |
| `src/main.tsx` | `D0B2A35D0A14D62FEF8CEA87A4587185CA9B63ED0AE9A3C824C55F4353FF1A45` | 最后加载 `cr128.css` |

未验证：真实 Tauri／WebView2 原生窗口渲染与原生拖拽；软件侧折叠下拉超高滚动动态四态（隔离夹具可开隐藏标签有限，仅验 `overflow-y:auto` 计算样式与共享滚动机制接入）。详见 [REPORT-CR128](../Test/REPORT-CR128-顶部窗口标签页设计验证.md)。
