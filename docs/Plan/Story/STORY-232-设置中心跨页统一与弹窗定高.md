---
id: STORY-232
type: story
title: "设置中心跨页统一与弹窗定高"
parent: FEAT-013
---

# STORY-232：设置中心跨页统一与弹窗定高

- 类型：界面重构 / 缺陷
- 所属 Feature / PRD：[FEAT-013 统一设置入口与菜单](../Feature/FEAT-013-统一设置入口与菜单.md)／[CR-168](../../PRD/CR-168-设置中心统一与模型视觉及Office打开修复.md)
- 来源与确认依据：2026-12-18 用户「现在设置的各页面风格不统一……不应因为切换菜单导致弹出框高度变化，同一个菜单不同 tab 的样式、操作尽可能统一」；按本条直接授权正式编码。
- 负责人／优先级／状态：lead／P1／已实现，待验收。
- 目标：设置中心七个一级页共用同一个壳与规格，切换菜单不再导致弹窗或标题区尺寸跳动，二级页签样式一致。
- 本次包含：`.set-modal` 恒为 1040×700（受限视口自适应）、统一 68px 页头与 `TABS[].sub` 说明、统一 `.set-scroll` 内边距、统一二级页签规格与计数徽章。
- 不包含：不改模型路由内部抽屉、能力管理 CR-164 结构、数据与业务逻辑。

## 验收标准
- AC-STORY-232-01：7 个一级菜单互相切换时 `dialog.set-modal` 宽高恒一致（1440×900 → 1040×700），无跳动。
- AC-STORY-232-02：所有一级页页头 68px、18px 标题＋一行 11.5px 说明（取自 `TABS[].sub`）；正文 padding 一致 18/24/28。**2026-12-21 BUG-053／UI-CR140-013-v2 修订**：可见通用页 `.set-scroll` 顶部内边距为 0px，使分组粘附条贴滚动区顶边；左右 24、底部 28 与其它页的 18/24/28 口径不变，本例外不改变其它页统一规则。
- AC-STORY-232-03：设置内二级页签统一 42px 高 / 12.5px 字号 / 2px 主色下划线 / 同款数量徽章（模型管理、SDK 与 CLI、能力管理、插件）。
- AC-STORY-232-04：`UI-SCROLL-001`（UI-CR049-v1，700ms）滚动显隐不变。

## 方案与验证
- 方案：[LLD-CR168 §1](../../LLD/LLD-CR168-设置中心统一与模型视觉及Office打开修复方案.md)；设计：[UI-CR168-v1](../../UI/文档/UI-CR168-设置中心统一与模型检测重构.md)；原型：`UI/仿真原型UI.html?design=settings-cr168`。
- 实现位置：`src/modules/settings/cr168-unified.css`、`src/modules/settings/index.tsx`。
- 验证：`scripts/verify-cr168-software.mjs` → `docs/Test/cr168-software-results.json`；详见 [REPORT-CR168](../../Test/REPORT-CR168-设置中心统一与模型视觉及Office修复验证.md)。
- 验收结论：待验收（真实 Tauri 窗口未验证）。
