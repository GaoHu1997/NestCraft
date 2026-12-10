# RESEARCH-034：Codex、ZCode、DSH 会话名称生成机制对照与改造方案

- 日期：2026-12-09
- 性质：只读源码调研与修改建议，不构成正式编码授权。
- 目标：核对三类参考实现的会话名称生成时机、生成来源、失败回退和人工改名保护，并与本项目现行实现比较。
- 范围：Codex CLI/TUI、ZCode CLI runtime、DeepSeek Harness（DSH）session-title；不把参考项目的产品界面或私有服务当作本项目依赖。
- 版本：Codex 本轮克隆固定 `de9e759d91a715791780695a54a4fcde26c6607a`；ZCode 复用固定 `a4b4445141eb7d3b3e99eada9292775383bfc44e`；DSH 复用固定 `841f76d3c51966375ebed9b25512ebce4ac02079`。仅阅读源码、配置和既有测试，未运行上游程序或调用真实模型。
- 资料限制：Codex App 官方指南本轮请求发生传输 EOF，未获取正文；桌面端内部实现保持未核实。结论依据公开固定源码，不以开源 TUI 自动代表闭源桌面产品。

## 1. 结论先行

三者的共同模式不是“创建会话时同步调用一次模型”，而是：

1. **先写入可读名称**：首条用户消息被接受后立即显示确定性回退，避免侧栏长期停留在“待生成”。
2. **再运行独立标题侧车**：标题任务不阻塞主回复，并有独立执行约束。Codex 使用 JSON schema，ZCode 提示返回 JSON 并容错解析，DSH 首消息提供方要求单行纯文本；三者并非采用相同输出格式。
3. **只允许一次有效写回**：标题写回前检查会话仍是自动命名状态；人工重命名、更新的首条输入或更新的代次会使旧结果失效。
4. **保留来源和可恢复性**：参考实现区分 fallback、generated/provider、user/custom，并支持失败后保留回退或显式重试。

本项目目前已经解决“首条消息保存后即时命名”和历史补齐，但仍是**宿主本地规则摘要**。事务与显式资格 marker 已保护人工改名；缺少的是模型标题侧车及其所需的持久来源、任务代次和过期任务保护。因此建议按依赖顺序拆分：

- **P0（基础）**：保留现有模块、事务与人工改名保护，补充区分回退／模型／人工来源所需的最少状态；增加异步任务代次和条件写回。
- **P1（核心效果）**：首发落库后先显示本地回退，再异步生成模型摘要。建议新建普通会话自动运行一次，后续不逐轮改名；请求失败保留回退。本轮仅建议，增加模型费用的行为尚未确认、更未实施。

## 2. 参考实现

### 2.1 Codex

