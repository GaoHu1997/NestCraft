---
id: STORY-204
type: story
parent: FEAT-056
title: 管理主题、日志与版本更新
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户可以调整界面主题、查看诊断日志并检查应用更新。

## 验收标准
- AC-01 浅色/深色主题切换后主要界面同步。
- AC-02 日志页可筛选并复制诊断信息。
- AC-03 更新检查失败不阻塞应用使用。

## 建模依据
- `docs/Plan/Feature/FEAT-013-统一设置入口与菜单.md`
- `src-tauri/src/updater.rs`
