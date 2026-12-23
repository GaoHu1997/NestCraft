# LLD-BUG056：augment 评审输入封存校验的结构型节点豁免

- 关联需求：[BUG-056](../PRD/BUG-056-augment评审输入封存误判.md)
- 本次设计范围：反向编排评审节点的输入收集与 augment 封存校验；不涉及界面、数据库结构、依赖与发布。
- 工作层级：用户 2026-12-21 明确「授权编码」，允许修改正式源码并补测试。

## 1. 当前实现与缺陷点

1. `run::node_sources`（[run.rs](../../src-tauri/src/commands/orchestration/run.rs)）在 `inputMode=ancestors` 时沿活动边回溯全部祖先；`ancestors` 为真时第二段判断对所有祖先成立，因此只要节点有输出就会被加入评审输入——包括 `start`（输出恒为 `{}`，无 artifact）。
2. `review_artifacts::freeze_with_augmentation`（[review_artifacts.rs](../../src-tauri/src/commands/orchestration/review_artifacts.rs)）在 `augment=true` 时要求**每个**输入都满足「正文哈希一致 + 带 handoff」，否则返回 `REVIEW_AUGMENTATION_UNSEALED_INPUT`。
3. 两者叠加：`start` 永远没有 handoff，augment 评审永远起不来；同类风险同样存在于 `branch`／`join`／`end` 祖先。

## 2. 选定方案

- 在输入记录中标注来源节点类型：`node_sources` 构造上游输入时把 `nodeType`（`n.kind`）写入 `record`。
- 校验侧区分材料来源：`freeze_with_augmentation` 对 `start`／`branch`／`join`／`end` 这类**结构型**节点输入豁免 handoff 强制；`exec`／`review`／`human`／`system` 等产物型输入仍必须封存。
- 保留正文哈希一致性校验（`REVIEW_ARTIFACT_INPUT_CHANGED`）与 handoff 文件校验，不放宽任何产物材料的信任边界。
- 未改动：评审输入的文本内容仍包含结构型节点输出（最小行为变化），固定文件快照、宿主注入输入的原有约束不变。

## 3. 错误处理与边界

- 结构型输入缺失或哈希不符：按原有 `REVIEW_ARTIFACT_INPUT_CHANGED` 处理，不静默通过。
- 记录中缺少 `nodeType` 的历史输入（固定快照、宿主注入）：维持原约束（仍要求 handoff），避免以此绕过封存。
- 不影响 `source-only`／legacy 评审路径（`augment=false` 时不进入该分支）。

## 4. 验证方法

- 单测 `augmentation_review_tolerates_structural_ancestors_without_handoff`：
  - 仅含 `start` 输入时 `freeze_with_augmentation(..., true)` 成功；
  - 换成 `exec` 输入且无 handoff 时仍返回 `REVIEW_AUGMENTATION_UNSEALED_INPUT`。
- 回归：同模块既有评审封存、augmentation 材料、清单重入等测试全部保持通过。
- 2026-12-22 真实流程复跑已执行：重新部署版已通过原封存拦截并进入 `requirements-review`；该节点随后因 54 个必需 artifact 未被成员完整读取而 `incomplete`，全员 `absent`，未通过 `all_pass`。这证实本缺陷修复生效，但整条运行仍失败，BUG-056 保持未闭环。
- 单测实际运行仍未验证（本机测试进程 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`）；便携版此后重建使用的代码已通过 exe SHA-256 与 release build 比对。待解决下一层：评审完整性/分片与时限，具体见 PRD 复跑记录 §8。

实际执行（2026-12-21）：

- `cargo test --lib`（debug）与 `cargo test --release --lib` 均编译通过（exit 0，仅既有 warning）；
- 测试二进制在本机启动即返回 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`（debug/release 一致），单测与既有回归**均未实际执行**；项目历史日志已有同类记录，判定为既有环境问题，非本次改动引入；
- 因此本方案当前状态为"已实现、编译通过、运行期未验证"，不得计为测试通过。

## 5. 2026-12-22 评审资料完整读取与时限修复增量（验证中）

### 5.1 方案

