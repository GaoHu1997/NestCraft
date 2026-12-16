---
id: FEAT-049
type: feature
parent: EPIC-018
title: 多 CLI 执行器与权限档位
status: 待确认
owner: IPC-A-20261210
---

## 目标
让用户选择执行器、模型和权限模式，并在高风险工具调用前明确审批。

## 范围
- Codex/Claude/Grok 等执行器目录与版本。
- 模型、思考强度、完全访问/受限权限。
- 工具审批卡片与批准/拒绝记录。

## 成功标准
- 所选模型实际传入执行器而非静默回退。
- 受限模式下的危险命令必须等待审批。
- 审批拒绝后会话保持可继续状态。

## 建模依据
- `docs/Plan/Feature/FEAT-015-CLISDK装卸与会话可用性.md`
- `src-tauri/src/commands/external_chat/`
- `src/modules/chat/chatApprovals.ts`
