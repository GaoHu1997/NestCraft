---
id: STORY-234
type: story
title: "自动获取思考等级回填视觉模态"
parent: FEAT-014
---

# STORY-234：自动获取思考等级回填视觉模态

- 类型：缺陷
- 所属 Feature / PRD：[FEAT-014 供应商模型与能力适配](../Feature/FEAT-014-供应商模型与能力适配.md)／[CR-168](../../PRD/CR-168-设置中心统一与模型视觉及Office打开修复.md)
- 来源与确认依据：2026-12-18 用户「模型管理自动获取思考等级有一些支持图片输入的(deepseek v4.1 flash、gpt6.1sol)没有勾选视觉……需要修复」。
- 负责人／优先级／状态：lead／P1／已实现，待验收。
- 目标：「自动获取思考等级」同时把知识库已声明的 input 模态回填为视觉勾选，并显示来源。
- 本次包含：`think_kb::Entry.vision: Option<bool>`（生成器读 `input` 的 image）、`resolve_efforts` vendor.or(library) 逐字段回填、`modality_sources.vision` 标 knowledge、回归测试。
- 不包含：不编造未声明条目；不覆盖 vendor 显式信号；不改前端界面结构。

## 验收标准
- AC-STORY-234-01：无 vendor 行时 `deepseek-v4.1-flash`、`gpt-6.1-sol` 的 `vision === Some(true)` 且 `modality_sources.vision == "knowledge"`。
- AC-STORY-234-02：vendor 显式 `vision=false` 优先于知识库；缺 `input` 的条目保持 `None` 未知，不猜测。
- AC-STORY-234-03：生成器可重跑、87 条数量不变、现有 cr108 模态测试通过。

## 方案与验证
- 方案：[LLD-CR168 §3](../../LLD/LLD-CR168-设置中心统一与模型视觉及Office打开修复方案.md)。
- 实现位置：`scripts/gen-think-kb.mjs`、`src-tauri/src/commands/think_kb.rs`、`src-tauri/src/commands/providers.rs`。
- 验证：`cargo test … providers::cr108` 结果见 [REPORT-CR168](../../Test/REPORT-CR168-设置中心统一与模型视觉及Office修复验证.md)。
