---
id: STORY-185
type: story
parent: FEAT-047
title: 维护史诗、特性与用户故事层级
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户可以按平台规则建立三级需求结构，并从父项快速新增子项。

## 验收标准
- AC-01 史诗下只能新增特性，特性下只能新增用户故事。
- AC-02 新建节点自动分配唯一编号并写入 front matter。
- AC-03 删除或移动节点时校验父链，跨项目挂载被拒绝。

## 建模依据
- `src/modules/projects/requirementForm.tsx`
- `src-tauri/src/commands/ai_tools.rs`
