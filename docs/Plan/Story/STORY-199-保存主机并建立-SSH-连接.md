---
id: STORY-199
type: story
parent: FEAT-054
title: 保存主机并建立 SSH 连接
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户可以保存常用服务器并快速建立受信 SSH 会话。

## 验收标准
- AC-01 保存主机名称、地址、端口和认证方式。
- AC-02 首次连接显示并确认主机指纹。
- AC-03 连接失败显示网络或认证原因。

## 建模依据
- `src-tauri/src/commands/servers/`
- `src-tauri/src/ssh/`
