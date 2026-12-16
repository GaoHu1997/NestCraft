---
id: EPIC-018
type: epic
title: AI 会话与多执行器协作
status: 待确认
owner: IPC-A-20261210
---

## 目标用户与价值
让用户在同一会话界面选择不同 CLI 执行器与模型，获得流式回复、工具审批和可恢复的历史上下文，同时保持项目与会话隔离。

## 范围
- 会话创建、发送、流式正文与历史恢复。
- Codex、Claude、Grok 等执行器的配置与权限档位。
- 会话绑定的工作目录与独立 Git 工作树。

## 不包含
- 替供应商保证模型输出质量。
- 绕过平台审批直接执行高风险命令。

## 成功标准
- 发送后正文、工具调用和最终结论按顺序可见。
- 会话重开后能恢复历史与工作目录。
- 高风险工具调用必须出现可理解的审批入口。

## 建模依据
- `docs/Plan/Feature/FEAT-021-会话中心工作台.md`
- `docs/Plan/Feature/FEAT-025-平台主代理运行时.md`
- `src/modules/chat/ChatPanel.tsx`
- `src-tauri/src/commands/chat.rs`
