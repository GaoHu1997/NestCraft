# LLD-CR182：AI 会话区变更入口与底部布局稳定

- **关联**：[CR-182](../PRD/CR-182-AI会话区变更入口与底部布局稳定.md)／[STORY-124 CR-182](../Plan/Story/STORY-124-AI会话布局与过程呈现优化.md#cr-182-ai-会话区变更入口与底部布局稳定2026-12-22仅需求与设计)／[UI-CR182-v1](../UI/文档/UI-CR182-AI会话变更入口与底部布局稳定.md)。
- **工作层级**：用户已授权正式编码（2026-12-22「授权便编码调整」、2026-12-23「授权你补全一下」及最新直接调整指令「工作区变更还需要调整，改为 N个文件已更改 +X -N，+-需要用颜色标识，但是不要背景色」）。当前实施合同为 UI-CR182-v1.2；v1.1 记录仅作历史。

## 1. 当前实现与受影响模块

当前设计基线分散在 CR-173 的 `WorkspaceChangesBar`、CR-146 的工作区与统计重排、CR-116 的阅读列把手以及 CR-101 的统计空态。2026-12-22 实际只落地了增删颜色，紧凑入口／向上展开、渐隐把手和统计预留尚未落地。2026-12-23 用户明确「授权你补全一下」，本轮补全全部六项 AC，不改通用 `src/components/pane-resize.css`、Git 计算、Diff 内容、合并语义或统计来源。

### 1.1 六项补全执行与准入义务（2026-12-23，v1.1 历史）

- 执行身份：`projectId=a387421a-3117-4522-bc4c-9c2c059fdb4c / featureId=FEAT-010 / STORY-124 / CR-182`；工作层级为正式编码及隔离验证，不发布、不替换便携 exe、不读用户私密数据、不提交。
- 有效设计：UI-CR182-v1.1（上述 UI 链接／唯一入口）；沿用既有三份原型资源 hash，不用软件反向覆盖设计。SC-182-01～05 覆盖摘要有／无／加载／错误、向上展开／Diff／关闭、把手静息／激活／窄档、统计空／部分／零／长值与长列表滚动。设计既有 20/20 是先行证据，不替代软件验证。
- 允许修改：`src/modules/chat/{ChatPanel,Composer,ComposerHat,WorkspaceChangesBar,StatsBar,overlay}.tsx`、`{workspace-changes,composer-hat,chat-reading-column,stats-bar}.css`；仅该特性必要的浮层类型和锚点扩展，其他浮层不改行为。定向测试资源限 `scripts/cr182-software-harness.tsx`、`scripts/verify-cr182-software.mjs` 及其隔离证据；需求、Story、方案、UI 登记和导航同步。保护工作区其他未提交改动。

| 义务 | 源与版本 | 实现位置 | 验证方法 |
| --- | --- | --- | --- |
| AC-01 紧凑信息行／无变更隐藏 | STORY-124 CR182-01／UI-v1.1 SC-01 | ChatPanel → ComposerHat slot／WorkspaceChangesBar | 同行顺序、无变更、宽窄与长计数 |
| AC-02 上方覆盖／Diff／焦点 | STORY-124 CR182-02／SC-01、02 | WorkspaceChangesBar／overlay | Enter／Space、外点／Escape、Diff 返回、坐标稳定与单浮层 |
| AC-03 灰色渐隐 88px 把手 | STORY-124 CR182-03／SC-03 | chat-reading-column.css | 浅深激活截图、8px／32px／Home／双击／拖动与草稿保持 |
| AC-04 初始统计稳定槽位 | STORY-124 CR182-04／SC-04 | StatsBar／stats-bar.css | 全空无焦点、完整／部分／零／长数值、36px／58px 与加载前后坐标 |
| AC-05 UI-SCROLL-001 | [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)／[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)，700ms | 文件清单、Diff、统计详情复用正式 scrollbar／base.css；不改共享实现 | 初始／滚动／连续／停止动态截图、悬停不唤醒、嵌套隔离与编辑保持；同条件设计／软件对照，不用 DOM 代替视觉 |
| AC-06 绿色新增／红色删除 | STORY-124 CR182-06／SC-01 | WorkspaceChangesBar／workspace-changes.css | 保留既有颜色、精确数字可访问名称与浅深截图 |

- 数据与权限：复用现有只读 API；DB 不适用。加载／读取失败只展示现有请求状态，不改 Git／合并合同。隔离测试使用合成 IPC，真实 Tauri/WebView2 与用户验收未执行时保持未验证。

### 1.2 文案与无底色调整（2026-12-23，当前 UI-CR182-v1.2）

- 来源／范围：用户「工作区变更还需要调整，改为 N个文件已更改 +X -N，+-需要用颜色标识，但是不要背景色」。仅调整工作区变更摘要文案及摘要／展开文件行增删数值视觉；不改变入口位置、展开方向、Diff、Worktree 合并、统计槽位、拖动段或滚动机制。DB 不适用。
- 先设计后软件：先更新 `docs/UI/chat-composer-cr182/{app.js,style.css}` 为 v1.2（同目录 `index.html` 保持不变），`node scripts/verify-cr182-design.mjs` **23/23、0 错误**后再改正式组件。SC-182-01／05 与宽窄浅深样例继续覆盖；增删背景透明是最新硬约束，覆盖 v1.1 的浅色背景要求。
- 选定实现：`WorkspaceChangesBar.tsx` 摘要呈现 `${summary.files.length}个文件已更改` 与 `+紧凑新增 -紧凑删除`，摘要和文件行删除符号改为 ASCII `-`；保留精确数字的 `aria-label`／`title`。`workspace-changes.css` 仅保留 `--diff-add-ink`／`--diff-del-ink` 文字色，移除 `--diff-add-bg`／`--diff-del-bg`、背景填充、圆角和内边距；不修改 `tokens.css`、Diff 高亮或展开面板内部其它控件。原型文件行同样拆分为独立绿／红文本段。
- 验证：设计 23/23；正式隔离组件新增／更新浅深主题摘要与展开行文本、颜色、背景透明断言，并复跑布局与滚动回归；代表截图成对审阅。真实 Tauri／WebView2、用户验收与便携包替换不自动执行，不能以设计或隔离组件结果代替。

### 1.3 BUG-068：拖动阅读列宽度时下方会话框同步改变（2026-12-28，仅需求与设计）

- **关联与工作层级**：[BUG-068](../PRD/BUG-068-会话阅读列拖宽下方会话框未同步改变.md)／[STORY-124 BUG-068](../Plan/Story/STORY-124-AI会话布局与过程呈现优化.md#bug-068会话记录页面拖动宽度时下方会话框同步改变2026-12-28仅需求设计)／[UI-CR182-v1.3](../UI/文档/UI-CR182-AI会话变更入口与底部布局稳定.md#5-bug-068-增量阅读列拖动与下方会话框同步改变ui-cr182-v132026-12-28仅需求与设计)。当前处于**仅需求与设计层级**（用户未明确授权写代码），本节在 LLD 中提前固化根因、方案与工作包义务账，不修改 `src/` 正式源码。
- **单特性边界（AGENTS §7.2.1）**：唯一特性 `FEAT-010`（`STORY-124`）。工作区 `WorkspaceHome` 与项目工作台 `Workbench` 均直接嵌入 `ChatPanel`，无需修改 `FEAT-021` 或其它 Feature 源码。DB 不适用。
- **根因与选定技术方案（待授权编码后实施）**：
  1. **消除 `composer-hat.css` 对阅读列留白与宽度的覆盖**：
     - 现状：`src/modules/chat/composer-hat.css` 中 `.chat-panel .chat-composer-wrap:has(.chat-workspace)`（特异性 `(0,3,0)`）设置了 `align-self: center; width: 100%; max-width: 860px; padding-inline: 24px;`，且 `@container chat-panel (max-width: 650px)` 下设置了 `.chat-panel .chat-composer-wrap:has(.chat-workspace) { padding-inline: 12px; }`，压过了 `chat-reading-column.css` 中 `.chat-panel .chat-composer-wrap`（特异性 `(0,2,0)`）的 `padding-left: var(--chat-col-l); padding-right: calc(var(--chat-col-r) + var(--chat-scroll-gutter, 0px));` 与中／窄档容器查询留白。
     - 方案：从 `composer-hat.css` 移除 `.chat-panel .chat-composer-wrap:has(.chat-workspace)` 的 `align-self: center; max-width: 860px; padding-inline: 24px;`（仅保留 `width: 100%; box-sizing: border-box;` 或完全交由 `chat.css` + `chat-reading-column.css` 控制），并移除 `@container chat-panel (max-width: 650px)` 内对 `.chat-composer-wrap:has(.chat-workspace)` 的 `padding-inline: 12px` 覆盖。这样无论会话是否渲染 `.chat-workspace`，`.chat-composer-wrap` 在宽档、单侧/双侧拖宽（含 `> 860px` 宽列与 `520px` 窄列）、中档（`620–899px`）和窄档（`< 620px`）下均与 `.chat-msgs.chat-zcode-messages` 严格共用同一套 `--chat-col-l`／`--chat-col-r` 与滚动条占位补偿。
  2. **补齐空会话与新会话草稿欢迎态的阅读列把手挂载**：
     - 现状：`ChatPanel.tsx` 的 `draftView` 分支虽有 `.chat-msgs-wrap` 但未传入 `<ReadingColumnHandles controller={readingColumn} />`；`MessageList.tsx` 的零消息空态提前返回裸 `.chat-msgs` 而未包裹 `.chat-msgs-wrap` 及 `{props.columnHandles}`。
     - 方案：`ChatPanel.tsx` 在 `draftView` 的 `.chat-msgs-wrap` 内追加 `<ReadingColumnHandles controller={readingColumn} />`；`MessageList.tsx` 零消息空态同样包裹 `<div className="chat-msgs-wrap">…{props.columnHandles}</div>`（只读子智能体面板因宽度/无控制器传入 `columnHandles=undefined`，行为不受影响）。
  3. **滚动槽位即时同步加固（设计验证发现的动态边界）**：`reading-column.tsx` 的分档常量（`WIDE=900`、`MID=620`、`READING_COLUMN_MAX=780`、`READING_COLUMN_MIN=520`、`SIDE_MIN=44`、`RIGHT_MIN=10`）、rAF 预览写入与焦点归还保持不变；仅在 `write()` 写入 `--chat-col-l`／`--chat-col-r` **之后**同步重测 `.chat-msgs` 的 `offsetWidth - clientWidth` 更新 `--chat-scroll-gutter`（否则外层 `.chat-panel` 宽度不变时，`ResizeObserver` 不触发，阅读列在“窄列换行出现 10px 原生滚动条 ↔ 拉宽或双击重置后滚动条消失”切换时会残留 `10px` 右边缘偏差）。

| 义务编号 | 源与版本 | 待授权修改文件 | 验证方法 |
| --- | --- | --- | --- |
| `BUG068-AC01` | `AC-STORY-124-BUG068-01`／`UI-CR182-v1.3 SC-182-06` | `src/modules/chat/composer-hat.css` | 1440×900 初始宽档断言 `.chat-msgs` 内容列与 `.chat-composer`、`.chat-workspace`、`.chat-stats-slot` 同宽 `780px`、左右坐标差 `≤ 1px` |
| `BUG068-AC02` | `AC-STORY-124-BUG068-02`／`UI-CR182-v1.3 SC-182-06` | `src/modules/chat/composer-hat.css` | 真实指针左拖拉宽（列宽 `> 900px`，突破原 `860px` 上限）、右拖收窄至 `520px`、单侧非对称拖动，逐态断言上方内容列与下方 `.chat-composer` 左右边缘差 `≤ 1px` 且变更浮层锚定正确 |
| `BUG068-AC03` | `AC-STORY-124-BUG068-03`／`UI-CR182-v1.3 SC-182-03,06` | `src/modules/chat/composer-hat.css` | 方向键 `8px`、`Shift+方向键 32px`、`Home` 与双击恢复，上下同步且 `textarea` 节点引用、草稿、焦点、选区保持 |
| `BUG068-AC04` | `AC-STORY-124-BUG068-04`／`UI-CR182-v1.3 SC-182-06` | `src/modules/chat/{ChatPanel.tsx, MessageList.tsx, composer-hat.css}` | 有消息／空会话／草稿欢迎态宽档均有 2 个把手；`1100`／`760`（中档）／`520`（AI 侧栏窄档）／`390×844` 把手显隐与上下左右留白对齐、0 横向溢出 |
| `BUG068-AC05`（`UI-SCROLL-001`） | [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)／[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)，700ms | 复用 `src/components/scrollbar.ts` 与 `src/theme/base.css`（不改共享实现） | 拖宽后对消息区、输入框与变更文件列表执行静止／悬停／真实滚轮／连续滚动／停止 700ms 动态帧验证及设计／软件同条件成对截图对照 |

## 2. 选定方案

1. **变更入口**：保留现有工作区与分支只读来源，将变更条收敛为工作区信息行中的紧凑触发器；无变更不挂载。触发器上方使用覆盖面板承载文件清单，沿用既有 Diff 回调与 Worktree 合并语义，不把完整清单塞入普通文档流。
2. **拖动段**：仅调整 AI 阅读列局部视觉伪元素，透明命中区、拖动状态、键盘步进、Home／双击恢复、8px 正文间距和窄档隐藏均继承 CR-116；激活时中段灰色渐隐，不修改共享 pane-resize。
3. **统计槽位**：保留现有三组统计数据与详情口径；将空态从“整条不渲染且不占位”细化为“内容不渲染但父槽位保留固定高度”，有值时在同一槽位内挂载可见组。宽屏预留 36px，窄栏预留 58px 为设计基线，实施时须用真实长数值确认不裁切。

## 3. 交互、错误与兼容性

- 摘要激活／文件打开／Escape／外点必须保持焦点与原始会话草稿；读取失败显示短错误并保留重试，不伪造变更数量。
- 文件清单若溢出，目标容器独立遵守 `UI-SCROLL-001`；停止 700ms 后隐藏，不能用 `overflow:hidden` 禁用滚动或改变内容宽度。
- 不新增 API、IPC、数据库或依赖；不改变 Git 快照、Diff、统计计算、权限、Worktree 合并与消息滚动。

## 4. 实施拆分与验证

- 采用 [UI-CR182-v1.1](../UI/文档/UI-CR182-AI会话变更入口与底部布局稳定.md)；先行设计已更新，现按用户授权修改正式候选文件。
- 功能验证：无变更、变更、读取中、读取失败；摘要上方展开、文件 Diff、外点／Escape／焦点；统计空白／完整／部分／零值；拖动把手静息／激活／键盘／窄档。
- 几何验证：比较统计加载前后 Composer 顶边与消息区底边坐标；验证摘要展开不改变普通文档流；宽窄浅深与长数字无横向溢出。
- v1.1 历史颜色实现：当时摘要与展开文件行复用带浅色底的 `--diff-add-ink/bg` 与 `--diff-del-ink/bg`；其中文案与底色已由 v1.2 替代。
- 动态验证：按 UI-SCROLL-001 保存清单初始／滚动／连续／停止四帧并验证嵌套隔离；正式软件需与设计原型同视口成对对照。未执行项不得记通过。

## 5. 数据与回退

不新增或迁移持久化数据。回退只需恢复本特性局部 UI 资源与实现文件；不得回退其它 Feature 的未提交改动。正式实现前不执行构建、发布或便携版替换。

2026-12-22 设计原型验证结果见 [REPORT-CR182](../Test/REPORT-CR182-AI会话区变更入口与底部布局稳定设计验证.md)：20/20 通过；当时正式软件仅颜色，历史 CR-173 组件 21/21。2026-12-23 按用户补全授权完成正式源码六项实现：新增 `workspaceChanges` 槽位与状态请求、覆盖浮层名称／锚点扩展、单一槽位 CSS、把手视觉规则；保持共享 pane-resize、基础滚动监听及业务 API 不变。最终 `npm run build` 通过；隔离真实组件定向 **349 passed／0 failed／6 not-applicable、0 页面异常、170 图**，详见 [2026-12-23 补全验证报告](../Test/REPORT-CR182-AI会话区补全实现验证.md)与 [结果 JSON](../Test/cr182-software-results.json)。真实 Tauri/WebView2、完整 ChatPanel 端到端与用户验收仍未完成，未打包或替换便携版。

2026-12-23 v1.2 后续增量：按用户「改为 N个文件已更改 +X -N，+-需要用颜色标识，但是不要背景色」，先更新设计原型及说明并验证 23/23，再修改 `WorkspaceChangesBar.tsx`／`workspace-changes.css`；最终前端构建 exit 0，隔离正式组件 **355 passed／0 failed／6 not-applicable、0 异常**，精确摘要、透明背景、绿／红文字及既有布局滚动全回归通过。见 [v1.2 验证报告](../Test/REPORT-CR182-v12-摘要文案与无底色调整验证.md)。真实桌面与用户验收保持待完成，未发布或替换便携版。
