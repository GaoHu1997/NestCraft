---
id: STORY-190
type: story
parent: FEAT-049
title: 审批高风险工具调用
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户在命令可能修改系统或数据前，能看到具体动作并选择批准或拒绝。

## 验收标准
- AC-01 受限权限下的写命令触发审批卡片。
- AC-02 审批卡片显示命令、目标和风险说明。
- AC-03 拒绝后不执行该动作，会话可继续。

## 建模依据
- `src/modules/chat/chatApprovals.ts`
- `src-tauri/src/commands/chat.rs`
