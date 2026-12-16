---
id: STORY-206
type: story
parent: FEAT-057
title: 审核逆向候选并登记需求
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户能查看逆向候选的证据和未知项，再决定是否接纳为正式需求。

## 验收标准
- AC-01 候选列表显示条目类型、标题和证据数量。
- AC-02 未审核候选不出现在正式需求树。
- AC-03 接纳后保留来源证据和父链，拒绝后不写入。

## 建模依据
- `docs/Test/REPORT-CR143-六步逆向模板调整.md`
- `src-tauri/src/commands/reverse_draft.rs`
