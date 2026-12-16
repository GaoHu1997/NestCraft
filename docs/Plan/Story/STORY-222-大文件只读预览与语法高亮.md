---
id: STORY-222
type: story
parent: FEAT-065
title: 大文件只读预览与语法高亮
status: 待澄清
---

## 目标
作为研发使用者，我希望超大文件以只读方式快速预览并保持语法着色，避免编辑器卡死。

## 本次包含 / 不包含
- 包含：大小阈值与只读提示、分块/虚拟渲染、常见语言高亮、编码与行尾处理。
- 不包含：对超大文件开启可写编辑、静默截断不提示。

## 验收标准
- AC-STORY-222-01：给定超过阈值的大文件，当打开，则进入只读预览并显示大小与只读说明。
- AC-STORY-222-02：给定大文件预览，当滚动内容，则滚动条按需出现并在停止后隐藏，不冻结界面。
- AC-STORY-222-03：给定 YAML/XML 等格式文件，当打开，则应用对应语法着色，不把纯文本误标为可编辑代码。

## 建模依据
- 平台规则与流程：AGENTS.md §6.3.3（滚动条按需显示）。
- 文档：docs/PRD/CR-132-编码区代码阅读与导航.md、docs/UI/文档/UI-CR049-滚动条按需显示.md。
- 代码：src/modules/editor/WindowPreview.tsx、document-session.ts、line-endings.ts、file-types.ts。
