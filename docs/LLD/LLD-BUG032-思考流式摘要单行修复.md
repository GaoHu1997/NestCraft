# LLD-BUG032：流式思考摘要单行与省略方向修复

- 关联需求：[BUG-032](../PRD/BUG-032-思考流式摘要省略方向与折行.md)、AC-BUG032-01～06。
- 本次范围：只改流式思考摘要的文本预处理与摘要行布局；不改思考数据、折叠状态、展开正文、工具行与过程分组。
- 编码授权：2026-12-02 用户「授权修复」；不发布、不替换便携版。

## 1. 现状与缺陷

| 位置 | 现状 | 问题 |
| --- | --- | --- |
| `src/modules/chat/MessageList.tsx` `summarizeThinking()` | `flat.length > 90 ? "…" + flat.slice(-90) : flat` | 保留末尾、省略号在开头；按字符硬切会切断句子与代理对 |
| `src/modules/chat/chat-reading-column.css` 摘要行规则 | `flex-wrap: wrap`（作用于含思考行在内的过程摘要） | 思考摘要可换行 |
| `src/modules/chat/message-zcode.css` `.chat-think-live` | `flex: 1 1 auto` + 右缘 `mask-image` | 按内容撑开易触发换行；mask 淡化行尾省略号 |
| `src/modules/chat/chat.css` 基础层 | 无 `.chat-think-live` 约束 | 非 zcode 场景完全无单行/省略 |

## 2. 选定方案

**单行与省略全部交给 CSS，文本层只做空白压缩。**

1. `summarizeThinking()` 返回 `text.replace(/\s+/g, " ").trim()`，不截断、不加省略号。
2. 基础层 `chat.css`：
   - `.chat-thinking-block summary { flex-wrap: nowrap; }`
   - `.chat-thinking-block .chat-think-live { flex: 1 1 0; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }`
   - `.chat-thinking-icon`、`.chat-thinking-chevron` 固定 `flex: 0 0 auto`。
3. `message-zcode.css`：`flex: 1 1 auto` → `flex: 1 1 0`；删除两行 `mask-image`（保留扫光动画）。
4. `chat-reading-column.css`：在通用 `:is(...)` 摘要规则之后追加
   `.chat-panel .chat-msgs.chat-zcode-messages .chat-thinking-block > summary { flex-wrap: nowrap; }`，
   同特异性、后出现，覆盖通用 `wrap`；其他过程行（工具组、子智能体等）不受影响。

`flex: 1 1 0` 使摘要项以 0 为基准参与分配，宽度只由剩余空间决定，不再按内容宽度参与换行判断；`min-width: 0` 允许收缩到内容最小宽度以下，`text-overflow` 才能在行尾产生省略号。

## 3. 影响文件

- `src/modules/chat/MessageList.tsx`（`summarizeThinking`，约第 846 行）
- `src/modules/chat/chat.css`（思考摘要基础约束）
- `src/modules/chat/message-zcode.css`（zcode 主题 `.chat-think-live`）
- `src/modules/chat/chat-reading-column.css`（摘要行 nowrap 覆盖）
- 设计：`docs/UI/workbench-v4/ai.js`、`docs/UI/workbench-v4/ai.css`、新增 `docs/UI/workbench-v4/bug032-thinking-preview.html`

## 4. 兼容与取舍

- 思考结束后不显示流式摘要（`m.streaming` 为假），完成态只保留「思考 + 真实时长」，行为不变。
- 移除 mask 后流式文字右侧不再渐隐，行尾省略号完整可见；扫光仍由 `background-position` 动画提供。
- 基础层与 zcode 层同时提供约束，避免非 zcode 主题回到缺陷状态。
- 未处理（登记观察项）：非 zcode 基础样式下，`chat-thinking-block summary::after` 与 JSX 内的 `chat-thinking-chevron` 会同时出现两个箭头；该现象先于本缺陷存在、且不在用户反馈范围内，本次不扩大改动。

## 5. 验证与回退

- 验证：设计预览截图（浅/深）；按软件实际选择器与值制作的等效页面 W1/W2/W3/W4 截图；`tsc --noEmit` 限定 `src/modules/chat` 错误为 0。
- 未验证：真实 Tauri 会话流式输出、全量构建（本环境缺 `@codemirror/*` 依赖）。
- 回退：恢复 `summarizeThinking` 原实现并删除三处 CSS 新增/修改即可；不涉及数据迁移、配置或持久化格式。
