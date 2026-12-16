---
id: FEAT-064
type: feature
parent: EPIC-025
title: 多格式阅读与就地编辑
status: 待澄清
---

- 类型：Feature
- 目标用户与价值：使用者能在知识库内直接阅读 Markdown、PDF 与 Office 文档，并对 Word/Excel/PPT 做就地编辑保存，不必外置 Office。
- 范围 / 不包含：多格式只读阅读、章节/幻灯片/工作表目录、Markdown 就地编辑、Office 三格式编辑保存与重开、大文件性能；不包含旧格式转换与云端协作。
- 整体验收：三格式可打开、编辑、保存、重开一致；目录来自真实结构；大文件打开不阻塞整个应用。
- 建模依据：docs/PRD/CR-150-知识库内置Office编辑器.md、docs/PRD/CR-048-文档自动保存与预览内编辑.md、docs/PRD/CR-097-知识库阅读区精简.md；代码 src/modules/knowledge/、native/{word,excel,powerpoint}、src-tauri/src/commands/kb_onlyoffice.rs。

## 子项
- STORY-219 阅读 Markdown、PDF 与 Office 文档（本 Feature 直属，文档见 ../Story/）
- STORY-220 就地编辑并保存 Office 文档（本 Feature 直属，文档见 ../Story/）
