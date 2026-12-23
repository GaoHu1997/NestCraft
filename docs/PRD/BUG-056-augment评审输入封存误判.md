# BUG-056：augment-existing 编排评审被结构型祖先误判为「未封存输入」

- 类型：缺陷（BUG）
- 状态：首处封存误判、受限评审完整读取与时限修复已实现；2026-12-23 已定位并修复第三层（Codex 讨论轮调用内置 MCP 资源盘点工具致零资料读取），代码 `cargo check --lib` 通过；单测 runner 仍被本机 `0xC0000139` 阻断，真实流程复跑未执行；按用户 2026-12-23 决定本轮**仅交付源码修复**，未重建／替换便携版 exe，未验收
- 所属：FEAT-031（编排执行）／反向编排 augment-existing 评审链路
- 来源与确认依据：2026-12-21 用户「流程 flow-0798478111504290b0619bd7cbe7bc59 为什么失败」→「授权编码」
- 关联运行：`flowrun-dabdee56bb5a4b6590c36b076b0fda47`（`flow-0798478111504290b0619bd7cbe7bc59`，版本 `flowver-df25ab51108842a393e9126502ba6e2f`）

## 1. 现象

反向编排 `reverse@5`、`reverseMode=augment-existing` 的流程跑到评审节点 `requirements-review` 时，节点由 `ready` 直接变为 `failed`：

```text
attempt 1  status=failed  failureClass=exec_failed
reason=REVIEW_AUGMENTATION_UNSEALED_INPUT
```

评审会话未创建、无任何模型用量，随后 `requirements-gate`、`documents-*`、`summary`、`end` 全部 `等待上游…blocked`，运行在 14:53:14 首次记为 `failed`。

## 2. 实际结果与预期

| 项 | 内容 |
| --- | --- |
| 预期 | 5 个上游产物（scan、evidence×3、extract）均已 `artifactStatus=sealed` 且 handoff 哈希与正文一致，评审应正常启动 |
| 实际 | 评审在封存校验阶段被拒，报 `REVIEW_AUGMENTATION_UNSEALED_INPUT` |
| 界面表现 | 用户 20:30 点击重试后运行被取消，`orchestration_run.reason` 被覆盖为 `timeout：运行总时长超限`（354 分钟 > `maxRunMinutes=120`），掩盖了 14:53 的原始失败 |

## 3. 复现条件

同时满足：

1. 流程 `start.config.reverseMode = augment-existing`（评审走 augment 封存校验）；
2. 评审节点 `config.reviewInputMode = restricted_artifact_read`；
3. 评审节点 `config.inputMode = ancestors`（宿主会收集全部祖先输出）。

该组合下 `node_sources` 会把 `start` 节点输出（`{}`，且 `artifact=null`）作为评审输入之一，而 augment 校验要求每个输入都带封存 handoff，于是必然失败。

## 4. 影响范围

- 平台现有 9 个流程中仅本流程为 `augment-existing` 且首次跑到评审，故首次暴露；同一逻辑还会在 `documents-review` 上因 `branch`／`join` 祖先（`documents-fork`、`documents-merge`、`requirements-gate`）重复触发。
- `source-only`／legacy 评审不受影响（不进入 augment 分支），历史成功运行的评审均属此路径。

## 5. 证据

- 时间线事件序列 `orchestration_event` seq=553→555：`extract succeeded` → `requirements-review ready` → `requirements-review failed(REVIEW_AUGMENTATION_UNSEALED_INPUT)`。
- 上游产物：`scan` `sha256:bb3423b2…`、`evidence-interaction` `sha256:8effcbb8…`、`evidence-service` `sha256:908747b8…`、`evidence-integration` `sha256:15ff9227…`、`extract` `sha256:673ed985…`，均 `artifactStatus=sealed` 且与 handoff 哈希一致。
- `start` 节点：`outputText='{}'`、`artifactJson=null`。
- 全库 `orchestration_node_run.reason LIKE '%UNSEALED%'` 仅此一条，确认是组合路径首次触发。

