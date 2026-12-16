---
id: STORY-229
type: story
parent: FEAT-069
title: 定义流程并按定时触发
status: 待澄清
---

## 目标
作为使用者，我希望把多步 AI 工作定义成流程，按 cron 或手动触发，并按依赖串行/并行执行。

## 本次包含 / 不包含
- 包含：流程节点与依赖、保存与校验、cron/手动触发、运行状态与失败处理、汇聚等待。
- 不包含：子流程、脚本节点、远端云调度。

## 验收标准
- AC-STORY-229-01：给定一条包含串行与并行节点的流程，当手动触发，则按依赖执行且并行节点同时开始。
- AC-STORY-229-02：给定开始节点配置 cron，当到达时间，则自动创建运行并记录触发来源。
- AC-STORY-229-03：给定上游节点失败，当运行继续，则下游节点不执行并记录阻塞原因。

## 建模依据
- 平台规则与流程：AGENTS.md §4.2。
- 文档：docs/PRD/CR-121-任务编排与定时流程.md、docs/PRD/CR-143-通用任务编排与流程模板精简.md。
- 代码：src-tauri/src/commands/orchestration/、schedule.rs、src/modules/orchestration/。
