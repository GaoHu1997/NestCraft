---
id: STORY-184
type: story
parent: FEAT-046
title: 在项目工作区打开需求、文件与设计资料
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户进入项目后能从同一工作区切换需求树、源码和设计资料，不必离开当前项目。

## 验收标准
- AC-01 工作区显示需求、文件、设计等页签且可来回切换。
- AC-02 选择文件后能打开内容并保留标签页。
- AC-03 项目切换后原项目的未保存状态不被覆盖。

## 建模依据
- `src/modules/projects/Workspace.tsx`
- `docs/Plan/Feature/FEAT-001-工作台框架与可操作评审.md`