1. `FrozenEntry` 持有冻结时已校验的 `Arc<[u8]>` 与 UTF-8 判定；HTTP range 从该不可变正文切片，避免逐页重读磁盘、重算整档 hash 或扫描整档 UTF-8。未指定长度时默认 `MAX_CHUNK=256 KiB`。
2. `ReadAudit` 记录 catalog、list 覆盖区间、required artifact 字节区间与有界传输失败诊断。完整性要求是整份 manifest list 覆盖加所有 required artifact 全字节覆盖；临时失败不永久污染后续成功重试。
3. gateway worker 对已进入处理的 HTTP 请求计数。成员调用结束后先关闭新请求接纳，并在最多 3 秒及节点/member deadline 内排空在途响应与最终审计提交，再冻结最终 audit snapshot。过期/未排空均失败关闭。
4. range RPC 不逐条写 SQLite；成员调用结束后写一次有界汇总事件。聚合日志失败显式报审计持久化失败，read 的成功提交不依赖每页日志。
5. 受限 review 的 prompt 描述 list cursor 与 read offset 的完整分页义务；Claude/Codex/ACP 的 `NESTCRAFT_NODE_TOOL_WAIT_SECONDS` 取剩余有效 deadline（最高 305 秒）。成员期限取 `min(member timeout, node deadline)`，标准/分区/全局调用不可越过节点期限，达到期限后停止后续自动分区/交叉检查。
6. 256 KiB read 结果可能因嵌套 JSON 转义大于 256 KiB；评审 JSONL tool-result 事件上限按 transport response 上限留出 4×封装余量，不再误用最终回答帧上限。transport response 上限为 8 MiB。业务完整性门槛不变。

### 5.2 本轮回归点

