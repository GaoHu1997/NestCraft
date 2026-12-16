---
id: FEAT-063
type: feature
parent: EPIC-025
title: 知识库授权与检索
status: 待澄清
---

- 类型：Feature
- 目标用户与价值：使用者能创建本地知识库并按项目授权，AI 只检索当前可见资料并给出可回链的片段。
- 范围 / 不包含：库创建、原件切片与全文索引、项目授权/撤权、有界检索与引用；不包含模型自动建库与无授权写入。
- 整体验收：撤权后立即不可检索；索引与正文版本同源；无命中时明确返回空而不是杜撰。
- 建模依据：docs/PRD/CR-030-本地知识索引与按需引用.md、docs/PRD/CR-117-知识自动组织与图检索闭环.md；代码 src-tauri/src/commands/knowledge.rs、kb_index 相关模块；数据 knowledge_library、project_library_grant、knowledge_note_index。

## 子项
- STORY-217 创建知识库并授权项目（本 Feature 直属，文档见 ../Story/）
- STORY-218 检索知识片段并回链原文（本 Feature 直属，文档见 ../Story/）
