# DB-CR111-FEAT016：部署任务与阶段回执

关联：[STORY-144](../Plan/Story/STORY-144-服务器软件部署与失败恢复.md) AC01/02/04/07～11/13；[LLD](../LLD/LLD-CR111-FEAT016-软件部署与持久对账.md)。状态设计v1，未迁移/未实现；2026-11-29。

复用server_host、ssh_host_trust、managed secrets、tool_approval、server_managed_plan；认证材料不进新表。旧v1 manifest/payload含义不变，v2新表，不把缺失记录迁移成已执行。

| 实体 | 字段、约束与含义 |
| --- | --- |
| server_deployment_artifact | plan_id TEXT FK managed_plan、relative_path TEXT、source_path TEXT、sha256 TEXT CHECK长度64、size_bytes INTEGER≥0、mode TEXT枚举0600/0700、payload BLOB；PK(plan_id,relative_path)，总量≤32MiB应用事务校验；读源安全冻结后不重读可变文件。 |
| server_deployment_job | job_id TEXT PK、plan_id TEXT UNIQUE FK、approval_id TEXT UNIQUE FK、project_id/session_id/host_id TEXT必填、target_hash/manifest_hash/runner_hash TEXT、remote_run_id TEXT UNIQUE、instance_nonce TEXT CHECK小写64hex、canonical_root TEXT、state/phase/observation TEXT受控枚举、revision INTEGER≥1、remote_receipt_revision INTEGER可空、started_at/observed_at/completed_at ISO时间、result_json TEXT有界、cancel_nonce TEXT可空；plan/approval一对一禁止第二dispatch。 |
| server_deployment_event | job_id TEXT FK、sequence INTEGER≥1、receipt_revision INTEGER、step_id/phase/state、stream stdout/stderr/system、exit_code可空、occurred_at、output TEXT≤8KiB、output_truncated BOOLEAN、receipt_hash TEXT、source remote/local；PK(job_id,sequence)，单调插入不覆盖，异常receipt隔离不改终态。 |
| server_deployment_lock | target_hash TEXT、canonical_root TEXT、job_id TEXT FK、revision INTEGER≥1、acquired_at；PK(target_hash,canonical_root)，仅本job CAS释放；远端lock另独立存在，不能以本表过期认定远端停止。 |

索引job(project_id,host_id,started_at DESC)、job(project_id,state)、event(job_id,sequence)。任务/事件所有读取按可信project/session/host权限过滤，不能单靠UUID或客户端projectId；授权范围收紧不扩大日志可见性。终态retain结果与必要hash，输出4MiB环可剪裁并记录truncatedBeforeSequence；删除payload只针对已终态、无引用且本plan，不删远端任意root。

短事务：冻结plan/artifacts＋idempotency绑定原子提交；dispatch CAS校plan/revision/hash→建立唯一job/lock，不持DB事务跨网络；ack/receipt写回必须expected revision且合法单调；迟到观察不可盖终态。未知不是pending，重启不得重置；不同内容同operationId冲突。取消nonce和请求revision落盘后才远端写，ack丢失只查询原nonce/run。

CT-111-04身份结果采用有界typed `receipt_json.healthObservations`保存expected RunBinding（release/run/manifest/instanceNonce）、独立before/after（PID/startTicks/bootId及受管instance归属）、每次health的实际身份/状态/失败code/连续次数/前后进程复检；`healthAttempts`累计、`healthCheckResults`保存最多4项冻结检查各自最终证据。无body日志、无凭据；整个receipt JSON≤64KiB，最多5条最近观察，事件可读摘要。重启仍使用持久原instanceNonce，不换nonce去接旧服务；actual与expected矛盾不能覆盖为健康。instance_nonce与唯一job同事务先落盘再网络，重启不生成第二运行身份。

迁移顺序：备份隔离库→幂等CREATE TABLE/INDEX及schema版本→验证旧记录未改→新版v2读写启用。旧库重复迁移、半完成恢复测试；事务失败无半冻结plan。回退保留新表和新kind、旧应用拒新kind；所有nonterminal先只读对账，执行中不回退runner/删除remoteRun。若字段向前扩充先兼容只读，未知schema拒执行。不可逆软件安装副作用不由DB rollback承诺恢复。

