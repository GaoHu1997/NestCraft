---
id: STORY-193
type: story
parent: FEAT-051
title: 查看工作区差异
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户在提交前能确认哪些文件被修改、新增或删除，并查看行级差异。

## 验收标准
- AC-01 面板分组显示已暂存、未暂存和未跟踪文件。
- AC-02 选择文件后显示与磁盘一致的行级差异。
- AC-03 无变更时显示空状态而非报错。

## 建模依据
- `src-tauri/src/commands/gitcmd.rs`
- `src/modules/git/`
