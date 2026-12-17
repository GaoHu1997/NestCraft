# LLD-CR158：项目管理页面重设计与卡片宽高统一实现方案（FEAT-001 执行工作包）

- 单特性会话身份：`projectId = NestCraft` · `featureId = FEAT-001`（唯一所属 Feature：[FEAT-001 工作台框架与可操作评审](../Plan/Feature/FEAT-001-工作台框架与可操作评审.md)）
- 关联需求与 Story：[CR-158](../PRD/CR-158-项目管理页面重设计与卡片宽高统一.md) ／ [STORY-095 CR-158 增量（AC-CR158-01～06）](../Plan/Story/STORY-095-三页管理界面数据接入与设计对齐.md#cr-158-项目管理页面重设计与卡片宽高统一2026-12-17)
- 采用 UI 设计基准：[UI-CR158-v1](../UI/文档/UI-CR158-项目管理页面重设计与宽高统一.md)
  - `docs/UI/workbench-v4/cr158-projects.css`：`C626FDD2A60B3C7D95F0A7105F869A944CA817476734C30CE855F702DDC6A4FD`
  - `docs/UI/workbench-v4/cr158-projects.js`：`44556DDFFA6DFFFF5E6580EC937B9FB452EDA715DDE45F070C39C3796F8A46C7`
  - `docs/UI/仿真原型UI.html`：`3910B46D038F9EDE809BFDFA2E70BF969F7143304E62179515C6BF096DE080A4`
- 正式编码授权记录：
  - 时间：`2026-12-17`
  - 用户原话：「授权编码调整」
  - 授权范围：将已验证的 `UI-CR158-v1` 项目管理重设计（等宽响应式栅格、定高 `196px` 四段对齐卡片、一体化筛选搜索控制栏、同尺寸骨架加载/空态/错误态）落地到正式软件前端。
- 允许修改的正式源码文件范围（严格收敛于 `FEAT-001` 项目管理首页）：
  1. `src/modules/projects/ProjectHome.tsx`
  2. `src/modules/projects/projects.css`（仅修改第 1～47 行与第 406～414 行的项目管理首页区域，保留工作区既有未提交的 `.req-kind.project`、`.req-map-node.project` 与 `.design-rail` 改动）
- 明确不改的边界：
  - **DB 不适用**：复用 [DB-CR072](../DB/DB-CR072-项目知识库服务器扩展字段.md) 已有 `Project` 数据结构与 `listProjects` / `createProject` / `updateProject` / `deleteProject` 接口，零后端与数据库变更。
  - 不修改 `src/components/icon-tiles.tsx`、`src/components/ui.tsx`、`src/theme/` 共享组件或任何其他模块文件。

## 1. 当前实现与改造方案

### 1.1 当前实现差距
`src/modules/projects/ProjectHome.tsx` 与 `projects.css` 当前使用：
- `.proj-grid { grid-template-columns: repeat(3, minmax(0, 1fr)) }`，缺少 `≥1680px`（4 列）与 `≥2160px`（5 列）超宽分档，也未在 `.project-home` 设置 `scrollbar-gutter: stable`。
- `.proj-card` 为不定高 `display: flex; flex-direction: column; gap: 10px; padding: 16px`，无描述卡片与带描述+标签卡片高度相差约 `76px`，且同行无描述卡底栏未贴底对齐；空 `.proj-card-tags` 仍参与 `gap`。
- 顶部「全部 / 编码 / 办公」位于右上角且无分类计数，搜索框单独位于第二行 `280px` 宽且无搜索图标与一键清空按钮。
- 卡片副标题直接暴露完整 `37` 位 `proj-<hex>`，底栏三项 `space-between` 导致更新时间在卡片中部左右漂移；加载态仅显示纯文本 `<Empty title="加载中…" />` 而非 `196px` 同尺寸骨架网格。

### 1.2 选定实现设计
1. **组件与交互结构（`ProjectHome.tsx`）**：
   - 新增纯展示辅助函数 `formatShortProjectId(id: string)`：匹配 `/^proj-([0-9a-f]{16,})$/i` 时返回 `proj-${hex.slice(0, 6).toLowerCase()}`，其余编号原样返回；DOM `title` 保留完整 `p.id`，搜索过滤继续拼接完整 `p.id`。
   - **页头 `.c158-head`**：左侧 `<h1>项目管理</h1>` 与操作说明，右侧唯一主按钮「`+ 新建项目`」。
   - **一体化工具栏 `.project-toolbar.c158-toolbar`**：
     - 左侧分类分段器 `.c158-seg`（`role="tablist"`）：`全部`、`编码`、`办公`，各自附带实时计数徽章 `.c158-seg-n`。
     - 中部搜索框 `.c158-search`：前置 `<Icon name="search" size={14} />`，受控输入框 `placeholder="搜索项目、负责人或标签"`，有输入词时显示一键清除按钮 `.c158-search-clear`。
     - 右侧摘要 `.c158-summary`：当当前结果存在活跃运行任务（`runningTotal > 0`）时渲染蓝色脉冲胶囊 `.c158-run-pill`（`N 个运行中`），旁附项目总数或筛选计数 `显示 M / N 个项目`。
   - **主内容区四分支**：
     - `loading`：渲染 6 张 `.c158-skel-card`（`196px` 定高四段骨架卡网格，`aria-busy="true"`），消除加载完成时的布局跳动。
     - `error`：渲染 `.c158-state-card`（`role="alert"`），展示失败原因与「重试加载」按钮。
     - `projects.length === 0`：渲染零项目引导 `.c158-state-card` +「新建项目」主按钮。
     - `shown.length === 0`：渲染筛选无匹配 `.c158-state-card` +「清空筛选条件」按钮（一键重置 `filter="all"` 与 `keyword=""`）。
     - 正常列表 `.proj-grid`：渲染 `<article className="card proj-card">`，保持 `tabIndex={0}`、`aria-label="打开项目 …"`、单击/双击/回车/空格打开项目。
   - **卡片四段式内部结构（严格对齐 `UI-CR158-v1`）**：
     - 第 1 段 `.proj-card-h`（`40px`）：`<IconPopoverTrigger>` 包裹 `<ProjectIconTile project={p} size={36} />`（通过 CSS `.c158-projects-page .proj-card-h .cr51-tile` 统一放大为 `40×40px` 圆角 `10px`，不改共享 `ProjectIconTile` 签名）+ `.proj-card-t`（单行省略标题 + `.c158-submeta` 彩色类型胶囊与短编号）+ 右侧 `.c158-edit-btn` 编辑按钮。
     - 第 2 段 `.c158-card-body`（`42px`）：
       - **严格遵守 CR-144（`AC-CR144-001-02`）**：仅当 `p.description?.trim()` 非空时才渲染 `<p className="proj-card-desc">`；为空或纯空白时绝不渲染 `.proj-card-desc` 节点或任何假文本。
       - 标签条：合并 `p.runningCount > 0`（优先渲染蓝色脉冲 `.c158-tag-run`「`N 个运行`」）与最多 `2～3` 个可见项目标签，剩余标签折叠为 `.c158-tag-more`（`+K`，`title` 列出其余标签）；当既无运行也无标签时不渲染 `.proj-card-tags`。
       - 当同时存在描述与标签条时，容器加 `.has-both` 使描述自动单行省略（`18px`）+ 标签条（`20px`）+ `4px` 间距 = `42px`。
     - 第 3 段 `.proj-progress.c158-progress`（`28px`）：浅底内嵌槽，左 `需求进度` 标签、中圆角进度轨道（`storyTotal > 0 && storyDone >= storyTotal` 时 `.is-done` 呈成功绿）、右等宽 `{p.storyDone}/{p.storyTotal}`（`storyTotal === 0` 时 `.is-zero` 弱化对比度）。
     - 第 4 段 `.proj-card-f`（`33px`）：左侧 `.c158-foot-meta` 聚合负责人头像圆（有负责人显示首字圆，无负责人显示 `11px` `<Icon name="user" size={12} />` 虚线轮廓圆 + `未分配负责人`）+ `·` + `更新于 …`，右侧固定 `.c158-open-btn`「打开」按钮。

2. **样式与响应式栅格（`projects.css`）**：
   - `.pagebody.project-home` 增加 `scrollbar-gutter: stable; padding: 24px 28px 44px; display: flex; flex-direction: column; gap: 16px`（窄屏 `≤720px` 为 `16px 14px 36px`）。
   - `.project-home .proj-grid` 分档：`≥2160px` 5 列、`1680～2159px` 4 列、默认 3 列、`≤1180px` 2 列、`≤720px` 1 列，全部使用 `repeat(N, minmax(0, 1fr))` 保证少量结果不拉伸。
   - `.project-home .proj-card` 定高 `196px`，`grid-template-rows: 40px 42px 28px 33px; row-gap: 8px`，所有颜色与圆角均引用 `src/theme/tokens.css` 标准变量，深浅主题自动适配。

## 2. 必需义务账本（§7.2.1 第 4 条 & §6.3.3 `UI-SCROLL-001`）

| 义务编号 | 来源与版本 | 责任实现文件 | 验证方法 |
| --- | --- | --- | --- |
| `AC-CR158-01` | [STORY-095](../Plan/Story/STORY-095-三页管理界面数据接入与设计对齐.md#cr-158-项目管理页面重设计与卡片宽高统一2026-12-17) / `UI-CR158-v1` | `ProjectHome.tsx`、`projects.css` | 18 项混排数据下逐卡测量 `height === 196`（差值 `0px`）及内部四段相对顶距一致 |
| `AC-CR158-02` | 同上 | `projects.css` | `2560×1233`(5列)、`1440×900`(3列)、`1100×700`(2列)、`390×844`(1列) 测量列宽差 `≤1px`，筛选剩 1～2 项列宽不变，页头/工具栏/网格左右边界对齐 |
| `AC-CR158-03` | 同上 | `ProjectHome.tsx`、`projects.css` | 验证分类计数（全部/编码/办公）、搜索框图标与清除按钮、按全长 37 位 ID/负责人/标签叠加过滤 |
| `AC-CR158-04` | 同上 + CR-144 `AC-CR144-001-02` | `ProjectHome.tsx`、`projects.css` | 验证 `40×40` 图标砖、类型胶囊、`proj-<hex>` 缩写与 `title` 全称；空描述项目 `.proj-card-desc` 节点数为 `0`；描述+多标签单卡不溢出 |
| `AC-CR158-05` | 同上 | `ProjectHome.tsx`、`projects.css` | 验证内嵌进度槽（含 100% 绿条与 0/0 弱化）、两端对齐底栏、`196px` 同尺寸骨架加载态、筛选空态、零项目空态、错误重试态及深色主题 |
| `AC-CR158-06` & `UI-SCROLL-001` | [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)（`78c43b2f…`） | `ProjectHome.tsx`、`projects.css` + 既有 `src/components/scrollbar.ts` | 验证点击打开项目、图标配色浮层锚定打开、新建/编辑弹窗同行图标与 `displayPath`；非 `--hide-scrollbars` 浏览器实测 `.project-home` 静止隐藏、悬停不唤醒、滚动激活 `.scrollbar-active` 且 `clientWidth` 不变、停止 `>700ms` 自动隐藏 |

## 3. 验证与回退计划

1. **静态与构建检查**：执行 TypeScript 类型检查（`npx tsc --noEmit`）与 Vite 前端生产打包构建。
2. **正式组件隔离挂载与设计—软件同条件成对视觉对照**：
   - 使用 esbuild 打包真实 `src/modules/projects/ProjectHome.tsx`、`projects.css`、`src/theme/*.css`、`src/components/icon-tiles.tsx`、`src/components/scrollbar.ts`。
   - 在相同浏览器（Edge `158.0.4370.45`，禁用 `--hide-scrollbars`）、相同视口（`2560×1233`、`1440×900`、`1100×700`、`390×844`）、相同主题（`light` / `dark`）及相同 18 项混排数据下截取软件截图，与 `docs/Test/screenshots/cr158-design/` 设计截图逐场景成对对照并由代理实际读图核验。
3. **回退策略**：改动仅涉及 `ProjectHome.tsx` 与 `projects.css` 首页样式段，无持久化数据迁移，可随时单文件还原。
