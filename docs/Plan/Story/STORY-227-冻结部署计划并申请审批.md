---
id: STORY-227
type: story
parent: FEAT-068
title: 冻结部署计划并申请审批
status: 待澄清
---

## 目标
作为运维使用者，我希望把一次部署的配方与制品冻结成计划并申请审批，以便批准内容与执行内容一致。

## 本次包含 / 不包含
- 包含：配方与制品哈希冻结、审批请求、计划状态、批准/拒绝记录、过期失效。
- 不包含：批准即视为部署成功、跳过审批直接执行。

## 验收标准
- AC-STORY-227-01：给定部署配方与制品，当冻结计划并申请审批，则计划记录配方与哈希且状态为待审批。
- AC-STORY-227-02：给定审批通过，当查看计划，则状态为已批准但仍未执行，不显示为部署成功。
- AC-STORY-227-03：给定计划超过有效期或制品哈希变化，当再次执行，则计划失效并需重新冻结与审批。

## 建模依据
- 平台规则与流程：AGENTS.md §8.2、§9.3。
- 文档：docs/PRD/CR-111-FEAT016-部署任务与阶段回执.md、docs/DB/DB-CR111-FEAT016-部署任务与阶段回执.md。
- 代码：src-tauri/src/commands/execution/、servers/deployment、execution_artifact_publications/。
