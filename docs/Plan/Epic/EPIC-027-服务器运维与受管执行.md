---
id: EPIC-027
type: epic
title: 服务器运维与受管执行
status: 待澄清
---

- 类型：Epic
- 目标用户与价值：运维使用者能集中管理主机，让 AI 协助排查与部署，同时由人工对高风险动作把关，并保留可核验的执行与发布证据。
- 范围与边界：主机列表与凭据受管、SSH 连接与命令执行、风险命令逐次审批、部署计划冻结与审批、产物发布与按哈希消费；不包含生产环境自动发布与多租户权限体系。
- 整体验收：连接与执行状态可区分；未审批的高风险命令不被执行；发布内容与冻结计划哈希一致，未知状态不自动重放。
- 建模依据：docs/PRD/CR-107-FEAT016-可信连接与受管传输需求.md、docs/PRD/CR-111-FEAT017-部署执行与审批.md、docs/PRD/CR-141-AI会话审批与子智能体结果反馈.md；代码 src-tauri/src/commands/servers/、cli_ssh_approval.rs、execution/、execution_artifact_publications/；数据 server_host、tool_approval。

## 子项
- FEAT-067 主机连接与命令审批（本 Epic 直属，文档见同目录）
- FEAT-068 部署审批与产物发布（本 Epic 直属，文档见同目录）
