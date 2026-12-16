---
id: STORY-202
type: story
parent: FEAT-055
title: 查看部署状态与日志
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户能确认部署是否真正完成，并在失败时定位阶段。

## 验收标准
- AC-01 状态区分 prepared、approved、succeeded、failed、unknown。
- AC-02 失败记录包含阶段、错误和时间。
- AC-03 unknown 不自动重放，需人工核对。

## 建模依据
- `src-tauri/src/commands/servers/deployment/`
- `docs/Plan/Feature/FEAT-017-运维授权与操作审批.md`
