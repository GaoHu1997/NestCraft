---
id: STORY-200
type: story
parent: FEAT-054
title: 上传下载文件并校验哈希
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户可以在本地与远端之间传输文件，并避免覆盖不一致的版本。

## 验收标准
- AC-01 上传前计算本地文件 SHA-256。
- AC-02 下载目标已存在且哈希不同时拒绝覆盖。
- AC-03 传输结果包含目标路径与校验状态。

## 建模依据
- `docs/Plan/Feature/FEAT-016-主机列表与连接工作台.md`
- `src-tauri/src/commands/servers/`
