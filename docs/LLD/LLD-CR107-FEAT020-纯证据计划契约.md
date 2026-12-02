# LLD-CR107-FEAT020：纯证据计划契约

- 编号／版本：`LLD-CR107-FEAT020-EVIDENCE`／`evidence-only-contract-v1`，2026-11-27（Asia/Shanghai）。状态：方案已具体化，待集成负责人审阅；正式实现、运行和用户验收均未执行。
- 唯一 Feature／执行上下文：`FEAT-020`／`/root/feat020_evidence_only_contract`；项目协作标识 `NestCraft@D:/work/NestCraft`。仅在 `D:/work/NestCraft-cr107-integration` 编写本独立方案、[测试设计](../Test/TEST-CR107-FEAT020-纯证据计划契约.md)和交接；基线 HEAD `232b00094bcb82e4574e42cada5d6eb89f810438`。
- 授权：[CR-107](../PRD/CR-107-Agent能力闭环开发授权与范围.md)，用户原话「可以，就这么干，授权你开发」；本次受检小包只完成需求／技术契约及验收矩阵，不写正式源码、UI、配置、依赖，不执行 Cargo／桌面验证。正式实现另给本 Feature 执行包。
- 关联：[STORY-042 AC-01～03／08～10](../Plan/Story/STORY-042-自动验证集成与有限返工.md)、[STORY-043 AC-02～04／07～10](../Plan/Story/STORY-043-批次交付与验收依据.md)、[STORY-055 AC-03～08](../Plan/Story/STORY-055-设计覆盖与视觉证据门禁.md)。原 Story／AC 是事实来源，本文件不替换其正文或宣布通过。
- 继承：[CR031 §7.2 阶段审查](LLD-CR031-受管执行可靠性契约.md#72-stagereview与finding)、[现行交付门禁](LLD-CR107-FEAT020-产物证据与待验收门禁.md)、[现行证据数据](../DB/DB-CR107-FEAT020-产物证据绑定.md)及 [AGENTS](../../AGENTS.md) §6.3.1／7.2.1／8。

## 1. 问题、目标与当前事实

当前真实 runtime 只冻结 `cr107-managed-plan-v1 + implement`。`execution_plan.phase` 虽允许 prepare／implement／verify／integrate／deliver，通用表及 `create_plan` 接收字符串不证明有相应受信执行器。`DeliveryContext` 必须包含真实 attempt／fence、产物及消费基线；现行 delivery 还要求结束的 worker、完整封存变更、当前补丁、原完整义务和最终差异审查。将这些字段填成占位值、把无变更视为纯证据或移除业务变更检查，都不能实现纯证据阶段。

最小目标是：用户明确授权一个阶段，系统封存真实受检需求／设计／AC和适用产物输入，保存独立验证／审查输出，按当前证据报告该阶段的结果。该阶段不修改业务源码、不创建业务产物、不伪造 worker 成功、不代签用户验收。设计审查与既有产物验证的输入不同，不能共享一个必填代码修订信封。

新增机制只管理阶段证据的计划、授权、封存与证明关系；Task、原执行 Plan、Attempt、依赖和 Story 工作流仍由既有执行域管理。本包不设计通用工作流语言、自动返工内核、跨域编排、新模型调用或额外付费审查。

## 2. 阶段与受检对象互斥

`EvidenceOnlyPlan.kind=evidenceOnly` 是独立明确类型；不从 exitCode、文件变化数量、CLI 输出或空补丁推断。沿用原阶段名，但只允许下表组合，未知组合在准备时拒绝。

| stage／原 phase | 必须存在的真实 subject | 不允许的绑定／结果 | 本次可实施边界 |
| --- | --- | --- | --- |
| designGate／prepare | `requirementDesignSnapshot`：完整已确认工作包、真实需求／设计／AC源及精确封存字节 | artifactRevision、parentWorkerReceipt、consumedBaseline 均为 `null`；不写原 AC passed，不技术结算 Task | 支持人工／受信内置的设计就绪审查；预检缺源时只返回诊断，不创建执行／Finding |
| artifactDelivery／verify | `sealedArtifactCandidate`：原 producerTask 的当前真实已结束 worker、原 DeliveryContext 和封存产物修订 | 不造新业务产物或新 worker exit；不要求旧产物已全部验证通过才允许进行验证 | 对原候选补充独立证据；原交付全门槛、授权和最终差异检查保持 |
| integratedReview／integrate | `integratedArtifactCandidate`：真实候选产物、受信集成记录、非空实际候选／验证基线和消费快照 | 没有基线时不得填 HEAD／字符串／虚拟 revision 代替；证据阶段不执行合并 | 类型和拒绝规则先固定；当前真实集成提供者未闭合时准备返回 `INTEGRATED_BASELINE_UNAVAILABLE` |

implement 继续使用原业务变更契约，不进入本类型；deliver 是报告封存动作，不是第四种受检 subject。设计快照内容本身可以是待评审的设计，源／归属／AC／场景必须可完整编译；不完整时保留只读诊断，不把预检登记成已执行审查。

候选产物必须来自当前 worker 的封存回执。不能先调用要求 producer 已 succeeded 的 `resolve_verified_artifact` 来取得待验证候选，否则形成“先通过才能验证”的循环。FEAT020 复用原 `current_snapshot` 与当前产物／源检查，读取未通过但已完整封存、无活动 writer／未知副作用的候选；只读候选不释放依赖或登记 verified revision。artifactDelivery 的 consumedBaseline 从原回执读取，明确不存在时只能按原源声明的不适用规则为空，不能取证据副本目录或当前任意 HEAD。

## 3. 不可变计划与独立当前绑定

新增 FEAT020 私有 `EvidenceOnlyPlan`，不向 `execution_plan` 插入假 CLI／模型，不替换 Task 的最新 implement Plan。计划字段为：

```text
schemaVersion, kind="evidenceOnly", projectId, taskId, featureId,
packageId, packageRevision, packageHash, stage, phase,
sourceManifestHash, frozenSourceRefs[], sourceByteHashes[],
subject, sourceObligationManifest[], stageValidationSpec,
stageDefinitionHash, methodManifestHash, inputBindingHash,
outputPolicy={businessWrite:false, businessArtifacts:false, evidenceNamespaceId},
policyHash, expiresAt
```

`subject` 是带判别字段的互斥联合：design 只含 `snapshotId/sourceManifestHash/sourceRefs`；artifact 另含原 `producerTaskId/parentExecutionPlanHash/attemptId/fence/workerReceiptHash/artifactManifestHash/deliveryBindingHash/consumedBaseline`；integrated 在 artifact 基础上另含 `integrationRecordId/integrationRecordHash/verifiedCandidateRevision/consumedBaseline`。非本类型字段必须缺省或严格为 null，未知字段拒绝，不能悄悄忽略。

design 的 taskGuard 是真实当前 `taskId/packageRevision/currentAttemptId/taskFence`，未执行时保留 null／0，不转写为 `DeliveryContext`。当前必须无活动 writer、stopPending 或未收敛副作用。guard 的实际值由执行域读取；Task 被替代、启动、取消、fence推进或授权变化后，本次未提交审查失效，需新预检，不覆盖新 Task。已封存设计审查只保留其来源历史，不据旧 guard 宣称新的执行已准入。

hash 使用 `sha256:<64位小写十六进制>`。规范 JSON 为 UTF-8、固定字段／null规则、对象键排序，集合按稳定身份排序，禁止浮点、重复键及重复源／义务／路径。文件 hash 对精确封存字节计算，同时保留现行编译器的 sourceHash；二者不能互相替代。

- `inputBindingHash = H("evidence-input-v1", project/task/feature/package身份, sourceManifestHash, exactInputManifest, subject, policyHash)`。
- `planHash = H("evidence-plan-v1", canonical EvidenceOnlyPlan)`；完整计划文件不含自己的 hash，避免自引用。
- `evidenceBindingHash = H("evidence-binding-v1", planHash, inputBindingHash, stageDefinitionHash, methodManifestHash, outputPolicyHash)`。
- 来源、计划、方法、受检产物／基线或环境变化产生新计划／绑定。旧文件／记录只读保留；授权 ID 是真实记录引用，不由 hash 自动授予权限。

## 4. 全部义务与阶段结论

服务独立调用当前 `compile_feature_manifest` 及 `authority::validate_package`。完整 Feature 的 Story 处置、义务来源／拥有者／kind／itemHash、所执行 Story 的全部 required 集合必须逐项吻合；额外／漏失／跨包义务均拒绝。客户端不得提供一个较小的 AC 集合覆盖它。

`sourceObligationManifest` 逐项保存原 obligationId、ownerStoryId、sourceHash、itemHash、原 applicability／basisRef、原 methodRef，原执行义务继续 required。`stageValidationSpec` 也逐项覆盖该 Story 的原全集，记录 stageCheckId、relatedSourceObligationId、purpose、stageMethodRef、expectedRef、basisRef；缺行／重复／无方法／无明确预期均不得确认。

designGate 的 purpose 固定为 `specificationReadiness`：检查每项 AC 是否可观察、范围／方法是否具体、设计是否覆盖适用场景和状态。stageMethod 来自已冻结的本阶段验证规格，原行为方法单独保留。即使阶段审查 passed，原行为 AC 仍为 `not-run`；不把软件测试方法改成设计评审或降为可选。报告同时给 `stageChecks` 和 `sourceAcVerification`，后者没有真实行为证据就不通过。

artifactDelivery／integratedReview 的 purpose 为 `behaviorVerification`，stageMethod 必须匹配原冻结方法；全 required 行有当前真实证据，原最终差异审查额外门槛也通过才可能满足原交付。任何原不适用必须有冻结来源和真实 basisRef；阶段选择本身不是不适用依据。后来的失败、开放阻断 Finding、未知／不完整输出不能被早先通过或多数票覆盖。

新增阶段审查不得缩小原需求的分母。若阶段规格／原业务方法尚不明确，返回 `EVIDENCE_STAGE_SPEC_INCOMPLETE`，保持待设计；本包不擅自修改需求正文去补值。

## 5. 服务接口、信任边界与最小域协作

以下为 FEAT020 内部服务契约，不等于本次已经增加 API／IPC。正式实现先做 host-only Rust 服务；只有 UI 可操作设计按 §6.3.1 完成并有执行包后才新增 IPC。不得给 AI 提供 passed 证据写入、计划授权、业务验收、证据覆写或未知状态解除工具。

| 服务操作 | 输入／输出 | 信任者与作用 |
| --- | --- | --- |
| `prepare_evidence_only_plan` | `(projectId, taskId, stage, subjectRef, expectedPackageRevision, expectedManifestHash) → {planHash, immutablePlan, blockers}` | 受信主窗口发起；服务端从 DB、磁盘编译完整来源并确定唯一 subject。只读、不建 Attempt／产物／报告；缺源、授权、阶段定义或非空集成基线即返回 blocker。 |
| `confirm_evidence_only_plan` | `(planHash, expectedTaskFence, expectedPackageRevision, exactScopeHash, expiresAt) → authorizationId` | 仅 main 窗口；持有人确认确切阶段、输入 hash、义务全集、方法、期限及无业务写权限。先核当前源／任务／planHash，再短事务追加授权。自动化或 AI 不能替代用户确认。 |
| `start_evidence_only_run` | `(planHash, authorizationId, requestId, expectedBindingHash) → runId + state` | 仅 FEAT020 worker／受信主机；事务内 CAS 认领 pending → started，核授权未撤回、未过期、task fence／输入当前、requestId 未消费。已存在同 request 返回原 run；不允许第二 run 逃避未知结果。 |
| `append_evidence_proof` | `(runId, stageCheckId, methodRef, outcome, reviewerRef, evidenceResources, expectedRunRevision) → proofId + proofHash` | 受信内部写接口；human 证据必须来自当前 host actor 和决定引用，command 必须来自现有独立 verifier 的已结算 capture；接收前重算资源 hash、来源和绑定。模型文本仅可作为待核建议，不能自行签字。 |
| `settle_evidence_only_run` | `(runId, expectedRunRevision, expectedInputBindingHash, sealedOutputManifest) → {state, stageConclusion, blockers}` | 仅受信 FEAT020 控制器；检查完整阶段义务、输入快照、proof 全集和副作用；成对提交 proof/index 与终态。不更新 task／Story 验收状态，不产生 artifact revision。 |
| `query_evidence_only_assessment` | `(planHash, includeHistory) → currentAssessment + history` | 只读；重新编译／哈希受检来源，检查原授权和全部 proof 资源；不写 report、task 状态或恢复账。历史记录保留原状态并给出 invalidation reason。 |
| `revoke_evidence_only_authorization` | `(authorizationId, expectedPlanHash, actorRef, decisionRef) → revokedAt` | main host actor 执行单向撤销；短事务先持久化撤销，再通知 supervisor 停止。取消不确定则 run 保持 unknown／blocked，不能因 UI timeout 重启。 |

`EvidenceOnlyPlan` 的 `actorAuthorizationRef` 必须指向上述专属授权；CR107 implementation 授权或普通 `execution_plan_authorization` 不能自动代替证据计划同意。`reviewerRef` 保留真实主体类别／受信主体 ID，写入前校验主体与当前窗口／验证器身份；没有模型评审配置时使用确认的 human／builtin 方法，不隐式发起模型调用。

生产命令复用现行 `execution_verifier` 对固定安装、程序文件、argv、cwd、输入副本、私有 profile、helper、环境、超时／整树停止、日志完整性与授权撤回的证明格式。证据计划只能选择当前完整验证规格中冻结的精确 command 方法引用；命令意图在运行前 durable commit，执行时不持 SQLite 全局锁；执行后在单个短事务中结算 receipt/proof。started、进程异常、输出不完整、超时或不确定副作用在重启后为 unknown，不重放命令、不以诊断错误猜测其未执行。具体沙箱准入和监督实现归 CR107 当前 FEAT020 verifier 包，纯证据契约不宣称其系统级边界已验收。

FEAT019 的最小接口依赖只有：读取当前受检 task／尝试／fence／确认 package 与停止／副作用状态；为 authorisation、start 和 settle 提供带 expected revision 的 CAS guard；受影响 run 变化时发停止信号并返回实际停止证据。它不改 FEAT020 阶段 payload、subject 或判定。FEAT020 不调用 FEAT019 私有写表，不创建 Task／Attempt／Lease；共享协调者负责另一个 FEAT019 执行包和最终序列接线。若 FEAT019 不能提供 fence／停止证明，FEAT020 留在 blocker，不降低门槛。

## 6. DB、封存、幂等与恢复

需求正文、原型、完整报告、命令长日志和 Finding 正文仍是文件权威；SQLite 仅保存授权、不可变计划索引、短状态、受检 URI／hash 和关联关系，复用 [DB-FEAT-019](../DB/DB-FEAT-019-任务执行数据设计.md)、[DB-CR031](../DB/DB-CR031-事件审批与产物记录.md) 与现有 delivery／verifier 自有 schema。stageQuality 可复用 CR031 已定义的 `execution_review_record`／`execution_review_finding` 语义；implement 交付继续用现有 `execution_delivery_evidence`、报告和逻辑修订表。纯 evidence 计划本身不放到 `execution_plan` 冒充 runtime CLI plan，先按 FEAT020 私有 additive 增量设计下列结构：

- `execution_evidence_only_plan(planHash PK, projectId, taskId, packageId, packageRevision, kind, stage, inputBindingHash, stageDefinitionHash, payloadUri, payloadHash, createdAt, expiresAt)`；`UNIQUE(projectId, taskId, planHash)`。payload 包含完整规范计划、源字节 manifest 和 subject 联合类型；不存正文或秘密。
- `execution_evidence_only_authorization(id PK, projectId, planHash FK, actorRef, source, exactScopeHash, createdAt, expiresAt, revokedAt)`；追加新授权、单向撤回；同 plan 可以有历史记录但一个 run 只绑定首次获准的那条原始 ID，后来的授权不替换旧 run 的证明。
- `execution_evidence_only_run(id PK, projectId, taskId, planHash, authorizationId, requestId, taskFence, state, runRevision, inputBindingHash, stageBindingHash, startedAt, endedAt, outputManifestUri, outputManifestHash, terminalReason)`；`UNIQUE(projectId, taskId, requestId)`。终态 state ∈ `passed/failed/blocked/unknown/cancelled/invalidated`，不可原地重置。
- `execution_evidence_only_proof(id PK, projectId, taskId, runId FK, stageCheckId, sourceObligationId nullable, methodRef, outcome, reviewerRef, evidenceUri, evidenceHash, payloadHash, createdAt)`；`UNIQUE(projectId, taskId, runId, stageCheckId, evidenceHash)`。原 AC 关联为空仅可用于独立 stage readiness 检查，不能作行为 AC 通过行。

计划和证明文件写入仅受管 evidence namespace，目录和 manifest 均含 project/task/run 身份；禁止任意 URI、链接、设备、ADS、路径逃逸或证据写入业务源码根。文件写入使用 create-new 到临时文件→fsync→重读 hash→原子 rename→DB 短事务登记。DB 引用成功前的孤立文件不进入当前结论，可按显式恢复策略比对清单；DB 先有 started 但文件／回调后失败保留 unknown。不能补造 passed、清理 started 或重放同 requestId 以掩盖未知副作用。

幂等与并发规则：planHash 对规范 JSON；授权 ID 和 run ID 一次生成并追加；requestId 在 Task 内唯一；proof 通过 `(runId, stageCheckId, evidenceHash)` 幂等。同键不同 payload 拒绝；完成／撤回／失效都带 `expectedRunRevision` 或当前 hash 做 CAS，影响 0 行表示 stale。禁止单独先提交 passed proof、后失败更新 launch state；文件 seal 后一个短事务核 binding、授权与 runRevision，写 proof 引用和终态投影；事务失败维持 started／unknown。

恢复规则：应用重启枚举 `started` run，并在 supervisor 确认旧 writer 停止前锁住同 task 的新写；确认运行树已结束后将不完整 run 置 `unknown`，其已封存 proof 保留但不能自动形成 passed。只允许受信 supervisor 对账原 process/job identity、输出完整性和最终输入 hash 后追加实际恢复事件；无法证明结果则继续 blocked。designGate 没有 OS writer，重启时按已封存证明查询，未完成决定保持 `not-run`；人工新决定创建独立 proof。源、plan、义务、ACL、Task fence、产物、消费基线、环境、证据字节或验证器能力变化时，仅使相交 run/proof invalidated；保留旧历史和原因，不重新解释旧签名。任何 required 输出缺项、unknown side-effect、hash损坏或 UI 判读能力缺失都失败关闭。

兼容既有数据库：只在 FEAT020 持有的 `ensure_schema` 以 `CREATE TABLE IF NOT EXISTS` 追加本包专表，必要 schema version 只增不回退；不改变旧表 CHECK／填充列，不回填旧 report／Finding／CLI 文本，不把旧 `execution_plan`、旧授权或空 artifact 伪升为 evidence-only。没有专表的旧库读路径报告 `EVIDENCE_ONLY_SCHEMA_UNAVAILABLE`，不在 UI 查询时自动升级／伪迁移成功。升级过程 DB backup、受管文件 manifest、隔离副本完整性、旧表比较及 integrity／foreign_key 检查按 CR031；迁移中断可幂等继续，未知 run 保留原状态并在 writer 恢复后裁定。回退关闭本 API／读取历史表，不删除事实、不改变既有 implement 门禁；不需要把旧记录转换回新类型。

## 7. 显示与设计准入

当前 UI 独立审查场景 SC-107-E20-10 仍不可操作。本契约定义只读和受控提交字段，不给既有 UI 画面冒称可运行。产品要开放准备／确认／决定／恢复动作时，必须先增加可操作设计及 loading／空／缺源／权限／阻塞／unknown／过期／失败／成功／历史状态覆盖，登记版本与唯一设计入口，再按用户授权逐场景实施。UI-SCROLL-001 当前不适用：本包不触碰 UI 或滚动区域；未来 UI 包按现行规范显式检查和验证，后端证明不替代视觉门槛。

任何实现 Work Package 必须单独列完整来源、Story 与 AC；本段只定义 FEAT020 纯证据方案，不给 FEAT019 分派实现。新 UI writer 应在独立设计/实施包，不与本契约 writer 并写。

## 8. 验收与恢复策略

具体测试映射见[TEST-CR107-FEAT020 纯证据计划契约](../Test/TEST-CR107-FEAT020-纯证据计划契约.md)。关键成功路径至少验证设计审查能基于准确快照结束为阶段 passed、但仍显示行为 AC 未运行／Story 未验收；产物审查绑定真实 worker 文件；集成审查绑定真实基线后才能审查；各自输出逐项可追溯，报告不写假 Story 完成。

关键失败路径至少覆盖空／伪 subject、wrong stage、旧源、缺一项 AC／场景、scope 换包、authorization 错误／撤回／过期、非主窗口、AI 伪造输出、user JSON 伪签 command、视觉条件不一致、未知评审主体、无集成基线、输入副本被改、终态后补写、started 后 crash／迟到回调、旧 Task／fence、文件封存后 DB 故障、DB 引用无文件、路径越界、日志不完整、未知副作用和 stale CAS。失败只能得到 blocker／failed／unknown，不得更新验收状态或可消费 revision。

本契约的实际验证状态：**未执行**。仅以文档审阅确认接口与数据对象可设计；未编译、未迁移、未接 UI、未运行真实验证器、无动态视觉证据、无跨 Feature 集成和用户验收。本文件完成后本执行包停止；正式实现须在根为 FEAT020 单独建立、文件归属明确的新执行包。

## evidence-only-v1 正式实现补记（2026-11-27，实施中）

本段依据根已审阅 evidence-only-contract-v1 与独立正式执行包，取代本文仅设计状态对本次范围的描述。实现为 `execution_evidence.rs` host-only服务；精确数据见 [阶段证据DB](../DB/DB-CR107-FEAT020-阶段证据计划.md)。不新增IPC、不改UI/运行配置、不写 Task/Attempt/业务产物/Story验收。原implement交付门槛保持。

当前可实施范围：designGate完整源/义务精确字节快照、独立专属授权、人工readiness决定；artifactDelivery读取当前真实已封存候选并导入原delivery/独立verifier已结算证据；integratedReview无真实提供者明确拒绝。服务不启动新命令，不伪造worker exit。纯证据设计 readiness通过仅stage passed；原行为AC保持not-run，技术/验收/发布分开。

接口为 prepare_evidence_only_plan / confirm_evidence_only_plan / start_evidence_only_run / append_evidence_proof / import_candidate_evidence / settle_evidence_only_run / query_evidence_only_assessment / revoke_evidence_only_authorization / recover_interrupted_evidence。`TrustedEvidenceActor::from_window`只接受主窗口；内部调用不能传任意actor，AI无入口。确认收原preview请求和预期plan/binding/fence，服务从可信表和实际源重算，不收客户端构造计划。设计阶段方法固定为版本化readiness规格且逐行列原全集供确切确认，原behavior method单独冻结；没有模型配置不发起模型调用。

与设计契约的具体取舍：精确源字节随plan封存；原子no-replace hard link替代会覆盖的rename。证明追加短事务并CAS推进run；settle封存完整输出再短事务重核并终态；坏文件和孤立文件不能放行。当前人类决定/可信证明导入均无OS writer，task guard复用现行DB的revision/attempt/fence/stop及未知receipt，在start、提交和settle事务内复检；不向FEAT019写任何表。未来异步新命令必须另接FEAT019停止/监督，不能沿用本同步服务假装已执行。

EOC-01～07与N01～14逐条实际状态、源码hash和限制将记于本包正式REPORT；当前测试执行中，尚不把编译或方法存在当验收。UI/主窗口接线、真实集成提供者、最终整库/桌面及用户验收由后续对应包完成。

## 后端续接 v3：只读投影与撤权（2026-11-28）

- `query_evidence_only_task` 使用来自真实应用窗口、不可授权写入的 `TrustedEvidenceReader`；按项目和任务返回已确认包及其来源当前性、阶段计划、独立授权、运行历史、原候选证明与检查结论。非主窗仅元数据视图，`canOperate=false`；封存原文仍要求主窗身份、原授权未撤回未过期、当前 Task/来源/计划及精确字节摘要。缺表或缺目录可显示明确诊断；查询不建表、目录、不执行恢复。
- 任务范围核对走计划／运行／授权索引，无需先重算源。撤回只依赖原身份与范围，首次将活动的无进程阶段 run 转为取消；对同一授权重复请求不改变撤回时间、run 修订和事件。它不停止另一独立验证器的命令。
- 产物阶段从原交付服务读取已复核的 proof ID、方法和状态；有效 `failed`／`not-run`／`unknown` 保留为真实负向事实，缺失、损坏或过期的证明不可导入。原 AC 投影保存 proof ID 与原 evidence ID；设计就绪审查没有原行为 ID，也不记录原行为通过。集成阶段无真实提供者时继续返回 `INTEGRATED_BASELINE_UNAVAILABLE`。
- 当前阶段资源复核使用 Windows 受检普通文件句柄和固定父目录，拒绝链接、重解析点和多硬链接别名，读取大小有界。封存目标在提交前后重新核对父路径和字节。非 Windows 没有这里使用的目录固定能力，保持失败关闭。
- 真实本域结果：同一隔离测试候选 **阶段证据 24/24**、**交付与生产验证器 40/40**；逐项对应和未跑范围见[后端验证报告](../Test/REPORT-CR107-FEAT020-阶段证据后端验证-v3.md)。本结果未覆盖后续宿主接线、原生窗口、成对视觉或用户验收。

## 原请求查账 v4（2026-11-27，开发中）

关联 STORY-042 AC-03/10、STORY-043 AC-07/09/10、STORY-055 AC-05/08。启动响应丢失时，界面保存的精确 `{projectId,taskId,planHash,authorizationId,requestId}` 必须能与原持久账目核对，不能根据任意最新run猜测，也不能通过重新生成request绕过unknown。

新增 `execution_evidence_query_request` 及 `executionEvidenceQueryRequest`。输出固定五元组和 `run:{runId,state,revision}|null`。真实应用窗口只读reader调用；数据库连接 `query_only`，以一条SQL在同一读取快照联结Task/Plan/原授权并左联原request。没有合法归属拒绝；已存在原request绑定其他plan/auth拒绝identity冲突；合法scope没有该request返回null。历史读取不调用当前source/Task guard/有效期复检，不打开EvidenceStore，不依赖封存payload可读；因此源漂移、原授权撤回/过期后仍能查到原持久事实，但这些事实不自动放行继续写入或验收。

DB复用已存在的Task/Plan/authorization索引和 `UNIQUE(projectId,taskId,requestId)`，无新增表/列/迁移。接口禁止恢复、重置或启动；unknown原样返回。读取原文、追加证明和结算仍通过原权限与当前性门禁。回退可禁用新增command/API，不删除任何历史。验证RR01～08包含scope/identity/授权及源失效后历史取回、unknown不重置、空查询不写、非main仅元数据、旧schema失败和严格输入契约。

本域实际结果：新恢复7/7、阶段全域31/31、宿主3/3，同一Windows系统清单临时测试EXE；Rust no-run、全目标check及TypeScript check退出0。具体候选指纹/命令和未验证项见[原请求恢复报告](../Test/REPORT-CR107-FEAT020-原请求恢复-v4.md)。后台writer已停止；真实Tauri主/第二窗口、传输丢ACK/重启和最终UI/整库集成仍待根验证，不能据纯SQL测试宣布正式桌面恢复完成。