## 6. 修复

见 [LLD-BUG056](../LLD/LLD-BUG056-augment评审输入封存误判.md)。

## 7. 验证

| 项 | 方式 | 结果（2026-12-21） |
| --- | --- | --- |
| 编译 | `cargo test --lib`（debug）与 `cargo test --release --lib` 的构建阶段 | 通过：debug `Finished test profile` in 6m21s、release in 18m44s，均无 error（仅既有 warning） |
| 新增回归单测 | `augmentation_review_tolerates_structural_ancestors_without_handoff` | **未执行**：本机测试二进制启动即失败 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`，debug/release 一致；项目历史日志 `.tmp-github-submit-tests.log`、`.tmp-driver-test2.log` 有同类记录，属既有环境问题，与本改动无关 |
| 既有评审封存回归 | 同模块 `augmentation_pending_*`、`freeze_*`、`candidate_*` | 未执行（同上环境限制） |
| 真实流程复跑 | 应用内对 `flow-0798478111504290b0619bd7cbe7bc59` 重新触发运行 | 未执行 |
| 便携版重建、用户验收 | — | 未执行 |

结论：代码可编译；单测因本机环境限制未执行。2026-12-22 真实复跑证明第一处封存误判已解除（评审节点成功建会并发出双成员调用），但流程仍因受限评审资料未完整读取而失败；见下方复跑记录，BUG-056 当前仍未闭环。

## 8. 重新部署后复跑结果（2026-12-22）

- 运行：`flowrun-0d30598ac3e449f096afe1bfde077a0d`，版本 `flowver-bcf27d731b904c7786e03048ec684d7e`；10:02:43 开始，10:41:24 结束为 `failed`。
- 部署核对：`D:\devlop\NestCraft_portable\NestCraft.exe`（0.0.14，94,442,496 字节）与 `src-tauri\target\release\agent-workbench.exe` SHA-256 相同：`60E2797F41BF24493B969B014260B1F1298CB27F87AFAB3E0FC0305A27268712`。本次日志确认旧 `REVIEW_AUGMENTATION_UNSEALED_INPUT` 未再出现，已进入评审会话，说明上一处修复已生效。
- `scan`、`evidence-interaction`、`evidence-service`、`evidence-integration`、`extract` 均 `succeeded`；失败节点已变为 `requirements-review`，`failureClass=review_rejected`，理由为「评审未完成，请查看成员与预算记录」。
- 评审规则 `all_pass`。两个成员均记录 `verdict=absent`、`failureClass=exec_failed`，统一原因 `review_incomplete：工具目录未就绪、交付失败或必需资料未完整读取`；因此不是业务语义否决，而是工具/资料完成性门禁拒绝放行。
- 冻结 manifest 共 **54/54 个 required artifacts**。Codex 成员有 9 次 gateway 交付事件，但只有 catalog 1 次，没有成功的 list/read 请求；Claude 成员 31 次交付事件（catalog 1、list 3、read range 25），实际涉及 16/54 个 artifact，仍未读完全部强制材料。由此 `ReadAudit.complete()` 为 false，宿主把两位成员都按 incomplete 处理，gate 及文档分支后续全部 blocked。
- Claude 调用从 10:36:21 到 10:41:21，恰为节点配置的 `timeoutSec=300`；这与未完成审阅时间一致。Codex 在 10:37:23 即结束，但没有发出 list/read，数据库仅保留 gateway 审计和通用 `exec_failed`，未留下更具体的底层 CLI stderr，因此其更深层原因**证据不足，不能断言**。

当前最明确的下一处问题是评审工作包规模与完成时限/工具调用能力不匹配：单个 reviewer 被要求在一轮内读取 54 份强制 artifact，且 `all_pass` 对任何成员不完整都会失败。下一轮源码修复已实现更明确的分页提示、受限评审等待时限与完整性审计；不通过跳过必读文件或放宽 `ReadAudit.complete()` 来假装通过。底层 CLI stderr 仍不可得，Codex 在 2026-12-22 复跑中的深层原因仍证据不足。

## 9. 2026-12-22 后续修复（验证中）

- 冻结材料现在在宿主内存保存经 hash 校验的不可变字节；分页读取不再每页重读磁盘/重算整份文件 hash，UTF-8 状态在冻结时缓存、每页只校验有界片段。省略 read `length` 时使用 256 KiB 上限，与工具说明一致。
- `ReadAudit` 要求 catalog 成功、list 覆盖完整 manifest、每个 required artifact 的源字节范围完整覆盖；错误投递计入有界诊断但不再 sticky，成功重试可补齐。incomplete 摘要给出已列条目、已读 required artifact、字节覆盖与失败计数。
- gateway 在每个成员调用结束后排空已开始的 HTTP 响应/审计提交，再进行最终完整性快照；3 秒有界排空，截止后拒绝新请求。SQLite 审计改为成员结束时写一条聚合记录，不在每次 range RPC 内同步写库。
- 受限评审提示要求追完 `nextCursor`、按 `nextOffset` 读取全部 required 材料；review node/member 时限下限 1800 秒，但每个成员仍不得超过自身 `timeoutSec` 或节点截止时间。MCP wait 环境值按剩余 deadline 注入 Claude/Codex/ACP；标准、分区与全局评审的后续调用受同一节点 deadline 约束。
- CLI 评审输出帧上限独立于最终回答大小，允许容纳 256 KiB 资料经 JSON 包装后的 tool result；gateway 的响应体上限同步提升为 8 MiB。必读覆盖门禁未放宽。

本节代码已修改；最终 `cargo test --lib --no-run` exit 0，测试 executable 已生成（仅存在既有 warning）。定向测试 `commands::orchestration::review_artifacts::tests` 已尝试，但 Windows 测试进程启动即 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`（exit 3221225785），未运行断言；其他过滤未运行。格式检查与 `git diff --check` 通过。2026-12-22 流程复跑、真实 Codex/Claude CLI 轨迹和便携版部署尚未执行，不得将其计为通过或已发布。

