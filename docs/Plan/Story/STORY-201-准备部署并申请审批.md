---
id: STORY-201
type: story
parent: FEAT-055
title: 准备部署并申请审批
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户可以把部署意图冻结成可审查的计划，再决定是否批准执行。

## 验收标准
- AC-01 计划包含制品哈希、目标主机和健康检查。
- AC-02 未审批状态不能启动执行。
- AC-03 审批记录包含时间、范围与结果。

## 建模依据
- `docs/Plan/Feature/FEAT-017-运维授权与操作审批.md`
- `src-tauri/src/commands/servers/deployment/`
