---
id: EPIC-020
type: epic
title: 知识库与文档阅读编辑
status: 待确认
owner: IPC-A-20261210
---

## 目标用户与价值
让用户把项目资料沉淀为可检索的知识库，并在应用内阅读或编辑 Markdown、PDF、Word、Excel 和 PPT。

## 范围
- 知识库创建、目录组织、全文检索与反链。
- Markdown、PDF、Office 文档的阅读与搜索。
- Word、Excel、PPT 的内置编辑与保存重开。

## 不包含
- 读取未经授权的生产或个人私密文档。
- 承诺旧版 `.doc/.xls/.ppt` 全部原生编辑。

## 成功标准
- 知识库内容可按标题与正文检索并打开原文。
- 常见 Office 文件可打开、编辑并保存后重开。
- 无权限资料不会出现在检索结果或阅读入口。

## 建模依据
- `docs/Plan/Feature/FEAT-009-知识库目录与正文阅读.md`
- `docs/PRD/CR-150-知识库内置Office编辑器.md`
- `src/modules/knowledge/native/`
- `src-tauri/src/commands/kb_edit.rs`
