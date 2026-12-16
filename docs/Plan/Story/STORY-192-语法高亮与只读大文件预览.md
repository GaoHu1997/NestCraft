---
id: STORY-192
type: story
parent: FEAT-050
title: 语法高亮与只读大文件预览
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户阅读不同语言文件时能获得稳定的着色和性能保护。

## 验收标准
- AC-01 JS/TS/Rust/Python/Markdown 等文件按语言着色。
- AC-02 超大文件进入只读窗口并按需加载。
- AC-03 切换主题后代码颜色仍可读。

## 建模依据
- `src/modules/editor/syntax.ts`
- `src/modules/editor/WindowPreview.tsx`
