---
id: STORY-203
type: story
parent: FEAT-056
title: 配置模型供应商、密钥与模型
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户可以把 OpenAI/Anthropic 兼容服务接入平台，并选择可用模型。

## 验收标准
- AC-01 保存名称、协议和 Base URL 后可测试连接。
- AC-02 密钥保存后仅显示掩码。
- AC-03 模型探测失败显示状态码与原因。

## 建模依据
- `docs/Plan/Feature/FEAT-014-供应商模型与能力适配.md`
- `src/modules/settings/`
