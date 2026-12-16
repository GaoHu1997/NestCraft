---
id: STORY-219
type: story
parent: FEAT-064
title: 阅读 Markdown、PDF 与 Office 文档
status: 待澄清
---

## 目标
作为知识库使用者，我希望在库内直接打开并阅读常见格式，并按真实章节/页面/工作表定位。

## 本次包含 / 不包含
- 包含：Markdown/HTML 排版阅读、PDF 翻页缩放、Word/Excel/PPT 内置阅读、真实目录或书签、空目录说明。
- 不包含：扫描件 OCR、未实现格式的伪目录。

## 验收标准
- AC-STORY-219-01：给定 Markdown 文档，当在知识库打开，则按排版阅读并可定位到章节。
- AC-STORY-219-02：给定 PDF 文档，当打开，则支持翻页与缩放，页数与实际一致。
- AC-STORY-219-03：给定 Office 文档，当打开，则使用内置阅读器展示内容，无书签时目录留空并说明原因。

## 建模依据
- 平台规则与流程：AGENTS.md §6.3.1。
- 文档：docs/PRD/CR-097-知识库阅读区精简.md、docs/PRD/CR-084-知识库多格式预览与完整阅读.md、docs/PRD/CR-150-知识库内置Office编辑器.md。
- 代码：src/modules/knowledge/、src/modules/office/、src-tauri/src/commands/kb_onlyoffice.rs。
