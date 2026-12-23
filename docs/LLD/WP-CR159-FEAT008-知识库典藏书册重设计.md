# WP-CR159-FEAT008：知识库典藏书册重设计与卡片宽高统一执行工作包

- 单特性执行身份：`projectId = NestCraft` · `featureId = FEAT-008`（唯一所属 Feature：[FEAT-008 项目知识授权与只读检索](../Plan/Feature/FEAT-008-项目知识授权与只读检索.md)）
- 关联需求与 Story：[CR-159](../PRD/CR-159-知识库与服务器管理差异化特色重设计.md) ／ [STORY-138 CR-159 增量（AC-CR159-KB-01～05）](../Plan/Story/STORY-138-知识库卡片布局与快捷进入.md#cr-159-知识库典藏书册特色重设计与宽高统一2026-12-17)
- 采用有效 UI 设计版本：[UI-CR159-KB-v1](../UI/文档/UI-CR159-知识库与服务器管理差异化特色设计.md)
  - `docs/UI/workbench-v4/cr159-kb-servers.css`：`C236632D59D8D4E231419C25B1EEDE44B35C4B83B42907352011F348088AC747`
  - `docs/UI/workbench-v4/cr159-kb-servers.js`：`F5D68019AA5F0C2D3A8CD0E37FF03FC00EC441413BBBE7E657B1D685C3D7E3E0`
- 正式编码授权记录：
  - 时间：`2026-12-17`
  - 用户原话：「授权编码」
  - 本包允许修改的正式源码文件范围（严格收敛于 `FEAT-008` 知识库管理首页）：
    1. `src/modules/knowledge/KnowledgeHome.tsx`（仅修改 `Home` / `HomeView` 列表与筛选控制栏展示层；完整保留下方 `GrantPanel`、`GrantDialog`、`MetaDialog`、`CreateDialog` 既有业务与对账逻辑！）
    2. `src/modules/knowledge/knowledge.css`（仅修改知识库首页 `.kb-home` / `.kb-head` / `.kb-cards` / `.kb-card` 及响应式规则，保留 `.kb-reader`、`.kb-grant-*`、`.kb-pending-*`、`.kb-dialog` 等其余所有样式！）
- 数据设计结论：**DB 不适用**——100% 复用现有 `KnowledgeLibrary`（`id, name, sourceKind, sourceRef, enabled, noteCount, revision, icon, iconColor, owner, description`）与 `LibraryGrant` 接口字段，零后端与数据库改动。

## 1. 实现设计契约（严格照稿 `UI-CR159-KB-v1`）

1. **顶部页签与馆藏工具栏（`KnowledgeHome.tsx`）**：
   - 保持 `Home()` 顶部「`知识库` | `记忆`」页签切换（`.kb-page-tabs.c159-kb-tabs`，为两枚按钮增加 `<Icon name="bookOpen" size={14} />` 与 `<Icon name="sparkles" size={14} />`，选中态使用青绿 `--teal` 主题色区分于项目页）。
   - `HomeView()` 容器 `.kb-home.c159-kb-page`（带 `data-ui-version="UI-CR159-KB-v1"`，`scrollbar-gutter: stable`，子元素 `flex-shrink: 0`）。
   - 页头 `.kb-head.c159-kb-head`：左侧 `<h1>知识库</h1>` + 副标题 `本地多格式文件为权威原件；按项目授予只读检索权后，AI 方可引用有界片段。双击书册卡片进入阅读器。`；右侧主按钮 `<button className="btn primary" onClick={() => setCreateOpen(true)}><Icon name="plus" size={14} /> 新建知识库</button>`。
   - 一体化馆藏工具栏 `.c159-kb-toolbar`：
     - 左侧四态分段器 `.c159-kb-seg`（`role="group" aria-label="馆藏状态筛选"`）：
       - `全部馆藏`（总数 `libs.length`）
       - `已授权项目`（`lib.enabled && allowedProjects(lib).length > 0` 的数量）
       - `仅本人`（`lib.enabled && allowedProjects(lib).length === 0` 的数量）
       - `已停用`（`!lib.enabled` 的数量）
     - 中部搜索框 `.c159-search`：`<Icon name="search" size={14} />` + 受控输入框 `placeholder="搜索馆藏名称、主题、维护人或授权项目"`（匹配 `lib.name`、`lib.description`、`lib.owner` 及已授权项目名称）+ 有搜索词时显示一键清除按钮 `.c159-search-clear`。
     - 右侧馆藏汇总胶囊 `.c159-kb-total-pill`：`<Icon name="library" size={14} /> {libs.length} 个馆藏库 · {totalDocs} 篇原件`。

2. **典藏书册卷宗卡（定高 `172px` + 宽幅双列/三列等宽栅格）**：
   - **栅格 `.kb-cards.kb-list`**：`≥2160px` 3 列 `repeat(3, minmax(0, 1fr))`、桌面 `981～2159px` **2 列宽幅书册** `repeat(2, minmax(0, 1fr))`、`≤980px` **1 列** `minmax(0, 1fr)`，`gap: 16px`。少量筛选结果保持单列轨道宽不拉伸。
   - **定高 `172px` 装帧外观**：
     - `.kb-card` 设置 `height: 172px; min-height: 172px; max-height: 172px; padding: 14px 18px 14px 22px; display: grid; grid-template-rows: 50px 34px 38px; row-gap: 10px; border-radius: 8px 13px 13px 8px`；
     - 书脊联动色：通过 `libraryIconColor(lib)`（从 `@/components/icon-tiles` 导入）取得色卡名 `colorId`，为卡片设置自定义变量或类名（对应 `--c51c-${colorId}-strong`；`!lib.enabled` 时加 `.is-disabled` 置为 `--muted-2`），`::before` 绘制左侧 `6px` 彩色装帧书脊、`::after` 绘制 `left: 9px` 的 `1px` 书沟压线，外加右侧双层书页叠影 `box-shadow`（需在 `src/theme/tokens.css` 未定义 `--c51c-*` 时用内置 10 色映射保底，确保深浅主题下书脊颜色准确鲜明！）。
   - **三段固定轨道**：
     - **第 1 段 `.kb-card-top.c159-kb-top`（`50px`）**：
       - 左：`<IconPopoverTrigger>` 包裹 `<span data-kb-icon-trigger={lib.id}><LibraryIconTile library={lib} /></span>`（传入 `anchorOf` 给 `IconPopover`，使知识库图标浮层同样就近锚定！`LibraryIconTile` 在本卡片内 `44×44px` 圆角 `10px`）。
       - 中 `.kb-main.c159-kb-title-col`：单行省略标题 `<b title={lib.name}>{lib.name}</b>` + 单行省略摘要 `<p className="c159-kb-desc">{lib.description?.trim() || "本地多格式原件馆藏，支持全文、引用与卡片索引"}</p>`。
       - 右 `.c159-kb-stamp`（`82×46px` 虚线票据馆藏章）：大号等宽 `{lib.noteCount} 篇` + 下方 `索引 v{lib.revision}`。
     - **第 2 段 `.c159-kb-grant-band`（`34px`）**：
       - 左侧 `<span className="c159-kb-grant-lbl"><Icon name="shield" size={14} />AI 授权</span>`。
       - 右侧 `.c159-kb-grant-chips`：
         - `!lib.enabled` → `<span className="tag">库已停用 · 暂停 AI 检索</span>`
         - `grants === null` → `<span className="tag">{grantError ? "授权状态未知" : "授权加载中…"}</span>`
         - `allowed.length === 0` → `<span className="tag">仅本人可读（未授权项目）</span>`
         - `allowed.length > 0` → 最多展示前 3 个授权项目名 `<span className="tag blue">{name}</span>`，超出部分收拢为 `<span className="tag c159-more" title={...}>+{rest.length}</span>`（窄屏 `≤720px` 自动隐藏第 3 枚避免挤出）。
     - **第 3 段 `.kb-card-foot.c159-kb-foot`（`38px`）**：
       - 左侧 `.c159-kb-meta`：`<span className="c159-kb-state">{lib.enabled ? "已启用" : "已停用"}</span>` + `·` + `{sourceLabel}{lib.owner ? " · " + lib.owner : ""}`。
       - 右侧 `.kb-card-actions`（**严守 CR-123 + CR-129**）：固定文案 `授权` 按钮 + 主色 `进入` 按钮 + `<details className="kb-card-more">`（菜单 `role="menu"` 内含 `编辑` 与 `删除`）；保留 `title="双击进入知识库"` 与 `onDoubleClick` 非交互区进入逻辑。
   - **同尺寸异常与加载态**：`libs === null` 时渲染 4 张 `172px` `.c159-kb-skel` 书脊骨架卡；覆盖错误重试卡、零知识库引导卡、筛选无匹配卡（含「清空筛选条件」按钮）。

## 2. 义务清单（含 `UI-SCROLL-001`）

| 义务编号 | 要求 | 验证 |
| --- | --- | --- |
| `AC-CR159-KB-01～05` | 典藏书脊 + 篇数印章 + AI 授权带；定高 `172px`（差值 `0px`）；2560(3列)/1440(2列)/≤980(1列) 等宽且筛选 1 项不拉伸；CR-123/129 契约保持；同尺寸骨架与深浅主题 | 自动化几何测量 + 成对截图对照 |
| `UI-SCROLL-001` | 必读 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)；`.kb-home` 滚动容器保持原生按需滚动（700ms 停止隐藏，悬停不唤醒，`clientWidth` 不变），禁止新增常显滚动条样式 | 真实浏览器动态四态验证 |

