---
id: FEAT-059
type: feature
parent: EPIC-023
title: 需求维护、验收与逆向评审
status: 待澄清
---

- 类型：Feature
- 目标用户与价值：研发使用者能维护需求层级、补齐验收标准并记录验证结果，同时把逆向候选放在独立评审通道，不污染正式需求。
- 范围 / 不包含：需求文档新建/更新（含并发哈希保护）、状态流转、AC 与验证记录、逆向草稿生成与评审；不包含自动接纳逆向候选。
- 整体验收：层级挂载符合 Epic→Feature→Story；更新已有文档必须带哈希；逆向候选与正式需求编号分离。
- 建模依据：docs/PRD/PRD-002-需求派发与自主执行.md、docs/LLD/LLD-FEAT-003-需求维护.md、docs/LLD/LLD-CR032-双向变更与高保真逆向.md；代码 src-tauri/src/commands/requirement_semantics.rs、reverse_draft.rs、ai_tools.rs（read/write_requirement_doc）。

## 子项
- STORY-209 记录验收标准与验证结果（本 Feature 直属，文档见 ../Story/）
- STORY-210 生成并评审逆向候选（本 Feature 直属，文档见 ../Story/）
