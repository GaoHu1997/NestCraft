# LLD-CR211：顶栏对象 Tab 直关释放、软件退出弹窗精简与关闭项目后台 AI 续跑实现方案

- 关联需求：[CR-211](../PRD/CR-211-顶栏Tab直关释放与软件退出精简弹窗及项目关闭AI续跑.md)
- 归属与单特性拆分（严格按 `AGENTS.md §7.2.1` 分两个独立 Feature 工作包执行）：
  - **工作包 A · `FEAT-001`（`STORY-061 AC-20～24`）**：顶栏对象 Tab 直接关闭并释放内存、软件退出精简弹窗。
  - **工作包 B · `FEAT-011`（`STORY-021 AC-CR211-01～04`）**：关闭项目后执行中 AI 会话后台继续与重开接回。
- UI 基准：[UI-CR211-v1](../UI/文档/UI-CR211-顶栏Tab直关释放与软件退出精简弹窗.md)
- DB 设计：不适用（本 CR 不新增表、不修改 SQLite 结构与迁移）。
- 滚动条义务（`UI-SCROLL-001` / [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)，700ms）：适用容器为顶栏溢出折叠下拉 `.nc-tabs-pop` / `.top-tabs-pop`（继续沿用共享透明/按需显隐机制，不新增常显样式）；软件退出精简弹窗正文为单行 14 字，无溢出滚动容器。

## 1. 当前实现与受影响模块

1. `src/store/app.tsx`：
   - 现有 `closeWindow(key)` 将窗口标记 `open: false` 并用 `trimColdClosedWindows` 保留最多 3 个 Warm 隐藏 DOM 实例；另提供 `discardWindow(key)` 真正从 `windows` 数组中移除并卸载组件。
   - 两者都会在 `server:` 时调用 `api.serverDisconnect(hostId)`，在 `database:` 时调用 `api.databaseSourceDisconnect(sourceId)`。
2. `src/App.tsx`：
   - 现有 `closingTab` 状态：顶栏标签 `×`（第 437 行）与折叠下拉 `onCloseTab`（第 481 行）都写入 `setClosingTab(window.key)`，触发第 575 行 `Modal title="关闭对象 Tab？"`（含「取消」「释放内存并关闭」「保留状态并关闭 Tab」三按钮）。
   - 第 576 行软件主窗口退出弹窗：`title="关闭栖造窗口？"`、长文案、按钮「取消，继续编辑」「确认退出」。
3. `src/modules/servers/Workbench.tsx`：
   - 监听 `windowOpen`（`windows.some(w => w.key === server:${hostId} && w.open !== false)`），用于在 Warm 模式下取消连接；当改为直接卸载 DOM 实例后，组件卸载也会清理挂载状态，同时若组件内 `useEffect` 在 unmount 时递增 `connectSeq` 或保持 `serverDisconnect` 由 `closeWindow` 触发，行为一致。
4. `src/modules/chat/ChatPanel.tsx`：
   - 挂载/卸载生命周期（第 1347～1357 行）：卸载只保存草稿、设 `mounted.current = false`，**不调用 `api.chatAbort`**。
   - 后台流式事件回执（`onEvent` / `finalize`）：通过 `mounted.current` 与 `viewing(...)` 守卫，卸载后不会对已卸载组件写入非法状态，且后端 `src-tauri/src/commands/chat.rs` 中 `tokio::spawn` 独立运行直到落盘消息与 `session.unread`。
   - **需加固缺口（工作包 B）**：
     - 缺口 1：挂载加载会话分页（`useEffect([scope])` 与 `applySessionPage` / `loadMoreSessions`）后，未对分页返回的会话批量同步 `api.chatStatus(s.id)`，导致重开项目时只有恰好自动选中的第 1 条会话会显示运行中，列表其余仍在后台执行的会话不显示运行态。
     - 缺口 2：恢复中轮询（第 2448～2490 行）检测到某后台会话 `!busy` 结束时：
       - 若为当前选中会话：刷新了消息与元信息，但未调用 `markRead`（已查看时清空后端刚写入的 `unread`）、未刷新 `refreshSessionStats`、未派发 `notifyChatSessionsChanged`；
       - 若为**非当前选中**的恢复中会话：仅把它从 `runningIds` 移除，未重新读取其最新 `meta`（标题与后端新写的 `unread` 未读点不会立刻更新到历史列表），也未派发 `notifyChatSessionsChanged`。

## 2. 工作包 A（FEAT-001）：顶栏对象 Tab 直关释放与软件退出精简弹窗