- `review_artifacts`：list 缺页/补齐、失败后完整重试、冻结后磁盘被改写仍返回冻结正文、省略 length 使用 256 KiB。
- `review_artifact_transport`：最终 audit 等待在途投递 commit；排空等待有界。
- `review` / `runtime` / `reverse_default`：restricted prompt 分页要求、review timeout floor、MCP wait deadline、node/member deadline 取最小、模板默认 review timeout。
- 本轮验证状态：最终 `cargo test --lib --no-run` exit 0，测试 executable 已生成（仅既有 warning，约 1.91s 增量构建）。已尝试 `commands::orchestration::review_artifacts::tests`，测试 runner 启动即 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`（exit code 3221225785），未执行任何断言；其余定向过滤因首项停止而未启动。Rustfmt 文件级 `--check` 与 `git diff --check` 通过，不能把编译等同测试通过。

### 5.3 范围与限制

- 未改变任何 artifact 的 required 标记或 complete 门槛；未把摘要阅读计为正文读取。
- 2026-12-22 真实流程复跑及原始 CLI stderr 尚不可用；本轮尚未重跑目标 flow、未重建/替换便携版、未进行用户验收。

## 6. 2026-12-23 增量：Codex 资源盘点工具与讨论轮独立重读

- 关联记录：[BUG-056 §10](../PRD/BUG-056-augment评审输入封存误判.md#10-2026-12-23-第三次复跑定位codex-讨论轮调用-mcp-资源盘点工具)。工作层级：用户 2026-12-23「这次需要彻底修复」授权编码；同日后续选择「仅交付源码修复」「只交付，不替换」，因此本轮不含构建、部署、替换和真实流程复跑。

### 6.1 选定方案

1. **网关不再让资源盘点成为错误**：`review_artifact_transport::dispatch` 增加 `resource_discovery(method)`，对 `resources/list` 返回 `{"resources":[]}`、`resources/templates/list` 返回 `{"resourceTemplates":[]}`、`prompts/list` 返回 `{"prompts":[]}`。这些响应不设置 `pending.catalog`、`pending.list_range`、`pending.range`，不进入或放宽 `ReadAudit`；`resources/read` 与未知方法仍归 `REVIEW_METHOD_DENIED`。这与 `node_tool_broker.rs` 对普通节点 `resources/list`／`resources/templates/list` 的空列表处理一致。
2. **模型侧显式收窄**：`tool_catalog()` 两个工具描述写明是唯一列表／正文入口且不要调用内置资源盘点工具；`review::make_calls` 的 restricted 提示新增「每次成员调用（含讨论轮）全新独立会话、必须本次调用内重新读完 required 资料、上一轮读过不计入本轮、禁止调用资源盘点工具也不要先探测」；`runtime::restrict_review` 为 Codex 追加 `developer_instructions=...` 覆盖项，通过 developer 消息再次声明同一约束（Codex 0.179 离线探针确认该配置生效并注入请求）。
3. **保留真实失败原因**：`runtime::apply_review_gate_result(&mut ProcessReport, Option<String>)` 在网关完整性失败时保留 `report.failure` 并以「原失败；review_incomplete…」合并，再清空不可信文本；`classify` 仍按原失败前缀分类。后续若再遇成员失败，不再只剩笼统的审计摘要。
4. **不改必读门槛**：`ReadAudit.complete()`、required 标记、每调用独立审计、`all_pass` 与 `restrict` 的准入均未改变；不把资源盘点、摘要或历史轮次读取计为已读。也不通过删减 manifest 条目、放宽 `enabled_tools` 之外的工具可见性假设来绕过。

### 6.2 为什么不在 Codex 配置里隐藏资源工具

离线探针（`docs/tmp/probe-mcp-resources/captured/host-exact-baseline.json`）按受限评审同等参数运行时，模型请求仍包含 `list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource` 与 `mcp__nestcraft_review` 命名空间。逐一尝试 `mcp_resources`、`tools.mcp_resources`、`model_providers.*.mcp_resources`、`mcp_servers.*.mcp_resources`、`features.mcp_resources` 等配置键均被 `--strict-config` 判为未知；关闭 `incremental_tools`、`mcp_connection_sharing`、`mcp_lazy_stdio_startup` 后工具集合不变。因此选定「网关空目录响应 + 提示与 developer 指令禁止 + 工具描述说明」组合，而不是依赖未公开或会被版本漂移破坏的 CLI 内部开关。

### 6.3 回归点与验证边界

- `review_artifact_transport::tests::resource_discovery_is_empty_not_an_error`：验证三类发现方法返回空列表、`resources/read` 与 `tools/call` 不被误当发现方法。
- `review::restricted_tests`：受限提示包含每轮独立重读与禁止 `list_mcp_resources`／`read_mcp_resource` 等断言。
- `runtime::tests::review_gate_failure_keeps_original_member_failure`：保留原 `exec_failed` 失败与审计原因、清空文本、无网关错误时不改动报告，且分类仍为 `exec_failed`。
- 离线回合模拟（`docs/tmp/probe-mcp-resources/turn_probe.py`）：模型首轮发出 `list_mcp_resources(server=nestcraft_review)` 时，无论网关拒绝还是返回空列表，Codex 都继续发出第二次模型请求并完成回合；拒绝时 presence 为 error 且 stderr 出现 `REVIEW_METHOD_DENIED`，空列表时为成功 tool result。因此不能仅把生产 28 秒终止归因于协议错误本身，但生产轨迹（零 list/read、零最终答复、原失败被覆盖）与修复组合一致。
- 验证结果：`cargo check --lib --message-format short` 在包含全部本次改动的工作区通过（exit 0，仅既有 warning）；`rustfmt --edition 2021 --check`（三个改动文件）与 `git diff --check` 通过；`cargo test --lib --no-run` 在加入 `developer_instructions` 之前已 exit 0。测试 runner 仍因本机 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND` 未运行任何断言，不能记为测试通过。
- 未执行：便携版 release 构建、替换、隔离 MCP 冒烟、真实 flow 复跑、用户验收。当前工作区有并发任务的半成品改动，`npx tauri build --no-bundle` 因非本次改动的文件报错失败（日志见 `docs/tmp/build-BUG056-20261223*.log`），本轮未回退或修改并发改动。待工作区可构建后需按常规重建并替换 `D:\devlop\NestCraft_portable\NestCraft.exe`，再触发 `flow-0798478111504290b0619bd7cbe7bc59` 复跑确认。
