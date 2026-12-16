---
id: STORY-213
type: story
parent: FEAT-061
title: 配置模型供应商与模型清单
status: 待澄清
---

## 目标
作为使用者，我希望录入供应商端点与密钥、拉取或登记模型，以便会话可以选择可用模型。

## 本次包含 / 不包含
- 包含：Anthropic/OpenAI 双协议端点、密钥受管存储与掩码、模型清单与能力标记、连接测试与错误提示。
- 不包含：明文导出密钥、绕过端点协议限制的模型映射。

## 验收标准
- AC-STORY-213-01：给定供应商端点与密钥，当保存后重新打开设置，则密钥以掩码显示且不回显明文。
- AC-STORY-213-02：给定错误的端点或密钥，当测试连接，则返回可读失败原因，不把失败标为可用。
- AC-STORY-213-03：给定供应商模型清单，当保存模型，则会话模型选择器只展示已登记且兼容的模型。

## 建模依据
- 平台规则与流程：AGENTS.md §7.1。
- 文档：docs/PRD/CR-118-模型路由组与密钥作用域.md、docs/PRD/CR-085-FEAT014-供应商模式与排序.md。
- 代码：src-tauri/src/commands/providers.rs、model_probe.rs、src/modules/settings/（模型设置）、DB provider/key/endpoint/model。
