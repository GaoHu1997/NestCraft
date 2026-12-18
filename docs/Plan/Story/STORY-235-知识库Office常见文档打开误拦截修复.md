---
id: STORY-235
type: story
title: "知识库 Office 常见文档打开误拦截修复"
parent: FEAT-009
---

# STORY-235：知识库 Office 常见文档打开误拦截修复

- 类型：缺陷
- 所属 Feature / PRD：[FEAT-009 知识库目录与正文阅读](../Feature/FEAT-009-知识库目录与正文阅读.md)／[CR-168](../../PRD/CR-168-设置中心统一与模型视觉及Office打开修复.md)
- 来源与确认依据：2026-12-18 用户「知识库打开 word 报错：UNSUPPORTED_RESTRICTED: 部件包含宏、活动对象或外部更新字段（部件：word/_rels/settings.xml.rels）需要修复不能打开 dec/docx/excle/ppt 等的问题」。
- 负责人／优先级／状态：lead／P1／已实现，待验收。
- 目标：普通 Word 的 `attachedTemplate` 模板关系与常见外部超链接不再被误判为宏/活动对象/外部更新字段，doc/docx/xls/xlsx/ppt/pptx 的常见文档可打开。
- 本次包含：`kb_openxml_parts::inert_external_relation`、`check_xml` 移除 attachedtemplate 子串与放行 inert external、`EmbeddedLinks::record` 同判、测试。
- 不包含：不放开宏、ActiveX、DDE、INCLUDETEXT 等任何原安全拒绝；不改 Office 内核。

## 验收标准
- AC-STORY-235-01：含 `word/_rels/settings.xml.rels` + attachedTemplate 的 docx 通过 `check_office`（不再报该 `UNSUPPORTED_RESTRICTED`）。
- AC-STORY-235-02：docx/xlsx/pptx 的普通 `hyperlink` 外部关系通过；未知类型外部关系仍被拒。
- AC-STORY-235-03：宏（vbaProject）、DDE 字段、OLE 嵌入等原有限制仍拒；既有测试不回归。

## 方案与验证
- 方案：[LLD-CR168 §4](../../LLD/LLD-CR168-设置中心统一与模型视觉及Office打开修复方案.md)。
- 实现位置：`src-tauri/src/commands/kb_preview.rs`、`src-tauri/src/commands/kb_openxml_parts.rs`。
- 验证：见 [REPORT-CR168](../../Test/REPORT-CR168-设置中心统一与模型视觉及Office修复验证.md)。
