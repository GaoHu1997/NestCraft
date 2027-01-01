# DB-CR231：协作关联与恢复对账数据设计

2026-12-31 · v1.2 · 已授权实施并集入根，公共层与编排适配物理模型在隔离 SQLite 夹具验证；完整历史旧库升级、生产库迁移未执行。关联 [CR-231](../PRD/CR-231-多Agent编排统一交接与可靠协作优化.md)／[LLD](../LLD/LLD-CR231-多Agent编排可靠协作方案.md)。§2保留逻辑设计，§6～7记录本轮实际物理差异；不能把候选字段直接当现行列。

## 1. 复用与唯一权威

复用 [DB-FEAT-019](DB-FEAT-019-任务执行数据设计.md)、[DB-CR047](DB-CR047-工作包义务与检查点.md)、[DB-CR121](DB-CR121-任务编排数据设计.md)。execution_task／attempt／checkpoint／event 保持受管任务权威；orchestration_run／node_run及聊天会话保持各自业务归属；关联层不复制生命周期或凭证。

聊天 metadata_only 在新增协作账本中只保存来源身份、配置引用、脱敏原因、结果可用性、时间及计量完整度，不保存正文或工具全文；父聊天及工具历史仍沿用既有留存合同。可回读产物仅保存显式授权范围；临时任务不会因有binding而自动创建execution Task。

## 2. 候选物理模型

所有ID由宿主生成；时间为UTC毫秒；JSON有json_valid约束；projectId为每个查询和引用的必需过滤条件。复合外键使用(id,projectId)等唯一键，不能仅靠全局字符串ID推定同项目。普通事件单调追加，不更新历史事件冒充新事实。

| 候选实体 | 关键字段、约束及索引 |
| --- | --- |
| collaboration_binding | id、projectId、traceId、parentBindingId、sourceKind、sourceId、sourceAttempt、featureId?、workPackageRef?、executionTaskId?、executionAttemptId?、authorizationRef、inputManifestHash、planRevision、retentionMode、createdAt。唯一(projectId,sourceKind,sourceId,sourceAttempt)；父关联同项目且不得成环；task/attempt绑定成对有效，不建立重复运行status列。索引(projectId,traceId,createdAt) |
| collaboration_event | id、projectId、bindingId、seq、eventType、payloadJson、captureCompleteness、createdAt。唯一(bindingId,seq)及eventId；只追加；payload限脱敏元数据或受管正文引用；查询按binding/seq分页 |
| collaboration_request | id、projectId、sourceKind、idempotencyKey、requestDigest、bindingId?、phase、safeResultRef?、createdAt。唯一(projectId,sourceKind,idempotencyKey)；同键不同digest拒绝。phase仅描述请求登记／启动确认等协议阶段，不取代任务状态 |
| collaboration_handoff | id、projectId、bindingId、portId、schemaId、schemaVersion、producerRevision、manifestJson、manifestHash、publicationEventId、createdAt。唯一(bindingId,portId,producerRevision)；发布后不可修改；manifest记录原件hash／大小／受管位置／完整度／权限引用 |
| collaboration_consumption | id、projectId、consumerBindingId、handoffId、manifestHash、stage、readRangesJson?、verificationJson、createdAt。追加offered/delivered/read/validated回执；无实际读取证明不生成read；跨项目、旧版与撤权拒绝 |
| execution_recovery_decision | id、projectId、taskId?、attemptId?、bindingId、checkpointId?、recoveryKey、inputDigest、ownerObservation、effectState、decision、reasonCode、evidenceRefsJson、createdAt。唯一(projectId,bindingId,recoveryKey)；同键不同输入拒绝；决策可为project_existing_result／safe_retry／blocked／cancelled，不直接发放执行权 |
| orchestration_run_plan_revision | id、projectId、runId、revision、parentRevisionId?、definitionHash、definitionJson、authorizationRef、proposalBindingId?、idempotencyKey、createdAt。唯一(runId,revision)及(projectId,runId,idempotencyKey)；仅新合同采用；历史发布版本不修改；当前计划引用按expectedRevision CAS切换并写同事务事件 |