## CR-186 增量工作包（2026-12-22，已授权编码）

- 用户授权原话：「授权编码」。设计基线为 [UI-CR159-v1.1](../UI/文档/UI-CR159-知识库与服务器管理差异化特色设计.md#6-ui-cr159-v11知识库卡片三列紧凑布局cr-1862026-12-22)，范围仅 FEAT-008／STORY-138 的首页卡片栅格：`≥1181px` 三列、`721～1180px` 两列、`≤720px` 单列；卡片维持 `172px` 高度及原交互。
- 允许修改文件：`src/modules/knowledge/knowledge.css` 中首页 `.kb-cards.kb-list` 栅格选择器和断点；不改 `KnowledgeHome.tsx`、其他 Feature、知识阅读器、后端或数据。
- 数据结论：无数据结构变化，数据库不适用。
- `UI-SCROLL-001`：主列表 `.kb-home` 仍可滚动；需验证初始隐藏、实际滚动显示、停止 700ms 隐藏及三列布局无水平溢出，禁止以常显滚动条或改变滚动宽度实现。
- 准入与实现：独立 Chrome 已核查原型渲染（浅色 2560×1380，三列及卡片主要内容/操作可见）；已改 `src/modules/knowledge/knowledge.css` 的知识库列表网格，保持实现文件在本 Feature 范围内。
- 验证结果：`npm run build`（含 `tsc --noEmit`）通过；`git diff --check` 通过。设计稿只做了 2560×1380 浅色画面核查；1440×900/1280×720 三列、1100×700 两列、720/390px 单列、深色及正式软件成对几何/截图均未自动验证。Playwright 模块缺失导致定向浏览器脚本无法运行，未另装依赖。
- `UI-SCROLL-001`：本次未更改滚动样式/容器；仍需在正式软件验证列表初始隐藏、滚动显示、停止700ms隐藏及嵌套隔离，当前未执行。
