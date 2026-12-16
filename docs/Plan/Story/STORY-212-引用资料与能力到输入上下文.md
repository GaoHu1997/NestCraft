---
id: STORY-212
type: story
parent: FEAT-060
title: 引用资料与能力到输入上下文
status: 待澄清
---

## 目标
作为项目使用者，我希望在输入处选择项目文件、需求、知识片段或能力，以便 AI 回答基于我确认的上下文。

## 本次包含 / 不包含
- 包含：@ 引用与检索浮层、引用内容上限与截断提示、仅显示有权限的资料、引用随消息落库。
- 不包含：绕过项目授权读取知识库、把无关会话资料带入当前项目。

## 验收标准
- AC-STORY-212-01：给定项目内文件与已授权知识库，当在输入中引用，则引用内容进入本轮上下文并随消息保存。
- AC-STORY-212-02：给定未授权知识库，当尝试引用，则候选中不出现该库内容，直接调用也被拒绝。
- AC-STORY-212-03：给定引用内容超过上限，当发送消息，则按上限截断并明确提示已截断。

## 建模依据
- 平台规则与流程：AGENTS.md §6.3、§7.1。
- 文档：docs/Plan/Story/STORY-020-引用与能力检索浮层.md、docs/PRD/CR-027-Code项目设计资料与按需加载.md。
- 代码：src-tauri/src/commands/chat.rs（引用上限）、src/modules/chat/Composer.tsx、ComposerHat.tsx、docs/DB/DB-FEAT-001。
