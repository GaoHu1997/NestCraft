---
id: STORY-189
type: story
parent: FEAT-049
title: 选择 CLI 执行器、模型与思考强度
status: 待确认
owner: IPC-A-20261210
---

## 用户价值
用户可按任务需要切换执行器和模型，并知道当前实际使用的配置。

## 验收标准
- AC-01 执行器列表显示已安装版本和可用状态。
- AC-02 模型选择会写入会话配置并在请求中生效。
- AC-03 模型不可用时明确提示，不静默回退到其他模型。

## 建模依据
- `docs/Plan/Feature/FEAT-015-CLISDK装卸与会话可用性.md`
- `docs/Test/REPORT-CR144-Grok模型注入诊断.md`
