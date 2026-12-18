---
id: STORY-236
type: story
title: "关闭按钮提示文案精简"
parent: FEAT-001
---

# STORY-236：关闭按钮提示文案精简

- 类型：界面文案修正
- 所属 Feature / PRD：[FEAT-001 工作台框架与可操作评审](../Feature/FEAT-001-工作台框架与可操作评审.md)／[CR-168](../../PRD/CR-168-设置中心统一与模型视觉及Office打开修复.md)
- 来源与确认依据：2026-12-18 用户「现在所有的关闭按钮提示文字都太多了，精简，没需要写一堆。」
- 负责人／优先级／状态：lead／P2／已实现，待验收。
- 目标：所有关闭图标按钮的悬浮提示统一为「关闭」二字；读屏名称保持原 `aria-label`。
- 本次包含：`App.tsx` 窗口页签与窗口关闭 `title`、`top-window-tabs.tsx` 折叠列表关闭 `title`、`settings/index.tsx` 设置关闭 `title`、`Workbench.tsx` 侧栏/辅助栏关闭 `title` 改为「关闭」。
- 不包含：不改任何关闭确认弹窗的业务警告文案；不改 `aria-label`。

## 验收标准
- AC-STORY-236-01：所有上述按钮的 `title` 均为「关闭」二字，不含解释长句或动态名称串；`aria-label` 保持原完整描述。
- AC-STORY-236-02：点击行为、焦点回归与关闭确认无障碍不变。

## 方案与验证
- 方案：[LLD-CR168 §5](../../LLD/LLD-CR168-设置中心统一与模型视觉及Office打开修复方案.md)。
- 实现位置：`src/App.tsx`、`src/components/top-window-tabs.tsx`、`src/modules/settings/index.tsx`、`src/modules/workbench/Workbench.tsx`。
- 验证：`scripts/verify-cr168-software.mjs` 的 title 断言；见 [REPORT-CR168](../../Test/REPORT-CR168-设置中心统一与模型视觉及Office修复验证.md)。
