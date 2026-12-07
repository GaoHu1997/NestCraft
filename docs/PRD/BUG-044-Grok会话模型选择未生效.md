# BUG-044：Grok 会话模型选择未生效

- 状态：待验收（源码修复、7 项定向单测与真实 Grok CLI 的 ACP 合成探针已通过；尚未用新构建替换便携版，真实 TierFlow 会话端到端未复验）。
- 来源：2026-12-03 用户反馈 Grok 会话 `sess-e5cd2f46460f4d39ade202c72a5dda91` 失败，并要求按显式模型选择机制修复。
- 归属：FEAT-015「CLI/SDK 装卸与会话可用性」；复用 STORY-083 的 Grok 适配范围。
- 负责人 / 优先级 / 依赖：当前执行代理 / 高 / Grok CLI 1.0.100、TierFlow 供应商模型目录。

## 1. 现象与证据

会话 `sess-e5cd2f46460f4d39ade202c72a5dda91` 绑定 `grok` CLI、供应商模型 `tierflow`。实际失败链路为：

1. Grok 在 `session/new` 阶段先建立会话。此时模型目录仍在刷新：首次与第二次刷新失败，约 0.8 秒后才成功返回 3 个模型。
2. 应用在会话建立后立即发送 `session/prompt`，没有先显式写入会话模型。
3. Grok 该轮实际使用内置默认模型 `grok-4.6`，而不是会话选择的 `tierflow`。
4. TierFlow 不提供 `grok-4.6`，上游返回 HTTP 404 `model_not_found`，Grok 将其收敛为内部错误终态。

关键证据：

- 会话事件 `events.jsonl` 的 `turn_started` 记录 `model_id` 为 `grok-4.6`。
- `unified.jsonl` 记录上游 404「模型不存在或不可访问」。
- 同一日志显示模型目录通知在 prompt 发出之后才完成，构成冷启动竞态。

另一个会话 `sess-c567855fbc514d15a375fe1159f717f7` 位于 Codex profile，不属于 Grok 适配器。其失败为 Codex 请求携带的 reasoning 参数被供应商拒绝（`input.reasoning is invalid or missing`），由独立问题跟踪，不在本缺陷修复范围内。

## 2. 根因

- CLI 启动参数 `--model <id>` 不能保证在模型目录尚未加载时落到 ACP 会话的推理模型上；Grok 会先回退到内置默认模型。
- 应用只依赖启动参数，未在 `session/new` 成功后通过 ACP 写入模型，也未确认写入是否生效。
- 模型写入前没有覆盖模型目录冷启动窗口，因此即使目录稍后可用，首轮仍会使用错误模型。

## 3. 修复范围

- 在 `session/new` 成功后读取 `models` 与 `configOptions`。
- 用户显式选择模型时，在 `session/prompt` 之前通过 `session/set_config_option` 写入模型；无模型配置项时兼容 `session/set_model`。
- 写入后核对 `configOptions.currentValue`；未确认生效不得发送 prompt。
- 模型目录尚未就绪时进行有限重试；最终仍不可用时明确失败，禁止静默回退默认模型。
- 工具审批只在 prompt 阶段生效，模型协商阶段不得误用审批通道。

不包含：Codex 的 reasoning 参数兼容、Grok CLI 本身、供应商模型目录服务、界面布局调整。

## 4. 验收标准

- AC-BUG044-01（显式选择）：请求模型非空且会话提供模型配置项时，发送 prompt 前必须发送 `session/set_config_option`。
- AC-BUG044-02（生效确认）：只有配置项 `currentValue` 等于请求模型时才发送 prompt；未确认时等待配置更新，超时则失败。
- AC-BUG044-03（目录竞态）：模型目录晚于会话就绪时允许有限重试；重试期间不得提前发送 prompt。
- AC-BUG044-04（失败关闭）：请求模型不可用或写入失败时，返回包含所选模型与可用模型的明确错误，不发送 prompt、不使用默认模型继续。
- AC-BUG044-05（兼容路径）：无模型配置项但 `models.availableModels` 提供请求模型时，使用 `session/set_model`；成功响应可为空。
- AC-BUG044-06（无选择回归）：未指定模型时保持既有行为，直接发送 prompt。
- AC-BUG044-07（协议回归）：工具权限请求只在 prompt 阶段进入审批；模型协商请求 ID 与响应匹配不串线。

## 5. 验收方式

- 单元测试覆盖模型配置项识别、分组选项、写入选择、生效确认、错误文案与请求形状。
- 本地 ACP 合成会话验证 `set_config_option` 后上游请求实际使用目标模型。
- 真实 TierFlow 会话复验 `tierflow` 轮次不再请求 `grok-4.6`。

## 6. 实际验证（2026-12-03）

- 交接阶段 `cargo check --lib --offline` 通过；最终复跑被工作区其他未提交改动阻断（`knowledge.rs` 调用 `kb_live_directory.rs` 的 `pub(super)` 函数，`E0603`），该错误不属于本缺陷变更文件。
- `commands::grok` 定向单测 7/7 通过。
- 真实 Grok CLI 1.0.100 ACP 合成探针通过：启动 `diag-local`、显式设置 `diag-alt` 后，上游主推理请求与结束帧均为 `diag-alt`；启动参数已为 `diag-alt` 时仍执行显式写入。
- 真实 NestCraft 应用 + TierFlow 端到端未复验：未构建并替换 `D:\devlop\NestCraft_portable\NestCraft.exe`。
- 详细证据与未验证项见[验证记录](../Test/REPORT-BUG044-Grok模型协商验证.md)。

[实现方案](../LLD/LLD-BUG044-Grok-ACP模型协商.md) · [Story](../Plan/Story/STORY-083-修正grok-CLI适配器.md#bug-044-grok-会话模型选择未生效) · [验证记录](../Test/REPORT-BUG044-Grok模型协商验证.md)
