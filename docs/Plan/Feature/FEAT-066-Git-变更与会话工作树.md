---
id: FEAT-066
type: feature
parent: EPIC-026
title: Git 变更与会话工作树
status: 待澄清
---

- 类型：Feature
- 目标用户与价值：研发使用者能核对工作区差异并提交，会话需要隔离时在独立 Git 工作树中继续，避免互相污染。
- 范围 / 不包含：状态/差异/暂存/提交、历史查看、分支上下文提示、会话工作树创建与复用；不包含合并冲突的自动解决与远端推送授权。
- 整体验收：差异与实际文件一致；提交只包含已暂存内容；工作树失效时可回退到主工作区且不丢改动。
- 建模依据：docs/PRD/CR-145-AI会话独立Worktree.md、docs/LLD/LLD-CR145-AI会话独立Worktree.md；代码 src-tauri/src/commands/gitcmd.rs、gitconfig.rs、chat_worktree.rs，src/modules/editor/EditorTabs.tsx。

## 子项
- STORY-223 查看工作区差异并创建提交（本 Feature 直属，文档见 ../Story/）
- STORY-224 在会话独立工作树中继续开发（本 Feature 直属，文档见 ../Story/）