### 2.1 允许修改文件范围
- `src/store/app.tsx`
- `src/App.tsx`

### 2.2 详细改动
1. **`src/store/app.tsx`**：
   - 移除 `trimColdClosedWindows` 与 `open: false` 后台 Warm 保活逻辑。
   - `closeWindow(key)` 直接执行「断开连接（`server:` / `database:`）+ 从 `windows` 数组中彻底移除该项（立即卸载对应 DOM/React 实例，不保留内存）+ 若关闭的是当前激活窗口则回 `home`，否则保持当前激活窗口」。
   - 为避免破坏外部类型签名，`discardWindow` 可直接复用同一 `closeWindow` 逻辑（或直接指向 `closeWindow`），所有关闭路径语义完全一致。
   - `go` / `openObject` 不再调用 `trimColdClosedWindows`（因为不再存在 `open: false` 后台缓存窗口）。
2. **`src/App.tsx`**：
   - 删除 `closingTab` 状态与第 575 行 `关闭对象 Tab？` 确认弹窗。
   - 顶栏标签关闭按钮（第 437 行）与溢出折叠下拉 `onCloseTab`（第 481 行）直接调用 `closeWindow(window.key)` / `closeWindow(key)`。
   - 精简第 576 行主窗口关闭弹窗：
     - `title="退出栖造？"`
     - `width={380}`
     - 正文：`<p>退出将结束所有运行中的任务。</p>`
     - 按钮：`<button className="btn" onClick={() => void chrome.cancelClose()}>取消</button>` + `<button className="btn danger" onClick={() => void chrome.confirmClose()}>退出</button>`
     - 保留 `{chrome.error && <p role="alert">{chrome.error}</p>}`。

### 2.3 明确不改边界
- 不改 `src/modules/editor/index.tsx`（编码未保存文件关闭确认）。
- 不改 `src/modules/office/OfficeViewer.tsx`（办公文档未保存关闭确认）。
- 不改 `src/dbkit/core/App.ts` / `src/dbkit/core/ManualTransactions.ts` / `src/modules/database/index.tsx`（数据库内部未保存 SQL 与未提交事务保护）。
- 不改 `src/store/window-chrome.ts` 与 Rust `window_confirm_close` / `window_cancel_close` 协议。

## 3. 工作包 B（FEAT-011）：关闭项目后执行中 AI 会话后台续跑与重开接回

### 3.1 允许修改文件范围
- `src/modules/chat/ChatPanel.tsx`

### 3.2 详细改动
1. **列表加载同步后台运行状态**：
   - 新增辅助函数 `syncRunningStatuses(items: SessionMeta[], targetScope: string, reqToken?: number)`：并发查询 `api.chatStatus(s.id)`（单个查询异常兜底返回 `false`），在不覆盖当前组件内尚未结束的本地流式 `turns.current` 的前提下，将后端正在运行的 `sessionId` 合入 `runningIds`，并将已停止且无本地活跃流的会话从 `runningIds` 剔除。
   - 在 `ChatPanel` 初始挂载加载会话列表（`useEffect([scope])`）、`applySessionPage` 以及 `loadMoreSessions` 拿到会话条目后调用 `syncRunningStatuses`。
   - 效果：关闭项目 Tab 卸载后重开项目，哪怕后台运行中的是列表里第 2、3 条而非第 1 条会话，历史列表与当前会话视图都能在挂载首屏立即准确标出运行中状态。
2. **恢复中后台会话结束时的完整同步**：
   - 在恢复态轮询 `useEffect([runningIds, scope])` 中，当 `!busy` 检测到原后台会话已结束：
     - 读取 `readSessionSnapshot(sid)` 获取后端最新 `meta`（含新生成的标题与后端写入的 `unread` 状态），更新列表行 `updateSessionRow(...)`；
     - 若用户此时正查看该会话（`selected()`）：更新消息、刷新独立统计 `refreshSessionStats(sid, scope)`、调用 `markRead(meta, scope)` 清空刚产生的未读（避免切走反弹）；
     - 无论是否当前选中，都派发 `notifyChatSessionsChanged({ projectId: props.projectId, sessionId: sid })`，确保工作区多项目会话树与其余视图即时同步完成态与未读点。
3. **卸载零中止保证**：
   - 复核 `ChatPanel` 全部 cleanup（`useEffect` return）：确保卸载时只保存草稿、清理监听器和定时器，绝对不调用 `api.chatAbort`。
   - 复核 `finalize` 与 `onEvent`：即使 `ChatPanel` 已卸载（`mounted.current === false`），后台尚未解绑的旧回调若收到事件也能安全跳过 UI 更新，不抛异常、不影响后端持久化。