sourceId采用宿主规范化来源身份：流程来源绑定runId/nodeRunId；聊天来源包含parentSessionId/parentTurnId/agentId/generation，不把父消息正文写进键。sourceAttempt类型为不透明字符串，不强制把CLI generation转成流程attempt数字。

metadata_only 的终态摘要在来源结束时追加脱敏事件，不修改binding形成第二权威。重启后原来源不可回读时只显示最后观测及不可恢复原因，不能据事件推定成功／自动重启。受管绑定的可执行状态始终查execution_*；CLI自由输出不能创建受管绑定。

## 3. 检查点、效果与工作区

复用 execution_checkpoint 保存planHash、输入／产物清单、HEAD／dirtyDiffHash、步骤位置及封存引用。扩展信息放版本化manifest，不随意重建已有表。具体文件／命令效果优先复用现有受管回执与幂等记录，恢复决策仅引用，不另造完整effects状态机。

恢复决策记录旧进程是否已停、观察来源与时间、原权限复检、目标hash／操作ID等证据；unknown不是not_executed。worktree归属、任务／attempt和有效写权限由现行受管执行维护。若适配需要新增工作区字段，必须在E19包中先与现行worker物理模型核对并登记迁移差异，不由编排模块另建平行归属表。

原件先持久化并核hash，短事务发布引用；文件和SQLite不承诺跨介质原子。故障后区分孤儿文件、缺失原件、匹配写入、冲突写入及未知外部效果。活跃引用保护原件；正文因保留策略被移除时保留墓碑及原因，不伪造回读成功。

## 4. 迁移、兼容与回退

1. 在隔离旧库副本检查当前schema、FK及现有数据，冻结迁移版本并备份；不是直接按早期逻辑表描述拼接SQL。
2. 只增量建表／索引与兼容字段，迁移可重入并在事务内校验；旧Task、会话、模板、运行和尝试不批量回填为新合同。
3. 外键、同项目、唯一请求、发布不可改和事件追加约束须有真实SQLite正反例。文件落盘后事务失败保留可对账的孤儿，不被消费者看到。
4. 新客户端按合同版本查询；旧运行继续旧路径。未知合同版本明确只读／不支持，不能降级执行。新API字段省略时保持旧语义。
5. 回退先停用新入口、停止并确认全部新writer，再停新写路径；保留新表与原件供读取和对账。无删除非空历史的down迁移；不通过恢复旧DB快照覆盖后续用户业务数据。
6. 留存沿当前项目策略，不在此次擅自增加永久正文保留承诺。删除／撤权遵守来源权限和审计策略，凭证及未公开推理不采集。

## 5. 验证

对应 [TEST-CR231](../Test/TEST-CR231-多Agent编排可靠协作验收.md)：幂等重跑、迁移重入、foreign_key_check、跨项目／跨来源伪造、过期fence、文件／DB崩溃窗口、未知效果、父链环、消费版本、旧数据零改写及新旧客户端读写兼容。部分公共层隔离用例已执行，完整旧库副本、两入口集成及真实桌面迁移尚未验证；具体结果见[软件集成报告](../Test/REPORT-CR231-软件集成与验收.md)。

## 6. v1.1公共层实际物理差异

E19生产迁移由 `execution::ensure_schema` 在原 worker 迁移后串联，采用可嵌套短 SAVEPOINT，可重入。没有批量回填或改变旧任务、会话、模板及尝试。文件/Git I/O与短事务分开；全部软件入口是否采用新合同须以适配包及集成证据为准。

| 实体 | 实际保存方式与约束 |
| --- | --- |
| collaboration_binding | 关系字段为id/projectId/traceId/sourceKind/sourceId/sourceAttempt/parentBindingId/taskId/attemptId/taskFence；其余版本化字段保存在不可变bindingJson。来源尝试唯一，父/task/attempt复合外键同项目；禁止更新/删除 |
| collaboration_source_head | (projectId,sourceKind,sourceId)主键，bindingId/revision保存当前来源代次；不作为运行状态权威 |
| collaboration_request | 启动协议phase为prepared/launching/started/finished，另存outcome与createdAt/updatedAt；幂等键唯一，身份不可改，仅允许前进或结束，不可删除 |
| collaboration_event | eventKey/eventKind/dataJson/seq；同binding序号及事件键唯一，dataJson仅类型化安全字段，禁止任意正文；只追加 |
| collaboration_handoff | schema/artifact/evidence/completeness放在manifestJson，manifestHash覆盖完整内容；(bindingId,portId,producerRevision)唯一；不可改/删 |
| collaboration_consumption | stage、receiptJson/receiptHash保存清单hash和真实读取范围，回执hash幂等；消费者与交接同项目；不可改/删 |
| execution_recovery_decision | 保存bindingId/checkpointId/recoveryKey/inputDigest/decisionJson；同恢复键唯一，不直接发放新执行权；观察证据由宿主适配层提供 |
| collaboration_workspace | id/projectId/bindingId/workspaceJson/state/createdAt；workspaceJson含taskId/path/branch/baselineRevision；唯一bindingId及活动(projectId,taskId)表达式索引；state仅prepared→released；身份不可改、不可删 |

