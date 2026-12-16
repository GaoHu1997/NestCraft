---
id: FEAT-054
type: feature
parent: EPIC-021
title: SSH 主机与文件传输
status: 待确认
owner: IPC-A-20261210
---

## 目标
让用户保存主机、建立 SSH 连接并在本地与远端之间安全传输文件。

## 范围
- 主机、端口、认证方式与信任确认。
- 终端会话、命令执行与输出。
- 上传下载、目标路径与 SHA-256 校验。

## 成功标准
- 首次连接要求确认主机指纹。
- 传输前校验本地文件与目标路径。
- 断线后状态明确且不自动重放危险命令。

## 建模依据
- `src-tauri/src/commands/servers/`
- `src-tauri/src/ssh/`
- `docs/Plan/Feature/FEAT-016-主机列表与连接工作台.md`
