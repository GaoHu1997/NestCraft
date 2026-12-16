---
id: STORY-220
type: story
parent: FEAT-064
title: 就地编辑并保存 Office 文档
status: 待澄清
---

## 目标
作为使用者，我希望对 Word/Excel/PPT 做就地编辑并保存，重开后内容与格式保持一致。

## 本次包含 / 不包含
- 包含：编辑态切换、保存与重开校验、草稿保护、失败保留原文、旧格式走兼容路由。
- 不包含：协同编辑、版本历史回滚、云端转换服务。

## 验收标准
- AC-STORY-220-01：给定 Word 文档，当切换到编辑、修改文字并保存，则重新打开后修改存在且原文其余内容不变。
- AC-STORY-220-02：给定 Excel/PPT 文档，当编辑并保存，则重开后单元格/幻灯片修改可见。
- AC-STORY-220-03：给定保存失败，当返回阅读态，则原文件未被破坏，草稿仍可恢复。

## 建模依据
- 平台规则与流程：AGENTS.md §6.3、§8.1。
- 文档：docs/PRD/CR-150-知识库内置Office编辑器.md、docs/LLD/LLD-CR150-知识库内置Office实现方案.md、docs/Test/REPORT-CR150-内置Office读写与性能验证.md。
- 代码：src/modules/knowledge/native/{word,excel,powerpoint}、src-tauri/src/commands/kb_onlyoffice.rs。
