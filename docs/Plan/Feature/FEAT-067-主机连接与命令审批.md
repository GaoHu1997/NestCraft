---
id: FEAT-067
type: feature
parent: EPIC-027
title: 主机连接与命令审批
status: 待澄清
---

- 类型：Feature
- 目标用户与价值：运维使用者能集中维护主机、建立可信连接，并在人工审批下让 AI 执行受管命令。
- 范围 / 不包含：主机与凭据受管、SSH 连接/断开、命令执行与状态查询、高风险命令逐次审批、审批来源会话与取消；不包含批量巡检编排。
- 整体验收：连接与执行状态可区分；未审批高风险命令不执行；连接失败显示原因且不泄漏凭据。
- 建模依据：docs/PRD/CR-105-FEAT016-主机管理与可信连接.md、docs/PRD/CR-107-FEAT016-可信连接与受管传输需求.md、docs/PRD/CR-141-AI会话审批与子智能体结果反馈.md；代码 src-tauri/src/ssh/、commands/servers/、cli_ssh_approval.rs；数据 server_host、tool_approval。

## 子项
- STORY-225 保存主机并建立 SSH 连接（本 Feature 直属，文档见 ../Story/）
- STORY-226 执行命令并对高风险操作审批（本 Feature 直属，文档见 ../Story/）
