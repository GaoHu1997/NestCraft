# DB-CR121：任务编排数据设计

- 关联：[CR-121](../PRD/CR-121-任务编排与定时流程.md)、[EPIC-010](../Plan/Epic/EPIC-010-任务编排与流程自动化.md)、FEAT-031／032、STORY-132～137、[LLD-CR121](../LLD/LLD-CR121-任务编排实现方案.md)。
- 状态：设计稿，**未实施**；无表变更、无迁移、无真实运行数据。
- 复用边界：[DB-FEAT-019](DB-FEAT-019-任务执行数据设计.md) 的 `execution_batch/task/step/attempt/event` 为**执行权威**，本设计只新增「编排定义 + 流程运行投影」，节点实际执行通过引用 `execution_*` 记录，不新建第二套执行状态机、不复制租约与 fence 字段。

## 1. 存储与约定

- 同一本机 SQLite（`src-tauri/src/db.rs`），WAL、`foreign_keys=ON`、busy timeout 有上限；长 CLI／文件操作不持写事务。
- 命名：表 `orchestration_*`；ID TEXT（稳定随机）；hash TEXT（带算法与规则版本的 SHA-256）；时间 INTEGER（UTC epoch ms）；计数／版本 INTEGER 非负；JSON TEXT 仅存版本化不可变定义或摘要，用 `json_valid(...)` CHECK。
- 所有表含 `projectId`，用 `(projectId, ...)` 复合外键限制跨项目引用；删除项目时 RESTRICT，不级联删除历史运行。
- 大日志与产物沿用受管目录 `app_data_dir/executions/...` 与受检 URI／hash，表内只存引用，不内嵌正文。
- 线格式 camelCase；物理列名以下为计划，落地时统一 migration 与模型映射。

## 2. 实体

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

## 3. 关系图

```
orchestration_flow 1─n orchestration_flow_version
        │                        │
        └──────────┬─────────────┘（运行固化 versionId）
                   ▼
          orchestration_run 1─n orchestration_node_run
                                      │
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

## 6. 未实施与验证

- 本文件只设计；无 DDL 执行、无迁移、无数据。
- 落地验证：迁移可重复执行（幂等）、回退脚本仅在空表可用、触发器阻止已发布版本被改、复合外键阻止跨项目引用。
- 详表：[TEST-CR121](../Test/TEST-CR121-任务编排设计验证.md)。

## 7. 变更记录

- 2026-12-01：首版数据设计（流程／版本／运行／节点运行／评审会话／事件）。
