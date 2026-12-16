---
id: STORY-210
type: story
parent: FEAT-059
title: 生成并评审逆向候选
status: 待澄清
---

## 目标
作为接管存量代码项目的使用者，我希望平台能从源码生成待审需求候选，并在不影响正式需求的前提下评审接纳。

## 本次包含 / 不包含
- 包含：源码冻结快照、候选 Epic/Feature/Story 与证据、待审状态、评审视图与接纳/拒绝。
- 不包含：把候选直接标记为已确认需求、跳过评审写入正式需求。

## 验收标准
- AC-STORY-210-01：给定仅含源码的编码项目，当调用平台逆向功能，则生成待审候选并保留源码证据，正式需求树不变。
- AC-STORY-210-02：给定逆向草稿处于待审，当使用者未做接纳，则草稿不进入需求视图，编号与正式需求分离。
- AC-STORY-210-03：给定源码在两次逆向之间发生变化，当再次生成，则生成与新快照绑定的新草稿，不复用旧草稿内容。

## 建模依据
- 平台规则与流程：AGENTS.md §6.2、§6.3.2。
- 文档：docs/LLD/LLD-CR032-双向变更与高保真逆向.md、docs/PRD/CR-032-需求设计与代码双向变更及高保真逆向.md。
- 代码：src-tauri/src/commands/reverse_draft.rs、sync/reverse_host、src/modules/projects/ReverseReview.tsx。
