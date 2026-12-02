# LLD-CR127：会话最终失败提示中性状态条

- 日期／负责人：2026-12-02／主代理。
- 关联：[CR-127](../PRD/CR-127-会话最终失败提示样式.md)／[UI-CR127-v2](../UI/文档/UI-CR127-失败提示样式评审.md)／[STORY-062 CR-127 增量](../Plan/Story/STORY-062-会话答复呈现与文件定位.md#cr-127最终失败提示中性状态条2026-12-02)。
- 授权：用户于 2026-12-02 在 CR-127 设计确认后明确回复「授权编码」。本次允许修改下述正式源码、测试与文档，不扩展到重试策略、错误分类或其他消息状态。

## 1. 现状与问题

| 位置 | 现状 | 本 CR 要解决的问题 |
| --- | --- | --- |
| `src/modules/chat/MessageList.tsx` `MessageRow` 的 `role === "error"` 分支 | 使用 `.chat-card.error` 铺满 `--danger-bg`，整段正文使用 `--danger-deep`，并可选渲染「重试」按钮 | 改为中性状态条；失败色只用于短图标；移除重试按钮 |
| `src/modules/chat/chat.css` | `.chat-card.error` 定义粉底、红字和重试动作空间 | 以 `UI-CR127-v2` 的中性层级、`>` 开关和详情区替换 |
| `ChatPanel.tsx` `finalize()` | 失败消息只写摘要 `content`，没有原始错误详情 | 允许事件与消息携带可选、已脱敏的 `errorDetail` |
| `src-tauri/src/commands/chat.rs` `failure_turn()` / `persist_failure_with_conn()` | `error` 事件与 `metaJson` 无原始详情；摘要文案仍引导「重试」 | 事件、持久化消息都带可选脱敏详情；新摘要改为「重新发送」 |
| `chatErrors.ts` | 只有终态错误去重与提升逻辑 | 增加错误视图解析、技术字段提取与前端二次脱敏 |

失败触发条件、轮次身份、部分正文保存、会话历史与 CR-102 流式重连均不变。

## 2. 选定方案

### 2.1 视觉与交互

1. 默认显示中性状态条：左侧失败图标、标题「请求未完成」、摘要原因和右侧无边框 `>`。
2. 停止消息标题为「已停止生成」，不把主动停止冒充上游失败。
3. 不渲染重试、复制或其他动作按钮；`onRetryTurn` 兼容入口保留，但不再进入最终失败 DOM。
4. `>` 使用原生 `<button>`，具备 `aria-expanded`、`aria-controls`、随状态切换的 `aria-label` 和可见焦点。
5. 详情默认 `hidden`；展开后显示原始错误和真实存在的 HTTP、错误类型、请求路径、request id；再次点击收起。
6. 详情 `pre` 最大高度 128px，使用 `overflow: auto` 和共享滚动条按需显隐机制。

### 2.2 数据字段与回退

`error` 事件与失败消息新增可选 `detail` / `errorDetail`：

- 后端只把 `StreamFailure.stderr` 脱敏后作为详情；没有 stderr 时不生成该字段。
- 持久化仅扩展现有 `metaJson`：`errorDetail` 为可选字符串，不新增表、列或迁移。
- 前端即时失败消息使用事件 `detail`；历史快照与重启回读使用 `metaJson.errorDetail`。
- 旧消息没有 `errorDetail` 时，详情回退到 `content`；摘要仍使用 `content`。
- `presentTerminalError()` 从摘要与真实详情中解析 HTTP、类型、路径、request id；缺失字段返回 `null`，界面隐藏对应标签，不造数。
- 前端和后端均执行脱敏：Bearer、`sk-`、常见 key/token 赋值、URL 用户凭据与 ANSI 控制序列不进入界面或消息库。
- 历史摘要中的「后重试／稍后重试」仅在终态展示层改为「重新发送」；自动重连等过程文案中的「自动重试」不被误改。

### 2.3 服务端文案

`cli_failure_message()` 的两条行动引导改为：

- 「模型服务拒绝了本次请求，请检查模型配置后重新发送。」
- 「模型服务暂时限流，请稍后重新发送。」

鉴权失败与通用 CLI 文案不变。

## 3. 影响文件

| 文件 | 改动 |
| --- | --- |
| `src/modules/chat/chatErrors.ts` | 终态错误视图、技术字段解析、摘要归一化、前端脱敏 |
| `src/modules/chat/MessageList.tsx` | `errorDetail` 映射、`useId` / 展开状态、中性状态条 DOM |
| `src/modules/chat/chat.css` | 状态条、`>`、详情元信息、详情滚动样式 |
| `src/modules/chat/ChatPanel.tsx` | `finalize()` 接收并写入可选脱敏详情 |
| `src/api/index.ts` | `error` 事件增加可选 `detail` |
| `src-tauri/src/commands/chat.rs` | 失败事件与 `metaJson` 详情、脱敏、文案与单元测试 |
| `scripts/cr102-retry-line.mjs` | 终态断言从「重试按钮」改为「中性状态条无重试」 |
| `scripts/cr127-error-presentation.mjs` | 新增字段解析、脱敏、缺失字段与静态结构回归 |
| `scripts/cr127-harness.tsx`／`cr127-harness.html` | 真实 `MessageList` ＋ `chat.css` 组件挂载页，仅用于定向验证与截图 |
| `scripts/cr127-app-shots.mjs` | Edge CDP 驱动折叠／展开、宽窄／浅深、焦点与详情滚动检查 |
| 设计／测试／需求文档 | 同步实现状态、验证证据与未验项 |

不改：错误触发条件、重试策略、数据库结构、CR-102 自动重连行、其他消息角色、权限与网络协议。

## 4. UI-SCROLL-001 义务

- 采用 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)／[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)，停止窗口 700ms。
- 受影响滚动区域：消息流本身、展开后的 `.chat-error-strip-detail pre`。
- 初始隐藏；实际滚动时仅目标容器显示；连续滚动重置计时；停止 700ms 后隐藏；悬停／聚焦不单独唤醒。
- 不通过 `overflow:hidden`、测试专用隐藏样式、改变正文宽度或重建消息实现显隐；展开态不重建消息、不清空草稿或选区。

