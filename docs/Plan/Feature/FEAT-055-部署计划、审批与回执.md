---
id: FEAT-055
type: feature
parent: EPIC-021
title: 部署计划、审批与回执
status: 待确认
owner: IPC-A-20261210
---

## 目标
把部署拆成可审查的计划、审批和执行回执，避免未授权变更。

## 范围
- 冻结部署制品、目标主机与健康检查。
- 用户审批与拒绝。
- 执行状态、日志与未知状态处理。

## 成功标准
- 未审批计划不能执行。
- 状态查询区分成功、失败与 unknown。
- 失败后可定位阶段与日志，不重复副作用。

## 建模依据
- `docs/Plan/Feature/FEAT-017-运维授权与操作审批.md`
- `src-tauri/src/commands/servers/deployment/`
