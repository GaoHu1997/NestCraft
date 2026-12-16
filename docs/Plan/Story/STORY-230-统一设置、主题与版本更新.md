---
id: STORY-230
type: story
parent: FEAT-069
title: 统一设置、主题与版本更新
status: 待澄清
---

## 目标
作为使用者，我希望在同一设置面板调整外观与会话行为，并能检查与安装新版本。

## 本次包含 / 不包含
- 包含：设置弹窗分组与草稿保存、浅/深/跟随系统主题、界面密度、更新检查与下载提示、失败原因。
- 不包含：静默上传使用数据、强制更新。

## 验收标准
- AC-STORY-230-01：给定设置中的主题选项，当切换为深色并保存，则界面立即应用且重新打开后保持。
- AC-STORY-230-02：给定修改了未保存的设置，当关闭设置，则提示未保存或保留草稿，不静默丢弃。
- AC-STORY-230-03：给定更新检查失败，当查看结果，则显示失败原因与重试入口，不显示已是最新。

## 建模依据
- 平台规则与流程：AGENTS.md §6.3.1。
- 文档：docs/PRD/CR-091-设置通用页布局重排.md、docs/PRD/CR-140-启动首屏与设置体验修正.md、docs/PRD/CR-046-右上角软件更新入口.md。
- 代码：src/modules/settings/、src-tauri/src/commands/general.rs、updater.rs、src/components/ui.tsx。