`execution_attempt(id,projectId)` 与 `execution_checkpoint(id,projectId)`增量唯一索引供复合外键使用。工作区表只记录协作归属与释放，不记录或替代 `execution_worker_receipt` 的进程事实；已有worker工作区/活动worker的Task拒绝重复准备，旧worker路径与新宿主wrapper二选一。

准备工作区先保存唯一占位再调用既有Git worktree创建；崩溃保留现场、不得自动二次创建。清理须当前集成HEAD已包含源commit、两侧干净、完整产物已保存、旧writer已停且仓库/分支归属一致；非force删除，保留分支。不提供删除非空历史的回退迁移。

## 7. v1.2编排适配实际物理模型

E31经既有orchestration::store::ensure_schema惰性增量建立以下五表，根已集入；不建立候选的orchestration_run_plan_revision表。正式代码见[collaboration.rs](../../src-tauri/src/commands/orchestration/collaboration.rs#L36)和[plan_patch.rs](../../src-tauri/src/commands/orchestration/plan_patch.rs#L24)。

| 实体 | 实际字段与约束 |
| --- | --- |
| orchestration_collaboration_run | projectId/runId复合主键、baselineRevision可空；引用同项目run，baseline禁止更新。新合同创建时由宿主冻结Git HEAD；无基线的只读运行可用，writer准入失败 |
| orchestration_collaboration_node | projectId/runId/nodeRunId/bindingId/inputHash/handoffId；(projectId,nodeRunId)主键、(projectId,bindingId)唯一；run/node/binding复合外键同项目；身份不可变、handoff只允许从空设置一次、记录不可删除 |
| orchestration_plan_proposal | id/projectId/runId/nodeRunId/requestId/digest/baseRevision/patchJson/status/reasonCode/createdAt/decidedAt；同项目run/requestId唯一；JSON有效；status限定pending/approved/rejected/expired，身份／原提案／终态不可改、历史不可删 |
| orchestration_plan_revision | projectId/runId/revision/definitionJson/proposalId/createdAt；复合主键、同项目run外键、JSON有效、禁止更新／删除；revision1来自原发布定义，新批准版本保存完整运行定义，不覆盖已发布模板 |
| orchestration_node_spec | projectId/runId/nodeRunId/revision/specJson；(projectId,nodeRunId)主键、同项目node外键、JSON有效、禁止更新／删除；新合同尝试开始或进入终态时冻结，当前pending用有效计划，历史优先用冻结spec |

批准提案在事务内复检运行状态／pending／expectedRevision／能力及预算，写运行修订、新节点及事件；拒绝保持原计划。旧尝试和发布版本不批量回填或改写。get_view与node_get均优先读取冻结spec，正式函数原文与生产表结构的两条失败→新pending→Replace→Full／Light及node_get回归已通过；完整用户retry命令／调度／IPC未验，实际范围见[集成报告](../Test/REPORT-CR231-软件集成与验收.md)。

费用缺失保存未知；预留按运行修订的execution_claimed计数消耗，不把预留与已发生调用永久双计。硬费用上界无法证明时提案保持待批准。普通父聊天无消费者binding时只返回字节读取证据，明确consumptionLedgerRecorded=false，不伪造持久化Read／Validated。

回退停用新入口并保留这些表和封存原件；不提供删除非空历史的down迁移，不让旧客户端把新合同运行降级续跑。完整旧库副本／生产迁移／真实CLI费用结算未验。
