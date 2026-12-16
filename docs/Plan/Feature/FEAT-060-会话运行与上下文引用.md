---
id: FEAT-060
type: feature
parent: EPIC-024
title: 会话运行与上下文引用
status: 待澄清
---

- 类型：Feature
- 目标用户与价值：项目使用者能在项目上下文里发起会话，看到流式输出、工具调用与终态，并在多会话间续接。
- 范围 / 不包含：消息发送与 CLI 桥、流式事件解析、会话历史与草稿恢复、失败与取消终态；不包含模型配置本身与外部 MCP 管理。
- 整体验收：会话绑定项目后上下文可追溯；首轮中/失败/取消状态可区分；重启后可恢复到原会话。
- 建模依据：docs/PRD/CR-069-平台主代理运行时与受管执行接入.md、docs/PRD/CR-124-会话草稿与失败恢复.md；代码 src-tauri/src/commands/chat.rs、chat_recovery.rs、chat_binding.rs，src/modules/chat/sessionRuntime.ts、ChatPanel.tsx。

## 子项
- STORY-211 发送消息并流式接收回复（本 Feature 直属，文档见 ../Story/）
- STORY-212 引用资料与能力到输入上下文（本 Feature 直属，文档见 ../Story/）
