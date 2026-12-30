---
id: LLD-CR222
type: lld
title: "取消运行时长限制与失败重试改配模型CLI实现方案"
status: 已确认（已授权编码，不构建不部署）
created: 2026-12-30
---

# LLD-CR222：取消运行时长限制与失败重试改配模型CLI实现方案

- 关联：[CR-222](../PRD/CR-222-取消运行时长限制与失败重试改配模型CLI.md)、[STORY-133](../Plan/Story/STORY-133-开始节点cron与运行策略.md#cr-222)、[UI-CR222](../UI/文档/UI-CR222-取消超时配置与失败重试改配模型CLI设计.md)、[DB-CR222](../DB/DB-CR222-运行节点执行器覆盖数据设计.md)。
- 本次设计范围：FEAT-031 编排运行时长策略、重试/续跑执行配置、逆向文档/模型 JSON 解析；不动其它 Feature。

## 1. 当前实现（事实）

- 运行总时长：`scheduler.rs` tick 对 `running`/`waiting_human`（非默认逆向）运行按 `run_window_start + maxRunMinutes` 调 `runtime::stop` + `run::cancel` 并写「timeout：运行总时长超限」；`run.rs::run_budget_exhausted` 同公式；`runtime.rs::scan_authorize`、`execute_scan_batches`、`call_cli`（模型重试策略）多处读取 `maxRunMinutes` 并按 `.clamp(1,120)` 计算截止，`reverse_v6_run_deadline_expired` 检查扫描批次。`flow.rs:137` 校验 `maxRunMinutes` 属 1..=1440。
- 单节点超时：`runtime.rs::effective_node_timeout_secs` = `timeoutSec`（默认 1800）与 `node_timeout_limit`（扫描节点 reverse@6/7 为 7200，其余非扫描 86400）取小；受限评审下限 1800。`execute_node` 生成 `deadline_at`/`deadline` 贯穿 `execute_scan_batches`、`call_frozen_fact_groups`、`call_cli`(→`slot`/`process`/`process_acp`/`review_gateway`)、`execute_reverse_score_node`、`run_artifact_repair`、`repair_projection`。`node_tool_broker`/`platform_tools::broker::start` 接收该 deadline。`review.rs` 另用成员 `timeout_sec` 与节点 deadline 取小（`review_member_deadline`），`review_wait_seconds(deadline)` 折成网关等待秒数。`call_cli_once` 在无外部 deadline 时用 `timeoutSec` 默认 1800 兜底；`process` 同样兜底；`ledger::begin` 用 `timeoutSec` 生成执行租约毫秒。
- 重试/续跑：`mod.rs::orchestration_run_retry` / `orchestration_run_continue` 先 `runtime::preflight_current(conn,pid,&original.definition)`（校验全部节点执行器）再 `run::retry` / `run::continue_run`；`run_retried` 事件刷新 `run_window_start`，但 `call_cli` 用原始 `started_at` 算截止（Bug：继续/重试后立即或按旧截止超时）。
- 文档/模型解析：`reverse_template.rs::write_documents` 与 `design_model.rs::prepare_models` 对模型整段输出 `serde_json::from_str`，前言/围栏即报 `expected value at line 1 column 1`。

## 2. 选定方案

### 2.1 取消运行总时长与单节点/成员超时（R-222-01/02/03）

1. 删除运行时长判定：`scheduler.rs` tick 中的 `maxRunMinutes` 分支；`runtime.rs::reverse_v6_run_deadline_expired` 调用点与「timeout：运行总时长超限」「运行原始预算耗尽」「模型重试已达到原始运行截止时间」等时长中止路径；`run::run_budget_exhausted`、`run::run_window_start` 不再被调度/运行时使用（如无其它引用则删除并同步旧单测）。`flow.rs` 不再校验 `maxRunMinutes`（旧字段容忍），`template.rs`/`planner.rs`/`reverse_default.rs`/`templates.ts` 默认值不再写该键。
2. 统一「无截止」表示：在 `runtime.rs` 定义内部哨兵（如 `NO_DEADLINE` 约 10 年），`execute_node` 不再读取 `timeoutSec`/`node_timeout_limit`/`effective_node_timeout_secs`，`deadline_at`/`deadline` 全部取哨兵，使既有 `tokio::select!`、`slot`、批次、评审、网关、工具代理、评分等路径在该进程内永不按时长触发；`process` 与 `review_artifact_transport` 的兜底也不再按 `timeoutSec` 生成较短截止；`review_member_deadline` 只返回节点哨兵（忽略成员 `timeoutSec`）；`review_wait_seconds` 对哨兵做上限钳制（避免向受限评审配置透传不合理的巨大等待秒数）。停止条件继续使用现有 `abort`/`watch`、授权/访问检查、手动 `runtime::stop`。
3. `execute_scan_batches` 中 `Checkpoint::open` 的 `node_deadline_at`/`run_deadline_at` 用哨兵；`stops_automatic_scan` 保留既有字符串匹配（`deadline_exhausted` 不再产生）。`scan_authorize` 去掉预算判定。
4. `call_cli`：只保留模型重试上限 `modelRetryLimit` 与退避；`effective_deadline = deadline`（调用方传入的哨兵），`next_model_retry_at` 用哨兵截止；删除 `run_budget_exhausted` 判断。由此消除「继续/重试使用旧 `started_at` 截止」缺陷（旧公式整体移除）。
5. `ledger::begin` 执行租约不再按 `timeoutSec`：改为固定长租约（与无截止语义一致），避免长任务被启动回收误判 `LEASE_EXPIRED_NEEDS_RECOVERY`。

### 2.2 失败重试/续跑改配 CLI、模型、思考等级（R-222-04/05）

- 数据：新表 `orchestration_run_node_executor`（见 DB-CR222）。
- 契约：`OrchestrationRunRetryOverride { nodeId, cli, providerId, model, effort, permission? }`（serde camelCase）。
  - `orchestration_run_retry(project_id, run_id, node_id, mode, overrides: Option<Vec<...>>)`：`overrides` 仅允许包含本次 `reset` 集合内、且属于执行型（`uses_execution_cli()`：exec 或 join mode=model；review 成员另案）的节点；越界或重复节点 ID 拒绝。
  - `orchestration_run_continue(project_id, run_id, overrides: Option<Vec<...>>)`：同样只允许本次续跑重置的节点（failed/blocked/cancelled 中的执行型节点）。
  - 权限字段：若请求未带 `permission` 或原权限对新 CLI 不合法，则取新 CLI 的 `execution_default_permission`；`effort` 由调用方显式给出（''=默认），后端按 `validate_selection` 校验；`providerId`/`model` 必须属于该 CLI 当前候选。
- 校验路径：重试/续跑前对「本次将重置的节点」构造生效配置（已有覆盖优先，再叠加本次覆盖），用 `executors::validate_selection` 逐节点校验，并执行既有的 `configured_input`/`result_action_blocker` 检查；不再对不参与重跑的已成功节点或其旧模型做执行器校验，从而旧模型不可用不阻断重试。`preflight_current` 仍供 `manual`/`run_now` 启动运行使用（全节点校验保留）。
- 写入：`run::retry(conn,pid,id,node_id,mode, overrides)` 与 `run::continue_run(conn,pid,id, overrides)` 在同一事务里为新尝试号写入覆盖行；`fromAttempt = previous.attempt + 1`。不覆盖用户已存在覆盖行。
- 生效：`run::get` 按上述规则把覆盖合并到 `NodeRun.config`；运行时 `execute_node`/`call_cli`/`process` 读取 `node.config` 即使用新配置；`process` 以配置的 cli 选择 claude/codex/grok/外部 ACP 路径，`validate_executor` 在领取前再次校验，模型不可用时不会领取调用。运行详情/节点浮层显示生效后的 CLI 与模型，历史尝试按各自 `attempt` 显示旧配置。
- 提示词/产物合同不变：仍然由节点原有 `prompt`/`reverseContract`/`reverseFacet` 等决定；切换 CLI 只改执行器三/五键。

### 2.3 文档/模型 JSON 解析容错（R-222-06）

- 在 `reverse_template.rs` 增加公共辅助 `parse_model_json<T: DeserializeOwned>(text: &str) -> Result<T, serde_json::Error>`（或返回 `Result<T,String>` 并保留原错误文案格式）：
  1. 先去 UTF-8 BOM 与首尾空白；
  2. 若整段可解析为 T，直接返回；
  3. 按字符扫描 `{` / `[` 起始位置（跳过围栏标记），用 `serde_json::Deserializer::from_str(&text[i..])` 反序列化 T，允许 JSON 后有尾随说明文字；返回首个成功结果；
  4. 全部失败时返回首次整段解析的原始 serde 错误（文案保持 `文档JSON：…`/`模型JSON：…`）。
- `write_documents` 改用该辅助解析 `Documents`；`design_model.rs::prepare_models` 改用该辅助解析模型文档；`runtime.rs::parse_reverse_score_output` 等评分 JSON 解析如仍为整段严格解析，同样改用容错辅助（不改变结构与取值校验）。
- 拒绝条件不变：无完整 JSON、字段类型/结构不符、空文档、UI 必交却给不适用等仍按原错误拒绝。

### 2.4 前端与界面

- `CronEditor.tsx`：删除「最长运行（分钟）」输入；并发槽提示改为「超过槽数的就绪节点等待执行；节点执行不设时长上限。」。
- `NodeInspector.tsx`：删除执行节点「超时（分钟）」输入，保留「失败重试次数」。
- `templates.ts`：`defaultConfig` 的 start/exec/review 与新模板不再写 `maxRunMinutes`、`timeoutSec`；旧读取路径保持不变（缺省即可）。
- 新增 `RunRetryDialog.tsx`（复用 `executors.ts` 的 `selectionState`/`availableExecutors` 投影）：列出本次要重跑的执行节点，每行显示节点标题、当前 CLI/模型（不可用则显示「当前不可用」），提供 CLI、模型（按所选 CLI 的候选）、思考等级（按模型 efforts）选择；默认保持当前生效配置不变，可逐节点改配。提交调用 `api.runRetry(..., overrides)` 或 `api.runContinue(..., overrides)`。
- `RunView.tsx`：失败运行提示区主按钮「从失败节点续跑」改为打开重试弹窗（可改配）；节点浮层「重跑当前节点」「从该节点继续」也打开弹窗（单节点）。`OrchestrationPanel.tsx` 把 `cap?.executors ?? []` 传入 `RunView`。
- 弹窗遵循 `UI-SCROLL-001`（滚动发生时显示滚动条、停止隐藏）；不改变画布/布局/其它交互。

## 3. 影响与兼容

- 旧定义含 `maxRunMinutes`/`timeoutSec`：忽略，不报错、不改写；新模板不写。
- 公开命令签名向后兼容：`overrides` 可选，旧调用不传等价于保持原配置。
- 数据库：仅新增表；旧版本忽略该表。
- 风险：去除时长上限后，卡死的 CLI 进程只能手动停止；依赖 `abort`/停止按钮与授权失效停止继续生效。正则/字符串匹配 `timeout：…` 的失败分类保留（不会再新增此类失败，旧失败记录仍可读）。

## 4. 验证计划

- Rust：`cargo check --lib --offline`、`cargo check --lib --tests --offline`；定向单测：文档/模型 JSON 容错（前言/围栏/尾随/非法）、执行器覆盖（重试/继续写入覆盖、`get` 按尝试合并、旧尝试不变、发布定义不变、非法覆盖拒绝、旧模型不可用不阻断重试）、超时移除（`run_budget_exhausted` 恒假、节点截止哨兵不随时间触发、`run::retry` 后无立即超时）。本机历史上 `cargo test` 链接曾超时/`0xC0000139`，若无法运行如实记录未验证。
- 前端：`npx tsc --noEmit`；如可运行隔离脚本则验证弹窗行为与字段移除。
- 未验证：真实 Tauri/WebView2、真实模型/CLI 重试、完整视觉对照与用户验收。不构建、不部署（用户指示）。

## 5. 未决项与假设

- 假设：用户所说「运行失败的流程可以修改执行的模型和 cli」限定在失败运行的重试/续跑环节，且按节点粒度改配；不扩展到运行中的节点热切换或评审成员改配（如需后续另立 CR）。
- 宿主 MCP `Transport closed` 未定位，另案处理。
