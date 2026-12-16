---
id: STORY-221
type: story
parent: FEAT-065
title: 打开文件并按符号跳转
status: 待澄清
---

## 目标
作为研发使用者，我希望在编码区打开文件并用 Ctrl/⌘ 点击跳到定义或实现，以便快速理解代码。

## 本次包含 / 不包含
- 包含：文件树与标签、符号解析、定义/实现/继承入口、多目标选择、精度提示。
- 不包含：全语言服务器协议支持、跨仓库索引。

## 验收标准
- AC-STORY-221-01：给定含函数定义的源码文件，当 Ctrl/⌘ 点击调用处，则跳转到同文件或同项目的定义位置。
- AC-STORY-221-02：给定一个被多处实现的接口，当打开实现入口，则列出实现目标并可选择跳转。
- AC-STORY-221-03：给定无法解析的符号，当触发跳转，则提示未找到而不是跳到错误位置。

## 建模依据
- 平台规则与流程：AGENTS.md §8.1。
- 文档：docs/PRD/CR-094-多语言代码阅读导航.md、docs/PRD/CR-132-编码区代码阅读与导航.md。
- 代码：src/modules/editor/navigation/、adapters/registry.ts、GotoPopup.tsx、InheritanceGutter.tsx。
