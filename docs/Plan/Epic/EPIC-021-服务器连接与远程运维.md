---
id: EPIC-021
type: epic
title: 服务器连接与远程运维
status: 待确认
owner: IPC-A-20261210
---

## 目标用户与价值
让用户从工作台管理 SSH 主机、传输文件并执行受审批的部署操作，保留可核验的状态与日志。

## 范围
- 主机配置、连接与终端会话。
- 文件上传下载、哈希校验与冲突保护。
- 部署计划、审批、执行状态与回执。

## 不包含
- 无审批的直接生产变更。
- 保存明文私钥或绕过主机信任校验。

## 成功标准
- 新主机可保存并建立受信连接。
- 上传下载在哈希不一致时拒绝覆盖。
- 部署状态区分 prepared、approved、succeeded 与 unknown。

## 建模依据
- `docs/Plan/Feature/FEAT-016-主机列表与连接工作台.md`
- `docs/Plan/Feature/FEAT-017-运维授权与操作审批.md`
- `src-tauri/src/commands/servers/`
- `src/modules/servers/`
