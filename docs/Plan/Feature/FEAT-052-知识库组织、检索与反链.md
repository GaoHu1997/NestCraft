---
id: FEAT-052
type: feature
parent: EPIC-020
title: 知识库组织、检索与反链
status: 待确认
owner: IPC-A-20261210
---

## 目标
让用户创建知识库、组织目录、检索正文并查看双向链接。

## 范围
- 知识库与项目授权。
- 标题/正文检索、结果高亮与分页。
- 反链、相关卡片与资料索引。

## 成功标准
- 未授权项目无法读取知识库正文。
- 检索结果可定位到具体文档与片段。
- 删除或移动文档后索引与反链一致更新。

## 建模依据
- `docs/Plan/Feature/FEAT-008-项目知识授权与只读检索.md`
- `src-tauri/src/commands/kb_*.rs`
- `src/modules/knowledge/`
