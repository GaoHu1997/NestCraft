---
id: STORY-187
type: story
parent: FEAT-048
title: 发送消息并接收流式正文
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户发送问题后可逐步看到思考、工具调用和正文，而不是等待整轮结束。

## 验收标准
- AC-01 发送后 1 秒内出现进行中状态。
- AC-02 正文按事件顺序增长且不重复历史内容。
- AC-03 完成后显示明确最终态，失败时保留错误信息。

## 建模依据
- `src/modules/chat/ChatPanel.tsx`
- `docs/Test/REPORT-BUG052-CLI会话保序与最终正文修复验证.md`