## 10. 2026-12-23 第三次复跑定位：Codex 讨论轮调用 MCP 资源盘点工具

### 10.1 现象与证据

- 运行：`flowrun-e151c12d9d0d49e09da33db8d8ff03fa`（`flow-0798478111504290b0619bd7cbe7bc59`，版本 `flowver-38eda191ad474f77bf107021e97940b3`），14:14:54 开始，14:48:14 结束为 `failed`；便携版为 13:50 构建的 0.0.14（`NestCraft.exe`，96,892,416 字节），对应当时工作区源码。
- `scan`、`evidence-interaction`、`evidence-service`、`evidence-integration`、`extract` 均 `succeeded` 且产物 `sealed`；失败点仍是 `requirements-review`（`flownode-09ed1c86afc745309c9f584f61de1c37`）：14:30:19 启动，14:48:14 `failed`，`failureClass=review_rejected`，`reason=评审未完成，请查看成员与预算记录`；`requirements-gate` 及后续全部 `blocked`。
- 评审会话 `1c1ebbf1-3b10-483c-94d4-2a82498d4d4e`：`rule=all_pass`、`rounds=1`，`phase=failed`、`verdict=incomplete`。配置成员两位：Claude（`2d6f6750…`，provider `Magpie`，模型 `deveco/DeepSeek-V4.1-Flash-1017`）与 Codex（`c0b93f6f…`，provider `清枢智汇`，模型 `tierflow_pro`）。
- Claude 成员：独立轮（14:30:19–14:40:01，9m42s）与讨论轮（14:40:01–14:48:14，8m13s）均 `valid=true`，两次 gateway 审计均为 `catalogDelivered=true、listedEntries=54、requiredArtifactsRead=54/54、coveredBytes=469540/469540、deliveryFailureCount=0`，两轮结论均为语义 `fail`（提出了候选自相矛盾、omissions 与已封存原件冲突、R01 未覆盖、部分边界 AC 缺失等具体问题）。
- Codex 成员：独立轮（`task-17c0f6ac…`，`attempt-c4a31a59…`，14:30:19–14:33:26，3m07s）成功读完 54/54，返回 `valid=true` 的语义 `fail` 结论；讨论轮（`task-70b4831b…`，`attempt-4df68214…`，14:40:01–14:40:29，仅 28s）返回 `valid=false`，被记 `absent`，原因摘要为：
  `review_incomplete：评审必需资料未完整读取（catalog=true，manifest=0/54，required=0/54，bytes=0/469540，deliveryFailures=0）`
