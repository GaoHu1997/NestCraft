---
id: STORY-216
type: story
parent: FEAT-062
title: 装载外部 MCP 服务器并调用工具
status: 待澄清
---

## 目标
作为使用者，我希望登记外部 MCP 服务器并按需启用其工具，以便扩展 AI 能力而不改平台代码。

## 本次包含 / 不包含
- 包含：stdio/http 传输、工具发现与缓存、启用/停用、OAuth/bearer/none 认证状态、失败原因。
- 不包含：自动信任未知来源工具、把凭证写入普通配置。

## 验收标准
- AC-STORY-216-01：给定一个可用的 stdio MCP 服务器，当登记并启用，则其工具可被发现并在会话中调用。
- AC-STORY-216-02：给定需要认证的 HTTP MCP 服务器，当认证未完成，则工具不可调用并显示未授权状态。
- AC-STORY-216-03：给定外部 MCP 连接失败，当查看状态，则显示失败原因，且不影响其他已启用工具。

## 建模依据
- 平台规则与流程：AGENTS.md §7.1。
- 文档：docs/LLD/LLD-CR086-平台能力统一供给.md、docs/LLD/LLD-CR059-FEAT013-能力管理与工具注入.md、docs/DB/DB-FEAT-001（mcp_server）。
- 代码：src-tauri/src/commands/capabilities.rs、dispatch.rs（注入）、DB 表 mcp_server。
