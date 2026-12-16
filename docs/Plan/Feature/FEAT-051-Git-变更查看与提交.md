---
id: FEAT-051
type: feature
parent: EPIC-019
title: Git 变更查看与提交
status: 待确认
owner: IPC-A-20261210
---

## 目标
让用户在工作区查看分支、差异和提交历史，并安全创建提交。

## 范围
- 已暂存/未暂存/未跟踪文件列表。
- 行级差异、提交说明和提交结果。
- 分支切换与冲突提示。

## 成功标准
- 差异与磁盘实际内容一致。
- 无变更时提交入口明确禁用。
- 提交失败保留说明且不丢失暂存选择。

## 建模依据
- `docs/Plan/Feature/FEAT-004-设计评审与跨文档同步.md`
- `src-tauri/src/commands/gitcmd.rs`
- `src/modules/git/`
