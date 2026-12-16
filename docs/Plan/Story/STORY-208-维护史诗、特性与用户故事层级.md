---
id: STORY-208
type: story
parent: FEAT-058
title: 维护史诗、特性与用户故事层级
status: 待澄清
---

## 目标
作为研发使用者，我希望在项目内新增和维护 Epic→Feature→Story，并保证父子关系正确，以便需求树反映真实研发结构。

## 本次包含 / 不包含
- 包含：新建/更新需求文档、自动分配稳定编号、父项类型校验、更新时的文档哈希保护、状态流转限制。
- 不包含：跨项目移动需求、删除类批量操作、自动改写历史验收。

## 验收标准
- AC-STORY-208-01：给定已存在的 Epic，当新建 Feature 并指定该 Epic 为父项，则 Feature 写入 docs/Plan/Feature 且需求树中挂在对应 Epic 下。
- AC-STORY-208-02：给定父项类型为 Story，当尝试把 Feature 挂到该父项，则平台拒绝并说明父项类型必须为 Epic。
- AC-STORY-208-03：给定一份已有需求文档，当更新时未提供读取得到的 documentHash，则平台拒绝覆盖，避免并发修改丢失。

## 建模依据
- 平台规则与流程：AGENTS.md §3.1、§4.1、§5.1。
- 文档：docs/Plan/Story/STORY-005-需求与验收闭环.md、docs/LLD/LLD-FEAT-003-需求维护.md。
- 代码：src-tauri/src/commands/ai_tools.rs（write_requirement_doc、validate_requirement_parent）、projects.rs（front matter 投影）、src-tauri/src/commands/requirement_semantics.rs。
