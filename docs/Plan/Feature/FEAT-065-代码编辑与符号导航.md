---
id: FEAT-065
type: feature
parent: EPIC-026
title: 代码编辑与符号导航
status: 待澄清
---

- 类型：Feature
- 目标用户与价值：研发使用者能打开项目文件、按符号与实现跳转、在大文件下保持可读，减少在外部编辑器间切换。
- 范围 / 不包含：文件树与标签、语法高亮、Ctrl/⌘ 点击定义跳转、类型实现入口与继承 gutter、大文件只读预览；不包含重构与调试器。
- 整体验收：跳转落点与语言服务解析一致；多目标时可选；超大文件只读不冻结。
- 建模依据：docs/PRD/CR-094-多语言代码阅读导航.md、docs/PRD/CR-132-编码区代码阅读与导航.md；代码 src/modules/editor/navigation/、Breadcrumbs.tsx、GotoPopup.tsx、InheritanceGutter.tsx，src-tauri/src/commands/fs/。

## 子项
- STORY-221 打开文件并按符号跳转（本 Feature 直属，文档见 ../Story/）
- STORY-222 大文件只读预览与语法高亮（本 Feature 直属，文档见 ../Story/）
