# DB-CR111-FEAT005：语义逆向修订与审核

- 状态：2026-11-29存储规格；safety-v3核心已由根隔离验证并挂载源，正式用户库迁移未执行；query-v4仅tmp准备。归属FEAT005 Story125/126；[LLD](../LLD/LLD-CR111-FEAT005-语义逆向与审核接管.md)定义业务/API。复用应用SQLite及sync_batch/journal，不建第二库/审批状态机。

## 实体与约束

| 表 | 字段及含义 | 约束/索引 |
| --- | --- | --- |
| reverse_source_snapshot | id/projectId；manifestHash/policyVersion/normalizerVersion；manifestJson/sourceViewJson；createdAt/expiresAt | id主键；UNIQUE(projectId,manifestHash,policyVersion,normalizerVersion)；按project/created查询。只存合规冻结源码，密钥遮罩；不作后续盲评输入 |
| reverse_analysis_run | id/projectId/snapshotId/manifestHash/sourceViewHash；analysisContext；providerRef/modelRowId/modelId/protocol/endpointId/configHash；state/revision/expectedProposalRevision/requestId/intentDigest/attempt/fence；consentRef/inputAuditHash/readReceiptHash/resultHash；startedAt/endedAt/errorJson | requestId按project唯一，同ID异intentDigest冲突；snapshot同项目；state受枚举约束，revision非负、attempt实际请求≥1、fence非负；不存凭据。run状态查询project+id |
| reverse_source_receipt | projectId/runId/sequence；snapshotId/toolCallId/fileId/startLine/endLine；sourceHash/excerptHash/returnedBytes/sentBytes/truncated/readAt | PRIMARY KEY(runId,sequence)、UNIQUE(runId,toolCallId)，FK(runId,projectId)与run唯一复合键匹配；只追加且基础sentBytes固定0。manifest页fileId/行/hash为NULL，源码页字段齐全；returnedBytes≥0，truncated仅0/1。完整typed读取值保留，不存正文 |
| reverse_analysis_request_receipt | projectId/runId/fence/requestOrdinal/attempt/phase；requestDigest/remoteState/startedAtMs/endedAtMs/bodyBytes/sourceSendsJson | PRIMARY KEY(runId,requestOrdinal,attempt,phase)；phase=prepared/started/finished；Started每attempt唯一，requestOrdinal/attempt≥1，FK项目/run精确。sourceSendsJson严格typed为readSequence/serializedBytes数组，单request引用去重，readSequence必须属于同run。只追加，保存交付前的字节归属，不存wire body/header/key/任意响应 |
| reverse_analysis_event | projectId/runId/fence/sequence/eventJson/createdAt | PRIMARY KEY(runId,sequence)；typed状态/计数事件，只追加且最多4096；reading可仅合并展示，不能丢弃读取和请求receipt |
| reverse_proposal_revision | id/projectId/draftId/parentRevisionId；revision/schemaVersion/analysisContext；proposalJson/proposalHash/validationJson/selectionJson/requestId/createdAt | UNIQUE(draftId,revision)、UNIQUE(projectId,requestId)；同requestId不同hash冲突；旧revision不可改 |
| reverse_review_plan | id/projectId/draftId/proposalRevision；sourceManifestHash/sourceInventoryRevision；selectionJson/idMapJson/targetsJson/planHash；expiresAt/state/decisionRef/createdAt | planHash唯一；状态prepared/committing/partial/unknown/accepted_candidate/rejected/expired；决定和计划精确绑定 |

所有ID TEXT；运行审计/nonce/过期统一UTC epoch毫秒INTEGER，展示可转ISO8601；revision/sequence/行/byte INTEGER且不超过JSON安全整数，结构JSON为TEXT由typed parser拒未知字段和预算。全部SHA-256存`sha256:`加64位小写hex，校验前缀/长度/字符；原字节、安全视图和跨域规范JSON的输入与域分别固定，不因字符串格式相同而混算。外键级联删除禁止自动删除已接纳资料；先检查project/run/draft匹配。项目隔离由每个查询的projectId和可信绑定同时约束，不能仅相信模型传参。

