# UI-CR202-v1.1：已读会话不显示灰点，点击打开未读会话立即消失

- 状态：**已授权编码（CR-202 2026-12-25；BUG-069 2026-12-28）**；可操作设计已升级至 `UI-CR202-v1.1` 并通过设计验证 **23/23、0 页面错误、5 图**；正式软件已按 BUG-069 完成修复并通过隔离软件验证 **44/44、0 页面错误**（见 [REPORT-BUG069](../../Test/REPORT-BUG069-工作台已读会话未读点即时消失验证.md)）；待用户验收。
- 关联需求：[CR-202](../../PRD/CR-202-已读会话不显示灰点仅未读显示状态点.md)、[BUG-069](../../PRD/BUG-069-工作台已读会话未读点延迟消失.md)；验收标准单源：[STORY-251 AC-CR202-01～04](../../Plan/Story/STORY-251-工作区多项目会话树.md#cr-202已读不显示灰点仅未读显示状态点2026-12-25)／[AC-BUG069-01～05](../../Plan/Story/STORY-251-工作区多项目会话树.md#bug-069点击打开未读会话后小圆点立即消失2026-12-28授权编码)。前序：[CR-065](UI-CR065-会话历史状态标识与行操作.md)（历史列表未读双圈规则）、[CR-196](UI-CR196-主菜单折叠与工作区会话管理设计.md)（工作区会话行）。
- 唯一可操作入口：[仿真原型UI.html?design=workspace-cr196](../仿真原型UI.html?design=workspace-cr196)（`docs/UI/workspace-cr196/`，本次修订登记在 UI-CR196-v1.6 §17；`scene=project` 可查看项目 AI 工作台历史）。
- 范围：工作区左树会话行 `ws-mk` 与项目 AI 工作台历史行 `hist-dot` 的未读标识显示规则；其余样式、布局、行操作、滚动规则不变。

## 1. 规则

| 会话状态 | 工作区树 | 项目 AI 工作台历史 | `unread` 映射 |
| --- | --- | --- | --- |
| 运行中 | 旋转标记 `.ws-mk.run`（10px 环，中性灰，`role="status"`，`aria-label="运行中"`） | 旋转标记 `.hist-dot.run`（同上语义） | 任意（运行优先） |
| 未读 · 成功 | 8px 绿点 `.ws-mk.ok`（`--success`），`role="img"`，`aria-label="未读 · 成功"`、`title` 同 | 8px 绿点 `.hist-dot.ok` | `success`/`green`/`done`（大小写不敏感） |
| 未读 · 失败 | 8px 红点 `.ws-mk.fail`（`--danger`），`role="img"`，`aria-label="未读 · 失败"` | 8px 红点 `.hist-dot.fail` | `failed`/`failure`/`error`/`red` |
| 未读 · 待处理 | 8px 橙点 `.ws-mk.warn`（`--warning`），`role="img"`，`aria-label="待处理"` | 8px 橙点 `.hist-dot.warn` | 其余非空且非 `none`（如 `pending`） |
| 已读 | **不渲染 `.ws-mk`（无灰点）**；标题、缩进、引导线位置不变 | 不显示可见点（保持透明占位对齐） | 空字符串 / `null` / `none` |
| 当前选中 | 选中只改背景；未读被 `markRead` 清空后不显示点 | 同左（选中行不再显示未读点） | — |

- 工作区 `.ws-mk` 为绝对定位（left 31px、top 16px、8px），因此已读行不渲染点不会改变标题/引导线对齐；`.ws-sess.active .ws-mk` 的选中外圈只作用于存在的点（未读/运行中）。
- 未读点保留 `role="img"` 与 `aria-label`/`title`，不以颜色作为唯一信号；已读不渲染点（无多余可聚焦/可读元素）。
- 历史列表 `.chat-hist-mark`（透明占位）沿用 CR-065；本次设计原型中项目视图对已读行不再渲染 `.hist-dot`（与正式 `HistoryBody` 对齐）。

## 2. 配色与主题

- 沿用既有语义令牌：`--success`（绿）、`--danger`（红）、`--warning`（橙）、`--muted-2`（运行中旋转环）。深色主题自动切换对应深色令牌，无需新增色值。
- 点尺寸：工作区树 8×8px；历史列表 8×8px（原样）。旋转环 10×10px。不改变行高、内边距、文字字号与对齐。

## 3. 场景与覆盖

| 场景 | 验证点 |
| --- | --- |
| 工作区树浅色 1440×900 | 已读行（b1、b4 等）无 `.ws-mk`；未读成功 b2 绿点、未读失败 b3 红点、待处理 o1 橙点；运行中 o6 旋转标记 role=status；无灰色默认点 |
| 项目 AI 工作台历史（`scene=project`） | 已读行不渲染 `.hist-dot`；未读 b2/b3 显示 ok/fail 点；当前选中 b1 无点；行高/间距不变 |
| 深色主题 | 未读点/旋转环使用深色令牌仍可辨识；已读仍无点 |
| 1100×700 / 390×844 | 树/历史不因移除灰点产生位移或横向溢出；行内操作/折叠规则不变 |
| 选中/取消选中、进入会话 | 选中只改背景；进入未读会话后 `markRead` 清空 unread，点消失；不出现灰点 |
| `UI-SCROLL-001` | 列表滚动条按需显隐（700ms）不变；本调整不新增滚动容器、不改变宽度/位置 |

不适用/未覆盖：真实 Tauri/WebView2、真实 `unread` 后端写入链路（由 CR-065 既有回归保障）、完整 ChatPanel 渲染与用户验收（见 REPORT-CR202-软件验证 边界）。

## 4. 验证与资源

- 2026-12-28 `UI-CR202-v1.1`（BUG-069）：原型 `docs/UI/workspace-cr196/cr196.js` 补齐「点击未读会话 `selectSession()` 立即清空 `s.unread`，当前选中行（非运行）不渲染未读点，切走不反弹」。设计验证：`node scripts/verify-cr202-design.mjs` **23/23 通过、0 页面错误、5 图**（`2026-12-28T11:45:39.566Z`，`docs/Test/cr202-design-results.json`）；当前资源指纹（SHA-256）：`cr196.js` `BFE1F3DBC5EA4F597092D9B87E929293EEDD87C37AFD68692066D1673FF60091`、`cr196.css` `AE105812E4726299907177101400BE684EAEF93DE30611793235686423C066DE`、`index.html` `611FCB4C73AEF8C2971A0616DCD2AA358915198ABEA54A2D43B90567548929B1`、公开入口 `仿真原型UI.html` `DC2A8A70A5224C3450BD52FA9219897F339953459D5424C27B6447E743522113`。
- 2026-12-28 `UI-CR202-v1.1`（BUG-069）正式软件实现回填：`WorkspaceHome.tsx` 点击未读会话立即清本地 `unread` 并持久化（失败回滚）、`onChatSessionsChanged` 轻量已读就地同步不整树重拉；`ChatPanel.tsx` 点击未读会话不等消息分页立即乐观清除并广播 `read: true`（失败回滚广播）、`markRead`/轮次清未读广播 `read: true`；`sessionEvents.ts` 增加 `read`/`unread` 轻量字段。隔离软件 `node scripts/verify-cr200-software.mjs` **44/44、0 页面错误**；`npm run build` 通过。
- 历史 v1（2026-12-25）：设计验证 21/21 通过，报告 [REPORT-CR202-设计验证](../../Test/REPORT-CR202-设计验证.md)。
- 设计原型仅修改状态点渲染与对应样式；设计资源已更新并验证后，再改正式前端（先设计后软件）；正式前端实现见 `HistoryBody.tsx` 已符合规则、`WorkspaceHome.tsx` 仅 running/unread 渲染 `.ws-mk`，`workspace.css` 增加 `.ws-mk.dot-good/.dot-bad/.dot-warn` 并移除默认灰点依赖。
