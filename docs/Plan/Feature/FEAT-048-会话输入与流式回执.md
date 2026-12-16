---
id: FEAT-048
type: feature
parent: EPIC-018
title: 会话输入与流式回执
status: 待确认
owner: IPC-A-20261210
---

## 目标
让用户发送文本、附件和上下文引用，并按事件顺序看到思考、工具调用、正文和最终结论。

## 范围
- 输入框、附件、项目/文件引用。
- 流式事件合并、重连与历史回放。
- 中断、失败和最终正文标记。

## 成功标准
- 同一轮回复不会把历史正文重复拼接。
- 断线后重开能看到已持久化内容。
- 失败事件保留可读原因和重试入口。

## 建模依据
- `docs/Test/REPORT-BUG052-CLI会话保序与最终正文修复验证.md`
- `src/modules/chat/ChatPanel.tsx`
- `src-tauri/src/commands/chat.rs`