跨域运行hash按FEAT025 `source-only-contract-v1` 采用`sha256:`前缀和域分隔；源/片段保留005原字节/安全视图算法，两类不得混算。每次网络attempt另记只追加request receipt（runId、requestOrdinal、attempt、fence、requestDigest、remoteState、started/ended），不得保存wire body/secret/raw thinking。025只返回结果与审计，005短事务核run/state/fence/snapshot/config/revision后唯一写candidate，CAS失效不写。模型返回的read coverage不代替host完整receipt；sourceViewHash必须等于冻结视图，重启target不复原，running归unknown。

## 审计重建与崩溃语义（CT-111-03具体化）

读取和请求receipt均由`sync::reverse_contract`唯一typed声明对应存储。`receiptId`仅为内部`runId:sequence`可展示引用，不是另一套模型字段。source read完成立即追加`reverse_source_receipt`，原始`sentBytes=0`。派发网络前，以同一短事务持久Started请求、wire摘要及`sourceSendsJson`；失败则不发请求。Started表示准备向远端交付，不是送达证明，remoteState仍允许possiblySent/cancelledUnknown；进程在写Started后、网络前崩溃时不虚报远端已接收。

重建算法：按sequence读全部基础receipt，核唯一/严格递增和同项目快照；按requestOrdinal/attempt读取所有Started并逐sourceSends核同run readSequence、单请求唯一及溢出；把serializedBytes累计到对应read的sentBytes。Prepared/Finished不重复加数；重复receipt内容完全一致只查询原记录，内容不同视冲突。对这一完整materialized数组递归按对象键排序规范JSON，域`nestcraft/source-analysis-reads/v1`加NUL再hash，必须与最终reply及run.readReceiptHash相等。仅旧hash、缺页、缺send映射或不合法序号均不能签完整审计。

readFileIds与coveredRanges依据真实基础read的file/hash/范围计算，重复页对范围做并集；sentBytes/attempt数照实计多次发送，不能把读取覆盖量当token或送达证明。cancelled/failed/unknown也保留全部基础receipt及Started账，可重算至崩溃点；重启不重新发请求。代码测试必须覆盖取消在读后/发前、Started后崩溃、一次请求三attempt、同页多次读、跨run readSequence、重复Started与sentBytes求和溢出。当前仅存储设计，迁移与软件测试未执行。

## 文件与事务

targetsJson只允许受管docs/Plan/Epic/Feature/Story及本计划渲染PRD/LLD/DB固定目录，相对路径必须规范化。prepare只读正式源/分配/存计划；commit短SQLite状态事务与逐文件create_new/journal结合，不能声称跨FS/DB原子。journal复用既有sync记录并保存planHash/newHash、目标状态；不存在“同名即本批成功”。目标不同hash保持冲突，绝不回滚第三方。

取消/失败保留审计但无模型密钥或原始供应商错误正文。快照过期清理只限未被有效revision/plan/run引用且可重建的数据；不得删除已接纳文件或伪造完成。原件留存默认由本项目资料保留策略决定，UI说明不是自动永久保存承诺。

## 迁移、备份与恢复

ensure_schema仅本域增量CREATE IF NOT EXISTS及版本标记；不把旧reverse_draft塞入新唯一约束，不回填其为semantic。迁移前按现行备份机制封存DB，显式事务建立表/索引；失败回滚schema事务。重复迁移应无变化，旧v1 list/read/accept/reject保持。

降级保留新表和用户已接纳文件，旧程序忽略；不执行DROP或删除资料。新版本恢复先将运行中run标unknown等待查询，不重发模型/文件写入。重启按合法journal、创建身份及base/newHash核已写、未写、冲突，原计划仍有效且同请求显式commit才续未取得创建权的缺失目标或仍为baseHash的受管维护。

验证要求：旧DB/空DB/再迁移、跨项目FK、requestId冲突、取消迟到、新旧草稿并存、磁盘满/权限/目标竞争、半写重启对账；目前均未执行迁移或软件测试。

## 本轮源提案的物理映射（2026-11-29，未挂载正式库）

上表为领域字段，当前源码提案以如下物理映射存储；不得把概念字段与重复实体误作两份事实源：

