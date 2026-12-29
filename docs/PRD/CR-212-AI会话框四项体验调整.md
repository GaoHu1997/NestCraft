# CR-212：AI 会话框四项界面体验调整

- 日期／负责人：2026-12-29／主代理。
- 状态：**已实现 · 隔离验证通过 · 待验收（2026-12-29 用户回复「授权编码」后按两个 Feature 执行上下文落地；设计验证 38/38、软件隔离验证部分 A 14/14、部分 B 82/82、0 页面异常；`npx vite build` 通过；`npx tsc --noEmit` 因他人未提交的 `ChatPanel.tsx:2406` 既有类型错误未通过，非本次改动；真实 Tauri/WebView2 与用户验收未执行，未打包／未发布／未提交）**。
- 来源与确认依据（用户 2026-12-29 直接反馈 + 问答确认 + 编码授权）：
  1. 「新建 AI 会话时，不要弹出提醒。」→ 确认口径：**移除所有新建成功提醒**——工作区项目行 `+`、默认项目行 `+`、项目 AI 工作台／AI 侧栏 `+` 均不弹成功 toast；保留创建失败错误提示与欢迎区「已恢复上次未发送草稿」轻徽标。
  2. 「AI 侧栏会话框底部的留白太高，需要适当降低高度。」→ 确认口径：指**输入卡片下方的底部预留**（`.chat-stats-slot` 统计槽 + `.chat-composer-wrap` 底部内边距），不是输入卡片内部 textarea 空白；窄栏统计槽 `58px → 44px`、底部内边距 `10px → 8px`（合计 `68px → 52px`），并同步压缩窄栏统计行高以完整容纳两行。
  3. 「AI 会话框上 `N个文件已修改 +M -N` 中 `+M -N` 与前面文字未对齐，看起来略高于。」→ 确认口径：`N个文件已更改`、`+M`、`-N` 三段文字按**同一文字基线**对齐（偏差 `≤ 0.5px`）；保持 `N个文件已更改 +M -N` 文案、`+` 绿、`-` 红、无背景色。
  4. 「AI 会话框点击 `+` 弹出的浮层太宽，需要与会话框同宽。」→ 确认口径：**所有输入框浮层（`+` 添加、`@` 引用、`/` 指令）统一与输入卡片同宽、同左右边缘**（左右与宽度偏差 `≤ 1px`），不推动消息区、输入卡片与统计槽位。
