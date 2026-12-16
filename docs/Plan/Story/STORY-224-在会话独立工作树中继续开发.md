---
id: STORY-224
type: story
parent: FEAT-066
title: 在会话独立工作树中继续开发
status: 待澄清
---

## 目标
作为研发使用者，我希望需要隔离时为会话创建独立 Git 工作树，并在重开时复用原路径，避免污染主工作区。

## 本次包含 / 不包含
- 包含：工作树创建与绑定、路径复用、失效检测与回退、目录写入边界。
- 不包含：跨机器同步工作树、自动合并回主分支。

## 验收标准
- AC-STORY-224-01：给定启用工作树的会话，当首次发送任务，则创建独立工作树并绑定该会话。
- AC-STORY-224-02：给定已有工作树绑定的会话，当重新打开，则复用原路径而不是再建一个工作树。
- AC-STORY-224-03：给定工作树目录已失效，当继续会话，则提示失效并允许回退主工作区，不覆盖主工作区文件。

## 建模依据
- 平台规则与流程：AGENTS.md §7.2。
- 文档：docs/PRD/CR-145-AI会话独立Worktree.md、docs/DB/DB-CR145-AI会话Worktree绑定.md。
- 代码：src-tauri/src/commands/chat_worktree.rs、chat.rs（绑定）、docs/Test/REPORT-CR145-AI会话独立Worktree验证.md。
