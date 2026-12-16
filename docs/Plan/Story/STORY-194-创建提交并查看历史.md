---
id: STORY-194
type: story
parent: FEAT-051
title: 创建提交并查看历史
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户可以用有意义的说明提交当前变更，并回看提交历史。

## 验收标准
- AC-01 提交前要求非空提交说明。
- AC-02 提交成功后列表和历史立即刷新。
- AC-03 提交失败显示 Git 原始错误且暂存状态不丢失。

## 建模依据
- `docs/Plan/Feature/FEAT-004-设计评审与跨文档同步.md`
- `src-tauri/src/commands/gitcmd.rs`
