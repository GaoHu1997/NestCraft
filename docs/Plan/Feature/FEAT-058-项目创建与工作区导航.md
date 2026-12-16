---
id: FEAT-058
type: feature
parent: EPIC-023
title: 项目创建与工作区导航
status: 待澄清
---

- 类型：Feature
- 目标用户与价值：研发使用者能创建编码项目、进入项目工作区，并从同一处切换需求、任务与文件视图。
- 范围 / 不包含：项目创建与绑定本地目录、项目卡片与工作区导航、需求树入口；不包含需求内容维护与任务执行。
- 整体验收：项目创建后立即可在工作区打开；根目录不可访问时给出可读原因；切换视图不丢失当前项目。
- 建模依据：docs/Plan/Story/STORY-028-SQLite数据层与迁移.md、STORY-037-项目工作区与集成验证.md；代码 src-tauri/src/commands/projects.rs（create_project/list/read_requirements）、src/modules/projects/Workspace.tsx、ProjectHome.tsx。

## 子项
- STORY-207 创建编码项目并绑定本地目录（本 Feature 直属，文档见 ../Story/）
- STORY-208 维护史诗、特性与用户故事层级（本 Feature 直属，文档见 ../Story/）
