---
id: EPIC-025
type: epic
title: 知识库与多格式文档
status: 待澄清
---

- 类型：Epic
- 目标用户与价值：使用者能把本地资料集中为知识库，按项目授权给 AI 有限检索，并在同一工作区阅读、编辑多种格式文档，减少在多个软件间搬运。
- 范围与边界：知识库创建与项目授权、增量全文索引与有界检索、Markdown/PDF/Office 阅读与就地编辑、知识卡片与实体关系；不包含云端 embedding、团队多租户与跨设备同步。
- 整体验收：未授权或撤权项目检索 fail-closed；检索结果可回链到原件位置；编辑保存不丢草稿且可重开核验。
- 建模依据：docs/PRD/CR-117-知识自动组织与图检索闭环.md、docs/PRD/CR-137-知识卡片层与卡片盒语义网络.md、docs/PRD/CR-150-知识库内置Office编辑器.md；代码 src-tauri/src/commands/knowledge.rs 及 kb_*.rs、src/modules/knowledge/；数据 knowledge_library、knowledge_note_index、kb_link、kb_embed。

## 子项
- FEAT-063 知识库授权与检索（本 Epic 直属，文档见同目录）
- FEAT-064 多格式阅读与就地编辑（本 Epic 直属，文档见同目录）
