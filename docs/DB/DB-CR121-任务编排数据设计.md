# DB-CR121：任务编排数据设计

> **2026-12-31 增量关系**：[DB-CR231](DB-CR231-协作关联与恢复对账数据设计.md)的公共关联、交接消费、恢复决策与运行计划修订已获授权实现并集入，复用本合同及execution_*权威。实际物理表见该文§6～7，隔离SQLite已验证，完整旧库升级与生产迁移未执行。旧消息／运行／发布版本不批量改写，本文其他未实施提案保持各自状态。

> 2026-12-07 CR-143设计影响：模板来源与任务分类解耦、可视定时配置、受限回退边及统一任务历史映射见[数据设计结论](../LLD/LLD-CR143-通用编排与需求入口方案.md#5-数据设计结论)。本轮未迁移数据库，既有历史记录与快照保留；字段迁移需正式编码授权后设计与验证。

- 关联：[CR-121](../PRD/CR-121-任务编排与定时流程.md)、[EPIC-010](../Plan/Epic/EPIC-010-任务编排与流程自动化.md)、FEAT-031／032、STORY-132～137、[LLD-CR121](../LLD/LLD-CR121-任务编排实现方案.md)。
- 状态：v3，2026-12-01 已授权实施；2026-12-02 按用户要求改为项目默认授权并保留显式撤销，未新增表和字段。真实便携版启动后授权表为空、界面显示默认已授权；未执行显式撤销／恢复写入，安装版回退未验证。隔离数据库验证与待验收边界见[实现报告](../Test/REPORT-CR121-任务编排实现与集成验证.md)。
- 复用边界：[DB-FEAT-019](DB-FEAT-019-任务执行数据设计.md) 的 `execution_batch/task/step/attempt/event` 为**执行权威**，本设计只新增「编排定义 + 流程运行投影」，节点实际执行通过引用 `execution_*` 记录，不新建第二套执行状态机、不复制租约与 fence 字段。

## 1. 存储与约定

- 同一本机 SQLite（`src-tauri/src/db.rs`），WAL、`foreign_keys=ON`、busy timeout 有上限；长 CLI／文件操作不持写事务。
- 命名：表 `orchestration_*`；ID TEXT（稳定随机）；hash TEXT（带算法与规则版本的 SHA-256）；时间 INTEGER（UTC epoch ms）；计数／版本 INTEGER 非负；JSON TEXT 仅存版本化不可变定义或摘要，用 `json_valid(...)` CHECK。
- 所有表含 `projectId`，用 `(projectId, ...)` 复合外键限制跨项目引用；删除项目时 RESTRICT，不级联删除历史运行。
- 大日志与产物沿用受管目录 `app_data_dir/executions/...` 与受检 URI／hash，表内只存引用，不内嵌正文。
- 线格式 camelCase；物理列名以下为计划，落地时统一 migration 与模型映射。

## 2. 实体

本节保留首版逻辑实体规格；v2 实施后的物理列、投影和约束以 §9 为准。两者差异在 §9 显式登记，不据首版字段名直接构造 SQL。

### 2.1 流程定义与版本

| 表 | 字段与约束 |
| --- | --- |
| `orchestration_flow` | `id` PK；`projectId` FK；`scope` CHECK(`code`,`work`)；`name`；`description`；`enabled` BOOL（调度启用）；`draftRevision` INTEGER（草稿单调版本）；`draftJson` TEXT（当前草稿定义，`json_valid`）；`settingsJson` TEXT（cron、补偿、并发、超时、预算等，`json_valid`）；`lastPlannedAt` 可空（上次计划触发时间，用于错过判定）；`publishedVersionId` 可空；`createdAt`/`updatedAt`；`UNIQUE(projectId, scope, name)` |
| `orchestration_flow_version` | `id` PK；`projectId` FK；`flowId` FK；`versionNo` INTEGER；`definitionJson` TEXT（**不可变**：nodes[] + edges[]，`json_valid`）；`definitionHash`；`settingsJson`；`publishedAt`；`publishedBy`；`UNIQUE(flowId, versionNo)`；已发布行禁止 UPDATE（应用层 + 触发器） |

`definitionJson` 结构（版本化 `schemaVersion`）：

```json
{ "schemaVersion": 1,
  "nodes": [{"id","type":"start|exec|review|branch|join|end","x","y","title",
             "config":{}}, ...],
  "edges": [{"id","from","to","condition":null}, ...] }
```

`config` 按类型：`start`（trigger, cron, catchUp, overlap, maxRunMinutes）；`exec`（cli, model, prompt, inputRef, permission, timeoutSec, retries）；`review`（members[{cli,model,role}], rounds, rule, maxTokens, maxCost）；`branch`（source, expression）；`join`（无）；`end`（status）。

### 2.2 流程运行（投影）

| 表 | 字段与约束 |
| --- | --- |
| `orchestration_run` | `id` PK；`projectId` FK；`flowId` FK；`versionId` FK（运行固化版本）；`trigger` CHECK(`manual`,`cron`,`catchup`)；`plannedAt` 可空（cron 计划时间）；`startedAt`/`endedAt` 可空；`status` CHECK(`queued`,`running`,`succeeded`,`failed`,`cancelled`,`waiting_human`);`pauseSummary` 可空；`budgetUsedJson` 可空；`createdAt`/`updatedAt`；索引 `(flowId, startedAt DESC)` |
| `orchestration_node_run` | `id` PK；`projectId` FK；`runId` FK；`nodeId` TEXT（引用 definitionJson 内节点）；`type`；`status` CHECK(`pending`,`ready`,`running`,`succeeded`,`failed`,`cancelled`,`skipped`,`blocked`)；`attempt` INTEGER（同节点内重试序号）；`activation` CHECK(`active`,`skipped`)（分支未选中=skipped）；`startedAt`/`endedAt` 可空；`failureClass` 可空 CHECK(`config_missing`,`permission_denied`,`quota_or_model`,`timeout`,`exec_failed`,`review_rejected`)；`reason` 可空；`executionTaskId` 可空 FK→execution_task（执行权威引用）；`executionAttemptId` 可空 FK→execution_attempt；`logUri`/`logHash` 可空；`artifactJson` 可空（产物引用清单）；`consumedRevision` 可空；`createdAt`/`updatedAt`；`UNIQUE(runId, nodeId, attempt)` |

约束与语义：
- `activation=skipped` 的节点不参与汇聚判定；`join` 节点的就绪由应用层按「被激活上游全部 succeeded」计算，写入 `status`。
- 节点状态变化只追加事件（见 2.4），`orchestration_node_run` 保存当前投影；历史 attempt 行保留。
- `executionTaskId`／`executionAttemptId` 外键为 **SET NULL 可选引用**，但执行记录本身不删除；编排放账本不因执行记录缺失而伪造成功（缺引用 → `status=failed`，`failureClass=exec_failed`，`reason=执行记录缺失`）。

### 2.3 评审会话

| 表 | 字段与约束 |
| --- | --- |
| `orchestration_review_session` | `id` PK；`projectId` FK；`runId` FK；`nodeRunId` FK；`phase` CHECK(`gathering`,`discussing`,`concluding`,`waiting_human`,`done`,`failed`)；`rule` CHECK(`all_pass`,`majority`,`chair`,`human`)；`rounds` INTEGER；`currentRound` INTEGER；`membersJson` TEXT（成员 CLI／模型／角色）；`absentMembersJson` 可空；`verdict` 可空 CHECK(`pass`,`fail`,`incomplete`)；`summary` 可空；`issuesJson`/`dissentJson` 可空；`decidedBy` 可空（人工终裁用户）；`decidedAt` 可空；`budgetUsedJson` 可空；`createdAt`/`updatedAt` |
| `orchestration_review_message` | `id` PK；`projectId` FK；`sessionId` FK；`round` INTEGER（0=独立评审）；`memberId` TEXT（CLI 标识＋序号）；`stage` CHECK(`independent`,`discussion`,`verdict`)；`stance` 可空 CHECK(`agree`,`disagree`,`supplement`)；`content` TEXT；`structuredJson` 可空（verdict/reasons/issues）；`usageJson` 可空；`createdAt`；索引 `(sessionId, round, memberId)` |
| `orchestration_review_vote` | `id` PK；`projectId` FK；`sessionId` FK；`memberId`；`verdict` CHECK(`pass`,`fail`,`abstain`,`absent`)；`reason` TEXT；`createdAt`；`UNIQUE(sessionId, memberId)` |

规则：缺席成员写 `vote.verdict=absent`，不参与通过分子；`all_pass` 下任意 `fail` 或 `absent` → 结论 `fail`；预算耗尽 → `verdict=incomplete` 且 `phase=failed`，保留已产生的消息。

### 2.4 事件

| 表 | 字段与约束 |
| --- | --- |
| `orchestration_event` | `seq` INTEGER PRIMARY KEY（全局递增）；`eventId` TEXT UNIQUE；`projectId` FK；`flowId`/`runId`/`nodeRunId` 可空 FK；`eventType`（`flow_published`,`schedule_changed`,`run_started`,`node_ready`,`node_started`,`node_finished`,`review_round`,`review_verdict`,`run_finished`,`run_dropped`,`human_decided` 等）；`payloadJson` TEXT；`createdAt`；索引 `(runId, seq)` |

事件只追加，不改写历史；迟到事件可审计但不变更当前权威状态。

### 2.5 节点尝试会话消息（2026-12-04 增量）

运行详情的“会话”页签读取节点尝试的只读消息流。首版采用独立表，避免把执行消息混入运行事件时间线，也不写入普通聊天的 `session`／`message` 表。

| 表 | 字段与约束 |
| --- | --- |
| `orchestration_node_message` | `id` PK；`projectId`／`runId`／`nodeRunId` 复合外键，绑定同项目的节点尝试；`seq` INTEGER（单次尝试内从 1 递增）；`role` CHECK(`user`,`assistant`,`tool_use`,`tool_result`)；`content` TEXT（有界正文，单条上限 64 KiB，超出截断并记 `truncated`）；`metaJson` 可空（工具 ID、名称、错误标记、CLI）；`createdAt`；`UNIQUE(nodeRunId,seq)`；索引 `(nodeRunId,seq)`。单次尝试最多保留 500 条消息，超出不再采集。 |

只追加：消息行禁止 UPDATE／DELETE，重试或新尝试写新的 `nodeRunId`；旧尝试保留。未采集消息的旧运行不物化空行，界面显示“未记录中间过程”，最终 `outputText` 仍可读。正文外置、折叠摘要、`sessionId` 绑定与返工链属于交接方案 v2.0 的后续增量，本表可在其落地时保留或迁移，不改变现有运行/节点语义。回退停用会话页签并保留数据，不删除已产生消息。

## 3. 关系图

```
orchestration_flow 1─n orchestration_flow_version
        │                        │
        └──────────┬─────────────┘（运行固化 versionId）
                   ▼
          orchestration_run 1─n orchestration_node_run
                                      │
                                      ├─n orchestration_node_message
                                      ├─n orchestration_review_session 1─n review_message / review_vote
                                      ├──(引用) execution_task / execution_attempt
                                      └─n orchestration_event（也可挂 run/flow）
```

## 4. 迁移、兼容与回退

1. 新增表，不改既有 `execution_*`、`project`、`requirement_index` 列；`execution_*` 仅新增可选引用约束（若无法加外键则用应用层校验，避免影响既有账本迁移）。
2. 迁移顺序：建 `orchestration_*` 表与索引 → 建触发器（已发布版本禁改）→ 补 `execution_task`／`execution_attempt` 的可空引用（不改既有行）。
3. 兼容窗口：旧版本客户端不读新表，功能不可见但数据完整；新版本写新表。
4. 回退：停用入口即可（保留数据）；仅当表为空时提供 down 脚本删表。**不得**为回退删除已产生的运行历史。
5. 备份：迁移前对 `workbench.db` 做文件级备份；WAL checkpoint 后再备份。

## 5. 索引与容量

- `orchestration_run(flowId, startedAt DESC)`、`orchestration_node_run(runId, status)`、`orchestration_review_message(sessionId, round)`、`orchestration_event(runId, seq)`。
- 预计单机单用户：流程数十、运行每天数十至数百、节点运行千级；消息量随评审人数×轮次线性增长，需在保留策略中按运行归档（保留摘要与结论，讨论正文可归档到受管文件）。

## 6. 验证

- 实施验证以实际报告为准；不得因本文件描述了 DDL 就声明迁移已成功。
- 落地验证：迁移可重复执行（幂等）、回退脚本仅在空表可用、触发器阻止已发布版本被改、复合外键阻止跨项目引用。
- 详表：[TEST-CR121](../Test/TEST-CR121-任务编排设计验证.md)。

## 7. 变更记录

- 2026-12-01：首版数据设计（流程／版本／运行／节点运行／评审会话／事件）。
- 2026-12-01：v2 补充边激活、幂等触发、运行恢复、输入快照与预算未知语义。

## 8. v2 实施约束

1. **边状态独立于节点**：运行持久化每条边的 `pending/active/skipped/blocked` 状态及选择原因；只有全部入边决策确定才计算节点的激活。允许存入版本化 `edgeStatesJson`，无需为每条边新建租约或执行权威。任何恢复或重试都据冻结版本重建边集合。
2. **触发幂等**：计划触发以 `(projectId, flowId, plannedAt)` 唯一；游标推进、丢弃事件或入队记录同事务提交。手动运行拥有独立 requestId，不能与 cron 共用空计划时间键。队列项固定 versionId，发布后排队中的旧项仍采用原版本。
3. **暂停与恢复**：enabled 只控制新计划触发；暂停不能删运行。应用重启把没有活跃进程的 running 尝试标明 interrupted／失败，保留执行账本事实；不得将进程消失视为成功，也不得自动重放有副作用的旧尝试。补跑策略仅用于错过的计划触发。
4. **不可变与投影**：flow_version、事件、消息、历史尝试禁止改写；当前 run/node 投影允许受 revision/fence 保护的状态更新。重试追加 attempt；输入消费清单记录上游 nodeId/attempt/hash；既有 CLI 结果缺失执行引用时不能视为成功。
5. **项目隔离**：flow、version、run、node 与评审引用均检查同一 projectId；复合 FK 使用 RESTRICT。不采用复合 `SET NULL` 将非空 projectId 一起置空；执行引用失效应明确失败。设置外键索引和必要 UNIQUE 父键，不依赖仅前端校验。
6. **输入与输出**：输入快照记录规范路径、捕获时间、SHA-256、受管 URI；运行不随原件变化。小型结构化评审输出可保留版本化 JSON，完整日志/文件产物保存受管文件引用；输出草稿拥有独立文件名，禁止覆盖源文件。
7. **评审**：session 绑定 nodeRunId（因此绑定 attempt），message 唯一键 `(sessionId,round,memberId,stage)`，重复回报幂等；最终票基于最后有效轮次，旧消息不覆盖。人工决定原子更新 waiting_human 状态并追加事件，必须有非空理由；并发重复决策不能覆盖首个决定。
8. **用量**：token/cost 采用可空字段；NULL=未知，不等于零。使用权威回报累加，失败调用同样保留可核实用量；阈值用于停止后续讨论，本轮并发调用可能超额，不伪造精确硬限。设置相应阈值但计量未知时停止后续讨论并保留原因。预算停止后 verdict=incomplete，保存停止轮次与原因。
9. **迁移与恢复**：仅新增本 CR 的表和索引/触发器，不改变已有项目/会话含义。独立临时库验证幂等、外键、禁止篡改、并发冲突与旧版本打开兼容。保留新表回退入口，不删已产生记录；真实用户库不得用于本任务测试。

## 9. v2 物理模型与实施核对（2026-12-01）

迁移入口：[store.rs](../../src-tauri/src/commands/orchestration/store.rs) 的 `ensure_schema`，调用 [review.rs](../../src-tauri/src/commands/orchestration/review.rs) 的评审迁移；由 [db.rs](../../src-tauri/src/db.rs) 初始化接线。运行冻结、历史保留及项目边界仍遵循 §8。下表是已落盘事实，验证结论另见正式实现报告。

| 实体 | 物理模型及首版差异 |
| --- | --- |
| flow / flow_version | 运行策略统一置于定义的 start.config，不另存 settingsJson；flow 增 nextPlannedAt。publishedVersionId 的所属项目/流程由复合外键及触发器核对；version 禁 UPDATE/DELETE。 |
| run | 状态 queued/running/stopping/succeeded/failed/cancelled/waiting_human；edgesJson 保存入边判定，inputSnapshotsJson 一次冻结全部节点引用。来源、版本、快照禁止 UPDATE；计划唯一键为 projectId/flowId/plannedAt。 |
| node_run | 每次重试追加 `(runId,nodeId,attempt)`；终态行禁止 UPDATE。consumedJson 保存上游消费引用；有界 inputText/outputText 保存节点输入输出；usageJson 可含未知计量，artifactJson 引用新草稿。executionTaskId 复合外键，executionAttemptId 插入/更新触发器验证同项目同任务。 |
| request | `(projectId,requestId)` 主键，关联 flowId/runId，实现手动点击幂等；重复请求用于另一流程明确报冲突。 |
| authorization | 每项目至多一行，enabled/actor/reason/rootUri/createdAt/updatedAt。无记录表示项目默认已授权；显式撤销写 enabled=0，恢复写 enabled=1 并绑定当前项目目录；存在记录时 enabled/rootUri 必须同时匹配才放行，目录变化后显式授权失效。授权与撤销事件另记。旧表若缺 rootUri 列，新增后删除授权表旧记录，按无记录默认授权处理；此后每次 schema 初始化清理 `enabled=0 AND rootUri=''` 的旧迁移伪撤销记录。显式撤销始终保存当前项目根目录，不会被清理。 |
| usage | 每实际调用一行，`(nodeRunId,callKey)` 唯一；保存 cli/model/provider、input/output/cache token 和 cost，可空表示未知；失败调用也保留已知用量。 |
| review_session | 每 nodeRunId/项目唯一；stateJson 为带 revision 的完整协议状态，含冻结输入、pendingCalls、消息、模型结论和独立 humanDecision；其余列是可查询投影，CAS revision 避免迟到覆盖。 |
| review_message | requestId 幂等；每 session/round/member 唯一，同一轮只发一次。保存结构化意见、失败原因、可空用量及执行账本引用；UTF-8 正文上限128KiB，超限记失败。 |
| review_vote / review_event | 规则合成后追加最终票；人工决定保留模型票，另存独立决定和事件。消息/票/事件均禁止 UPDATE/DELETE；review_event 记录协议内部阶段，与 orchestration_event 的运行事件分工。 |

规模限制：评审输入上限512KiB、单条回复128KiB；运行快照与节点文本目前以有界正文存 SQLite，未实现“全部正文外置”或历史自动归档，首版该项仅为后续容量方向。草稿是项目内独立 Markdown 文件并附 SHA-256；不会覆盖原件。原生 Office/PDF 转换不属于当前可执行输入。

迁移新增表、索引、触发器；旧库补 `rootUri` 列时删除授权表旧记录并清理无目录禁用记录，不重写项目、会话等既有业务表。已在临时库执行幂等、跨项目/任务拒绝、发布版本不可变、消息事件只追加、默认授权、旧迁移清理、显式撤销与恢复测试（后端定向52/52）。真实便携版启动后授权表为空且界面显示默认已授权；未在真实库执行撤销／恢复写入，安装版更新与回退未测。回退采用停用入口/调度并保留数据，未提供会删除非空历史的 down 脚本。

### 9.1 人工结束、通知与重启恢复补记

结束节点待人工复用当前node_run的outputText，结构为 `{"humanDecision":{"status":"succeeded|failed","reason":"…","decidedBy":"local-user","decidedAt":毫秒}}`；追加 `end_human_decided` 事件。理由先trim，长度1～16KiB。授权、当前run/节点/attempt状态、首决定、输出和DAG推进在同一事务核对；失败回滚，取消/旧attempt/重复/跨项目决定拒绝，不增加新表。

人工结束及人工评审命令可以直接推进运行至终态，因此均在其提交事务中写 `notification_available`（status、read=false），并在提交后发应用内提示。调度器复用同一按最近通知状态及状态周期去重机制：同周期重复轮询不再提示；显式重试发生run_retried/run_changed后，同样的失败终态仍产生一次新提示。提示展示不把持久化记录伪装已读。

重启恢复覆盖running/waiting_human/stopping运行。尚未取得槽但已持久化pendingCalls的ready评审不能无限等待，记录中断并明确终止协议，不自动重发；真正等待本机人工决定的节点保留。项目有效并发上限从活跃运行冻结版本读取最小parallelism，queued不参与，不增加冗余项目配置字段。

## CR-143 通用编排增量

正式实现采用新版本的两张附加表，现有流程、运行、执行账本和节点尝试消息结构继续使用。历史版本没有新增记录时按旧方式读写。

| 存储 | CR-143 语义 |
| --- | --- |
| `orchestration_action_request` | `(projectId, requestId)` 唯一，绑定流程、草稿 revision、动作和可空运行 ID。启动成功将请求回执、冻结版本与运行同事务提交。定时启停按同一规则防止重复写入。 |
| `orchestration_version_access` | `(versionId, projectId)` 关联冻结版本、项目路径和规范化路径。用户执行或启用定时时写入。启用全项目源码的定时版本还保存当次路径集合的摘要，触发时核对，防止自动扩展源码范围。 |
| `definitionJson` | 开始节点配置存储模板来源、可视定时配置与 IANA 时区，节点配置存储引用资料。普通依赖仍为 DAG，只有判断的不通过出口可以使用 `kind=return` 指向指定上游。 |
| `orchestration_event`、`orchestration_node_run` | 每次实际返工追加 `return_applied` 及受影响节点的新尝试。计数以本Run、该边已提交事件为准，旧尝试和会话可追溯。新入口尝试的`artifactJson`保存宿主绑定的退回边、来源、原因和目标，不能用客户端配置冒充激活。上限耗尽追加`return_limit_reached`；停止过程中保留原因，未启动／人工等待取消，运行中进程回收后以失败结算。 |

迁移使用现行 `ensure_schema` 的 `CREATE TABLE IF NOT EXISTS`，存量记录无需转换。隔离验证覆盖迁移重复执行、项目隔离、请求幂等、上一个版本保留和新尝试。回退可停用新入口并保留新增表及数据。旧客户端只能读取其理解的定义和边格式，含 `return` 边的新版流程应停用调度后再回退。

2026-12-07恢复实施核对：动作回执、版本、运行、节点尝试和事件同一SQLite立即事务提交；捕获文件在事务外，提交前复核草稿revision、目录及需求来源。启动失败不留半版本／半运行，新旧启动命令双向检测请求号冲突。启用源码定时与真正触发均采用可捕获内容的同一规则，不把启用时的元信息列表与执行时的正文列表混用；运行快照不因草稿或原件变化更新。无下一次计划的旧enabled记录只暂停并追加一次原因，不删除流程或运行历史。上述新增用例和完整数据库验证结果以正式报告为准，不能用本段设计说明代替实际通过。

## 统一编排交接与返工数据增量（待评审）

2026-12-04 v2.0 定稿增补，适用于版本化结构交接。下列为设计字段，尚未迁移。接口与放行流程见统一编排方案。 [LLD-CR136-统一编排交接与逆向质量方案.md](../LLD/LLD-CR136-统一编排交接与逆向质量方案.md#3-上游边和下游的接口)

| 记录 | 保存内容与约束 |
| --- | --- |
| 启动输入与 preflight 完成事件 | `orchestration_run.inputSnapshotsJson` 保持启动时不可变。preflight 另封存代码基线、根身份、清单／策略、快照 ID、`codebase_context` 及哈希，用完成事件绑定启动输入版本。读取方式、索引代和降级原因一并保存；完成事件事务提交后才派发。重启只认已提交且原件可验证的完成事件，不回写原快照。 |
| `orchestration_node_run.artifactJson`／`consumedJson` | 既有字段按 `schemaVersion` 增加出入端口和不可变的引用清单。清单按项目、Run、尝试及端口唯一判定发布，记录 artifact ID、固定字节哈希、父链、baseline 和可读范围。消费回执记录实际所用版本，用于返工影响判断。审核的业务草稿物料继续沿用既有导出和审阅语义。 |
| `orchestration_event` 与受管正文 | 复用全局递增 `seq`，其值在单会话内允许有间隙。新增索引 `(projectId,nodeRunId,seq)`，分页先核对 session 归属再按序读取。事件保存稳定 messageId、正文引用／哈希、`captureStatus`、适配器来源、工具关联ID、来源事件ID和截断／缺失原因。大正文分段封存，不在事件 JSON 内累积全文；配对未闭合不进入可折叠完成区间。 |
| `orchestration_node_run.sessionId`（新增可空列） | 新契约创建尝试时写入平台 ID，增加唯一索引，绑定已有执行尝试；旧运行保持 NULL 并显示未采集。开始事件记录父session／返工来源、captureCapabilities、宿主私有的 native 引用与兼容指纹。返工新session只采新增事件，原生回放保留来源而不伪装新事实；普通聊天查询不读取此投影。 |
| 会话折叠清单与受管正文 | 每个已封存折叠块保存平台会话 ID、固定 `fromSeq/toSeq`、显式消息ID清单及源清单哈希、`sealedThroughSeq`、层级、下级块引用、规则／提示词／模型／可见策略版本和摘要内容哈希。折叠块本身作为不可变工件并以事件发布，不向终态 node_run 的 artifactJson 追加写入。索引按会话与序号分页。追加记录可从上次已覆盖区间继续折叠，二级摘要保留原文区间。原消息可按固定区间校验回读。 |
| `orchestration_rework` | 新表，复合键 `(projectId, runId, id)`。`sourceNodeRunId`、`targetNodeRunId`、`resultNodeRunId` 为同项目同 Run 尝试外键。记录目标产物／哈希、缺陷指纹、状态、校验规则引用、执行通道、时间。`UNIQUE(projectId,runId,idempotencyKey)` 防重复受理。记录 `targetNodeId`；以 `(projectId,runId,targetNodeId)` 的未结状态部分唯一索引防止同一节点不同目标attempt并发返工。状态枚举为 accepted/running/validating/waiting_human/succeeded/failed/cancelled，前三者及 waiting_human 均为未结。执行状态仅引用 execution_*，不复制租约与 fence。 |
| 逆向候选／需求投影 | 使用既有逆向审阅与接纳账本，关联 Run、候选版本和源证据，提交后通过现行需求扫描刷新 `requirement_index`。投影失败保留待刷新状态和恢复回执。 |

文件先封存与校验，数据库事务再发布引用，两者不构成跨存储原子事务。孤立文件按对账结果处理，已发布文件缺失／损坏使消费阻塞。提交完成前产物对消费者不可见。发布和返工切换在同一 SQLite 写事务核对执行账本的有效尝试／fence、目标产物版本和最新发布事件 ID，追加新发布事件与失效回执。有效头由发布事件投影，终态 node_run 和旧 inputSnapshotsJson 均不更新。条件不符拒绝旧进程覆盖。结构化端口清单在节点进入终态前只发布一次；终态后的折叠／返工工件通过新事件或新attempt发布。重启对账按执行账本结算停机前已知结果，未知写入先核对文件和工作树。原件在活跃运行／返工／验收窗口内受引用保护；归档或保留期到期若删除正文，保留墓碑和缺失原因，不再承诺可以恢复该原文。读取权限可撤销，已封存的引用和哈希保持历史可查。

迁移采用可重入的增量建表和索引，先备份并检查旧库。旧运行按契约版本读取，旧记录无须物化为新会话或新结构。回退关闭新契约模板、接纳和返工写入口，已生成历史由兼容读取保留。版本降级前在隔离副本验证读取旧数据及新表共存。正式接纳引发的存量文档写入按候选回执走人工审阅和同步恢复流程。 [DB-CR032-同步基线与语义追踪.md](DB-CR032-同步基线与语义追踪.md#3-安全与迁移恢复计划)
