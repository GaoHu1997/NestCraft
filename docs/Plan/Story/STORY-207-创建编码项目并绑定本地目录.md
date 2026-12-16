---
id: STORY-207
type: story
parent: FEAT-058
title: 创建编码项目并绑定本地目录
status: 待澄清
---

## 目标
作为研发使用者，我希望在平台里为本地代码目录创建编码项目，以便后续需求、会话与 Git 操作都作用在同一目录。

## 本次包含 / 不包含
- 包含：项目名称与类型（编码/办公）、本地根目录绑定、项目卡片展示与进入工作区、重复名称/不可访问目录的拒绝。
- 不包含：远程仓库克隆、目录初始化模板、项目权限体系。

## 验收标准
- AC-STORY-207-01：给定一个存在的本地代码目录，当以编码类型创建项目，则项目出现在列表并可进入工作区，根目录与实际路径一致。
- AC-STORY-207-02：给定已存在的项目名，当再次以同名创建项目，则平台拒绝并给出可读原因，不产生重复项目。
- AC-STORY-207-03：给定一个不存在或不可访问的目录，当尝试创建项目，则创建失败且不写入项目记录。

## 建模依据
- 平台规则与流程：AGENTS.md §4、§5。
- 文档：docs/Plan/Story/STORY-028-SQLite数据层与迁移.md、STORY-037-项目工作区与集成验证.md。
- 代码：src-tauri/src/commands/projects.rs（project 表、create_project/list）、src/modules/projects/ProjectHome.tsx、Workspace.tsx。
