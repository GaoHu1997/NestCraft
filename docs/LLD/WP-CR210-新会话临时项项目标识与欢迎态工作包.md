# WP-CR210：新会话临时项、顶栏全项目只读标识与简洁欢迎态实现工作包

- 授权依据：2026-12-28 用户明确回复「授权编码」。
- 需求与方案：[CR-210](../PRD/CR-210-新会话临时项项目标识与空会话欢迎态.md) · [LLD-CR210](LLD-CR210-新会话临时项项目标识与空会话欢迎态实现方案.md)
- 设计基准：[UI-CR210-v1.1](../UI/文档/UI-CR210-新会话临时项项目标识与空会话欢迎态设计.md)（唯一原型 [仿真原型UI.html?design=chat-new-cr210](../UI/仿真原型UI.html?design=chat-new-cr210)，设计验证 29/29、0 页面异常、10 图；index `04A54C50…8B36955`、css `CFA55A8E…44E1D11`、js `28A3D016…E8BA35C`）
- 滚动条义务：`UI-SCROLL-001`（采用 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)，700ms）
  - 适用容器：工作区树 `.ws-tree-scroll`、项目 AI 工作台与侧栏历史列表 `.chat-history-list`、中间消息/欢迎区 `.chat-msgs`、多行输入框 `textarea.chat-ta`；
  - 要求：沿用既有全局按需滚动实现（`src/components/scrollbar.ts`），不新增常显或悬停唤醒，不改内容宽度、不丢输入焦点与选区；隔离软件验证使用真实 `page.mouse.wheel`（禁用 `--hide-scrollbars`）采集三态与嵌套隔离证据。
- 数据设计：DB 不适用（沿用 [DB-CR200](../DB/DB-CR200-项目新会话草稿数据设计.md)，不改表结构与后端命令）。

## 1. 分特性义务清单

### 工作包 A（FEAT-011 / STORY-021 AC-STORY-021-CR210-01～05，联动 FEAT-021 / STORY-251）

- 允许修改文件：
  - `src/modules/chat/ChatPanel.tsx`（扩展 `ChatController.draftHasContent`、`SessionHistory` 传 `draftRow`）
  - `src/modules/chat/HistoryBody.tsx`（新增 `draftInsertionIndex`、`draftRow` 临时行渲染）
  - `src/modules/chat/SessionList.tsx`、`src/modules/chat/SessionHistory.tsx`、`src/modules/chat/history-shared.css`、`src/modules/chat/chat.css`
  - `src/modules/workbench/Workbench.tsx`（透传 `draftRow` 至 `SessionHistoryList`）
  - `src/modules/workspace/WorkspaceHome.tsx`、`src/modules/workspace/workspace.css`（工作区树渲染临时「新会话」行）
- 关键约束：临时行排在置顶会话之后、非置顶第一；不落库、不计数、无灰点、无行操作菜单；搜索有关键字时不插入；空项目替代空提示；切走立即消失；发送首条原地转正式会话。

### 工作包 B（FEAT-010 / STORY-124 AC-STORY-124-CR210-01～07）

- 允许修改文件：
  - `src/modules/chat/ChatWelcome.tsx`（新增简洁居中欢迎组件，无快捷提示卡片）
  - `src/modules/chat/ComposerHat.tsx`、`src/modules/chat/composer-hat.css`（全项目只读项目标识，编码 Git 在本地/工作树右侧，默认/办公/非 Git 同样渲染顶栏）
  - `src/modules/chat/Composer.tsx`（区分工作树模式与仅项目标识的顶栏，保持办公/编码既有占位文案）
  - `src/modules/chat/ChatPanel.tsx`（新增 `projectInfo` prop、`draftRestored` 状态、接入 `ChatWelcome` 与 `ComposerHat` `projectTag`）
  - `src/modules/chat/MessageList.tsx`、`src/modules/chat/chat.css`（零消息非只读空态复用 `ChatWelcome`；只读子智能体空态不变）
  - `src/App.tsx`、`src/modules/workspace/WorkspaceHome.tsx`（向 `ChatPanel` 透传 `projectInfo`）

## 2. 验证与不改范围

- 验证：`npx tsc --noEmit`、`npm run build`、同步更新 `scripts/verify-cr200-software.mjs` 与新增 `scripts/verify-cr210-software.mjs`（覆盖全部 12 条 AC、浅/深主题、1440×900/1100×700/390×844、`UI-SCROLL-001` 真实滚轮动态与设计/软件同条件对照截图）。
- 明确不改：Rust 后端、SQLite 数据库/迁移、打包/发布/便携版替换、依赖清单。
