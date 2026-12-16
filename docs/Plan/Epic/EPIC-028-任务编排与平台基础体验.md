---
id: EPIC-028
type: epic
title: 任务编排与平台基础体验
status: 待澄清
---

- 类型：Epic
- 目标用户与价值：使用者能把重复的多步 AI 工作定义成可复用流程并按计划触发，同时在同一平台完成设置、外观与版本更新等基础体验，减少重复指挥。
- 范围与边界：流程定义与版本、cron/手动触发、依赖串并行与汇聚、运行观测；统一设置入口、主题与密度、更新检查；不包含子流程、脚本节点、远端云调度与流程市场。
- 整体验收：流程可保存、校验并按依赖执行，失败不放行下游；设置项保存后即时生效且可从原页面返回；更新检查失败可见原因。
- 建模依据：docs/PRD/CR-121-任务编排与定时流程.md、docs/PRD/CR-143-通用任务编排与流程模板精简.md、docs/PRD/CR-091-设置通用页布局重排.md、docs/PRD/CR-140-启动首屏与设置体验修正.md；代码 src-tauri/src/commands/orchestration/、schedule.rs、updater.rs、general.rs，src/modules/orchestration/、src/modules/settings/。

## 子项
- FEAT-069 流程编排、设置与更新（本 Epic 直属，文档见同目录）
