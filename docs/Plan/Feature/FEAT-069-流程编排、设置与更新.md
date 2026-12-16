---
id: FEAT-069
type: feature
parent: EPIC-028
title: 流程编排、设置与更新
status: 待澄清
---

- 类型：Feature
- 目标用户与价值：使用者能把重复的多步 AI 工作定义成流程并按计划触发，同时在同一平台完成设置、外观与版本更新等基础体验。
- 范围 / 不包含：流程定义/校验/触发/节点执行/评审结论、统一设置、主题与密度、更新检查与安装提示；不包含子流程、脚本节点与远端云调度。
- 整体验收：流程按依赖执行且失败不放行下游；设置保存后可返回原页面；更新检查失败有可读原因。
- 建模依据：docs/PRD/CR-121-任务编排与定时流程.md、docs/PRD/CR-143-通用任务编排与流程模板精简.md、docs/PRD/CR-091-设置通用页布局重排.md、docs/PRD/CR-140-启动首屏与设置体验修正.md；代码 src-tauri/src/commands/orchestration/、schedule.rs、general.rs、updater.rs，src/modules/orchestration/、src/modules/settings/。

## 子项
- STORY-229 定义流程并按定时触发（本 Feature 直属，文档见 ../Story/）
- STORY-230 统一设置、主题与版本更新（本 Feature 直属，文档见 ../Story/）
