---
id: EPIC-024
type: epic
title: AI 会话、模型与工具平台
status: 待澄清
---

- 类型：Epic
- 目标用户与价值：项目使用者能在项目上下文中与外部 CLI 或平台主代理对话，所用模型、工具与上下文有明确边界并可追溯，长任务与多会话互不丢失。
- 范围与边界：会话发送与流式呈现、历史与后台任务、上下文引用、供应商/模型/思考强度、内置工作台工具与外部 MCP、平台主代理运行时与子智能体；不包含知识内容写入、服务器真实执行与发布（属于其他 Epic）。
- 整体验收：同一会话的归属与终态可追溯；引用受项目与授权约束；模型切换在配置兼容范围内生效；工具调用只作用于已启用能力。
- 建模依据：docs/PRD/CR-069-平台主代理运行时与受管执行接入.md、docs/PRD/CR-086-平台能力统一供给.md、docs/PRD/CR-141-AI会话审批与子智能体结果反馈.md；代码 src-tauri/src/commands/chat.rs、platform_agent.rs、providers.rs、ai_tools.rs、memory_tools.rs，src/modules/chat/。

## 子项
- FEAT-060 会话运行与上下文引用（本 Epic 直属，文档见同目录）
- FEAT-061 模型供应商与路由选择（本 Epic 直属，文档见同目录）
- FEAT-062 内置工作台工具与外部 MCP（本 Epic 直属，文档见同目录）
