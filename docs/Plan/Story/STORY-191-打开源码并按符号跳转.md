---
id: STORY-191
type: story
parent: FEAT-050
title: 打开源码并按符号跳转
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户可以在不离开工作台的情况下阅读源码并快速定位类、方法或引用。

## 验收标准
- AC-01 文件树可展开并打开常见源码文件。
- AC-02 Ctrl 点击类或方法可跳转到定义。
- AC-03 无法解析时提示原因，不打开空白页。

## 建模依据
- `docs/LLD/WP-FEAT007-20261210-编码阅读完善.md`
- `src/modules/editor/CodeArea.tsx`
