---
id: STORY-195
type: story
parent: FEAT-052
title: 创建知识库并授权项目
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户可以把资料集中到一个知识库，并只授权给需要的项目。

## 验收标准
- AC-01 创建知识库后自动生成受管目录。
- AC-02 未授权项目在列表中看不到该库正文。
- AC-03 授权变更后检索结果按新权限刷新。

## 建模依据
- `docs/Plan/Feature/FEAT-008-项目知识授权与只读检索.md`
- `src-tauri/src/commands/kb_*.rs`
