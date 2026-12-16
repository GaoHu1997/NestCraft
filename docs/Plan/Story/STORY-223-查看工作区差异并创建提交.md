---
id: STORY-223
type: story
parent: FEAT-066
title: 查看工作区差异并创建提交
status: 待澄清
---

## 目标
作为研发使用者，我希望查看真实差异、暂存需要的文件并提交，以便变更可追溯。

## 本次包含 / 不包含
- 包含：git status/diff、暂存与取消暂存、提交信息、提交结果与历史。
- 不包含：自动推送远端、改写历史。

## 验收标准
- AC-STORY-223-01：给定工作区有未提交改动，当打开 Git 页，则状态与 diff 与 git 命令结果一致。
- AC-STORY-223-02：给定部分文件已暂存，当提交，则提交只包含暂存内容，未暂存改动仍留在工作区。
- AC-STORY-223-03：给定提交成功，当查看历史，则新提交出现在列表并带有提交信息。

## 建模依据
- 平台规则与流程：AGENTS.md §7.3。
- 文档：docs/Plan/Story/STORY-033-Git管理正式实现.md、docs/LLD/LLD-CR145-AI会话独立Worktree.md。
- 代码：src-tauri/src/commands/gitcmd.rs、gitconfig.rs、src/modules/editor/EditorTabs.tsx。