证据：[thread_title.rs](https://github.com/openai/codex/blob/de9e759d91a715791780695a54a4fcde26c6607a/codex-rs/tui/src/app/thread_title.rs#L71)、[普通消息触发](https://github.com/openai/codex/blob/de9e759d91a715791780695a54a4fcde26c6607a/codex-rs/tui/src/app/thread_routing.rs#L2453)、[名称写回保护](https://github.com/openai/codex/blob/de9e759d91a715791780695a54a4fcde26c6607a/codex-rs/tui/src/app_server_session.rs#L450)。

- **触发**：普通无名会话收到已完成的用户消息项通知后调用 `generate_thread_title`；不是等待助手完成答复。侧聊另有首次直接提交触发路径，不能笼统认为分叉都跳过。
- **兜底**：从首条消息提取 Markdown 文本，最多约 60 个字符，在模型完成前直接显示；空消息不生成普通标题。
- **模型侧车**：使用临时结构化线程或 Cloud title endpoint，工具为空、只读权限、独立 30 秒超时；输出要求 `{title: string}`，最长 36 字符、尽量少于 5 个词、使用用户语言、祈使动词开头。
- **模型选择**：Cloud／OpenAI 路由且可用时优先专用 `gpt-5.6-luna` 低推理档，否则使用当前会话模型。
- **写回保护**：保存前读取当前名称，与 `expected_name` 比较；名称已被人工修改时放弃旧结果。取消令牌会中止待处理请求。
- **重要边界**：本轮证据是开源 TUI 客户端及其 Cloud 标题请求路径，不能据此宣称已查明闭源 Codex 桌面端所有触发、提示词和模型选择。

### 2.2 ZCode

证据：[title-generation-sidecar.ts](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/apps/zcode-cli/packages/core/src/runtime/methods/title-generation-sidecar.ts#L54)、[session-title.ts](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/apps/zcode-cli/packages/core/src/runtime/methods/session-title.ts#L24)。

- **触发**：首条普通交互输入落库后异步启动；要求 root、interactive、无父会话、首轮、存在标题配置。短输入可跳过模型调用，避免把“hi”改成泛化标题。
- **模型侧车**：独立后台调用，无工具；提示词明确“只生成标题，不回答、不执行用户请求”，要求单个 JSON 对象。输入最多约 1,200 字符，标题最多 100 字符，默认超时 60 秒。
- **生成策略**：默认跟随当前会话模型，也允许独立 `titleGeneration.modelSelection`；闲时执行模型会冻结选择和资源绑定，避免主轮结束后模型漂移。
- **来源与 CAS**：持久化 `titleSource`（默认／首条输入／generated／custom）和标题消息 ID；写回要求来源仍在自动集合中，人工 `custom` 或首条输入已编辑时拒绝旧结果。
- **失败处理**：模型失败、工具调用、空输出均保留已有标题并记录 telemetry；本轮未证实普通会话有通用显式重试入口，不应把失败后必然自动重试写成参考事实。

### 2.3 DSH

证据：[标题服务](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/session/session-title/src/index.ts#L298)、[首消息提供方](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/session/session-title-first-prompt-llm/src/index.ts#L82)、[默认装配](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/bundle/base/cordis.patch.yml#L60)。

- **标题状态模型**：日志中的 `session/title` 事件是唯一事实，投影得到当前标题；来源明确区分 `fallback`、`provider`、`user`。
- **确定性回退**：从第一条合格人类文本取前若干词／字节（默认装配为 5 词、40 字节、标题上限 80 字节）。空提示词或非文本提示词等待下一条合格输入。
- **可插拔提供方**：首消息 LLM 提供方只对新建、无父、非 fork 会话运行；另有全消息提供方可在每条输入后更新。模型失败保留回退，显式 `refresh()` 才重试。
- **输出与装配区别**：输入使用 JSON 数组封装，输出要求单行纯文本、使用用户语言；默认 base 装配约 5 词或 10 个 CJK 字符、输入 4096 字节、超时 60 秒。sdk-minimal 只装配确定性标题服务，因此不能说所有 DSH 模式都会自动调用标题模型。
- **调度门**：标题提供方等待精确的 `request/header` 路由；新消息、刷新、dispose 会递增 revision、取消旧任务；迟到结果不能写回。
- **不阻塞主轮**：标题请求是独立异步工作，拥有独立输入／输出／超时上限，并把精确模型请求记录为日志事件，但不进入主模型上下文。

## 3. 与本项目的差异

证据：[chat_title.rs](../../src-tauri/src/commands/chat_title.rs#L35)、[首发接入](../../src-tauri/src/commands/chat.rs#L1168)、[前端回写](../../src/modules/chat/ChatPanel.tsx#L1227)、[既有验证报告](../Test/REPORT-BUG047-首发标题与历史补齐.md#L1)。本轮不重跑软件验证，不把既有测试结果当作本次模型标题质量的实测。

| 维度 | Codex / ZCode / DSH | 本项目现状 | 差距影响 |
|---|---|---|---|
| 首发时机 | 接受／落库后立即兜底，异步模型标题并行 | `turnAccepted` 后同事务读取首条用户消息并本地摘要 | 已能避免占位，但只覆盖现有事件路径；外部执行器需逐一核对是否发出同一事件 |
| 生成来源 | fallback + 独立模型侧车 + user/custom | 仅 Rust 规则摘要；marker 表示自动命名资格 | 名称可读性和多语言概括能力低；无法解释标题来源 |
| 输出约束 | Codex schema、ZCode JSON 提示与容错、DSH 单行纯文本；都有专门解析／规范化 | 规则函数返回字符串，有输入与主题过滤 | 加模型后需要输出校验；当前未用模型，无需套 JSON schema |
| 并发与过期 | cancellation + revision／expected name／CAS | 事务和手动改名会删除资格；没有模型任务取消和输入修订代次 | 慢任务接入后可能覆盖用户改名或已编辑首条消息 |
| 持久化语义 | title source、消息序号／ID、事件日志，可回放 | `session.title` + `setting_default` marker；历史补齐另存 backup JSON | 难以区分自动、人工、回退和模型标题；难以审计与重试 |
| 失败恢复 | 保留回退；DSH 提供显式 refresh；不同项目重试契约不同 | 失败写入回滚，保留资格；宿主有 generate_title 命令 | 现有重试仍是本地算法，无法提升复杂输入的语义质量 |
| 任务边界 | 标题请求只读、无工具、独立模型／路由 | 没有标题模型请求 | 当前安全风险低，但无法提供参考实现的质量上限 |

## 4. 建议修改方案（不含本轮编码）

根因是算法边界：当前通过中文动作词表、请求前缀、句式和 CLI 名称提炼任务，再退到“资料讨论”“任务讨论”等类型。复杂长需求、口语、多语言和并列目标无法靠不断补词表稳定解决。P0 是接入模型的基础，单独完成 P0 不会明显提高语义概括质量。以下均为候选设计，复用现有标题模块即可，不要求引入新依赖或重写会话架构。

### P0：统一标题服务（建议先实施）

1. **数据字段**：在 `session` 增加 `titleSource`（`initial`／`fallback`／`generated`／`manual`）、`titleMessageId`、`titleRevision`、`titleUpdatedAt`；保留现有 marker 兼容迁移，历史补齐写入 `fallback` 而不是覆盖人工标题。
2. **单一入口**：把当前 `task_title::generate`、`backfill_candidates`、手动改名和前端 `generatedTitle` 回写收敛为 `SessionTitleService`；平台、本地 CLI、外部执行器只提交“首条用户消息已接受”事件。
3. **并发门**：每次标题任务携带 `(session_id, input_message_id, title_revision)`；写回使用 `WHERE titleSource IN (initial,fallback) AND titleRevision=?`。人工改名先把来源改为 `manual` 并取消任务。
4. **首条输入编辑保护**：生成开始和写回前都读取首条用户消息的内容 hash；hash 改变则丢弃结果并保留新的确定性回退。
5. **统一规范化**：控制符、Markdown 外壳、引号、换行、空标题和 UTF-8 截断集中处理；长度上限建议中文 24 字符、非中文 36 字符，UI 仍单行省略。
6. **可观测性与恢复**：记录 `title_attempted/title_succeeded/title_failed/title_skipped` 及 reason；增加显式“重新生成标题”命令，但只能从自动来源进入，绝不重写 `manual`。

### P1：可选模型标题侧车（需用户确认后编码）

1. **默认策略**：先用本地 fallback 展示，再异步调用标题模型；不等待主回复，不把标题请求计入主会话消息历史。
2. **输入**：首轮只传第一条合格用户文本，默认上限 4 KiB；提示词要求使用用户语言、只返回 JSON、不得回答／执行／调用工具。
3. **路由**：默认跟随会话当前 provider/model；允许设置独立模型但不允许无配置时偷偷选择供应商。模型不存在或调用失败时静默保留 fallback，并记录失败原因。
4. **安全**：使用只读权限、无 MCP／无工具、独立超时（建议 30–60 秒）和独立 token 上限；标题请求不继承主轮的可写权限。
5. **接入边界**：平台会话、普通本地 CLI、Codex/ZCode/DSH 外部执行器分别登记能力；只有能提供稳定首条消息 ACK 和会话 ID 的执行器才开启模型侧车。
6. **验收**：覆盖首发等待审批、回复失败、停止、发送拒绝、人工改名竞争、首条输入编辑、重启恢复、历史补齐、外部执行器以及中英文／问候／附件／代码引用等输入。

## 5. 不建议的做法

- 不建议把第三方 SQLite transcript 当作本项目标题权威；标题应由本项目会话事件／数据库持久化。
- 不建议把完整对话或工具输出交给标题模型；首轮标题只需要合格用户输入。
- 不建议让每个 CLI 各自生成后直接覆盖宿主标题；应由宿主统一来源、权限、CAS 和展示。
- 不建议用同步模型调用阻塞首条消息或审批；先显示 fallback 是三类参考实现的共同体验底线。
- 不建议仅把“待生成任务标题”替换成截断原文就宣布完成；那只能是回退，不能替代生成来源与并发语义。

## 6. 待确认与风险

- **是否启用模型标题**：会增加一次模型请求、费用和隐私暴露面；若不启用，P0 仍能完整改善来源、并发和恢复。
- **标题模型路由**：跟随当前模型最一致，但供应商可能不支持低成本短调用；独立模型更稳定，但需配置和权限设计。
- **外部执行器能力**：当前 CR-139-v3 已撤下 ZCode，DSH 仍有限制；参考命名机制不意味着恢复 ZCode 或放行 DSH 普通会话。本次方案只适用于实际获准的会话通道，不改变执行器准入。
- **现有未提交改动**：本轮未修改正式源码、依赖、配置、构建产物；文档结论来自固定本地快照和当前工作区代码，实际运行版本仍需在编码阶段复核。

## 7. 推荐下一步

建议一起评审 P0 + P1，以“即时本地回退、一次异步语义标题、人工改名优先、失败保留回退”为目标。模型调用会新增费用和延迟，单靠 P0 无法改善复杂输入的概括质量。正式编码前还需补充当前历史列表／顶部标题的动态状态设计、版本登记与滚动条义务；本轮不修改可视稿，也不登记用户已确认这些候选行为。

同一规则由宿主负责所有已获准通道，不为生成标题启动一个具有业务工具和主轮写权限的 CLI agent。优先复用本项目已支持的供应商文本调用；无法独立调用时只保留本地回退，不绕过执行器或模型准入。历史默认只修补带明确自动资格的占位；已有人工标题、已生成可读标题、特性执行与分叉名称不批量重写。
