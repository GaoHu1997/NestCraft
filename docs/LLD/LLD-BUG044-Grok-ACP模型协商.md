# LLD-BUG-044：Grok ACP 模型协商

- 关联：[BUG-044](../PRD/BUG-044-Grok会话模型选择未生效.md) / [FEAT-015](../Plan/Feature/FEAT-015-CLISDK装卸与会话可用性.md) / [STORY-083](../Plan/Story/STORY-083-修正grok-CLI适配器.md)
- 范围：`src-tauri/src/commands/grok.rs`、`src-tauri/src/commands/chat.rs` 的 Grok 单轮会话建立与模型选择。
- 数据设计：无数据库变更。模型状态只存在于单轮 ACP 连接内。
- UI 设计：无布局或交互变化；失败沿用既有会话错误呈现，不新增页面、组件或状态视图。

## 1. 当前实现问题

原流程为：

```text
initialize → session/new → session/prompt
```

`session/new` 响应中的模型状态未被使用，启动参数是唯一的模型来源。Grok 在模型目录冷启动时会先返回会话，并把实际推理模型回退到内置默认值；随后目录刷新成功也不会重放首轮模型选择。因此会出现界面选择 `tierflow`、实际请求 `grok-4.6`、供应商返回 404 的分裂状态。

## 2. 选定方案

流程改为：

```text
initialize
  → session/new
  → 读取 models / configOptions
  → 无显式模型：session/prompt
  → 有显式模型：session/set_config_option（优先）
                 或 session/set_model（无模型配置项时）
  → 核对 currentValue
  → session/prompt
```

### 2.1 模型配置项识别

- 优先选择 `type == "select"` 且 `category == "model"` 的配置项。
- 兼容旧协议：其次选择 `type == "select"` 且 `id == "model"` 的配置项。
- 选项既支持平铺数组，也支持 `groupId` 分组数组；分组内 `value` 参与可用性判断与错误提示。

### 2.2 写入策略

| 条件 | 动作 |
| --- | --- |
| 存在模型配置项 | 始终发送 `session/set_config_option`，参数 `{sessionId, configId, value}` |
| 无配置项，`models.availableModels` 包含请求模型 | 发送 `session/set_model`，参数 `{sessionId, modelId}` |
| 无配置项，但 `models.currentModelId` 已是请求模型且可用列表包含它 | 直接发送 prompt |
| 请求模型为空 | 直接发送 prompt，保持既有行为 |
| 以上均不满足 | 等待模型目录更新，超时后失败关闭 |

存在配置项时**不因 `currentValue` 相同而跳过写入**。实测 Grok 可能在会话状态中显示目标模型，但推理轮次仍使用默认模型；显式重写是消除该分裂状态的必要动作。

### 2.3 生效确认

- 配置项写入后，以响应中的 `configOptions` 为准，要求目标配置项 `currentValue == 请求模型`。
- 响应未携带配置状态时，最多等待 3 秒的 `config_option_update`；收到匹配值后再发送 prompt。
- `session/set_model` 的成功响应按 ACP 契约允许为空，以成功响应为生效依据。
- 未确认生效时返回明确错误，不发送 prompt。

### 2.4 模型目录竞态

- 模型写入失败后最多重试 4 次，每次间隔 1.2 秒。
- 会话建立时完全缺少模型信息，则每 300 毫秒重新检查配置更新，最长等待 10 秒。
- 收到 `config_option_update` 时立即采纳新的 `configOptions`，满足条件可提前结束等待。
- 重试只发生在发送 prompt 之前；prompt 发出后不再受启动超时约束。

### 2.5 失败关闭

最终失败时：

- 向既有错误通道发送完整诊断，包含所选模型、可用模型与最后一次写入错误。
- 本轮返回明确中文错误，不发送 prompt，不静默使用默认模型。
- 可用模型最多展示 5 个，避免错误信息无限增长。

### 2.6 状态机与请求 ID

| 请求 | ID | 阶段 |
| --- | --- | --- |
| `initialize` | 1 | `Initialize` |
| `session/new` | 2 | `NewSession` |
| `session/set_config_option` / `session/set_model` | 3 | `ModelWrite` |
| `session/prompt` | 4 | `Prompt` |

工具权限判断只在 `Prompt` 阶段生效。模型协商期间收到权限请求按取消处理，避免审批状态机与模型状态机串线。

## 3. 代码变更

- `grok.rs::stream` 增加 `model_id` 入参，新增模型协商状态机与纯函数：
  - `config_options_from`
  - `model_option`
  - `model_choice_values`
  - `available_models_from`
  - `session_model_from`
  - `model_write_for`
  - `model_write_confirmed`
  - `model_failure`
- `chat.rs::run_grok_stream` 透传会话模型，`run_grok_stream` 调用处传入当前轮 `model_id`。
- 保留启动参数 `--model`，但不再把它视为 ACP 会话模型已生效的证据。

## 4. 验证

- `cargo check --lib --offline`：交接阶段通过；最终复跑被工作区其他未提交改动（`knowledge.rs` / `kb_live_directory.rs` 的 `E0603`）阻断，不属于本方案变更文件。
- `commands::grok` 定向单测 7/7 通过：模型配置项、分组选项、写入选择、确认逻辑、错误文案、请求形状。
- 真实 Grok CLI 1.0.100 的 ACP 合成探针通过：显式设置 `diag-alt` 后，`config_option_update`、写入响应、主推理请求与结束帧均为 `diag-alt`；启动参数已匹配时仍执行显式写入。
- 真实 TierFlow 会话未复验：尚未用新构建替换便携版。
- `cargo fmt --check` 未执行：`grok.rs` 现有风格不符合 rustfmt 全文件格式，直接格式化会产生大量无关改动。
- 实际证据与未验证项见[REPORT-BUG044](../Test/REPORT-BUG044-Grok模型协商验证.md)。

## 5. 风险与边界

- Grok 不同版本可能使用不同配置项 ID；实现以 `category` 优先、`id == "model"` 兼容，不写死具体模型。
- 模型目录刷新若超过 10 秒，仍会失败关闭；这是避免使用错误模型请求上游的有意取舍。
- 配置写入成功但 Agent 内部仍不生效属于 Grok 自身缺陷；当前实现会在确认阶段失败，不会静默继续。
- 不修改 Codex 的 reasoning 参数；`sess-c567...` 的失败另行处理。