- `reverse_source_snapshot.snapshotJson`统一保存严格typed身份、manifest、安全视图及遗漏（替代分别存manifestJson/sourceViewJson）；正文只在该受管快照表，不进入审计日志。`id,projectId`有唯一复合索引供run外键使用。
- `reverse_analysis_run.intentJson/budgetJson/targetJson`存完整非敏感请求边界，identity中的manifest/sourceView/policy/normalizer由snapshot绑定；inputDigest用于幂等。readReceiptHash在成功/失败/取消/partial/unknown及startup恢复中由同一基础账本重建，更新hash与封fence在同一短事务。source页receipt必须匹配实际返回末行与正文UTF8字节，manifest receipt的returnedBytes是page JSON UTF8字节，发送归属仍使用Started的serializedBytes。
- 新`reverse_proposal_head(draftId,projectId,revision,acceptedJson,state,rejectionRequestId,rejectionDigest,rejectionActor)`是单一CAS头；`UNIQUE(draftId,projectId)`。revision正文永久只追加至`reverse_proposal_revision`，parentRevision为同draft的历史revision号，proposalHash不受head状态变化影响。head保存已接纳localId集合，已接纳节点与claims锁定；有未对账partial/unknown计划时禁止编辑换版本。拒绝请求的摘要与可信actor持久保存，同请求重入幂等、异输入冲突。
- `reverse_review_plan.planJson`保存完整不可变计划，`batchId`唯一映射既有sync_batch；`commitRequestId/commitDigest/decisionRef`绑定唯一实际决定和请求，`UNIQUE(projectId,commitRequestId)`。planHash只对冻结业务包计算，不含可变state/batchId。indexState单独记录投影刷新，失败不假报已刷新。
- `sync_target_journal`原键与枚举不变，targetId为生成正式ID（资料使用PRD/LLD/DB前缀），stagingRef=planHash，新增目标baseHash=missing，受管父链接维护baseHash=旧正文hash，newHash=完整新正文hash，targetUri=固定受管相对路径。prepared时禁止认领任意已有同hash目标，父项须先证明本journal所有权；持久pending/applied只是恢复前提，还须满足下文safety-v3的真实创建身份、合法journal及newHash核验，不能仅凭hash认领。成功后第三方改字节或替换文件身份会在reconcile登记冲突；合法后继维护另沿journal链核对，不抹去已接纳历史，也不删除第三方资料。

本轮直接提取实际提案的CREATE语句，在独立内存SQLite执行空库/重复schema、run-snapshot项目复合FK、request唯一、receipt项目/序号、unknown及非法状态、foreign_key_check共7组schema检查。不是执行应用迁移、Rust事务逻辑、磁盘故障或软件测试；实际库未写。正式升级仍须sourceGO后的备份、旧库/重复迁移及完整故障验证，不能继承本轮内存schema结果替代。

## 分次接纳的journal结论（2026-11-29，提案层）

本节记录managed-links-v2；其“无新增表”及仅按hash区分的恢复描述由下文safety-v3收紧。现行创建权和恢复判断必须同时采用safety-v3，其他分次接纳义务继续适用。

本增量不新增表、依赖或正式迁移。`reverse_review_plan.planJson`升级为schemaVersion=2，保存originRunId及完整`managedLinkUpdates`：父项localId/path、creatorPlanHash、baseHash/baseContent、addedChildLinks；目标数组仍保存完整新正文/newHash。originRunId从真实source-only run与revision绑定推导，不能由客户端填写；assisted为null且以draft隔离。字段由typed parser拒绝未知项；内容/影响/来源进入planHash。

新增目标journal仍为baseHash=missing；受管父项维护保存真实baseHash，不再写missing。所有权必须能从同project/draft/snapshot/originRunId的已接纳计划及applied journal回溯至初始create_new，后继baseHash连续，正式编号不可换。已有接纳后新模型run不得继承该draft父项，须新草稿。prepare不认领任意同名/同hash文件，不导入人工资料；当前SHA不匹配即拒绝。

pending维护对账区分旧hash（未应用，待显式同请求续接）、新hash（已应用）及其他字节（冲突，保留第三方）。磁盘失败允许留下部分字节，绝不回滚或假称跨文件/数据库原子；unknown不自动写。计划最终完成前不更新acceptedJson，阻止同draft换revision/prepare绕过未完成journal。旧已接纳计划的后续合法父项维护沿已接纳journal链核查，不误把新hash当人工变更。

SQLite已有baseHash/state约束复用；空库/重复schema及新增journal旧新hash存储检查可在内存执行，但不证明Rust事务、Windows句柄CAS或应用迁移通过。旧v1记录不回填，全部旧16回归与恢复义务继续有效。

## safety-v3 创建所有权补充（2026-11-29，提案未运行）