实际状态：尚未修改db.rs或执行迁移；软件测试未执行。数据/权限/重启/迁移用例见[测试方案](../Test/TEST-CR111-FEAT016-软件部署与故障恢复.md)。

2026-11-29实施提案落盘：实际列采用`receipt_json/receipt_hash/cancel_json/cancel_nonce/binding_json/remote_log_sequence`，时间采用本仓库毫秒epoch（远端occurred_at_ms与本地observed_at分开），不再使用抽象result_json／ISO列名；phase从已核receipt与event读取，无冗余job.phase。artifact新增插入总量触发器和禁止UPDATE触发器，job身份列禁止UPDATE。独立临时SQLite实际执行同一提案SQL，首次／重复迁移、旧static记录不变、唯一plan/approval、CAS／重开恢复、root隔离、32MiB／8KiB限制及事务回滚12项通过；这不是正式库迁移，也不证明Rust数据库调用已编译。结果见[源提案记录](../Test/REPORT-CR111-FEAT016-源提案离线验证.md)。

2026-11-29只读任务选择：复用FEAT017现有`server_deployment_approval_dispatch`账本和本域唯一`server_deployment_job`，不加第二张job或navigation表。`deployment_selection`使用request/project/session/host/plan/job六字段联结原`tool_approval`、dispatch账本、job、session及`server_managed_plan`，并逐项要求manifestHash/完整targetHash/planRevision关联。数据库没有由前端选择创建权限的效果；授权scope只从匹配的原审批记录返回。计划状态允许已派发或终态，以便刷新后查看完成任务；plan仍须精确绑定唯一job和审批。对任一字段或持久记录失配，SQL应为零匹配并拒绝返回scope。离线逐字段SQL测试见源提案`tests/selection-source-result.json`，不是已执行生产迁移或Rust SQL运行测试。

2026-11-29 compile-repair-v3：根首次016＋017 v2真实组合Rust测试编译exit101，其中`job()`完整链返回`Result<Job,&str>`与声明的String错误类型不符。仅在链末加入`map_err(String::from)`；查询、project/session/host四条件、JSON解析、`job_not_found/binding_corrupt/receipt_corrupt/cancel_corrupt`原错误码均保持。没有表／索引／字段／迁移变化、没有正式数据库操作；原SQL离线用例复跑及结果见[本次记录](../Test/REPORT-CR111-FEAT016-源提案离线验证.md#compile-repair-v3首次真实组合9错误修复)。本次修后Rust仍待根重新编译测试，不将离线SQLite计为Rust通过。

## 2026-11-29 binding-v4 数据与授权增量

本次无需表、字段或迁移。候选仅JOIN真实`session`与`project`，ordinary且serverId为当前host或NULL，返回标题/权限，最多100，不读消息正文。bind只接收sessionId选择器，projectId从该行取得；project不存在、foreign server、只读/plan/未知权限拒绝。session.serverId为NULL的项目聊天可显式用于当前部署，不更新聊天关联。

本机API生成的bindingId及selectionId为32随机bytes十六进制，只在内存window-label＋host槽存活；不存DB、localStorage、路由、manifest或AI参数。30分钟到期，begin更换/刷新撤销；每次解析与BoundDeployment已有操作fence均核当前槽及完整安全快照（项目根、session项目/host/role/runner/permission、保存主机目标、fingerprint/trustRevision/operationEpoch）。快照变化/过期被观察到即清租约，后续不靠context复活。工具开关沿本地capability契约逐次复核。主机表没有ownerId，沿本地库保存主机＋显式SSH trust的既有owner边界，不构造额外owner字段。读取trust现有表，不为scope入口迁移或读凭据；freeze/远端操作仍沿原完整含credentialRevision目标核验。

审批回跳保持原六字段联表，不持久授予写能力；每次plan/status仅允许原selection.planId，任意客户端triple/token不得绕过租约。原任务/日志权限收紧时拒绝，保留持久unknown而不重放。9项精确SQL临时SQLite验证通过；9项Rust绑定测试未运行，正式库未操作。根固定v3的46后端通过不覆盖本增量，见[续修报告](../Test/REPORT-CR111-FEAT016-源提案离线验证.md#binding-v4普通入口可信绑定续修)。
