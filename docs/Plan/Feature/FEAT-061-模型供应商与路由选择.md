---
id: FEAT-061
type: feature
parent: EPIC-024
title: 模型供应商与路由选择
status: 待澄清
---

- 类型：Feature
- 目标用户与价值：使用者能配置一次模型供应商与密钥，在会话中按兼容性选择模型与思考强度，不因协议差异反复改配置。
- 范围 / 不包含：供应商/密钥/端点、模型清单与能力标记、路由组与思考强度、兼容性校验；不包含模型指纹采集与第三方检测。
- 整体验收：密钥不明文回显；不可用模型给出原因；切换后实际请求使用所选模型。
- 建模依据：docs/PRD/CR-118-模型路由组与密钥作用域.md、docs/PRD/CR-085-FEAT014-供应商模式与排序.md；代码 src-tauri/src/commands/providers.rs、model_routing.rs、model_probe.rs，src/modules/chat/ModelPicker.tsx、src/modules/settings/。

## 子项
- STORY-213 配置模型供应商与模型清单（本 Feature 直属，文档见 ../Story/）
- STORY-214 会话内切换模型与思考强度（本 Feature 直属，文档见 ../Story/）
