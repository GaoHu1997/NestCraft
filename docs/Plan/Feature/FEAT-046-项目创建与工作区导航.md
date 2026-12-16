---
id: FEAT-046
type: feature
parent: EPIC-017
title: 项目创建与工作区导航
status: 待确认
owner: IPC-A-20261210
---

## 目标
让用户用一个本地目录创建编码项目，并从首页、项目列表和项目工作区一致地进入需求、文件和会话。

## 范围
- 项目名称、类型、根目录校验。
- 项目列表、最近项目与工作区页签。
- 目录不存在或不可读时的错误提示。

## 成功标准
- 创建后立即可在项目列表看到并重新打开。
- 根目录无效时不创建半成品项目。
- 项目切换不会丢失其他项目的会话状态。

## 建模依据
- `src-tauri/src/commands/projects.rs`
- `src/modules/projects/ProjectHome.tsx`
- `src/modules/projects/Workspace.tsx`