新增本域内部表 `reverse_review_creation(batchId TEXT NOT NULL,targetId TEXT NOT NULL,fileId TEXT NOT NULL CHECK(length(fileId)>0),PRIMARY KEY(batchId,targetId),FOREIGN KEY(batchId,targetId) REFERENCES sync_target_journal(batchId,targetId) ON DELETE RESTRICT)`。fileId为fs_guard从create_new成功的独占句柄获得的Windows volume/index身份；追加发生在写正文前，不从路径、marker、hash或pending推断。失败保留新文件及原journal，不删除/回滚。SQLite追加失败则停止写正文，恢复无法证明所有权时冲突。

既有journal枚举和全部生产DTO不变。每次读journal验证kind=document、baseHash、新hash、stagingRef=planHash和targetUri精确匹配；conflict不得凭新hash转applied。当前文件identity必须等于创建记录，后继受管维护沿creatorPlanHash继承原身份；半写、替换身份、缺失已拥有文件均失败关闭。无创建记录且目标仍缺失时，仅同请求显式commit可重试create_new；目标已存在则冲突。新表增量CREATE IF NOT EXISTS，旧v1及历史v2不回填身份证据，旧记录不凭字节认领；升级/降级不DROP资料，备份、重复迁移和故障运行验证仍归根执行。

## query-v4 只读投影与冻结根绑定（2026-11-29，提案层）

不新增表/索引/依赖或全局迁移。复用`UNIQUE(projectId,requestId)`和现行run的intentJson/budgetJson/targetJson、inputDigest/intentDigest及RunView。请求对账仅SELECT并在同一读事务重算原两个域分隔摘要，核冗余project/request/snapshot/config/revision/draft及state。无行返回missing；SQL/JSON/类型/摘要损坏或原scope复检不符均错误，不允许转missing。无ensure_schema/UPDATE/receipt/CAS/claim/recover/模型job；query_only=ON和所有表/total_changes不变为回归门槛。

run.draftId在finalize后承载结果，不能直接作为原inputDigest的输入：原expectedProposalRevision=0时，原draft必为NULL（既有head revision>=1）；大于0时必须是原既有draft。查询按该不变量还原原输入，摘要算法不变。结果字段存在时，以同项目/draft/resultRevision/proposalHash/snapshot及请求`run:<runId>`的source-only不可变revision核验；初次成功和已有draft追加修订均补真实finalize回归源码。结果不相符是读错误，不能当missing或丢弃结果后重发。

新冻结记录仅在内部snapshotJson增加可选`rootScopeHash`（域`nestcraft/reverse-source-root/v1`，canonical root及pinned root实体identity的规范JSON摘要），该值进入manifestHash，snapshotId随之绑定根。不向共享SourceSnapshotIdentity/SourceLines增加字段，不持久明文绝对根或将其返回GUI。旧无该字段的记录仍按旧hash验证，query以原项目/完整manifest/源码字节hash复核当前安全目录后可查原request；不倒填、不改run或重放请求，也不伪称能证明旧历史绝对根实体。新freeze有根证明，故与旧同内容快照身份不同且强制核同一根实体；旧v1和v3资料保留。2026-11-29兼容性复核收紧初稿“缺新证明一概拒绝”的方案，避免将原已持久请求永久阻断。

GUI metadata从已核snapshotJson安全投影relativePath/language/原字节sourceHash/安全viewHash/大小/行数/遮罩数及实际页区间；不读取新磁盘正文替代冻结值。当前project仍须code、可安全访问其目录，新记录另须同一根实体；旧记录维持前段明确的原manifest范围。当前源复核仅用于拒绝换源；适用根证明/源变化报scope错误。窗口读取权限只由真实main实例及存活状态产生，不从请求actor/approved派生，撤销/项目变化后不得泄露旧run或元数据。

历史根safety-v3组合的28/18/17/16通过仅记录为原版本证据，本增量修改后必须由根重新编译。应用级迁移/IPC/native及旧库真实恢复本writer不执行；不声称新SQL/run回归已运行。

本轮实际通过的是提取真实5段schema的重复内存SQLite创建与实际SELECT的8种run状态/项目隔离/结果修订绑定/缺表抛错/无写SQL检查；17项新增Rust事务、权限、文件、真实finalize及重开回归仅源码准备，运行0项，二者不混用。完整身份与实际结果见[独立query-v4报告](../Test/REPORT-CR111-FEAT005-请求对账与冻结定位-v4.md)。
