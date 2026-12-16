---
id: FEAT-068
type: feature
parent: EPIC-027
title: 部署审批与产物发布
status: 待澄清
---

- 类型：Feature
- 目标用户与价值：运维使用者能把部署计划冻结、申请审批、执行并按回执对账，发布的产物可按哈希被审计消费。
- 范围 / 不包含：部署配方冻结、审批请求、执行/取消/对账、产物发布与分块读取；不包含自动回滚与生产多环境编排。
- 整体验收：批准不等于执行成功；执行结果有可核验回执；未知状态不重放；产物读取绑定发布哈希。
- 建模依据：docs/PRD/CR-111-FEAT017-部署执行与审批.md、docs/PRD/CR-111-FEAT020-产物发布与冻结.md、docs/DB/DB-CR111-FEAT017-部署派发账本.md；代码 src-tauri/src/commands/execution_publication*、execution_artifact_publications/。

## 子项
- STORY-227 冻结部署计划并申请审批（本 Feature 直属，文档见 ../Story/）
- STORY-228 执行部署并按回执对账（本 Feature 直属，文档见 ../Story/）
