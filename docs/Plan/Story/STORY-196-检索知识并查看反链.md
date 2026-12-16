---
id: STORY-196
type: story
parent: FEAT-052
title: 检索知识并查看反链
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户可以用关键词找到资料，并看到哪些文档引用了当前内容。

## 验收标准
- AC-01 标题与正文命中均出现在结果中。
- AC-02 点击结果可定位到原文片段。
- AC-03 反链列表随文档移动或删除更新。

## 建模依据
- `docs/Plan/Feature/FEAT-009-知识库目录与正文阅读.md`
- `src/modules/knowledge/`
