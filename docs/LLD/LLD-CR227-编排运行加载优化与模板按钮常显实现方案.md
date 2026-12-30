# LLD-CR227：编排运行加载优化与模板按钮常显实现方案

- 状态：2026-12-30 用户授权「先设计后编码」；设计稿 `UI-CR227-v1` 与设计验证已完成，按本方案实现正式软件。归属：[CR-227](../PRD/CR-227-编排运行加载优化与模板管理操作按钮常显.md)／[BUG-079](../PRD/BUG-079-删除任务后同名任务无法创建.md) · FEAT-031 · STORY-170 AC-STORY-170-CR227-01～08、AC-STORY-170-BUG079-01～05。
- 关联：[UI-CR227-v1](../UI/文档/UI-CR227-编排运行加载与模板管理操作按钮设计.md) · [DB-CR213 §6](../DB/DB-CR213-任务模板数据设计.md#bug079) · [LLD-CR213](LLD-CR213-任务编排模板管理与任务行操作实现方案.md)。

## 1. 问题与目标

点击「▶ 运行」到进入运行详情的长等待由四段叠加：

| 段 | 现状 | 目标 |
| --- | --- | --- |
| ① 源码盘点＋冻结（后端、创建运行前） | 串行逐文件读两次（`scope::inventory(hash=true)` 一次 SHA-256；`scope::freeze` 再读一次算 SHA-256、`source_facets` 全文小写匹配、逐文件 `create_dir`＋`canonicalize` 复制） | 有界并发（≤8 线程）＋缓存目录校验；文件选择、顺序、哈希、冻结内容与错误语义不变 |
| ② 提交运行事务 | `commit_start_with_origin` 内 `replay_start`／`draft_for_action_with_origin`／`run::get` 各读一次完整运行详情（新建时 `run::get` 只有空节点，耗时小） | 幂等回执与重跑来源校验改用轻量读取；不改变事务边界 |
| ③ 启动命令返回 | 同步命令在 Tauri 主线程执行整个 `start_current`（含 ①），期间 WebView 无法处理其它 IPC／渲染 | `orchestration_start` 已在 `spawn_blocking` 中（现状保持）；返回轻量 `RunDetail` |
| ④ 前端进入详情 | `runCurrent` 只取 `result.id`；`RunView` 挂载后再拉完整 `runGet`（5 MB 级 JSON），随后 4 秒轮询＋事件再拉；切页签重建 `RunView` 重复拉取 | 启动响应直接作为首屏数据渲染；首屏轻量；节点输出按需读取并缓存；轮询暂停／去重／合并 |

## 2. 后端：运行详情轻量视图与节点按需读取

### 2.1 `run::get` 轻量模式（`src-tauri/src/commands/orchestration/run.rs`）

- 新增 `pub enum RunView { Full, Light }`（`FromStr`：`"light"` → Light，其余／缺省 → Full），新增 `pub fn get_view(conn, pid, id, view)`；`run::get(conn, pid, id)` 等价 `get_view(..., Full)`，内部调用方与既有测试不变。
- Light 模式 SQL 不变，但对 `orchestration_node_run` 不选取 `outputText`、`inputText`、`artifactJson`（置 `None`／`null`），跳过 `project_automatic_reconcile`、评审会话 `review::get`（置 `None`）、`orchestration_run_node_executor` 合并仍执行（config 仍按覆盖合并，保持节点配置显示一致）、`events` 返回空数组、`acceptance_state` 仍计算（用于验收条显示，体积小）；`summary.tokens/cost` 仍由 `orchestration_usage` 聚合。其余字段与 Full 完全一致。
- 节点尝试归属不变：`nodes` 为每个 `nodeId` 最新尝试、`history` 为旧尝试，均只含轻量字段；`title`、`kind`、`status`、`attempt`、`reason`、`failureClass`、`startedAt`、`endedAt`、`executionTaskId`、`executionAttemptId`、`consumed`、`usage`、`config` 保持原值。
- 完整模式体积大且计算重（`project_automatic_reconcile` 可能写事件），Light 模式为纯只读查询，可走只读连接池。

### 2.2 新命令 `orchestration_run_node_get(project_id, run_id, node_run_id) -> NodeRun`

- 实现 `run::node_get(conn, pid, run_id, node_run_id)`：校验 `orchestration_node_run` 行属于 `projectId` 与 `runId`（否则返回「节点尝试不存在或不属于当前运行」）；读取该行全部字段（含 `outputText`、`inputText`、`artifactJson`）；`title` 与 `config` 来自该运行版本 `definitionJson` 对应节点并应用 `orchestration_run_node_executor` 覆盖（与 `run::get` 同一规则，抽取共用函数 `apply_run_executor_overrides`）；`kind == "review"` 时附带 `review::get`；`project_automatic_reconcile` 同样投影 `automaticReconcile` 工件字段。
- 不返回节点会话消息（沿用 `orchestration_node_messages` 按需读取）。

### 2.3 命令返回值与线程

- `orchestration_run_get(project_id, run_id, view: Option<String>)`：`async` + `spawn_blocking`，使用 `db::with_read_conn`；`view = Some("light")` 走 Light，其余 Full（向后兼容）。
- `orchestration_run_list`、`orchestration_node_messages`、`orchestration_run_node_get`、`orchestration_tool_approvals`：改 `async` + `spawn_blocking`，只读查询走 `db::with_read_conn`（`tool_approvals::list` 为只读 SELECT）。
- 面向界面的运行写命令 `orchestration_start`、`orchestration_run_cancel`、`orchestration_run_retry`、`orchestration_run_continue`、`orchestration_review_decide`、`orchestration_end_decide` 的返回值改为 Light（`run::get_view(..., Light)` 或 `run::get_light`）；`orchestration_run_now`（旧接口）与内部 `actions::start_current` 的事务内返回同样可用 Light 以减少事务内耗时；`replay_start` 在 `orchestration_start` 幂等重放时返回 Light。
- 内部调用方（`actions::verify_rerun_access`、`mod.rs` 的 retry／continue 预检、`run::retry_plan` 等需要完整节点输出的逻辑）继续使用 `run::get` 完整模式；仅需状态／节点的内部读取（`replay_start`、`verify_rerun_access`）可改用 Light。
- 新增命令在 `src-tauri/src/lib.rs` 的 `invoke_handler` 注册（与既有 `orchestration_run_get` 相邻）。

### 2.4 启动链路并行化（`src-tauri/src/commands/orchestration/scope.rs`）

- `inventory`：候选枚举（walkdir、排除规则、`symlink_metadata`）保持串行与现有排序；进入 `hash_content` 循环后，对候选文件用 `std::thread::scope` 启动最多 `min(8, available_parallelism)` 个工作线程，以原子索引领取候选，结果写入与候选等长的 `Vec<Option<Result<Option<String>, String>>>`，最后按原顺序收集：`Err("binary")` 跳过该文件、其它 `Err` 原样返回、`Ok(hash)` 计入 `total_bytes` 与 `rows`。`MAX_FILES`／`MAX_BYTES` 截断判定在收集阶段按原顺序执行，结果与串行逐字一致（`manifest_hash`、`paths`、`files`、`excluded_*`、`generated_at` 语义不变）。
- `freeze`：新增内部函数 `freeze_with_concurrency(root, scope, workers)`（`freeze` 调默认并发）。逐文件 `copy_checked` 有界并发：预先一次性创建快照根与所有父目录并缓存「已校验的规范目录路径集合」，`copy_checked` 只在父目录不在集合时执行 `ensure_directory` 校验；每个文件仍做 `checked_path`、按 `expected_size + 1` 读取、`sha256`、`source_facets`、`create_new` 写入目标；结果按 `scope.files` 顺序汇总 `evidence_files` 与 `manifest`，保持 `manifest` 哈希比对与 `SOURCE_SCOPE_CHANGED` 错误语义；任一文件失败时等待其它线程结束并返回第一个（按文件顺序）错误，`FrozenScope` 的 `Drop` 仍清理未保留的快照目录。
- `copy_checked` 的 `source_facets` 与 `store::hash` 为 CPU／IO 混合，线程数上限 8 防止小项目过度建线程（文件数 < 2 时直接串行）。

### 2.5 安全与兼容

- 不改变 `files::root`／`checked_path`／`ensure_directory` 的越界、符号链接拒绝；并发只发生在同一已授权根内已盘点文件的读取与复制。
- 不改变 `orchestration_event`、`orchestration_node_run` 等任何写入内容；不把源码正文写入数据库或前端。
- 不新增数据库表或列（BUG-079 的表重建见 §4）。

## 3. 前端：轻量首屏、节点按需读取、启动结果复用与轮询治理

### 3.1 API 与类型（`src/modules/orchestration/api.ts`、`types.ts`）

- `runGet(projectId, runId, view?: "light")` → `orchestration_run_get { projectId, runId, view }`；新增 `runNodeGet(projectId, runId, nodeRunId)` → `orchestration_run_node_get`。
- `NodeRun` 字段类型不变；轻量模式下 `output`／`input`／`artifact`／`review` 为 `null`，由类型既有可空性表达，无需新类型。

### 3.2 `RunView.tsx`

- 新增 props：`initialRun?: RunDetail | null`（启动／重试等操作返回的轻量详情）与 `initialRunNonce?: number`（每次启动递增，确保同一 `RunView` 实例重新挂载时接受新值）。
- 状态：`run` 由 `useState` 保存轻量详情；`nodeDetails: Map<nodeRunId, { status: "loading" | "ready" | "error"; node?: NodeRun; error?: string; seq: number }>` 以 ref 保存并在变化时触发渲染；`detailRevision` 计数器用于在节点详情返回后合并到 `run.nodes`／`run.history` 对应尝试。
- 首屏：
  - 挂载时若 `initialRun` 与 `runId`、`projectId`、`flowId` 匹配，则直接 `setRun(initialRun)` 并跳过首轮 `runGet`；否则请求 `runGet(projectId, runId, "light")`。
  - 轮询（4 秒）与 `orchestration-changed` 事件刷新均调用 `runGet(..., "light")`；轮询在 `document.visibilityState === "hidden"` 时跳过，`visibilitychange` 回到可见时立即刷新一次；同一时刻仅保留一个在途请求（以 `detailRequest` 序号丢弃过期响应）；事件到达后 300ms 内合并多次触发为一次刷新（保留挂载首拉与操作后的立即刷新）。
  - 轻量刷新返回后与已有 `nodeDetails` 合并：已读取的节点详情继续覆盖对应尝试的 `output`／`input`／`artifact`／`review`，避免轮询把已加载的输出清空。
- 节点按需读取：
  - `ensureNodeDetail(attempt: NodeRun | null)`：当 `attempt` 存在且（`attempt.output == null && attempt.input == null && attempt.artifact == null && attempt.review == null`）且缓存无该 `nodeRunId` 时发起 `runNodeGet`；缓存命中（`ready`）直接使用；`error` 仅在用户点「重试」或切换尝试后重试。
  - 读取结果写入缓存并合并到 `run` 的 `nodes`／`history` 对应尝试（以 `id` 匹配）；`attempts` 列表、`selectedAttempt` 由合并后的 `run` 计算，保证浮层与会话看到完整尝试。
  - 触发时机：`popoverOpen` 且 `selectedAttempt` 变化、或 `session` 打开且 `selectedAttempt` 变化；发起时缓存标记 `loading`。
  - 浮层收到 `detailState`（`"loading" | "error" | "ready"`、`detailError`、`onRetryDetail`）；会话页在读取失败时显示既有告警与「重试」，读取中沿用「正在读取本次尝试的会话…」，`NodeSession` 的最终结果正文使用合并后的 `node.output`。
- 其它：`RunView` 的 `operate`、`onRerun` 等使用 Light 返回并合并节点缓存；`refresh(true)`（运行列表）不变。

### 3.3 `RunNodePopover.tsx`

- 新增 props `detailState: "loading" | "error" | "ready"`、`detailError?: string`、`onRetryDetail: () => void`。
- 「输出结果」区按 [UI-CR227-v1](../UI/文档/UI-CR227-编排运行加载与模板管理操作按钮设计.md) §2：`loading` → `<p className="muted" role="status">正在读取节点输出…</p>`；`error` → `<p className="inline-error" role="alert">节点输出读取失败：{detailError}。<button type="button" className="text-button" onClick={onRetryDetail}>重试</button></p>`；`ready` → 现有输出结果卡／失败原因／人工决定／评审讨论不变。
- 底部：`loading` → `<small>正在读取节点详情…</small>`；`error` → `<small>节点详情读取失败</small><button type="button" className="text-button" onClick={onRetryDetail}>重试</button>`；`ready` → 现有 `hasSession` 逻辑（`hasSession` 需在详情就绪后判断，避免读取中错误显示「此节点暂无 CLI 会话」）。
- 读取中／失败时节点状态徽标、原因、失败分类、配置摘要与提示词仍按轻量尝试显示。

### 3.4 `OrchestrationPanel.tsx`

- `changeView("run", result.id, result)` 将启动返回的轻量 `RunDetail` 存入 `pendingRun` 状态并递增 `runViewNonce`；`<RunView key={...} initialRun={pendingRun} initialRunNonce={runViewNonce} ... />`。切换任务／项目／返回列表时清空 `pendingRun`。
- `rerun`／`runCurrent` 对 `startCurrent` 结果同样透传；`currentRun`（标题状态与停止按钮）来自 `RunView` 的 `onRunChange`，轻量详情字段完整可直接使用。
- 切到「运行记录」列表态（`runId == null`）仍按现有 `runViewNonce` 重建列表；从详情返回列表不重新请求节点详情。

### 3.5 `cr220.css`（模板管理 `⋯` 固定显示）

- `.orch-cr143.orch213 .orch220-tpl-more` 默认 `opacity: 1`（移除默认 0）；删除仅用于显隐的 `:hover`／`:has(:focus-visible)`／`:focus`／`[aria-expanded="true"]`／`@media (hover:none)`／`@media (max-width:720px)` 的 `opacity` 覆盖（保留 `:hover` 浅底边框）；新增 `:focus-visible` 2px 主色 45% 轮廓、`outline-offset: 1px`。任务行 `.orch213-task-more` 的悬浮显隐规则不改。

<a id="bug079"></a>
## 4. BUG-079：任务名称唯一约束迁移与命名规则

- `store.rs` `ensure_schema`：`orchestration_flow` 建表语句删除 `UNIQUE(projectId,scope,name)`，在表后新增 `CREATE UNIQUE INDEX IF NOT EXISTS orchestration_flow_active_name ON orchestration_flow(projectId,scope,name) WHERE deletedAt IS NULL`；`orchestration_published_owner` 触发器定义不变。
- `db.rs`：`SCHEMA_VERSION` 8 → 9；新增 `fn migrate_orchestration_flow_active_name(conn) -> Result<(), String>`，检测到表级唯一约束 `sqlite_autoindex_orchestration_flow_3` 存在时执行 §DB-CR213 §6 的重建步骤；在 `migrate()` 中 `orchestration::store::ensure_schema(conn)` 之后调用。
- `flow.rs`：
  - `save`（更新与新建）把含 `UNIQUE` 的数据库错误映射为「已有同名任务，请更换任务名称。」；
  - `unique_flow_name` 的存在性查询增加 `AND deletedAt IS NULL`。
- `template.rs` `create_flow`：错误映射保持「已有同名任务，请更换任务名称。」（现有 UNIQUE 判断在新索引下同样触发）。
- 迁移与命名规则见 [DB-CR213 §6](../DB/DB-CR213-任务模板数据设计.md#bug079)。

## 5. 影响文件

| 层 | 文件 | 变更 |
| --- | --- | --- |
| Rust | `src-tauri/src/commands/orchestration/run.rs` | `RunView`、`get_view`、`node_get`、共用覆盖／投影函数 |
| Rust | `src-tauri/src/commands/orchestration/mod.rs` | `orchestration_run_get(view)`、`orchestration_run_node_get` 及只读命令异步化、写命令返回 Light |
| Rust | `src-tauri/src/lib.rs` | 注册 `orchestration_run_node_get` |
| Rust | `src-tauri/src/commands/orchestration/scope.rs` | `inventory` 哈希与 `freeze` 复制有界并发、目录校验缓存 |
| Rust | `src-tauri/src/commands/orchestration/actions.rs` | `replay_start`／`verify_rerun_access` 轻量读取；`commit_start_with_origin` 返回轻量详情 |
| Rust | `src-tauri/src/commands/orchestration/store.rs`／`flow.rs`／`template.rs` | 部分唯一索引、命名规则、错误映射 |
| Rust | `src-tauri/src/db.rs` | `SCHEMA_VERSION` 8 → 9、迁移函数与回归单测 |
| 前端 | `src/modules/orchestration/api.ts`／`types.ts` | `runGet(view)`、`runNodeGet` |
| 前端 | `src/modules/orchestration/RunView.tsx`／`RunNodePopover.tsx`／`NodeSession.tsx`／`OrchestrationPanel.tsx` | 轻量首屏、节点按需读取与缓存、启动结果复用、轮询治理、浮层两态 |
| 前端 | `src/modules/orchestration/cr220.css` | 模板管理 `⋯` 固定显示 |
| 设计 | `docs/UI/orchestration-cr143/{app.js,index.html,cr227.css}`、`docs/UI/文档/UI-CR227-*.md`、`scripts/verify-cr227-design.mjs` | 原型与设计验证 |

## 6. 验证计划

1. Rust 单测（`cargo test --lib <过滤> --offline`）：`run::get` Full 与 Light 字段对照、`run::node_get` 归属校验与覆盖合并、`scope::inventory` 并发与串行 `manifest_hash`／顺序／binary 跳过一致、`scope::freeze` 并发与串行 `evidence_files` 一致、删除后同名新建／改名、活动重名拒绝中文提示、`unique_flow_name` 排除已删除、迁移（v8 → v9 建部分唯一索引、触发器重建、行数／外键检查、幂等）。
2. `cargo check --lib --offline`、`npx tsc --noEmit`。
3. 软件隔离验证 `scripts/verify-cr227-software.mjs`（真实 `OrchestrationPanel`／`RunView`／`RunNodePopover`／`NodeSession` + IPC 替身）：启动响应直接渲染不二次拉取、轻量首屏请求 `view:"light"`、节点按需读取与缓存、读取中／失败／重试三态、轮询隐藏暂停与去重、模板 `⋯` 固定显示与菜单、回归既有列表/详情/会话。
4. 真实便携版库副本上的迁移与查询体积测量（只读副本，不改写用户库）；真实桌面、真实模型运行与用户验收不在本轮自动执行范围。

## 7. 风险与边界

- 轻量首屏下 `NodeRun.output` 在节点详情读取完成前为 `null`：`RunNodePopover` 与 `NodeSession` 必须依据 `detailState` 区分「未读取」与「确实没有输出」，否则会出现误导性的「尚未记录输出结果」或「该尝试没有会话记录」；由 §3.2～§3.3 与验证项覆盖。
- `orchestration-changed` 事件可能在节点执行过程中高频到达：合并窗口 300ms 且仅一个在途请求，避免事件风暴放大请求量。
- 并发冻结的失败顺序按文件顺序确定，保证测试与错误消息稳定；磁盘错误时仍清理临时快照目录。
- 表重建迁移在事务内进行且先关闭外键，需在真实库副本上验证 `PRAGMA foreign_key_check` 与子表引用；回退保留备份。

## 8. 正式实现记录（2026-12-30，已授权编码）

- 实际落地与 §2～§5 一致，主要文件：`run.rs`（`RunView`／`get_view`／`get_light`／`lighten`／`node_get`／共用覆盖合并）、`mod.rs`（`orchestration_run_get(view)`、`orchestration_run_node_get`、只读命令 `spawn_blocking` + `with_read_conn`、写命令返回轻量详情）、`lib.rs`（注册新命令）、`actions.rs`（`replay_start`／`verify_rerun_access`／`commit_start_with_origin` 轻量读取）、`scope.rs`（`bounded_map` 哈希并发、`freeze_with_workers` 目录缓存与复制并发、`project_snapshot` 适配共用 `copy_checked`）、`files.rs`（`is_link_metadata`）、`store.rs`／`flow.rs`／`db.rs`（BUG-079 迁移与命名规则）；前端 `api.ts`、`RunView.tsx`（`initialRun` 首屏、light 刷新、节点详情缓存、隐藏暂停、事件 300ms 合并）、`RunNodePopover.tsx`／`NodeSession.tsx`（`detailState` 三态）、`OrchestrationPanel.tsx`（`pendingRun` 传入）、`cr220.css`（`⋯` 常显）。
- 验证：设计 `verify-cr227-design.mjs` 24/24、0 页面异常、10 图；软件隔离 `verify-cr227-software.mjs` 26/26、0 页面错误、8 图；CR-220 软件回归 77/77（D04/D05 受控适配）；`tsc --noEmit`、`npm run build`、`cargo check --lib --offline`、`cargo check --lib --tests --offline` exit 0；迁移 SQL 在便携版库副本原型通过。未执行：Rust 单测（本机测试二进制 `0xC0000139`）、真实 Tauri/WebView2、真实模型运行、真实旧库升级、真实冻结耗时测量与用户验收。
- 差异与风险：`view` 缺省保持完整返回以兼容旧调用；`orchestration_run_now`（旧接口）同步改轻量返回（仅含 summary/definition/nodes/config，不再带大字段），旧前端如有依赖输出正文的调用需改用节点按需读取（当前前端未调用该接口）。
