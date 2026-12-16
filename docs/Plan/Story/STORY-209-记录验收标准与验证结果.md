---
id: STORY-209
type: story
parent: FEAT-059
title: 记录验收标准与验证结果
status: 待澄清
---

## 目标
作为研发使用者，我希望每条故事都有可执行的验收标准，并能记录验证方式与结果，以便判断是否达到验收。

## 本次包含 / 不包含
- 包含：AC 编号与文本、验证记录字段（方式/预期/实际/证据/时间）、通过/失败/未执行/不适用区分。
- 不包含：自动测试执行与 CI 结果回写、代用户填写验收结论。

## 验收标准
- AC-STORY-209-01：给定一条 Story，当补充三条验收标准，则每条 AC 有稳定编号且不重复，并出现在需求树计数中。
- AC-STORY-209-02：给定验证已执行但未保存证据，当记录验证结果，则状态不得标为通过，且保留未执行或失败的说明。
- AC-STORY-209-03：给定一条已标记通过的 AC，当其他代理尝试通过内容编辑改写其验证状态，则平台拒绝该编辑。

## 建模依据
- 平台规则与流程：AGENTS.md §8.1、§8.2、§11.3。
- 文档：docs/Plan/Story/STORY-005-需求与验收闭环.md、docs/Plan/Story/STORY-043-批次交付与验收依据.md。
- 代码：src-tauri/src/commands/requirement_semantics.rs（acceptance_criteria、parse_scenarios）、docs/Plan 投影。