- 该讨论轮的 `orchestration_node_message` seq 248–256 显示：Codex 没有调用 `review_artifact_list` 或 `review_artifact_read`，而是依次调用了 `mcp__codex__list_mcp_resources`、`mcp__codex__list_mcp_resource_templates`、`mcp__nestcraft_review__list_mcp_resources`（参数 `{"server":"nestcraft_review"}`）；前两者返回空列表，最后一个收到
  ``resources/list failed: resources/list failed for `nestcraft_review`: Mcp error: -32000: REVIEW_METHOD_DENIED``。
  该次调用没有保存到任何 assistant 最终消息，`orchestration_usage` 的 token／cost 均为 NULL，节点消息里也没有原始 CLI 失败原因——原 `report.failure` 被网关审计失败覆盖，且最终映射为通用 `exec_failed`。Codex 两轮之间是全新 `--ephemeral` 会话，不继承上一轮的读取记录。

### 10.2 根因链

1. 本机 Codex CLI 为 `codex-cli 0.179.0`。在配置了 MCP 服务器且 `enabled_tools=["review_artifact_list","review_artifact_read"]` 的受限评审启动参数下，用离线探针抓到的模型可见工具仍固定包含三个内置资源工具：`list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource`，另有 `mcp__nestcraft_review` 命名空间（内仅两个评审工具）。`enabled_tools` 只过滤 `tools/list` 返回的工具，不移除上述内置工具；尝试的根级／`tools`／`model_providers`／`mcp_servers`／`features` 等 `mcp_resources` 配置键均被 `--strict-config` 判为未知字段，关闭 `incremental_tools`、`mcp_connection_sharing` 等 feature 也不移除它们。证据见 `docs/tmp/probe-mcp-resources/captured/host-exact-baseline.json`。
2. 评审专用网关 `review_artifact_transport.rs` 只实现 `initialize`/`ping`/`tools/list`/`tools/call`，对 `resources/list`、`resources/templates/list` 返回 JSON-RPC 错误 `REVIEW_METHOD_DENIED`；而普通节点 broker（`node_tool_broker.rs`）对同样两个方法返回空列表。Codex 讨论轮选择资源盘点工具后得到协议错误，实际零资料读取；宿主只看到 `catalog=true`（启动时 `tools/list` 已被调用）和 0 条 list/read，于是 `ReadAudit.complete()=false`。
3. 受限评审提示虽然禁止其他 MCP，但没有说明「每次成员调用含讨论轮都是全新会话、必须在本轮重新读完 required 资料」，也没有点名禁止 Codex 自动注入的 `list_mcp_resources`／`list_mcp_resource_templates`／`read_mcp_resource`；模型在独立轮按提示直接用了评审工具，在讨论轮却先去做了资源盘点。
4. `runtime.rs::call_cli` 在 `gateway.verify_complete()` 失败时直接以 `review_incomplete…` 覆盖 `report.failure`，丢掉了 Codex 进程本身的失败原因，使问题表现为笼统的「评审未完成」并难以定位。

### 10.3 本次修复（源码）

