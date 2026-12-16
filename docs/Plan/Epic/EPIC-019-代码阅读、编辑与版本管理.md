---
id: EPIC-019
type: epic
title: 代码阅读、编辑与版本管理
status: 待确认
owner: IPC-A-20261210
---

## 目标用户与价值
让用户在项目内直接阅读和编辑源码，利用符号跳转、语法高亮与 Git 差异快速理解变更并提交。

## 范围
- 文件树、标签页、代码编辑与只读预览。
- 符号定义、引用跳转和语法高亮。
- 工作区差异查看、提交与历史浏览。

## 不包含
- 替代完整 IDE 的调试器和插件生态。
- 未经确认的强制推送或历史改写。

## 成功标准
- 常见语言文件可正确着色并保持编辑状态。
- Ctrl 点击可定位类、方法或引用。
- Git 面板能区分已暂存、未暂存和未跟踪变更。

## 建模依据
- `docs/Plan/Feature/FEAT-007-文件草稿与分支上下文.md`
- `docs/LLD/LLD-FEAT007-编码阅读与高亮.md`
- `src/modules/editor/CodeArea.tsx`
- `src-tauri/src/commands/gitcmd.rs`
