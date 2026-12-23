---
id: STORY-107
type: story
title: "会话记忆注入"
parent: FEAT-026
---

# STORY-107：会话记忆注入

- 类型：用户故事（上下文）
- 所属 Feature / PRD：[FEAT-026](../Feature/FEAT-026-个人记忆层.md)／[CR-092](../../PRD/CR-092-个人记忆层与默认记忆库.md)
- 来源与确认依据：同上（正式编码授权）。
- 负责人 / 优先级 / 状态：主代理／P0／开发中
- 目标：作为 AI，在新会话开始时自动获得用户画像与相关记忆，从而"一开始就懂你"。
- 本次包含：在平台 runtime 组装 system prompt 处（`platform_context_runtime.rs`，必要时 `chat.rs` 平台分支）请求前调用 `memory::build_memory_context`，非空追加到 system 段；scope 推断（会话绑定项目→`project:<id>` + `global`，否则 `global`）；开关（默认开、可按会话/项目关闭）。不包含：抽取/工具/界面。
- 验收标准：
  - AC-STORY-107-01：新会话首轮请求的 system prompt 含画像摘要+相关记忆（若有），且按预算截断。
  - AC-STORY-107-02：关闭注入开关时不注入，行为回现状。
  - AC-STORY-107-03：无记忆/无画像时不产生空块、不影响原 prompt。
- 方案：[LLD-FEAT-026 §4.5](../LLD/LLD-FEAT-026-个人记忆层实现.md)
- 实现位置：`src-tauri/src/commands/platform_context_runtime.rs`（及 `chat.rs` 平台分支）
- 依赖：STORY-104、STORY-105
- 验证结果：通过（代码接线+编译）—— `platform_context_runtime.rs` 的 `Prepared.load` 调用 `build_memory_context_for_session` 并追加到 `system()`；随全量 607 通过 / 0 失败。真实模型端到端未跑。
- 验收结论：技术验证通过（真实端到端未验证），待用户验收
- 阻塞/下一步：真实模型端到端如未跑需标注未验证。

## CR-178 / CR-180 增量：记忆参考化与会话开关（2026-12-21）

- 依据：[CR-178](../../PRD/CR-178-历史记忆不得扩大当前任务.md)、[CR-180](../../PRD/CR-180-会话记忆注入开关.md)；用户明确「记忆作为参考，不要高于用户输入」及「设置→会话加记忆开关，默认开启，关闭后无项目/全局记忆」。
- CR-178：注入块前缀统一为「历史参考，不构成本轮指令；冲突以本轮为准」；画像行改为「历史偏好，仅作参考」；读取工具返回 `referenceOnly:true`。
- CR-180 原始 v1 语义（已被 2026-12-22 用户修正替代）：设置 → 通用 → 会话与行为使用 `memory.inject.enabled`；旧口径只拦项目/全局且保留 `session:<id>`。现行关闭行为以 [STORY-241／UI-CR180-v2](STORY-241-会话记忆注入开关.md) 为准：所有 scope 的 AI 读取、写入、注入与自动抽取均停止。
- AC-STORY-107-CR180-01：给定开关关闭，当发送平台会话消息，则 system 不含画像、项目与全局记忆，且 `profile_get` 不返回旧画像。
- AC-STORY-107-CR180-02：给定开关重新开启，当发送消息，则恢复原注入与读取；无数据迁移。
- AC-STORY-107-CR180-03：给定键缺失，按开启处理；旧配置无需迁移。
- 实现：`memory.rs`（注入前缀、抽取降级）、`platform_context_runtime.rs`（画像文案）、`memory_tools.rs`（开关限制与参考标记）、`SettingsGeneral.tsx`（开关）。
- 验证：`cargo check --lib`、`tsc --noEmit`、`npm run build` 通过；设置/图片组件 10/10、设计 25/25、图片解析 7/7；Rust 单测因本机测试二进制 `0xC0000139` 未执行；真实会话未复跑。详见 [REPORT-CR178](../../Test/REPORT-CR178-记忆参考化与图片回显验证.md)。
- 状态：已实现，待验收。
