---
id: FEAT-047
type: feature
parent: EPIC-017
title: 需求树与设计资料管理
status: 待确认
owner: IPC-A-20261210
---

## 目标
按史诗→特性→用户故事维护需求，并把 PRD、设计、代码和验证资料关联到当前项目。

## 范围
- 新建、编辑、移动和删除需求节点。
- 验收标准与状态维护。
- 设计资料目录扫描与只读阅读。

## 成功标准
- 父链缺失或跨项目挂载被拒绝。
- 需求源文件变化后索引能刷新。
- 设计资料只展示当前项目授权范围内的文件。

## 建模依据
- `src/modules/projects/requirementForm.tsx`
- `src-tauri/src/commands/requirement_scan.rs`
- `docs/Plan/Feature/FEAT-003-需求维护与交付验收.md`
