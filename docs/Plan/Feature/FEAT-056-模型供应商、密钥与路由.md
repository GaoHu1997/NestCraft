---
id: FEAT-056
type: feature
parent: EPIC-022
title: 模型供应商、密钥与路由
status: 待确认
owner: IPC-A-20261210
---

## 目标
让用户配置 OpenAI/Anthropic 兼容供应商、密钥和模型目录，并选择默认模型。

## 范围
- 供应商名称、协议、Base URL。
- 密钥保存、掩码显示与模型探测。
- 模型排序、能力标签和默认路由。

## 成功标准
- 保存后密钥不以明文回显。
- 模型探测失败给出协议与状态码。
- 会话可选择已启用模型且不静默替换。

## 建模依据
- `docs/Plan/Feature/FEAT-014-供应商模型与能力适配.md`
- `src-tauri/src/commands/providers*`
- `src/modules/settings/`
