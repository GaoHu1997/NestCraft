# UI-CR158：项目管理页面重设计与卡片宽高统一

- 版本：**UI-CR158-v1**（2026-12-17）
- 关联需求：[CR-158](../../PRD/CR-158-项目管理页面重设计与卡片宽高统一.md)／[STORY-095 CR-158 增量](../../Plan/Story/STORY-095-三页管理界面数据接入与设计对齐.md#cr-158-项目管理页面重设计与卡片宽高统一2026-12-17)／唯一所属 [FEAT-001](../../Plan/Feature/FEAT-001-工作台框架与可操作评审.md)
- 状态：**已获用户「授权编码调整」，正式软件已按本版落地并通过同条件成对视觉与动态滚动验证（待用户验收）**
- 唯一可操作入口：
  - 18 项高低密度混排对照（还原用户截图场景）：[仿真原型UI.html?design=projects-cr158](../仿真原型UI.html?design=projects-cr158)
  - 默认工作台入口（点击左侧导航「项目管理」）：[仿真原型UI.html?page=projects](../仿真原型UI.html?page=projects)
- 设计资源：`docs/UI/workbench-v4/cr158-projects.css`、`docs/UI/workbench-v4/cr158-projects.js`（挂载于 `docs/UI/workbench-v4/index.html`，复用 `tokens.css`、`scrollbar.js`、`cr070.js` 与 `screens-home.js` 弹窗）
- 正式软件实现位置：`src/modules/projects/ProjectHome.tsx`、`src/modules/projects/projects.css`（技术方案见 [LLD-CR158](../../LLD/LLD-CR158-项目管理页面重设计与宽高统一实现.md)，验证与成对截图见 [REPORT-CR158](../../Test/REPORT-CR158-项目管理重设计与宽高统一验证.md)）

## 1. 重设计要点与几何规格

针对原页面在超宽屏与混排数据下暴露的「卡片高度参差不齐、无描述卡片底栏悬空、2560px 下单卡被拉成 750px 扁条、顶部筛选与搜索割裂、37 位长 UUID 杂乱、底栏更新时间中间乱飘」六项问题，建立统一的响应式等宽栅格与定高四段式卡片规范：

### 1.1 页面级宽度与一体化工具栏对齐
1. **统一左右边界与稳定滚动槽**：`.c158-projects-page` 页头、一体化工具栏、卡片网格与页脚共享同一全宽流式边界（桌面 `padding: 24px 28px 44px`，窄屏 `16px 14px 36px`）；外层滚动区设置 `scrollbar-gutter: stable`，确保项目较多产生纵向滚动槽与筛选后不足一屏之间**卡片宽度 0px 跳动**。
2. **显式分档等宽列栅格（`repeat(N, minmax(0, 1fr))`）**：
   - `≥ 2160px`（如 `2560×1233` 超宽屏）：**5 列**（实测单卡宽约 `441px`），彻底消除原 3 列 `750px` 扁平拉伸。
   - `1680px ～ 2159px`（如 `1920×1080`）：**4 列**（单卡宽约 `398px`）。
   - `1181px ～ 1679px`（如 `1440×900` 标准桌面）：**3 列**（实测单卡宽约 `373px`）。
   - `721px ～ 1180px`（如 `1100×700` 中屏/分屏）：**2 列**（实测单卡宽约 `397px`）。
   - `≤ 720px`（如 `390×844` 窄屏）：**1 列**（实测单卡宽 `352px`，无横向溢出）。
   - **少量结果不拉伸**：分类筛选或搜索仅剩 1～2 个项目时，卡片仍严格占据对应分档中的 1 列轨道宽度（如 `1440px` 下仍为 `373px`），不被拉伸成通栏宽卡。
3. **一体化筛选与搜索栏**：
   - 页头左置标题与操作说明，右置唯一主按钮「`+ 新建项目`」。
   - 第二行整合为统一控制栏：左侧为带分类计数的分段器（`全部 18` / `编码 16` / `办公 2`），紧邻带搜索图标与一键清除按钮的搜索框（`320px`，窄屏 `100%`），右侧为结果摘要与活跃运行胶囊（`● N 个运行中`）。

### 1.2 卡片定高 `196px` 与内部四段水平线严格对齐
每张 `.proj-card` 固定 `height: 196px`（`box-sizing: border-box; padding: 15px 16px 12px; border: 1px solid var(--line); border-radius: 12px`），内部采用 `grid-template-rows: 40px 42px 28px 33px; row-gap: 8px`，使同行与跨行每张卡的 4 个功能带处于完全相同的相对高度：

| 分段 | 固定轨道高度 | 视觉与信息规则 |
| --- | --- | --- |
| 第 1 段：头部 `.proj-card-h` | `40px` | 左 `40×40px` 圆角图标砖（点击触发 CR-070/073 锚定配色/图标浮层）；中为单行省略标题 + 次级元信息行（彩色类型胶囊「编码/办公」+ `·` + 等宽短编号，对 `proj-<16位以上hex>` 缩写为 `proj-<前6位>` 并于 `title` 保留完整编号）；右为 `28×28px` 轻量编辑按钮。 |
| 第 2 段：中段槽 `.c158-card-body` | `42px` | **严格遵守 CR-144**：描述为空或纯空白时，不渲染 `.proj-card-desc` 节点、不回退目录路径、不显示假占位字；仅有描述时最多 2 行省略；同时有描述与标签（或运行徽章）时，描述自动 1 行省略（`18px`）+ 单行标签条（`20px`，超出折叠为 `+N` 胶囊，`title` 显示完整标签）。 |
| 第 3 段：进度槽 `.c158-progress` | `28px` | 浅底圆角内嵌槽（`--surface-2`），左置「`需求进度`」标签，中置 `5px` 圆角进度条（`100%` 且总数 `>0` 为成功绿 `--success`，其余为主色蓝 `--primary`），右置等宽 `完成/总数`（`0/0` 时降噪弱化）。 |
| 第 4 段：底栏 `.proj-card-f` | `33px` | 顶部 `1px` 细分隔线；取消原三项 `space-between`，改为**左信息组**（`20px` 负责人首字头像圆／未分配人像轮廓圆 + 负责人文本 + `·` + 更新时间）+ **右固定「打开」按钮**（`52px` 最小宽，整卡悬停联动主色浅底高亮）。 |

## 2. 场景与状态覆盖矩阵

可通过唯一公开入口 URL 参数或页面页脚右侧「状态预览」芯片直接切换核验：

| 场景标识 / 入口参数 | 说明 | 覆盖结论 | 截图证据 |
| --- | --- | --- | --- |
| `2560×1233` 18 项混排浅色<br>`?design=projects-cr158` | 与用户原截图同视口对照：5 列等宽（`441px × 196px`），无描述卡与两行描述+多标签卡混排 | 已实现并通过断言 | `docs/Test/screenshots/cr158-design/01-ultrawide-2560-light.png` |
| `1440×900` 18 项混排浅色<br>`?design=projects-cr158` | 标准桌面 3 列等宽（`373px × 196px`），四段水平线 `0px` 误差 | 已实现并通过断言 | `docs/Test/screenshots/cr158-design/02-desktop-1440-light.png` |
| 分类筛选少量结果宽度保持 | 切换「办公（2）」或按完整 37 位 ID 搜索仅剩 1 项，卡片仍保持 `373px × 196px` | 已实现并通过断言 | `docs/Test/screenshots/cr158-design/03-filter-work-2cards-width-kept.png` |
| 搜索无匹配空态 | 输入不存在关键词，显示居中空态卡与「清空筛选条件」按钮 | 已实现并通过断言 | `docs/Test/screenshots/cr158-design/04-empty-filter.png` |
| `UI-SCROLL-001` 动态滚动 | `1440×700` 下初始静止隐藏、悬停不唤醒、滚动激活滑块、停止 `700ms` 后隐藏、`clientWidth` 不变 | 已实现并通过断言 | `docs/Test/screenshots/cr158-design/05-scroll-active.png` |
| `1440×900` 深色主题<br>`?design=projects-cr158&theme=dark` | `data-theme="dark"` 下表面层级、胶囊对比度与宽高一致性 | 已实现并通过断言 | `docs/Test/screenshots/cr158-design/06-desktop-1440-dark.png` |
| `1100×700` 中屏 2 列 | 分屏/小笔记本视口自动切换 2 列等宽（`397px × 196px`） | 已实现并通过断言 | `docs/Test/screenshots/cr158-design/07-medium-1100-light.png` |
| `390×844` 窄屏 1 列 | 移动端/极窄视口工具栏折行铺满、卡片单列 `352px × 196px`、零横向溢出 | 已实现并通过断言 | `docs/Test/screenshots/cr158-design/08-narrow-390-light.png` |
| 骨架加载态<br>`?design=projects-cr158&state=loading` | 6 张 `196px` 同宽高脉冲骨架卡，加载前后零布局跳动 | 已实现并通过断言 | `docs/Test/screenshots/cr158-design/09-loading-skeleton.png` |
| 读取失败重试态<br>`?design=projects-cr158&state=error` | 错误说明与「重试加载」恢复列表；另有 `state=empty` 零项目引导态 | 已实现并通过断言 | `docs/Test/screenshots/cr158-design/10-error-state.png` |
| 默认工作台 4 项目兼容<br>`仿真原型UI.html` → 项目管理 | 保持既有 `workbench-v4` 默认 4 项、图标浮层、编辑弹窗及点击进入项目工作区零回归 | 已实现并通过断言 | `docs/Test/screenshots/cr158-design/11-default-4projects-light.png` |

## 3. UI-SCROLL-001（滚动条按需显示）登记与验证

- 采用规范：[UI-CR049-v1](UI-CR049-滚动条按需显示.md)（`UI-SCROLL-001`），复用 `docs/UI/workbench-v4/scrollbar.js`（实际滚动显示、停止 `700ms` 后隐藏、悬停/聚焦不唤醒）。
- 受影响滚动容器：
  1. `.content`（项目管理主列表纵向滚动区，配合 `scrollbar-gutter: stable` 锁定可用宽度）
  2. `.icon-pop-b`（点击卡片图标砖打开的锚定限高 `420px` 图标选择浮层正文区，继承 `UI-CR073-r1`）
- 本轮动态实测：在浏览器非 `--hide-scrollbars` 真实渲染下验证 `.content` 初始静止无 `scrollbar-active` → 鼠标悬停不唤醒 → 实际滚动至 `scrollTop=180` 激活 `scrollbar-active` 且 `clientWidth` 恒定不变 → 停止滚动 `860ms` 后自动移除 `scrollbar-active`，4 项动态断言全部通过。

## 4. 设计资源指纹（SHA-256）

| 资源路径 | SHA-256 |
| --- | --- |
| `docs/UI/workbench-v4/cr158-projects.css` | `2CF32BE16ECD3D98707332CD997C1BFFA4D6C2382F76144D1784D52F67A00594` |
| `docs/UI/workbench-v4/cr158-projects.js` | `44556DDFFA6DFFFF5E6580EC937B9FB452EDA715DDE45F070C39C3796F8A46C7` |
| `docs/UI/workbench-v4/index.html` | `6F23CE9063CFD66D83171C86CBA96D2CF2F0A64C688EB9D5E82C8CB50C804AA8` |
| `docs/UI/仿真原型UI.html` | `3910B46D038F9EDE809BFDFA2E70BF969F7143304E62179515C6BF096DE080A4` |

## 5. 设计与正式软件验证摘要

- 验证环境：Edge / Chromium `158.0.4370.45`（禁用 `--hide-scrollbars`），视口 `2560×1233`、`1440×900`、`1440×700`、`1100×700`、`390×844`。
- 验证结果：
  - 设计侧：**31 / 31 项检查通过，0 页面错误**（[cr158-design-results.json](../../Test/cr158-design-results.json)）。
  - 正式软件侧（`tsc --noEmit` + `vite build` 生产包）：**23 / 23 项同条件几何、交互与 `UI-SCROLL-001` 动态滚动检查通过，0 页面错误**（[cr158-software-results.json](../../Test/cr158-software-results.json)），10 组设计—软件成对截图逐项核对一致，详见 [REPORT-CR158](../../Test/REPORT-CR158-项目管理重设计与宽高统一验证.md)。
- 未执行范围：真实 Tauri 桌面进程与真实本地数据库端到端目视验收、便携版替换。