- 归属（按 `AGENTS.md §7.2.1` 拆分两个 Feature 边界，后续编码须分别在各自执行会话进行）：
  - **部分 A · 新建 AI 会话不弹成功提醒**：[EPIC-006 AI 会话与任务协作](../Plan/Epic/EPIC-006-AI会话与任务协作.md) → [FEAT-011 会话历史与后台任务](../Plan/Feature/FEAT-011-会话历史与后台任务.md) → [STORY-021 多会话历史与后台任务](../Plan/Story/STORY-021-多会话历史与后台任务.md#cr-212新建-ai-会话不弹成功提醒2026-12-29仅需求设计)（单源验收标准 `AC-STORY-021-CR212-01～03`）；工作区项目树入口联动由 [STORY-251](../Plan/Story/STORY-251-工作区多项目会话树.md#cr-212工作区新建会话入口去成功提醒联动2026-12-29仅需求设计) 引用同一 AC，不重复维护。
  - **部分 B · 底部预留、变更摘要基线与输入框浮层同宽**：[EPIC-006 AI 会话与任务协作](../Plan/Epic/EPIC-006-AI会话与任务协作.md) → [FEAT-010 AI 上下文与能力引用](../Plan/Feature/FEAT-010-AI上下文与能力引用.md) → [STORY-124 AI 会话布局与过程呈现优化](../Plan/Story/STORY-124-AI会话布局与过程呈现优化.md#cr-212底部预留变更摘要基线与输入框浮层同宽2026-12-29仅需求设计)（单源验收标准 `AC-STORY-124-CR212-01～07`）。
- 局部替代与前序关联：
  - 部分 A 替代 [CR-201 §2.1 默认项目新建 toast](CR-201-工作区默认项目与模型交互调整.md)（`已在「默认项目」新建临时会话（草稿），文件存放在 data/default-project`）与 CR-209 中「默认项目 toast 与真实草稿行为一致」的就绪提醒；同时替代 [UI-CR196](../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md) 中普通项目新建草稿的成功提示（旧原型 `workspace-cr196/cr196.js` 行为保留为历史资源，不修改旧稿）。创建失败的错误提示（`toast(..., "err")`）与既有归档/删除/置顶/重命名等非新建类提示不受影响。
  - 部分 B 局部替代 [CR-182](CR-182-AI会话区变更入口与底部布局稳定.md) 与 [UI-CR182-v1.3 §1.3](../UI/文档/UI-CR182-AI会话变更入口与底部布局稳定.md) 中「窄栏统计槽 `58px`」「`.chat-composer-wrap` 底部内边距 `10px`」两项数值，以及 [UI-CR182-v1.2](../UI/文档/UI-CR182-AI会话变更入口与底部布局稳定.md) 的变更摘要排版结构（三段同一基线）与 [UI-CR116](../UI/文档/UI-CR116-AI会话布局与过程呈现.md) 输入区浮层锚点。宽档统计槽 `36px`、槽位不可变（空白态与有数据态同高）原则、`N个文件已更改 +M -N` 文案与 `+` 绿 `-` 红无底色、阅读列拖宽与下方会话框同步（BUG-068）均保持不变。
  - 保留 [CR-210](CR-210-新会话临时项项目标识与空会话欢迎态.md) 新会话临时项、只读项目标识与欢迎态；保留 [CR-049／UI-SCROLL-001](../UI/文档/UI-CR049-滚动条按需显示.md) 滚动条按需显隐。
  - DB 不适用：本 CR 不新增表、不修改 SQLite 结构或迁移策略。
- 关联文档：
  - UI 设计：[UI-CR212-v1](../UI/文档/UI-CR212-AI会话框四项体验调整设计.md)
  - 唯一可操作原型入口：[仿真原型UI.html?design=chat-composer-cr212](../UI/仿真原型UI.html?design=chat-composer-cr212)
  - 实现方案：[LLD-CR212](../LLD/LLD-CR212-AI会话框四项体验调整实现方案.md)
  - 设计验证：[REPORT-CR212-设计验证](../Test/REPORT-CR212-设计验证.md)
  - 软件实现验证：[REPORT-CR212-软件实现验证](../Test/REPORT-CR212-软件实现验证.md)（结果 JSON `docs/Test/cr212-software-a-results.json`、`cr212-software-b-results.json`）

## 1. 背景与现状（只读核查事实）

| 项 | 现状事实（源码／原型只读核查） |
| --- | --- |
| 新建成功提醒 | `src/modules/workspace/WorkspaceHome.tsx:506` 默认项目新建时 `toast("已在「默认项目」新建临时会话（草稿），文件存放在 data/default-project")`（`createInProject`）；设计原型 `docs/UI/workspace-cr196/cr196.js:920` 对普通项目新建也弹成功 toast。`ChatPanel.newSession()`／`enterDraft()` 本身不弹成功 toast。 |
| 底部预留 | `src/modules/chat/chat.css:513` `.chat-composer-wrap { padding: 8px 12px 10px; }`；`src/modules/chat/stats-bar.css:21` 窄栏 `@container chat-panel (max-width: 619px)` 将 `.chat-stats-slot` 设为 `58px`。同文件第 23 行的窄栏 `.chat-stat-btn { min-height:24px; font-size:10px; line-height:14px }` 被后面同特异性基础规则（第 25–37 行 `min-height:26px; font-size:11px`）覆盖，实测统计两行高 `53px`，槽内余白偏多；AI 侧栏 372px 下卡片底到面板底合计 `58 + 10 = 68px`。 |
| 变更摘要对齐 | `src/modules/chat/WorkspaceChangesBar.tsx:91-93` 在 `button.chat-ws-changes-toggle`（`display:inline-flex; align-items:center; height:24px`）内并列三个 flex 子项；`src/modules/chat/workspace-changes.css:54-66` 的 `.chat-ws-stat-add/.chat-ws-stat-del` 又为 `inline-flex; align-items:center; font 10px/15px mono`。flex 子项按盒子居中而非文字基线对齐，真实 CSS 夹具实测：标签基线 `556.7px`，`+`／`-` 基线 `552.5px`，**偏高约 4.2px**。 |
| 输入框浮层过宽 | `src/modules/chat/Composer.tsx:192`（`+` 的 `.chat-refpop.chat-addpop`）与 `:347`（`@`／`/` 的 `.chat-refpop`）均由 `.chat-composer-input` 内渲染；`src/modules/chat/chat.css:548` 将 `.chat-refpop` 定为 `position:absolute; left:12px; right:12px; bottom:calc(100% - 4px)`，最近定位祖先为 `.chat-composer-wrap`（`chat.css:513` `position:relative`）。而 `.chat-composer-wrap` 的左右内边距随阅读列档位变化（`chat-reading-column.css:25-28/270/275`：宽档 `var(--chat-col-l)`、窄档 `34px/14px`），固定 `12px` 内缩与卡片边缘不一致：AI 侧栏 372px 下卡片宽 `323px`、浮层宽 `347px`（宽 24px、左偏约 22px）；宽屏面板 1000px 时卡片 `780px`、浮层 `976px`。 |

## 2. 本次范围与行为规则

### 2.1 部分 A：新建 AI 会话不弹成功提醒（FEAT-011 / STORY-021，联动 STORY-251）

1. 覆盖所有新建 AI 会话成功入口：工作区左侧树项目行 `+`（含普通编码项目、办公项目）、默认项目行 `+`、项目 AI 工作台「会话历史」头部 `+`、项目页 AI 侧栏头部 `+`、会话区／工作区头部等其它调用 `newSession`／`enterDraft`／`createInProject` 的入口。
2. 新建成功（进入未发送新会话草稿态或临时「新会话」行出现并选中）时**不调用任何成功 toast／提示浮层**；界面状态自身（临时行、欢迎态、选中高亮、计数变化）即为反馈。
3. 新建失败（如创建会话接口报错、保存草稿失败）仍按既有方式 `toast(errorText(e), "err")` 提示错误，不静默失败。
4. 既有欢迎区「已恢复上次未发送草稿」轻徽标保留；归档撤销提示、删除确认、移除项目提示、重命名/置顶/分叉等非新建类提示保持原样。

### 2.2 部分 B：底部预留、变更摘要基线与输入框浮层同宽（FEAT-010 / STORY-124）

1. **底部预留降低**：
   - 窄档（会话面板容器宽 `< 620px`，含 AI 侧栏 320–619px 与 390×844 视口）：`.chat-stats-slot` 高度 `58px → 44px`；`.chat-composer-wrap` 底部内边距 `10px → 8px`；卡片底边到面板底边合计 `68px → 52px`。
   - 宽档（`≥ 620px`，含宽屏 `≥ 900px` 与中档 620–899px）：`.chat-stats-slot` 保持 `36px`；`.chat-composer-wrap` 底部内边距 `10px → 8px`；合计 `46px → 44px`。
   - 窄档统计行压缩以在 `44px` 内完整容纳两行：窄档 `.chat-stat-btn` 有效值 `min-height: 20px; font-size: 10px; line-height: 14px; padding: 2px 4px`，`.chat-stats.cr074-stats` 行内 `gap: 1px 6px`；两行内容高 `≤ 41px`，不出现裁切、溢出或滚动条。必须消除基础规则覆盖窄档规则的问题（提高窄档规则选择器特异性或调整级联顺序）。
   - 槽位高度固定不变：统计空白预留态与完整／部分／零值态槽高一致，Composer 与会话区坐标不随统计数据出现而移动（保持 CR-182 稳定槽位原则）。
2. **变更摘要三段同一基线**：
   - `N个文件已更改`、`+M`、`-N` 位于同一行内格式化上下文，共享同一文字基线（实测基线偏差 `≤ 0.5px`），`+M -N` 不再略高于前面文字。
   - 触发器仍为 `height:24px` 的按钮（`display:inline-flex; align-items:center`），结构改为按钮内单个行内汇总容器（建议 `.chat-ws-changes-summary`，`display:inline`），三段均为 `display:inline` 并沿用 `10px/15px` 等宽字体给 `+M`／`-N`。
   - 文案 `N个文件已更改 +M -N`、`+` 绿色文字、`-` 红色文字、透明无背景色、`aria-label`／`data-testid` 可访问名称与既有行为不变；无变更时摘要隐藏不占宽；点击继续展开既有工作区变更浮层。
3. **输入框浮层与输入卡片同宽同左右边缘**：
   - 浮层锚定改为输入卡片容器 `.chat-composer-input`（新增 `position: relative`），`.chat-refpop` 水平定位改为 `left:0; right:0; width:auto`，垂直保持卡片上方展开并留出 `6px` 间隙（`bottom: calc(100% + 6px)` 相对 `.chat-composer-input`）。
   - 适用全部浮层：`+` 添加与指令（`.chat-addpop`）、`@` 引用、`/` 能力与指令。
   - 实测浮层 `left`／`right`／`width` 与 `.chat-composer` 卡片偏差均 `≤ 1px`，覆盖宽档、中档、窄档（372px AI 侧栏）与 390×844；开启／关闭浮层不改变消息区、卡片、统计槽位几何，不产生横向溢出。
   - 保持既有浮层交互：再次点击触发器关闭、外部点击关闭、`Escape` 关闭并回焦触发器、`aria-expanded` 与 `role="dialog"`／可访问名称完整；浮层内部列表滚动遵守 `UI-SCROLL-001`。

### 2.3 明确不包含

- 不改动输入卡片内部 textarea 的尺寸、内边距与工具栏；不改底部统计文案、口径、图标与数据来源。
- 不修改工作区变更数据的计算、Diff、Worktree 合并逻辑；不修改浮层内列表内容、搜索与选择语义。
- 不移除非新建类 toast（归档撤销、删除、置顶、重命名、分叉、移除项目等）；不删除创建失败错误提示。
- 不改 CR-210 欢迎态、只读项目标识、临时行与计数规则；不改 CR-182 宽档 `36px` 槽位、`+` 绿 `-` 红无底色与阅读列拖宽同步。
- 不修改旧设计稿（`chat-composer-cr182`、`chat-new-cr210`、`workspace-cr196`）以保留历史 hash 与验收证据；受影响部分由 `UI-CR212-v1` 替代并登记替代范围。
- 本次不进入正式软件编码、不打包、不替换便携版、不提交或发布。

## 3. 验收标准

- 部分 A（新建成功提醒，FEAT-011）：单源维护于 [STORY-021 AC-STORY-021-CR212-01～03](../Plan/Story/STORY-021-多会话历史与后台任务.md#cr-212新建-ai-会话不弹成功提醒2026-12-29仅需求设计)。
- 部分 B（底部预留、变更摘要基线、浮层同宽，FEAT-010）：单源维护于 [STORY-124 AC-STORY-124-CR212-01～07](../Plan/Story/STORY-124-AI会话布局与过程呈现优化.md#cr-212底部预留变更摘要基线与输入框浮层同宽2026-12-29仅需求设计)。

## 4. 确认、替代与变更记录

| 日期 | 编号 | 依据与影响 |
| --- | --- | --- |
| 2026-12-29 | CR-212 | 用户反馈四项问题并逐项确认口径：① 移除所有新建成功提醒（保留失败提示与草稿恢复徽标）；② 底部预留降到窄档 `52px`（`44px` 槽 + `8px` 内边距）、宽档 `44px`（`36px` 槽 + `8px` 内边距），窄栏统计行压缩；③ `+M -N` 与前置文字同一基线；④ `+`／`@`／`/` 浮层统一与输入卡片同宽同左右边缘。仅更新需求、UI 设计与设计验证；未授权编码，未改正式软件源码。局部替代 CR-201 默认项目新建提示、UI-CR196 新建成功提示、CR-182／UI-CR182-v1.3 窄栏 `58px` 与底部内边距 `10px`、CR-182 变更摘要排版结构、CR-116 输入区浮层锚点。 |
| 2026-12-29 | CR-212（编码授权） | 用户回复「授权编码」后，按 `AGENTS.md §7.2.1` 分两个 Feature 执行上下文落地：FEAT-011／STORY-021（部分 A）由主代理改 `WorkspaceHome.tsx` 移除默认项目新建成功 toast；FEAT-010／STORY-124（部分 B）由独立子代理改 `chat.css`、`stats-bar.css`、`workspace-changes.css`、`WorkspaceChangesBar.tsx`（底部预留、窄档统计级联修正、摘要行内基线、浮层锚定 `.chat-composer-input`）。隔离验证：部分 A 14/14、部分 B 82/82，均 0 页面异常；`npx vite build` exit 0；`npx tsc --noEmit` 因他人未提交的 `ChatPanel.tsx:2406` 既有类型错误失败（非本次改动，未代改）。详见 [REPORT-CR212-软件实现验证](../Test/REPORT-CR212-软件实现验证.md)。状态：已实现 · 隔离验证通过 · 待验收；未提交、未打包、未发布。 |