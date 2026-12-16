---
id: STORY-217
type: story
parent: FEAT-063
title: 创建知识库并授权项目
status: 待澄清
---

## 目标
作为工作台所有者，我希望创建本地知识库并显式授权给指定项目，以便只有被授权的项目 AI 能检索。

## 本次包含 / 不包含
- 包含：库创建与目录绑定、按项目授权/撤权、授权状态展示、越权请求拒绝。
- 不包含：默认对所有项目开放、通过会话参数绕过授权。

## 验收标准
- AC-STORY-217-01：给定本地资料目录，当创建知识库，则库出现在列表且目录为空时不误报失败。
- AC-STORY-217-02：给定知识库未授权给项目，当该项目 AI 发起检索，则被拒绝且不返回片段。
- AC-STORY-217-03：给定已授权项目，当撤权后立即检索，则不再返回该库任何内容。

## 建模依据
- 平台规则与流程：AGENTS.md §6.3。
- 文档：docs/Plan/Story/STORY-009-知识库项目授权与AI检索.md、docs/PRD/CR-030-本地知识索引与按需引用.md、docs/DB/DB-CR072-项目知识库服务器扩展字段.md。
- 代码：src-tauri/src/commands/knowledge.rs、project_library_grant 表、src/modules/knowledge/。
