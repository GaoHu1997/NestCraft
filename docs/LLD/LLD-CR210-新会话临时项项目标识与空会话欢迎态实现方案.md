# LLD-CR210：新会话临时列表项、消息框项目标识与空会话欢迎态实现方案

- 关联需求：[CR-210](../PRD/CR-210-新会话临时项项目标识与空会话欢迎态.md)
- 关联 Story 与 AC：
  - FEAT-011／[STORY-021 AC-STORY-021-CR210-01～05](../Plan/Story/STORY-021-多会话历史与后台任务.md#cr-210新会话临时列表项2026-12-28仅需求设计)（联动 FEAT-021／[STORY-251](../Plan/Story/STORY-251-工作区多项目会话树.md#cr-210工作区临时新会话行联动2026-12-28仅需求设计)）
  - FEAT-010／[STORY-124 AC-STORY-124-CR210-01～07](../Plan/Story/STORY-124-AI会话布局与过程呈现优化.md#cr-210消息框项目标识与空会话区欢迎态2026-12-28仅需求设计)
- 视觉基准：[UI-CR210-v1](../UI/文档/UI-CR210-新会话临时项项目标识与空会话欢迎态设计.md)（唯一原型 [仿真原型UI.html?design=chat-new-cr210](../UI/仿真原型UI.html?design=chat-new-cr210)）
- 滚动义务：`UI-SCROLL-001`（采用 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)，700ms）
- 数据设计：**DB 不适用**——本方案不新增表、不修改表结构或持久化契约，完全复用 [DB-CR200](../DB/DB-CR200-项目新会话草稿数据设计.md)（`setting_default` 中的 `project-draft:<projectId>` 与 `migration.cr200.v2`）。
- 状态：**方案设计中（仅需求与设计阶段，未授权正式编码）**。

## 1. 当前实现与受影响模块

1. **草稿态左侧列表反馈缺失**：
   - `src/modules/chat/ChatPanel.tsx`：草稿态通过 `draftView`（即 `ordinaryProjectDraft && !cur && (projectDraft !== null || emptyProjectDraftView)`）控制，并通过 `ChatController.draftActive` 暴露给宿主，但 `SessionHistoryList`／`SessionHistory`／`HistoryBody.tsx` 并未接收 `draftActive` 或渲染临时草稿行；
   - `src/modules/workspace/WorkspaceHome.tsx`：第 345 行在 `controller?.draftActive` 为真时只清空 `selectedSessionId`，`renderGroup()` 仅遍历已持久化的 `sessionsByProject[project.id]`，因此在工作区点击项目 `+` 后左侧树既没有临时条目也没有选中反馈，甚至空项目仍停留「暂无会话，点击项目右侧 + 新建会话」。
2. **输入区顶部项目标识缺失**：
   - `src/modules/chat/ComposerHat.tsx`：第 40 行 `if (!supported) return null;`，只有编码 Git 项目才渲染 `.chat-workspace`，且只含「本地 / 工作树」按钮、变更摘要槽与 Git 分支；`ChatPanel` 也未向 `Composer`／`ComposerHat` 传入项目展示元信息（项目名、项目类型、完整路径、是否默认项目）。
3. **空会话欢迎区**：
   - `src/modules/chat/ChatPanel.tsx` 第 2852–2861 行渲染 `data-chat-draft-welcome`，内含气泡图标 +「开始一个新会话」+ 两段草稿机制说明文字；
   - `src/modules/chat/MessageList.tsx` 第 1091–1103 行对 `msgs.length === 0` 渲染静态「开始新的对话」占位。

## 2. 选定方案与核心契约

### 2.1 部分 A：左侧临时「新会话」行（纯视图投影，不落库）

1. **扩展只读投影信号（`ChatController`）**：
   - 在 `ChatController` 增加 `draftHasContent: boolean`（`Boolean(draft.trim() || hasComposerDraftExtras(`${scope}:new`))`），与既有 `draftActive: boolean` 组成完整草稿视图信号；
   - 保持 `sessions`、`total`、`currentId: null` 语义不变，确保所有计数、分页、归档统计和 `session` 表均不被污染。
2. **统一插入位计算纯函数**：
   - 新增小型共享辅助函数 `draftInsertionIndex(items: Pick<SessionMeta, "pinnedAt">[]): number`，返回第一个 `(item.pinnedAt ?? 0) <= 0` 的索引（若全为置顶则返回 `items.length`），保证工作区树与项目历史对「置顶之后、非置顶第一」的排位完全一致。
3. **项目 AI 工作台与 AI 侧栏历史（`HistoryBody.tsx` / `SessionList.tsx` / `SessionHistory.tsx` / `Workbench.tsx`）**：
   - `HistoryBodyProps` 新增可选属性 `draftRow?: { active: boolean; hasContent: boolean } | null`；
   - 仅当 `draftRow?.active && !props.keyword.trim() && props.loading !== "first"` 时，在 `draftInsertionIndex(props.items)` 处渲染一条 `.chat-hist-item.chat-hist-draft.active`（`data-history-draft="true"`、`aria-current="true"`）：
     - 状态位沿用空占位 `.chat-hist-mark`（无灰点，遵守 CR-202）；
     - 标题行「新会话」+ 轻量 `.chat-hist-draft-pill`「草稿」；
     - 副行依据 `draftRow.hasContent` 显示「草稿已暂存 · 未发送」或「未发送 · 离开不保留」；
     - 不渲染 `.chat-hist-menu-wrap`（无「…」菜单、无重命名、无删除）；点击它不触发 `onSwitch`（保持当前草稿态）。
   - `HistoryHeader` 的 `count` 继续直接用 `${props.items.length} / ${props.total}`，零变化；若项目原本 `items.length === 0`，存在 `draftRow?.active` 时不渲染「暂无历史会话」。
4. **工作区多项目会话树（`WorkspaceHome.tsx` / `workspace.css`）**：
   - 当 `!q && chatProject && controllerProjectRef.current === chatProject.id && controller?.draftActive` 时，记录 `draftProjectId = chatProject.id`；
   - 点击项目行 `+`（`createInProject(projectId)`）时，若该项目在 `collapsed` 集合中则自动移除以展开项目组；
   - 在 `renderGroup()` 中，当 `project.id === draftProjectId` 时：
     - 在 `shown` 的 `draftInsertionIndex(shown)` 位置插入临时节点 `.ws-sess.ws-sess-draft.active`（`data-ws-draft="true"`、`data-project={project.id}`、`aria-current="true"`）；
     - 沿用 v1.1 缩进（引导线与正文标题严格对齐普通会话行）、CR-202 无灰点、无 `.ws-sess-actions` / `.ws-row-menu`；
     - 若项目原本 `all.length === 0`，展示该临时行并隐藏「暂无会话，点击项目右侧 + 新建会话」；
     - 临时行不占用 5 条折叠配额（仍显示至多 5 条正式会话 + 1 条临时行，避免挤掉用户最近第 5 条历史）。
   - 切走正式会话或切到另一项目新建时，`draftActive` 变为 `false` 或 `chatProjectId` 切换，原项目临时行立即消失；发送首条消息提升成功后，`draftActive` 变为 `false` 且新正式会话出现在 `sessionsByProject[projectId]` 的同一索引（置顶之后非置顶第一）并成为 `selectedSessionId`，视觉位置平滑衔接。

### 2.2 部分 B：消息框顶部全项目只读项目标识

1. **项目展示元数据透传**：
   - `ChatPanelProps` 新增可选只读字段 `projectInfo?: { id: string; name: string; kind: "code" | "work"; rootUri?: string; isDefault?: boolean } | null`；
   - 工作区（`WorkspaceHome.tsx`）直接从 `chatProject` 传入；项目窗口（`App.tsx` / `ProjectWindow`）直接从 `project` 对象传入；若调用方仅传 `projectId` 未传 `projectInfo`，可保底不伪造名称（不新增异步阻塞请求）。
2. **`ComposerHat.tsx` 改造**：
   - 将原 `if (!supported) return null;` 改为 `const hasProjectTag = Boolean(props.projectTag?.name); if (!supported && !hasProjectTag) return null;`；
   - 左侧新增 `.chat-workspace-leading` 容器：
     - 若 `supported` 为真，渲染既有「本地 / 工作树」按钮；
     - 若 `hasProjectTag` 为真，紧随其后（两者同时存在时中间放 1px×12px 细竖分隔 `.chat-workspace-sep`）渲染只读 `<span className="chat-workspace-project" ...>`：
       - 图标：默认项目用 `sparkles`（主色），办公项目用 `folder`（`--fic-project-work` 琥珀色），编码项目用 `folder`（`--fic-project-code` 蓝色）；
       - 文本：`.chat-workspace-project-name` 单行省略；默认项目附轻量 `.chat-workspace-project-tag`「默认」；
       - `title` 与 `aria-label`：`当前项目：${name}${pathHint ? ` · ${pathHint}` : ""}`，默认项目路径说明为 `data/default-project`。
   - 右侧 `.chat-workspace-detail` 仅在有工作区状态、CR-182 变更摘要或 Git 分支时展示；默认项目/办公项目/非 Git 项目右侧留白干净。
   - **样式兼容**：`Composer.tsx` 保持 `workspaceComposer` 对输入框圆角/工具栏的既有判断，避免非 Git 项目因渲染 `.chat-workspace` 意外改变原有办公输入框占位文案（占位仍按 `props.office` 优先判断）。

### 2.3 部分 C：未开始会话区居中欢迎视图

1. **独立展示组件 `ChatWelcome.tsx`（复用范围明确）**：
   - 封装纯展示组件 `ChatWelcome`，供 `ChatPanel.tsx`（草稿态 `draftView`）与 `MessageList.tsx`（非只读零消息空态）共用，保持单一视觉标准；只读子智能体空态保持既有「暂无过程记录」分支不变。
   - 组件入参：`projectInfo`、`restoredDraft: boolean`、`office?: boolean`（不再包含快捷提示数据或回填回调）。
2. **结构与交互**：
   - **容器**：位于消息滚动区 `.chat-msgs` 内居中显示（`margin: auto` 使内容不足一屏时垂直居中，矮视口溢出时自动顶对齐可顺畅滚动，不裁切顶部元素，且配合 `UI-SCROLL-001`）；
   - **品牌砖**：44×44px 圆角轻底砖内嵌 `/brand/logo-sail.png`（设计原型中为同构青绿帆船内联 SVG，确保离线文件直开清晰不破图）；
   - **时段问候**：根据本地小时计算 6 档问候语，并用一次性边界定时器在跨时段自动刷新（避免每秒轮询）；
   - **项目上下文副行**：单行清晰呈现「项目类型 · 项目名 · 一句话场景提示」；若 `restoredDraft === true`，同层展示轻胶囊「已恢复上次未发送草稿」；
   - **能力轻提示行**：上下文下方一行低对比说明「输入 `/` 调用技能与工具 · 输入 `@` 引用文件、知识库或历史会话 · 粘贴或拖入图片」；**不渲染任何快捷提示或推荐卡片**。

## 3. 复用机制与边界取舍

- **不新建第二套草稿/会话状态**：临时行完全由 `ChatController.draftActive` + `draftHasContent` 派生，后端 `chat_cr200.rs`、`chat.rs` 与 SQLite 零改动，避免再次引入「空白会话落库残留」的历史缺陷。
- **输入框保持底部停靠而非页面居中**：遵循用户确认的布局口径，也完整保留 CR-116 阅读列拖宽把手、CR-182 底部统计预留槽与工作区变更向上浮层的几何稳定，零回归风险。
- **空会话欢迎区保持极简安静**：按用户指令不放按项目类型区分的快捷提示卡片，只保留品牌轻标识、时段问候、单行项目上下文与 `/ @` 轻提示，减少视觉干扰。

## 4. 后续编码拆分与验证规划（待另行编码授权）

正式编码授权后，按 AGENTS §7.2.1 拆为两个单特性执行会话，互不跨 Feature 混写：

1. **会话 1（FEAT-011 / STORY-021，含 FEAT-021 / STORY-251 联动工作包）**：
   - 文件：`src/modules/chat/ChatPanel.tsx`（扩展 `draftHasContent`）、`src/modules/chat/HistoryBody.tsx`、`src/modules/chat/SessionList.tsx`、`src/modules/chat/SessionHistory.tsx`、`src/modules/chat/history-shared.css`、`src/modules/workbench/Workbench.tsx`、`src/modules/workspace/WorkspaceHome.tsx`、`src/modules/workspace/workspace.css`。
   - 回归：`scripts/verify-cr200-software.mjs` 同步更新（适配临时行可见/切走消失断言，保留不落库/不计数/恢复/提升断言）。
2. **会话 2（FEAT-010 / STORY-124）**：
   - 文件：`src/modules/chat/ChatWelcome.tsx`（新增）、`src/modules/chat/ComposerHat.tsx`、`src/modules/chat/composer-hat.css`、`src/modules/chat/Composer.tsx`、`src/modules/chat/ChatPanel.tsx`（仅接 `projectInfo` 与 `ChatWelcome`）、`src/modules/chat/MessageList.tsx`、`src/modules/chat/chat.css`、`src/App.tsx`（传递 `projectInfo`）、`src/modules/workspace/WorkspaceHome.tsx`（传递 `projectInfo`）。
   - 验证：新增隔离软件组件测试 + 设计/软件成对截图对照 + `UI-SCROLL-001` 真实滚轮三态动态证据。

## 5. 未决项与风险

- 当前本方案处于**需求与设计阶段**，无阻断设计评审的未决项；
- 编码阶段需注意 `ChatPanel.tsx` 同时涉及会话 1 与会话 2 的少量接口衔接，应按顺序合并（先会话 1 再会话 2），避免并行改同一文件引发冲突。
