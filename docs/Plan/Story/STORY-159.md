---
id: STORY-159
type: story
parent: FEAT-039
status: 已就绪
owner: 产品基线
title: 导入本地资料并建立索引
summary: 用户可以导入 Markdown 和办公文档，系统建立可检索索引并报告失败。
---

# STORY-159：导入本地资料并建立索引

用户可以导入 Markdown 和办公文档，系统建立可检索索引并报告失败。

## 用户价值

用户可以导入 Markdown 和办公文档，系统建立可检索索引并报告失败。

## 验收标准

- AC-STORY-159-01：可以导入 Markdown、Word、PPT、Excel、PDF 等支持的资料。
- AC-STORY-159-02：导入后显示解析与索引状态，完成后可以被检索。
- AC-STORY-159-03：重复文件按内容或路径去重，不产生重复条目。
- AC-STORY-159-04：解析失败保留原文件并记录原因，可重试而不影响其他资料。