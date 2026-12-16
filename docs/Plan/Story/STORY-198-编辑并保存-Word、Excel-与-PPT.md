---
id: STORY-198
type: story
parent: FEAT-053
title: 编辑并保存 Word、Excel 与 PPT
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户可以对现代 Office 文件做基础编辑并保存，再次打开内容保持一致。

## 验收标准
- AC-01 编辑后保存成功并生成可读回执。
- AC-02 关闭再打开文件内容与保存前一致。
- AC-03 保存冲突时不覆盖外部新版本。

## 建模依据
- `docs/Plan/Story/STORY-182-知识库内置Office打开与编辑.md`
- `src-tauri/src/commands/kb_edit.rs`
