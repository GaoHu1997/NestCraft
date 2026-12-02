# DB-CR107-FEAT020：阶段证据计划

- 版本 evidence-only-v1，2026-11-27；对应 LLD-CR107-FEAT020-纯证据计划契约。唯一 Feature FEAT-020，正式后端授权依据 CR-107。本包不改 Task、Attempt、canonical implement Plan、Story 或验收状态；UI-SCROLL-001 无 UI 不适用。
- schema 由 execution_evidence::ensure_schema 显式追加，纯预检和查询不建表；旧库缺表返回 EVIDENCE_ONLY_SCHEMA_UNAVAILABLE。现行旧记录不回填、不升级为纯证据。
- execution_evidence_only_plan：planHash 主键；项目、任务、包版本、阶段、inputBindingHash、payloadUri/hash、创建/截止时间。完整规范计划和精确源字节在独立受管文件 namespace，DB 只有索引。immutable plan 不接收客户端 payload，确认时重新从请求和当前源构造。
- execution_evidence_only_authorization：id 主键；外键 planHash，真实 main actor、decisionRef、exactScopeHash、有效期和单向 revokedAt。普通 implementation 授权不互认。
- execution_evidence_only_run：id 主键；项目、任务、计划、原授权、requestId、state、runRevision、input/stage binding、开始结束、outputUri/hash、terminalReason。UNIQUE(projectId,taskId,requestId)。state 为 started/passed/failed/blocked/unknown/cancelled/invalidated；终态不重置。一个 Task 有 started/unknown 时禁止新请求。
- execution_evidence_only_proof：id 主键；run FK、stageCheckId、method、outcome、payloadUri/hash、时间；UNIQUE(runId,stageCheckId,payloadHash)。proof 为追加事实，失败或未知不被后来的通过盖掉。人类只签阶段 readiness；产物 proof 只导入现行 delivery/verifier 已复核的真实证据 ID。
- execution_evidence_only_event：撤回/恢复关联短事件；无模型正文、凭证或真实用户私密数据。

封存使用独立业务根外的 host EvidenceStore、相对路径白名单、逐级反链接/reparse/ADS/设备检查、create_new 临时文件、sync_all、重读摘要、原子 no-replace hard link 和删除临时名；不使用会覆盖既有目标的 rename。单文件16MiB，源总量64MiB。计划目录含 project/task/plan，证明及输出含 run 身份。DB短事务中再次检查源、授权、任务 fence/revision，再登记引用和 CAS revision。DB失败的孤立文件不参与当前结论；不存在/坏hash的DB引用一律不通过。

恢复由唯一宿主启动路径显式调用 recover_interrupted_evidence；本模块不启动 OS writer，旧 started 决定/导入保守置 unknown，禁止重放。查询只读地将当前来源/授权/fence/文件漂移投影 invalidated，保留旧终态事实。没有真实集成提供者时 integratedReview 准备直接 INTEGRATED_BASELINE_UNAVAILABLE。

迁移/回退：显式升级前按现行应用备份机制保全SQLite与namespace；CREATE TABLE IF NOT EXISTS 幂等追加。禁用新API可回退读取旧应用，不删事实、不降旧门槛。隔离库完整性、幂等追加及旧表不变验证见本包报告（实施中，尚未宣称通过）。

2026-11-28 v3 只读视图／撤权续接没有新增表或修改既有列。缺 schema 或证据目录的查询不创建资源；原运行仍保持原状态，只有真实宿主显式恢复才将中断运行置为 `unknown`。撤回检查原授权／计划／项目索引，复用原 `revokedAt`，第二次调用不新增事件。原候选的可信原证据 ID 和结果随既有 proof payload 关联，不降低技术门槛。隔离库的 `integrity_check`、`foreign_key_check`、幂等追加、失败事务及旧记录保护已通过，详见[阶段证据后端验证](../Test/REPORT-CR107-FEAT020-阶段证据后端验证-v3.md)；实际桌面迁移与重启链由宿主集成包验证。

2026-11-27 v4 原请求查账复用 `execution_task`、专有Plan/authorization/run表及原唯一请求索引，无 schema 变更。以单条只读联结校验 project/task/plan/原authorization，左联精确 requestId；读取不修改过期/撤回/unknown、不访问EvidenceStore或重建plan。原request存在但plan/auth不同拒绝，合法scope未找到返回null，不借null生成新副作用。缺专表明确失败，不自动升级。新恢复7项、阶段全域31项及宿主3项实跑通过，证据及权限/原生未验证边界见[原请求恢复报告](../Test/REPORT-CR107-FEAT020-原请求恢复-v4.md)。
