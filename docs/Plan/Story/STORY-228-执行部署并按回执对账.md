---
id: STORY-228
type: story
parent: FEAT-068
title: 执行部署并按回执对账
status: 待澄清
---

## 目标
作为运维使用者，我希望部署执行后有可核验回执，并能按发布哈希读取产物，以便审计与复现。

## 本次包含 / 不包含
- 包含：执行/停止/对账、阶段回执、失败原因、产物发布与分块读取、未知状态保留。
- 不包含：未知状态自动重放、以日志存在代替执行成功。

## 验收标准
- AC-STORY-228-01：给定已批准计划，当启动执行，则产生阶段回执与最终状态，失败时保留失败阶段。
- AC-STORY-228-02：给定执行结果未知，当查询状态，则保留 unknown 且不自动重放。
- AC-STORY-228-03：给定已发布产物，当按发布哈希读取，则内容与哈希一致，越权读取被拒绝。

## 建模依据
- 平台规则与流程：AGENTS.md §8.2。
- 文档：docs/PRD/CR-111-FEAT020-产物发布与冻结.md、docs/LLD/LLD-CR111-集成核对与交付状态.md。
- 代码：src-tauri/src/commands/execution_artifact_publications/、execution_evidence.rs、execution_status。