## 5. 验证计划

1. `npx tsc --noEmit`。
2. `node scripts/cr102-retry-line.mjs`（CR-102 回归与终态新结构）。
3. `node scripts/cr127-error-presentation.mjs`（解析、脱敏、缺失字段、停止标题、无重试、ARIA 静态结构）。
4. `cargo test cr127 --lib`（事件可选详情、脱敏、服务端文案）。
5. `npx vite build --outDir docs/tmp/cr127-build`（避免覆盖其他任务的 `src-tauri/dist`）。
6. 真实 `MessageList` ＋ CSS 浏览器挂载：浅／深、宽屏／390px、折叠／展开；验证 `aria-expanded`、焦点、详情滚动与 `UI-SCROLL-001` 动态序列。
7. 与 `UI-CR127-v2` 同条件成对截图；未验证真实 Tauri WebView2、真实上游失败与安装包更新时如实保留未验状态。

## 6. 风险与边界

- CLI stderr 结构不稳定：技术字段只做宽容解析，缺失时只保留摘要与原始详情，不影响状态条可用性。
- 脱敏是模式匹配防线，不能证明所有未知密钥格式都被覆盖；因此只取 stderr、截断 16K 字符，并禁止展示请求头全文。
- 历史已保存的旧消息没有原始详情，本次只提供摘要回退；不重新解析、修改或伪造历史内容。
- 当前消息展开状态是渲染实例内瞬时状态，不写入数据库；刷新或切换会话后恢复折叠。
- 无重试按钮是本次明确交互决定；重新发送仍由用户通过输入区完成。

## 7. 实现记录

| 时间 | 结果 |
| --- | --- |
| 2026-12-02 | 用户回复「授权编码」后进入实现。 |
| 2026-12-02 | 前端：`chatErrors.ts` 增加终态视图、摘要归一化、技术字段宽容解析与脱敏；`MessageList.tsx` 改为中性状态条、无重试按钮、`>` 原生按钮与默认折叠详情；`chat.css` 增加状态条、详情元信息与 128px 自身滚动区。 |
| 2026-12-02 | 后端：`chat.rs` 将 CLI 终态原文优先、stderr 回退作为可选 `detail`，脱敏并截断 16K；失败消息 `metaJson.errorDetail` 可选扩展，无表结构迁移；失败摘要改为「重新发送」。 |
| 2026-12-02 | 验证：`npx tsc --noEmit` 通过；CR-102 回归 7/7；CR-127 定向 6/6；`cargo check --lib` 通过；Vite 构建通过；真实组件挂载 44 项断言通过，覆盖浅／深、1440／390、折叠／展开、ARIA、无横向溢出、详情滚动及悬停／聚焦不唤醒。 |
| 2026-12-02 | 未完成：`cargo test cr127 --lib` 在本机 MSVC `link.exe` 生成测试二进制阶段长时间无输出，未取得运行结果，不记为通过；真实 Tauri WebView2、真实上游失败、系统输入法与安装包更新未验。 |

完整命令、截图、设计／软件对照与未验项见 [REPORT-CR127](../Test/REPORT-CR127-最终失败提示中性状态条实现验证.md)。
