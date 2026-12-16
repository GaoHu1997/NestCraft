---
id: EPIC-026
type: epic
title: 编码、版本与变更管理
status: 待澄清
---

- 类型：Epic
- 目标用户与价值：研发使用者无需离开工作台即可浏览项目文件、编辑代码、按符号跳转，并核对与提交 Git 变更，减少编辑器与平台之间来回切换。
- 范围与边界：文件树与多标签、编辑器与只读大文件预览、代码导航（定义/实现/继承）、Git 差异暂存与提交、会话独立工作树；不包含远端仓库托管与代码评审平台集成。
- 整体验收：打开的文件与真实磁盘一致；跳转落到真实定义位置；提交前的差异与实际变更一致；工作树会话不污染主工作区。
- 建模依据：docs/PRD/CR-132-编码区代码阅读与导航.md、docs/PRD/CR-145-AI会话独立Worktree.md、docs/PRD/CR-094-多语言代码阅读导航.md；代码 src-tauri/src/commands/gitcmd.rs、gitconfig.rs、chat_worktree.rs，src/modules/editor/。

## 子项
- FEAT-065 代码编辑与符号导航（本 Epic 直属，文档见同目录）
- FEAT-066 Git 变更与会话工作树（本 Epic 直属，文档见同目录）