- `review_artifact_transport.rs`：`dispatch` 对 `resources/list`、`resources/templates/list`、`prompts/list` 返回空目录结果（不报错、不计入 catalog／list／read 审计，冻结资料仍只由两个受审计工具提供）；同步在 `tool_catalog()` 的两个工具描述中写明「不要调用 `list_mcp_resources`／`list_mcp_resource_templates`／`read_mcp_resource`，宿主不提供 MCP 资源」，并新增回归单测 `resource_discovery_is_empty_not_an_error`。
- `review.rs::make_calls`：受限评审提示改为明确「本次调用只允许使用 `review_artifact_list` 与 `review_artifact_read`」「每次成员调用（含讨论轮）都是全新独立会话，不继承此前上下文或读取记录，必须在本轮重新读完全部 required 资料，上一轮读过不计入本轮」「禁止调用内置资源盘点工具，也不要先用它们探测工具或资料」，并保留原有分页与必读要求；同步补充 `restricted_tests` 断言。
- `runtime.rs::restrict_review`：为 Codex 受限评审追加 `developer_instructions` 覆盖项（`RESTRICTED_REVIEW_DEVELOPER_INSTRUCTIONS`），在模型请求中以 developer 消息再次声明仅允许 `mcp__nestcraft_review__review_artifact_list`／`mcp__nestcraft_review__review_artifact_read`、禁止资源盘点工具、每轮必须在本次调用内重新读完。离线探针确认该配置被 Codex 0.179 接受并注入到请求的 developer 消息中。
- `runtime.rs::apply_review_gate_result`：网关审计失败时保留成员原有失败原因并追加审计摘要（`原失败；review_incomplete…`），只清空文本仍不允许作为有效回复；保留原失败分类（如 `exec_failed`）。新增单测 `review_gate_failure_keeps_original_member_failure`。必读门槛未放宽，未把资源盘点或摘要计为已读。

### 10.4 验证记录（2026-12-23）

| 项 | 方式 | 结果 |
| --- | --- | --- |
| 源码编译 | `cargo check --lib --message-format short`（含本次全部改动与当时工作区） | 通过，`Finished dev profile`，exit 0；仅既有 warning |
| 测试构建 | `cargo test --lib --no-run`（加入 `developer_instructions` 之前） | exit 0，生成 debug 测试 executable |
| 单测执行 | 直接运行测试 executable `--list`／cargo test | **未执行断言**：本机仍 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`（exit -1073741511），属既有环境问题；新增单测尚未实际运行 |
| 离线 Codex 工具探针 | 假模型端点 + 假 MCP stdio 服务，复现受限评审启动参数 | 复现：模型可见 `list_mcp_resources`／`list_mcp_resource_templates`／`read_mcp_resource` 三个内置工具；多组配置键／feature 均无法隐藏（证据 `docs/tmp/probe-mcp-resources/`） |
| 离线 Codex 回合模拟 | 模型首轮返回 `list_mcp_resources(server=nestcraft_review)`；分别模拟网关拒绝与返回空列表 | 两种模式 Codex 均继续发出第二次模型请求并完成回合；证明协议错误本身不是 Codex 回合终止的必然原因，但生产讨论轮确实在调用后无有效回复且零读取；修复同时消除错误并阻止模型选错工具 |
| 实际流程复跑 | 重新部署 0.0.14 后触发 `flow-0798478111504290b0619bd7cbe7bc59` | **未执行**：用户 2026-12-23 选择「仅交付源码修复」「只交付，不替换」；`D:\devlop\NestCraft_portable\NestCraft.exe` 未被替换，仍为 13:50 版本（SHA-256 `D5E03C2B…D1F898DF`），需以本次源码重建部署后复跑才能验证流程是否进入 gate 返工／通过 |
| 便携版重建／替换／用户验收 | — | 未执行（按用户决定不构建、不关闭运行中的 PID 11328、不替换） |

> 注意：release 打包尝试期间工作区有多个并发任务的半成品改动（`startup_splash.rs`、`external_chat/bridge.rs`、`grok` 子代理等），`npx tauri build --no-bundle` 因这些非本次改动的编译错误失败（日志 `docs/tmp/build-BUG056-20261223*.log`）；本轮未修改、未回退任何并发改动。交付后请在其他任务完成、工作区可构建时按常规流程构建并替换便携版，再复跑目标 flow。
