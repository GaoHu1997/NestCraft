---
id: FEAT-062
type: feature
parent: EPIC-024
title: 内置工作台工具与外部 MCP
status: 待澄清
---

- 类型：Feature
- 目标用户与价值：使用者能在 AI 侧栏用一句话让 AI 在平台内创建项目、写需求、查知识库，同时按需接入外部 MCP 工具。
- 范围 / 不包含：内置 workbench 工具目录与启用开关、工具调用审批、外部 MCP 服务器配置与发现、失败与停用；不包含删除类工具与知识内容写入授权。
- 整体验收：未启用的工具不可调用；工具参数与 schema 校验一致；外部 MCP 连接失败可见原因。
- 建模依据：docs/LLD/LLD-CR060-AI内置工作台工具集实现.md、docs/LLD/LLD-CR086-平台能力统一供给.md、docs/LLD/LLD-CR059-FEAT013-能力管理与工具注入.md；代码 src-tauri/src/commands/ai_tools.rs、capabilities.rs、tool_groups.rs。

## 子项
- STORY-215 用内置工具创建需求文档（本 Feature 直属，文档见 ../Story/）
- STORY-216 装载外部 MCP 服务器并调用工具（本 Feature 直属，文档见 ../Story/）
