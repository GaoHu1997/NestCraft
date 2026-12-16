---
id: STORY-183
type: story
parent: FEAT-046
title: 创建编码项目并绑定本地目录
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户可以把一个本地代码目录纳入工作台，并在后续会话、需求和 Git 操作中复用它。

## 验收标准
- AC-01 输入名称、类型和存在的绝对目录后创建成功，并返回项目 ID。
- AC-02 目录不存在或不可读时拒绝创建并显示原因。
- AC-03 创建后项目出现在列表，重新打开仍指向同一根目录。

## 建模依据
- `docs/Plan/Story/STORY-146.md`
- `src-tauri/src/commands/projects.rs`