## 4. 验证计划

1. **设计验证（先于编码）**：
   - 更新 `docs/UI/workbench-v4/core.js`、`docs/UI/workbench-v4/main.js`、`docs/UI/database-cr184/v30/index.html` 与设计文档 `docs/UI/文档/UI-CR211-顶栏Tab直关释放与软件退出精简弹窗.md`、`docs/UI/文档/设计资源索引.html`。
   - 运行专项设计验证脚本 `scripts/verify-cr211-design.mjs`（Edge headless）：验证顶栏标签直关无弹窗、折叠下拉内直关无弹窗、数据源标签直关无弹窗、主窗口退出弹窗精简标题/正文/按钮、浅深主题、1440×900 & 390×844、以及折叠下拉 `UI-SCROLL-001` 滚动三态，产出截图与 JSON。
2. **软件验证（编码后）**：
   - `npx tsc --noEmit` 与 `npm run build` 通过；
   - 运行专项隔离软件验证 `scripts/verify-cr211-software.mjs`（esbuild 打包真实 `App`、`AppProvider`、`TopWindowTabsDropdown`、`ChatPanel`、`DbKitPage` + 真实 CSS + 合成 IPC）：
     - 覆盖 FEAT-001：打开项目／知识库／服务器／数据源标签，点击顶栏 `×` 与折叠下拉 `×` 均**不弹弹窗**、DOM 实例立即卸载（无隐藏 `.nc-window-pane` 残留）、激活项回首页／非激活项保当前页、服务器与数据源关闭分别触发断连；点击右上角窗口关闭按钮弹出「退出栖造？」／「退出将结束所有运行中的任务。」／「取消」「退出」，取消与退出均正常生效；浅／深主题与窄屏截图；
     - 覆盖 FEAT-011：在项目标签内启动 AI 会话（设为运行中），直接关闭项目标签卸载 `ProjectWindow`／`ChatPanel`，验证 `chat_abort` 调用次数为 **0**、后端任务继续保持运行、在卸载期间模拟后台运行并产出回复且无页面异常；分别验证「后台仍在运行时重开项目（包含非首个会话运行中）立即接回运行态与停止按钮」以及「后台在项目关闭后自然结束，重开项目／轮询后准确读取回复、清除运行态并同步未读与标题」。
   - 与设计截图做同条件成对对照并记录未验证项（真实 Tauri／WebView2 桌面整窗、真实 Rust 后端进程退出、用户目视验收）。

## 5. 实际实现与验证结果

- 设计验证：`node scripts/verify-cr211-design.mjs` **14/14、0 页面异常、5 图**（`docs/Test/cr211-design-results.json`）。
- 软件实现落位：
  - `src/store/app.tsx`：删除 `trimColdClosedWindows` 与 `open: false` Warm 保活；`closeWindow` 直接移除并卸载对象窗口并保留 `server:`/`database:` 断连；`discardWindow` 指向同一实现。
  - `src/App.tsx`：删除 `closingTab` 与「关闭对象 Tab？」确认框，顶栏标签及溢出折叠下拉直接调用 `closeWindow`；主窗口退出弹窗精简为「退出栖造？」／「退出将结束所有运行中的任务。」／「取消」「退出」（保留 `chrome.error` 提示）。
  - `src/modules/chat/ChatPanel.tsx`：新增 `syncRunningStatuses`（挂载分页、搜索与翻页时并发同步所有已加载会话的 `api.chatStatus`；若原运行中且刚结束的会话正被查看，补拉终态消息与统计）；恢复态轮询结束时刷新终态消息、最新元信息（标题与未读）、统计与 `markRead`，并派发 `notifyChatSessionsChanged` 通知跨入口；验证期间修复了 React 18 自动批处理下 `setRunningIds` 更新函数内收集完成会话为空导致漏拉终态消息的缺陷。
- 软件隔离验证：`node scripts/verify-cr211-software.mjs` **19/19、0 页面异常、4 图**（`docs/Test/cr211-software-results.json`）；`npx tsc --noEmit` 与 `npx vite build` 通过。
- 未验证：真实 Tauri／WebView2 原生窗口关闭事件、真实 CLI/平台主代理跨关闭后台续跑与用户验收未执行。详见 [REPORT-CR211](../Test/REPORT-CR211-顶栏Tab直关与关闭项目AI续跑验证.md)。

