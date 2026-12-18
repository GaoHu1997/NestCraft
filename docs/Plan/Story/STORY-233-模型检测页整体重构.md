---
id: STORY-233
type: story
title: "模型检测页整体重构"
parent: FEAT-014
---

# STORY-233：模型检测页整体重构

- 类型：界面重构
- 所属 Feature / PRD：[FEAT-014 供应商模型与能力适配](../Feature/FEAT-014-供应商模型与能力适配.md)／[CR-168](../../PRD/CR-168-设置中心统一与模型视觉及Office打开修复.md)
- 来源与确认依据：2026-12-18 用户「模型检测整个页面都需要重构」；按本条直接授权正式编码。
- 负责人／优先级／状态：lead／P1／已实现，待验收。
- 目标：模型检测页与设置工作台语言一致，配置、结果、20 针清单层级清晰且状态完整。
- 本次包含：三段卡片布局（配置卡→六格结果概览→20 针两列清单）；保留全部既有 probe IPC/状态/文案/aria 契约；六态全部覆盖。
- 不包含：不改探针定义、评分或归因算法；不改后端接口。

## 验收标准
- AC-STORY-233-01：模型检测页呈现 `probe-config-card`、六格 `probe-result` 指标块、`probe-list-card` + `.probe-rows` 两列清单（≤720px 单列）。
- AC-STORY-233-02：空闲／运行中／已检测／证据不足／历史回看／供应商读取失败重试六态均可用且文案/角色与原实现一致。
- AC-STORY-233-03：20 针 P1–P20 固定名称、状态点 aria-label、耗时、进度条、归因行、历史 `role=listbox`/`aria-selected` 原样。
- AC-STORY-233-04：`UI-SCROLL-001` 动态显隐在 `.set-scroll` 与 `.probe-rows` 通过。

## 方案与验证
- 方案：[LLD-CR168 §2](../../LLD/LLD-CR168-设置中心统一与模型视觉及Office打开修复方案.md)；设计：[UI-CR168-v1](../../UI/文档/UI-CR168-设置中心统一与模型检测重构.md)；原型：`UI/仿真原型UI.html?design=settings-cr168&page=probe`。
- 实现位置：`src/modules/settings/SettingsModelProbe.tsx`、`src/modules/settings/cr168-unified.css`。
- 验证：见 [REPORT-CR168](../../Test/REPORT-CR168-设置中心统一与模型视觉及Office修复验证.md) 与 `docs/Test/cr168-software-results.json`。
