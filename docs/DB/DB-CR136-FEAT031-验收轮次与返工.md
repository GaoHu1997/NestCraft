# DB-CR136 / FEAT-031：验收轮次与有限返工数据增量

2026-12-06。归属 CR-136 整轮源码验收与有限返工；由 FEAT-031 共享编排落地。
本增量只新增表与索引，不修改 `orchestration_run.status` 的既有 CHECK 约束，也不把
`checking`、`rework_ready`、`limit_reached` 等验收阶段字符串写入运行状态列。

## 1. 新增表

### orchestration_acceptance_round

每运行每轮一行，保存已封存的验收报告与回执引用。

| 列 | 说明 |
| --- | --- |
| id | 主键 |
| projectId / runId | 运行归属 |
| roundNo | 轮次，从 1 起；`UNIQUE(runId,roundNo)` |
| roundId | CLI 报告轮次标识；`UNIQUE(runId,roundId)` |
| maxRounds | 本轮固定的验收上限（默认 3，含首次） |
| snapshotId | 绑定的冻结源码代 |
| candidateNodeRunId / candidateAttempt | 绑定的 r07 候选尝试 |
| candidateHash | r07 受管产物哈希 |
| status | `checking`／`collecting`／`passed`／`rework_ready`／`incomplete`／`limit_reached` |
| complete | 仅 `passed` 可为 1 |
| reportHash / reportJson | 验收报告哈希与完整报告 |
| receiptJson | 封存回执（含 handoff、originals、验收绑定字段） |
| createdAt / updatedAt | 创建与更新时间 |

### orchestration_rework_plan

每轮最多一个返工计划，保证“整轮问题一次派发”。

| 列 | 说明 |
| --- | --- |
| id | 主键 |
| projectId / runId / roundNo | 归属；`UNIQUE(runId,roundNo)` |
| idempotencyKey | `runId + roundId + roundNo + candidateHash + 排序 issueId` 的 SHA-256；`UNIQUE(projectId,idempotencyKey)` |
| planJson | 问题、按 `producerNodeId` 的批次、失效/重跑节点、快照与候选绑定 |
| appliedAt / createdAt | 应用与创建时间 |

## 2. 约束与恢复

- 两张表均有 `BEFORE UPDATE`／`BEFORE DELETE` 触发器，回执与计划只追加，不改写历史。
- 重复验收回执按 `(runId,roundNo)` 查已有行；报告哈希与候选哈希相同则直接返回既有结果，
  不重复增加节点尝试、不重复创建返工计划。
- 重启恢复不删除轮次；下一轮次由 `MAX(roundNo)+1` 计算，已记录的轮次不会重置。
- 达到上限时保留候选、报告与 issues，只把验收状态写成 `limit_reached`；运行状态仍走既有终态。
- 返工只通过共享编排的受控事务创建新尝试，不调用要求终态的人工 `run::retry`。
- 候选哈希与快照在写入轮次前核对；旧候选不能消费新快照的通过结论。

## 3. 迁移

`store::ensure_schema` 使用 `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`
增量创建，旧库启动时自动补齐。没有 `ALTER TABLE`，没有数据回填，也没有修改既有运行状态列。

## 4. 查询

- `run::acceptance_report(project_id, run_id)`：返回全部轮次、最新报告、返工计划与下一轮次。
- `run::reverse_candidates`：按 run 返回全部候选，并附同候选哈希的 `acceptanceReport`。
- `run::reverse_candidates_page`：显式 `offset`／`limit`，返回 `total`／`hasMore`，不再静默截断。

## 5. 2026-12-06 集成审查后新增：启动绑定表

### orchestration_acceptance_launch

验收任务启动时即消费轮次，保存该轮固定绑定；技术失败重试复用同一行，最多启动两次。

| 列 | 说明 |
| --- | --- |
| id | 主键 |
| projectId / runId | 运行归属 |
| roundNo / roundId | 启动时固定的轮次；`UNIQUE(runId,roundNo)` |
| maxRounds / snapshotId | 固定验收上限与冻结源码代 |
| candidateNodeRunId / candidateAttempt / candidateHash | 启动时绑定的 r07 候选 |
| nodeRunId | 当前绑定的 r11_accept 节点尝试；`UNIQUE(runId,nodeRunId)` |
| attemptCount | 启动次数，首次为 1；最多 2（首次 + 一次技术重试） |
| status | `running`／`completed`／`failed`／`exhausted` |
| createdAt / updatedAt | 时间 |

行为：

- 启动时 `desired_round` 只允许：无完成轮次→1；最近完成轮次 `rework_ready`→下一轮；其它终态→拒绝新轮。
- 有未完成 launch 行时复用其 `roundNo/roundId/snapshot/candidate`；第三次启动前写入一条
  `orchestration_acceptance_round(status=incomplete)` 并停止。
- 报告完成后 launch 置 `completed`；报告中的 roundId、快照、候选哈希/修订必须与 launch 一致。
- 候选在验收启动后变化时拒绝该报告，不允许旧绑定消费新候选。
- 返工计划会以 `acceptance_rework_assignment` 写入受影响 exec 新尝试的 `artifactJson`，
  运行时 `node_sources` 将完整 plan（全部 issues、expectedChange、批次）作为受检输入注入；
  下轮验收上下文附上一轮 issues、报告哈希、回执与 `producerReceipts`。
- 返工计划不重置运行 `startedAt`，验收技术重试写 `acceptance_retry_requested` 而非 `run_retried`，
  总时限继续有效。

## 6. 2026-12-06 原 r11 分区语义评审表

`orchestration_review_partition` 保存每个评审分区的完整输入哈希、执行身份、结论和受管原件。

| 列 | 说明 |
| --- | --- |
| id | 主键 |
| projectId / runId | 运行归属 |
| reviewNodeRunId | 原 r11 主评审尝试（运行详情可见） |
| partitionId | Feature 分区或 `global:cross-check`；`UNIQUE(runId,reviewNodeRunId,partitionId)` |
| kind | `feature`／`unassigned`／`global_cross_check` |
| status | `pending`／`running`／`passed`／`failed`／`incomplete` |
| inputHash / byteLength | 实际发送的完整分区输入哈希与字节数 |
| nodeRunId / attempt | 内部评审节点尝试；以 `__r11_partition_` 前缀存在，运行投影中隐藏 |
| sessionId | `orchestration_review_session.id`，可回查成员投票、消息和用量 |
| verdict / summary / issuesJson / conclusionJson | 分区结论 |
| artifactJson | 含输入 handoff、执行身份、用量和结论的受管原件 |
| createdAt / updatedAt | 时间 |

行为：

- 原 r11 主节点按 Feature 完整 Story/AC/规则和必要证据分区；设计文档按引用归属，超大设计文档按内容分块。
- 每区输入实际写入 `.nestcraft/orchestration-runs/<runId>` 并登记 handoff/hash，不只保存摘要或路径。
- 全部分区结束后生成 `global:cross-check` 输入，含全量 Feature/Story/AC、跨区规则、重复/缺失检查和各区结论。
- 任一分区失败、缺失、超限无法切分、预算未知/耗尽或取消，整体不通过；
  `partitioned_review_verdict` 只有全部分区和全局交叉检查均 passed/pass 才返回 pass。
- 内部 `__r11_partition_` 节点不进入 `run::get` 的节点/历史/事件投影；原 r11 主节点 artifact
  的 `partitions` 与 `review_partitions(project, run, reviewNodeRunId)` 可回查各区原件。
- 崩溃恢复会关闭进行中的分区评审并写 `incomplete`，不重置预算或伪造通过。
