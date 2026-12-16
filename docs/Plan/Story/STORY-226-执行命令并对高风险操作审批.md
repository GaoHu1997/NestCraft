---
id: STORY-226
type: story
parent: FEAT-067
title: 执行命令并对高风险操作审批
status: 待澄清
---

## 目标
作为运维使用者，我希望 AI 发起的命令先经过风险判定，高风险命令由我逐次批准后才执行。

## 本次包含 / 不包含
- 包含：命令风险识别、审批请求进入来源会话、批准/拒绝/取消、执行结果与状态查询、未批准不执行。
- 不包含：一次性永久放行所有命令、审批替代真实执行校验。

## 验收标准
- AC-STORY-226-01：给定 AI 发起 rm -rf 类高风险命令，当用户未批准，则命令不执行且会话显示待审批。
- AC-STORY-226-02：给定用户批准该次请求，当执行完成，则结果回注来源会话并记录审批与执行事实。
- AC-STORY-226-03：给定用户拒绝或取消审批，当查看任务，则状态为拒绝/取消，后续步骤不放行。

## 建模依据
- 平台规则与流程：AGENTS.md §8.2。
- 文档：docs/PRD/CR-141-AI会话审批与子智能体结果反馈.md、docs/PRD/CR-107-FEAT017-审批执行事实.md。
- 代码：src-tauri/src/commands/cli_ssh_approval.rs、tool_approval 表、src/modules/chat/ComposerApproval.tsx。
