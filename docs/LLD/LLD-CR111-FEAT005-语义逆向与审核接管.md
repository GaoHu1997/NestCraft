# LLD-CR111-FEAT005：语义逆向与审核接管

- 日期2026-11-29；状态：方案与源提案。safety-v3核心已由根受检挂载，query-v4已由根受检应用；本域前端仍是tmp提案，完整UI/AC仍未验。唯一归属FEAT005，关联[STORY125](../Plan/Story/STORY-142-纯源码语义需求候选生成.md)/[STORY126](../Plan/Story/STORY-143-逆向候选逐项审核与安全接纳.md)及[CR111](../PRD/CR-125-Agent能力补全与真实链路验收.md)。
- 执行身份：协作项目 `NestCraft@D:/work/NestCraft`，非运行DB projectId；实现时由可信宿主解析真实绑定。根跨域协调、独立Feature执行，唯一写树integration，主树只读。
- 前序起点：`reverse_draft.rs`已有受限冻结、词法v1、待审附件、create_new及journal，当时未提供完整语义分析、逐项前端或SC/AC审核。根现已挂载safety-v3核心；本轮query-v4状态见§8，前端仍由UI责任包处理。保留STORY019历史证据，不混淆新范围。

## 1. 边界与方案

保留原Agent、模型供应商、需求源扫描及同步内核。新增安全源码快照、结构化候选和可信审核三层，不建立第二Agent/通用流程引擎。模型不持正式资料读取器或写入权限，不接受模型指定文件路径。用户接纳只创建待澄清资料，不等业务确认/编码授权/验收。

1. 用户明确选择模型并同意本次允许源码发送后，宿主检查项目/目录/权限，冻结稳定安全源码视图。
2. FEAT025 fresh-source适配器仅持本次manifest和受限source gateway，分片读取；返回结构化提案，不经普通chat/context builder。
3. 服务核schema、引用与关键断言，确定性渲染候选。引用有效仅证明出处真实，不证明语义/业务意图正确。
4. 用户核证据/编辑/选择，保存不可变revision。prepare读当前正式源分配稳定ID并生成精确计划；该读取发生生成之后，不回灌生成输入。
5. commit核决定、source/revision/plan/targets后create_new+journal；仅同run受管父项子链接按§7.2作句柄CAS维护。失败/unknown先对账，不覆盖人工文档。

不恢复无证据历史编号、角色、授权或验收。源码隐藏payload/动态职责无法完全识别时报告partial，不能声称完整重建。

## 2. 源码契约与预算

旧v1掩码字面量逻辑保持。新 `semantic-v1` 独立冻结安全视图，保留真实路由/枚举/查询/DDL等行为字面量和行号，凭据/辅助payload遮罩并列redaction。注释仅线索，不能作为指令。产品源码筛选复用现project_root/path/link安全函数；拒绝tests、独立schema、docs、历史/缓存/.git/附件/评价资料及符号链接/重解析点。

- 延续上限512文件、单文件128KiB、总4MiB；每source请求最多200行/24KiB，累计读取最大4MiB与2048次。稳定排序，UTF-8错误明确跳过而非混拼。
- `manifestHash`纳入相对路径、原字节SHA256、viewHash、policyVersion、normalizerVersion和排除项；相同源同政策幂等，读取过程中换源失败。
- `SourceManifestV1={snapshotId,projectId,manifestHash,sourceViewHash,policyVersion,normalizerVersion,files:[{fileId,path,language,byteLength,lineCount,sourceHash,viewHash,redactions}],omitted:[{path,reason}],partial}`；reader的manifest_page公开投影将path命名relativePath，严格采用025约定，不允许两个同义字段并存。
- `SourcePageRequest={snapshotId,manifestHash,fileId,startLine,endLine}`；唯一公开返回为 `SourceLines={snapshot,fileId,sourceHash,startLine,endLine,content,excerptHash,redactions,nextStartLine}`，与隔离适配器使用同一Rust类型。安全视图仅在冻结阶段规范为LF；页读取按原冻结字节切完整行，不再次规范化。`viewHash`留在内部清单，`receiptId`是宿主持久账本的run/sequence复合键，均不增加模型输入字段。此前草拟的`text/nextLine`不再是另一套公开协议。行界含首尾，空/逆序/超界拒绝；到24KiB边界时只返回完整行，首行本身超过上限则明确报错并列partial，不返回空成功页或重复cursor。只接fileId，不接绝对路径/root/URL。
- scope receipt记录run/snapshot/file/范围/字节数/hash/序号，日志不记正文；不允许客户端篡改。覆盖率区分已读取、已分析和未知，不以读取即分析。

## 3. 结构化提案

```ts
type EvidenceRef = { fileId:string; sourceHash:string; startLine:number; endLine:number; excerptHash:string };
type Claim = { id:string; kind:'input'|'output'|'validation'|'permission'|'state'|'error'|'storage'|'call'|'unknown'; text:string; provenance:'observed'|'inferred'|'unknown'|'conflicting'; evidence:EvidenceRef[]; limitations:string[] };
type Scenario = { localId:string; title:string; given:string; when:string; then:string; branch:'normal'|'alternative'|'error'|'permission'|'boundary'; claimIds:string[]; acceptance:{localId:string;text:string;claimIds:string[]}[] };
type SemanticNode = { localId:string; kind:'Epic'|'Feature'|'Story'; parentLocalId:string|null; title:string; value:string; scope:string[]; excluded:string[]; provenance:'inferred'; claimIds:string[]; scenarios:Scenario[] };
type SemanticProposalV1 = { schemaVersion:1; snapshotId:string; manifestHash:string; claims:Claim[]; nodes:SemanticNode[]; unknowns:string[]; coverage:{analyzedFileIds:string[];omitted:{fileId:string;reason:string}[]} };
```

禁止未知字段及模型outputPath/正式ID/历史授权/通过验收字段；节点≤256、claims≤1024、SC≤1024、AC≤2048、正文总≤512KiB、单字段≤8192字符，数组/引用去重且ID唯一。无环、Epic无父/Feature父Epic/Story父Feature、每Story至少一SC/AC；引用闭合。关键权限/状态/写入/异常claim必须有效源码证据，未知只能明确unknown/limited，不得observed。evidence逐file/hash/行/片段复核；模型自报observed仍为待审声明。不得把文件名当唯一业务分组证据。

服务输出 `{draftId,revision,proposalHash,manifestHash,analysisContext:'source-only'|'assisted',validation:{structure,evidence,semanticReviewRequired:true},coverage,documents}`。确定性渲染Plan/PRD/LLD及可证DB候选；不可证数据设计列未知，不假写“无需DB”。排序/模板/normalizer版本入hash，模型不能写任意Markdown包覆盖文件。

## 4. FEAT025 / FEAT023 跨域契约

FEAT005持源快照/DTO/提案验证/运行状态；FEAT025持供应商鉴权/协议/请求/退避与取消，FEAT023持工具注册/标签。025最终契约若字段不同须显式对齐，不默默复制私有网络栈。

```ts
type SourceSnapshotIdentity = { projectId:string; snapshotId:string; manifestHash:string; policyVersion:string; normalizerVersion:string; sourceViewHash:string };
type AnalysisSelection = { providerId:string; modelRowId:string; modelId:string; protocol:'openai'|'anthropic'; endpointId:string; effort:string|null };
type AnalysisIntent = { schemaVersion:1; projectId:string; requestId:string; snapshot:SourceSnapshotIdentity; expectedProposalRevision:number; targetConfigHash:string; outputContractVersion:'semantic-v1'; outputSchemaHash:string; analysisPolicyVersion:'source-only-v1' };
type AnalysisRunFence = { runId:string; projectId:string; requestId:string; intentDigest:string; attempt:number; fence:number; expectedProposalRevision:number };
```

与[FEAT025冻结契约](LLD-CR111-FEAT025-纯源码隔离模型调用.md) `source-only-contract-v1` 已对齐：`resolve_readonly_analysis_target`返回不可序列化/不可Debug泄密的host类型`ReadonlyAnalysisTarget`，UI只见`AnalysisTargetView`；`AnalysisConsent`同为可信不可由AI构造类型。`request_source_only_analysis(target,consent,intent,run,reader,gate,abort,events)`注入005拥有的`FrozenSourceReader`与`AnalysisRunGate`，不传任意tools/system/history/URL。私有分析白名单为 `reverse_snapshot_page`/`reverse_source`/`reverse_submit`（submit只内存交付，不是公开持久化`reverse_propose`）；025返回`SourceOnlyAnalysisReply`全审计后，005重新核fence/manifest/revision并验证落盘。详细TargetView/事件/错误以025契约为唯一事实源，005不复制网络栈。配置解析与候选写回在生成段外；应用级隔离不等OS权限隔离。

025源码页硬上限64KiB，005安全reader默认更窄24KiB/页，双方取最小值并按完整行返回nextStartLine；单行超限报`ANALYSIS_SOURCE_RANGE`/partial，不截断为完整证据。提案共同上限512KiB；025默认24round/128tool/600秒总限及输出预算锁入同意包，005不自行扩大。025 hash带`sha256:`域标前缀，源/片段仍按005安全视图规则；005接收时不重新规范化源码。run持久字段与025 intent/fence/request审计见DB新增约束。

### 4.1 Rust边界冻结（2026-11-29，尚未挂载正式软件）

共享领域模块确定为`crate::commands::sync::reverse_contract`，文件`src-tauri/src/commands/reverse_contract.rs`，由FEAT005独占；`sync.rs`用显式path挂载。005的`reverse_source`、`reverse_semantic`、`reverse_analysis`、`reverse_review`与025的隔离适配器均导入这个单一模块，不各自定义等价DTO。完整Rust源码提案及其精确SHA交由本次交接固定；正式文件尚未创建，本节不表示已可调用或编译通过。

- 005拥有`SourceSnapshotIdentity`、`SourceFileSummary`、`ManifestPage`、`SourceLines`、`SourceRedaction`、`SemanticProposal`及其Claim/Node/Scenario/Acceptance、`AnalysisIntent/RunFence/Consent`、`FrozenSourceReader/AnalysisRunGate`。所有可反序列化对象使用`deny_unknown_fields`，枚举固定，模型不接受任意Markdown、正式ID、输出路径或同意字段。
- 为避免005和025复制JSON对象及错误转换，共享模块同时承载025现行规格定义的provider-independent `AnalysisBudget/Error/Event/ReadReceipt/RequestReceipt`形态和三个审计hash函数；其行为规格仍以025方案为准，005只拥有这份共享Rust声明和宿主审计存储。025独占`AnalysisSelection/TargetView/ReadonlyAnalysisTarget/SourceOnlyAnalysisReply`及凭据、目标解析和HTTP/SSE，不把这些移入005。
- `FrozenSourceReader: Send+Sync`仅有`identity()`、`manifest_page(cursor:Option<&str>,limit:u32)`、`source_lines(fileId:&str,startLine:u32,endLine:u32)`，同步返回冻结内存值或安全错误；无路径、DB、网络或旧需求查询。manifest公开字段固定`relativePath`，源码固定`content/nextStartLine`。
- `AnalysisRunGate: Send+Sync`仅有`check(&run,&snapshot,&targetConfigHash)->Result<(),AnalysisError>`及`is_current(&run)->bool`，没有查询枚举或写候选能力。generation入口持`Arc<dyn ...>`，结束仍必须`check`，不能用`is_current`代替最终核验。
- `AnalysisConsent`无Serialize/Deserialize/Clone/Debug，字段私有，构造器仅`pub(in crate::commands::sync)`；只有005可信主窗口流程能mint。025可调用只读`check(intent,run,budget,now)`验证完整项目/快照/配置/预算/intentDigest/过期与revision，不可从模型JSON重建它。normalizerVersion/sourceViewHash属于同意包，不因正文换源继续复用。
- `AnalysisEventSink: Send+Sync`是run绑定的受限typed writer，仅`emit`、`append_read`、`append_request`。它不回传正文或提供任意SQL/日志接口；每次追加先核run/fence，不成功持久化则停止继续发送。它补足“取消/崩溃时无终态reply”的审计缺口，而不是第二运行状态机。事件最多4096，reading展示可合并，完整read/request账不能合并或丢弃。
- `append_read`立即保存安全读取值，初始`sentBytes=0`；每个实际网络attempt前追加`Started`请求receipt，包含`sourceSends[{readSequence,serializedBytes}]`，表示交给网络的UTF-8序列化工具结果预算字节，**不承诺远端实际收到**。Prepared/Finished单独追加，Started的`requestOrdinal+attempt`唯一，重放/重试分别记账。终态`sentBytes`从所有Started条目求和并按sequence重建`AnalysisReadReceipt`；同一页被重读不膨胀行覆盖率。取消/崩溃亦可从相同账本重算`readReceiptHash`，没有仅存hash而无法核算的黑箱。

上述具体化关闭跨域审查CT-111-02的类型/字段归属缺口和CT-111-03的持久审计设计缺口；实际实现、编译、取消重启与故障测试仍未执行，不能据规格关闭对应软件AC。025实施包采用同一Rust提案，不维护兼容别名或私有重复类型。

FEAT005宿主命令均真实project绑定和可信用户权限：

| 命令 | 核心输入 | 输出/语义 |
| --- | --- | --- |
| reverse_analysis_start | projectId, provider/modelRef, consentRef, requestId, expectedSourceRevision | run/snapshot/state；相同输入幂等，不同输入冲突 |
| reverse_analysis_status/stop | projectId,runId,expectedRevision | queued/freezing/analyzing/validating/awaiting_review/cancelled/failed/partial/unknown；取消不等远端已停止 |
| reverse_review_save | projectId,draftId,expectedRevision,typed edits,selection,requestId | 新revision/hash，旧计划失效；不覆盖旧审阅 |
| reverse_accept_prepare | projectId,draftId,revision,proposalHash,manifestHash,selection | 精确ReviewPlan，不写目标 |
| reverse_accept_commit | projectId,planHash,decisionRef,requestId | accepted_candidate/partial/unknown，文件清单 |
| reverse_reject/reconcile | projectId,draft/revision或planHash,decision/requestId | 拒绝不写文件；对账不盲重复commit |

FEAT023 AI新增 `reverse_snapshot`(项目从绑定)、`reverse_source`(snapshot/hash/file/行)、`reverse_propose`(expectedRevision/requestId/typed proposal)，支持分页manifest；现list/read/document兼容v1并附版本/context。**无AI accept/reject/approve/commit工具**。旧generate明确lexical且不静默升级为付费请求。普通聊天提交标assisted，不能计source_only评价。

错误统一 `{code,retryable,runId?,draftId?,currentRevision?,detailsSafe}`，区分permission_denied/project_changed/source_changed/config_changed/stale_revision/invalid_proposal/evidence_invalid/budget_exceeded/cancelled/late_result/unknown_result/target_conflict/partial_write。详情不含密钥、整段源码或任意服务器回应。

## 5. 审核、接纳、持久化和恢复

选择Story必须包含祖先或明确映射现有父项；首版UI勾选自动补祖先并提示，取消父项取消子项；prepare服务重新核闭包，不信UI。编辑标题/价值/分组/SC/AC产生新revision，保持引用可核对与待审边界；未保存草稿不得prepare。

ReviewPlan包括 `planHash/projectId/draftId/revision/proposalHash/manifestHash/sourceInventoryRevision/selection/idMap/targets[{relativePath,kind,contentHash,content}]/managedLinkUpdates/expiresAt/state`。新增ID由完整需求清单分配，受管父项复用原ID；深层、大写MD、同号文件均算冲突。managedLinkUpdates含旧正文/hash、创建出处、具体新增子链接，targets含新全文/hash；无增量的复用父项也明确展示为无写入影响。计划hash采用规范JSON SHA256，含全部正文、维护影响与目标/模板版本，默认15分钟过期。决定只能可信UI生成，绑定用户/planHash，不接受模型decisionRef。

commit取得项目级互斥，新增目标核不存在并create_new，受管父项按§7.2句柄内核旧hash并只维护子链接，逐目标journal。每次状态落盘后才推进；相同requestId重入先读journal。崩溃/磁盘满/权限失败保留已写/待写/失败；按§7.3同时核合法journal、真实创建身份和本批newHash才算已写，pending维护仍为baseHash且身份匹配则待显式续接，冲突保持且不回滚。计划失效不得静默换号/重写；重新prepare明确新计划。成功刷新真实源索引，未选内容仍待审；不得将整包标业务完成。

[DB](../DB/DB-CR111-FEAT005-语义逆向修订与审核.md)为新增表唯一字段事实源；复用SQLite、sync_batch/journal和现行源扫描，不改全库schema所有权。升级前备份，兼容旧v1，降级保留新表/文件。

## 6. 设计准入、义务和实施包

[UI](../UI/文档/UI-CR111-FEAT005-语义逆向与审核接管.md) UI-CR111-FEAT005-v1.3覆盖F005-UI01～09。独立资源为设计仿真，不接真实业务；根接唯一公开入口及总览并核实后另GO。UI-SCROLL-001适用于树、详情、textarea、证据和弹窗，完整时序/保宽/状态义务不省略。软件对照必须匹配设计SHA、主题、视口与夹具。

13项原始义务映射：F005-AC01～06→Story125 AC01～06；F005-AC07→Story126 AC01/02；F005-AC08→126-03；F005-AC09→126-04；F005-AC10→126-05；F005-AC11～13→125-07～09，全部保留。[测试矩阵](../Test/TEST-CR111-FEAT005-语义逆向与审核接管.md)给验证及状态。

实现分批：①本域reverse_source/semantic及旧安全辅助最小导出；②reverse_analysis对025契约、review/journal/本域wrapper；③新ReverseReview/状态/API及既有Workspace/ProjectHome最小入口；④023串行注册/025适配器由各责任域，根指定共享lib/api写时段；⑤全库/本地真实IPC/故障/MCP/同条件native/语义盲评。不得本writer越域实现网络或注册。预定新文件不表示已存在。

当前所有软件AC、真实模型语义评价、OS隔离及软件视觉未执行；量化语义阈值先隔离试测再冻结，不伪设95%。结构/证据/权限/不覆盖硬项须100%通过。发布/生产不在授权内。

## 7. 冻结期间的实际源提案续接（2026-11-29）

本轮允许修改本域LLD/DB与专属源提案目录；正式`src/`、`src-tauri/`、依赖、配置和产物仍冻结。没有执行Cargo、编译、native、外部模型或主机。此节记录可审阅源码，**不是软件已实现、已编译或AC通过**。精确base/target SHA、10文件最小集成补丁和检查结果交由本轮源提案交接提供，根另签sourceGO后才可挂载；共享导航/Story/UI/Test未由本writer修改。

- 在已有`reverse_contract/source/semantic/analysis`提案上续接，保留生产共享契约的原始SHA及唯一模块路径。source仅补深度上限的显式遗漏；analysis补receipt页末行/正文UTF8字节复核、追加账本事务及所有终态审计hash，不重写已存在的4个模块。
- 新`reverse_review`实现不可变revision与head CAS、请求摘要幂等、严格选择闭包、完整需求扫描和大小写/深层编号冲突保护、确定性Plan/PRD/LLD/DB候选渲染。DB资料列出证据及待确认项，不能把无证据解释为无需DB。模型不提供路径或正式ID。
- ReviewPlan绑定完整正文/目标hash、源manifest、修订、已保存选择、清单revision、renderer版本及15分钟过期。commit以项目根实体锁、SQLite请求/决定绑定、逐目标pending→create_new→sync_all→hash→applied推进，复用`sync_batch/sync_target_journal`。旧通用sync入口通过`reverse-semantic:`前缀挡住旁路。崩溃先unknown，reconcile只核文件/hash和记账；只有同一request/决定的显式commit能续缺失目标。半写与第三方不同内容保持冲突，不覆盖/删除/回滚。
- `reverse_host`实际导入025提案的`platform_agent::source_analysis`目标解析和请求API；先可信主窗口确认选定config，再冻结正文、mint Consent、创建/claim run、无DB句柄进入生成段，结束后由005 gate/证据/receipt/CAS核验落候选。025安全audit采用其公开Serialize投影读取共享typed receipts/hash；未复制网络栈或供应商DTO。取消先持久封fence再发送watch信号；startup只回收旧run为unknown，不重放网络。requirement_index在释放DB锁后交现有scanner刷新，失败保持`index_refresh_required`。
- 新定向Rust测试源码覆盖修订CAS/旧计划、结构与伪证据、真实文件新建与幂等、深层大小写编号、目标竞争、部分写/半写、重启unknown、审计重试/求和/溢出/跨项目、source变更、拒绝与旧入口保护。仅完成源码准备；测试未运行。实际执行范围仅rustfmt解析、补丁预检、源指纹与提取真实SQL的schema重复创建/FK/唯一键/状态约束检查，不能代替Rust类型检查或行为测试。

### 7.1 上轮接纳缺口与本次澄清

上轮提案拒绝已接纳祖先重叠，不能满足兄弟Story分次接纳。2026-11-29根协调已明确：只维护同项目、同run（以原snapshot及draft绑定）、由本接纳journal实际创建且当前SHA仍匹配的受管Epic/Feature子项链接，不改正文、状态或任何人工稿。CCR-F005-01的技术选择已关闭，不再要求用户选择；软件行为及设计准入仍未验证。

### 7.2 分次接纳实施计划（2026-11-29，提案层）

本节保留managed-links-v2的设计沿革。创建权、对账准入及“未新增表”的结论由§7.3 safety-v3补充替代；其他同run A→B、受管链接、CAS和权限义务继续适用。

先保留上轮完整提案和manifest的只读历史副本，再更新完整目标和补丁。允许写入仅本LLD、对应DB、本域提案目录和自身checkpoint/交接；正式源码/配置/依赖/产物冻结。无需新依赖，现有机制足够，无外部参考调研需求。

1. ReviewPlan升级renderer/schema版本，完整展示新增目标与受管父项维护：旧正文/旧hash、新正文/新hash、创建journal出处、明确子链接增量及影响。全部进入planHash，可信决定仍绑定精确包。祖先可复用既有ID，已接纳Story不可重选；未选兄弟不落盘。
2. 所有权从同project/draft/snapshot/originRunId的已接纳计划与`sync_target_journal`推导：source-only的originRunId从真实run/revision绑定取得并锁入计划，已有接纳后拒绝另一个模型run继承父项；assisted草稿以自身draft隔离，不能继承其他草稿。初始`baseHash=missing`且applied，后继维护的base/newHash连续；不凭文件名、同hash或Markdown标记认领。受管父项的固定子链接区之外逐字节保持，新增父项预留该区。PRD/LLD/DB既有候选不因兄弟接纳重写。
3. prepare完整扫描并冻结当前正式需求清单；commit根实体互斥，并在实际写入句柄上复检CAS。复用`fs_guard::RootedPath`、`exclusive`及文件实体互斥；Windows share_mode(0)阻止外部打开/删除替换，保持安全句柄完成读/比较/定位/写/截长/sync，不使用先hash后rename覆盖。现fs_guard非Windows安全目录/读写明确不可用，保持失败关闭，不宣称跨平台支持。
4. 每目标先持久pending，写入失败不回滚；pending维护若仍为baseHash保持待续，newHash才认已写，其他字节冲突。unknown仅对账；显式同请求commit才可续缺失/仍为旧hash的目标，绝不自动重放。新计划不得绕过未完成计划。历史已接纳计划核对合法后继链，避免把本journal后续维护误报人工冲突。
5. 保留13宿主命令、原run/fence/receipt/闭包/源保护及全部原AC；新增真实Rust测试源覆盖A后B、人工编辑、提交间变化、持有句柄/根互斥、实际CAS竞争、partial及重开数据库对账。仅执行已有rustfmt解析、SQLite和补丁/指纹检查；Rust类型和行为留给根受检隔离编译，不把静态检查计AC通过。

managed-links-v2当时的DB结论：复用既有不可变planJson及journal的baseHash/newHash，新增typed维护字段，不新增表或迁移。现行safety-v3另增创建身份表，见§7.3及DB补充。UI由design owner独占，其可操作计划增量、版本与准入独立完成；本包不签UI/sourceGO。UI-SCROLL-001义务与全部未验范围继续保留。

025测试需使用既有受限Consent mint的`cfg(test)`辅助函数；保留原生产契约提案，用单独test-support片段组成最终目标并登记hash。生产DTO、模块路径、权限不变；未经协调不能把测试辅助当生产能力导出。

UI由设计owner独占。本轮只核hash与实际图审清单，发现早期baseline的index/CSS/JS已有变化，且图审记录保留F005-D01计划预览细节问题；其修后状态以设计owner交接为准。本提案不写UI、不替代视觉核验。UI-SCROLL-001继续适用于后续树/详情/证据/弹窗/编辑，700ms、保宽、焦点/选区/嵌套和完整动态原图义务全部保留；本轮纯后端提案不增加滚动容器。

### 7.3 安全失败与创建所有权修复（safety-v3，2026-11-29）

根精确组合 managed-links-v2／025 repair-v2／FEAT001 已编译，005 为20通过2失败；原日志保留。两项 `.is_err()` 不符合写入阶段返回 `Ok(CommitView)` 的 partial 合同，但 pending 并不证明创建成功，原 reconcile 将 conflict／无创建证据的同hash文件转 applied 是独立实现缺陷。本包先完整复制v2及manifest，再修提案；禁止Cargo/build/native，结果仅静态核查，不能沿用旧exe签新源。

写入前仍持久pending；只有create_new取得Windows独占句柄后，在写正文之前追加本域 `reverse_review_creation`（batchId/targetId/fileId，复合FK指向原journal）。恢复要求合法journal的base/newHash/path/plan绑定、创建记录和当前安全句柄identity及hash同时匹配。取得句柄但创建记录未落盘的窗口失败关闭；无记录不按相同hash补认，历史记录不倒灌。创建记录已存在而文件消失也冲突，不能新建替代。冲突保持阻断，不因文件后来变为期望字节而解除。

受管Epic/Feature沿同project/draft/snapshot/run的真实创建记录和连续base/newHash追踪身份；prepare及句柄内CAS均核身份，保持固定子链接增量、人工正文和可信主窗口决定。partial半写保留字节与已完成目标；查询/reconcile只记账，只有显式同请求commit可继续确实未创建的缺失目标。现有DTO和plan schema/hash版本不改，新增仅内部持久所有权证据，DB约束见本域DB增量。

测试保留全部22项，原两项改为partial/冲突精确断言，并补无创建记录但相同hash、create_new竞态、同字节替换身份、journal绑定篡改、SQLite重启及已完成目标保护。完整目标/最小patch/manifest重新生成；lib仅提供挂载hunk供根合并至其FEAT001基线，不覆盖完整lib。全部新增运行结果由根重新组合编译后填写。

## 8. query-v4：请求对账与冻结元数据（2026-11-29，先方案后提案源码）

用户明确授权本域核心本人在tmp准备真实最小源与测试；不写正式源/依赖/根lab/UI/前端/Story/既有Test，不运行Cargo/native。前safety-v3 writer已terminal，根28/18/17/旧16的精确通过证据保留；新源不继承旧运行结论。独立包`docs/tmp/CR111-feat005-query-v4/`保留v3完整base，不改写v3目标、manifest或失败历史。

F005-IF01由新的`reverse_query::query_request`及严格GUI命令`reverse_analysis_query_request(projectId,requestId)`补齐；SQL仅按项目+requestId定位，重算原intentDigest/inputDigest并核run的冗余身份、合法state及原snapshot。原启动draft输入由原expectedProposalRevision恢复：0必为None（既有head约束revision>=1），大于0须原既有draft；finalize后写入的结果draftId不能当成初始输入。已有结果还须以同project/draft/resultRevision/hash/snapshot及`run:<id>`不可变revision复核，不泄露跨项目结果。返回found+原RunView或明确missing，所有读错/坏记录均错误；没有初始化schema、Consent、claim、恢复、receipt写入、模型job或网络。missing是时点事实，不授权自动重发，前端保留同requestId可再次查询。queued/analyzing/terminal/unknown均只读，unknown不复活。

F005-IF02由GUI专用`reverse_review_source_metadata(projectId,snapshotId,manifestHash,fileId,startLine,endLine)`返回冻结的安全relativePath/language/sourceHash/viewHash/byteLength/lineCount/redactionCount及实际行区间。正文/模型工具继续使用完整原SourceLines，生产共享contract和025四源保持原SHA，不给普通AI增加source-only启动入口；assisted仍由023接线。

两查询以非序列化QueryAuthority持真实存活main-window instance，只从SQLite现行code/rootUri解析项目绑定。核窗口撤销、项目解绑/删除/类型变化及目录实体；不接受actor/approved/root/path，也不虚构仓库不存在的服务端活动项目或独立读ACL。新快照的内部可选rootScopeHash由canonical root+pinned实体计算并进入manifestHash，不外发绝对根。旧v3持久请求不能因缺新字段永久挡住：按原项目/manifest/完整源码清单和hash复核当前安全绑定后返回原run，不改旧身份、不补造历史根证明；无法证明旧历史绝对根实体的边界如实保留。查询使用无ensure_schema的既有快照读，复核存储hash、原manifest及适用根证明/当前源；磁盘只用于换源拒绝，展示值取冻结记录。持久scope证据、兼容及恢复见本域DB query-v4补充。

完整14条AC和原接纳安全义务保持；本增量主要承接125-02/03与126-01，严格查询测试包含真实SQLite创建run/claim/重开、丢响应、digest篡改、跨项目、权限撤销、missing与读错、全状态零推进、冻结定位/越界/换源。只执行rustfmt解析/SQL静态/patch和SHA预检；根须新组合编译运行新增回归及原28/02518/00117/旧16。UI-SCROLL-001本次无受影响滚动区，UI软件动态/视觉及全部模型质量AC仍未验。公开接口与有界实施账见`docs/tmp/CR111-feat005-query-contract-v4.md`；完整实施报告交接后再登记实际结果，不把本方案写成软件已挂载。

### 8.1 query-v4 实际检查与交付界限

完整源码和17项新增Rust回归已准备，包含真实finalize后的结果draft与原启动输入区别、已有draft追加修订及重开查询。实际执行12份完整target的rustfmt语法解析、5段真实schema重复创建及实际SELECT的8种state/跨项目/结果绑定/缺表/无写SQL检查、4份patch `git apply --check`，均通过；不是Rust类型或行为执行，新增Rust运行0项。356份本轮开始正式源/配置与118份v3产物保持SHA。根已于18:23:39+08:00精确挂载的v3/025为本轮base，不回退到旧未挂载base；首次打包基线假设、SQL提取器及Node局部变量重名失败保留。本轮本人未写正式源、UI或其他owner文件，未占Cargo/native，未委派。详见[独立query-v4报告](../Test/REPORT-CR111-FEAT005-请求对账与冻结定位-v4.md)及其中精确manifest/停写交接；全部运行与AC仍按新组合逐项验收。

### 8.2 query-v4前端消费封存

前端仅消费 query-v4 的严格 DTO：request query 输入 projectId/requestId，found 返回原 RunView，missing 为时点事实；任何读取/解码/绑定失败保持错误。source metadata 输入 projectId、snapshotId、manifestHash、fileId、startLine、endLine，返回冻结安全定位字段和实际页末，正文继续使用原 SourceLines。前端不接受路径/root/actor/approved，不自动重发或恢复。

提案实现位于 docs/tmp/CR111-feat005-ui-source-proposal/target，采用已受检挂载的 query-v4（manifest SHA256 139beeea766b38dc077b978d07334090f9773615200a6079945f9bba94bab568）；本节不将tmp检查转为正式运行结果。

根已应用精确query-v4后端，17项新查询及79项既有定向回归通过；本域前端sourceGO、正式挂载与真实桌面链路未执行。 前端复用现行DB快照/修订/审计设计与仅含 opaque ID 的窗口恢复引用，无新增数据库结构、迁移或025协议字段。UI-SCROLL-001见[四配置义务和有效动态](../Test/cr111-feat005-design-coverage-v1.2.md#ui-scroll-001)。

## 9. v1.3设计先行与前端v3准入

依据2026-11-29用户本次直接决定，先更新本域可操作设计：移除长计划及对账`:has(#plan-identity)`局部auto/WebKit override，继承UI-CR049-v1 thin/透明/700ms；实际四配置8组动态及4组编辑回归、图审后登记v1.3。共享规范两源SHA及资源采用版本见当前[design pins](../Test/cr111-feat005-design-pins.json)。UI-SCROLL-001覆盖本次计划／对账、编辑保持；树/详情/source及其他未变场景保留原有效义务与36组未受影响设计证据，正式软件必须全部适用场景重新对照。

设计登记完成后才复制v2完整候选为v3，精确7目标＝ProjectHome/Workspace最小挂载两修改＋API/types/组件/state/CSS五新增；无正式src写入。保持query-v4/interface原pins、15个真实命令、原requestId只查询、source metadata页绑定、权限/闭包/CAS/unknown不重放行为。无DB字段/迁移变化，复用本域DB现行快照/修订/审计。根先更新唯一入口总览、复检base/目标和接口，再应用整包一次；旧v1/v2补丁不叠加。

验证：v3虚拟类型/状态/载荷/SSR、查询组件夹具、完整补丁隔离逐字节还原与源/pins检查；不执行正式构建/native/IPC，不签软件视觉或14条Story AC。根挂载后按Test矩阵执行同条件设计／软件成对动态、真实IPC、权限/项目切换/恢复及竞争。回退只撤本包确切增量，保留根并行工作及用户资料。

### 本次封存时的外部写入观察

本执行者完成设计后重封候选并执行检查，期间正式七目标由外部写入者变为与候选逐字节一致；不是本执行者写src，未重复应用或回退。原base与候选SHA、首次正式base匹配记录和新隔离逐字节还原均保留。当前不得再次正向应用补丁；根需登记应用来源及完成共享总览的v1.3资源hash（观察时标签已改、hash仍旧），并实际核唯一入口。v3 sourceGO=true仅限精确七目标源码审阅；全局登记闭环、真实软件视觉/IPC和14条Story AC未由本执行验收。保持设计中，未用户验收。

## F005-D09：宿主分析覆盖投影（2026-11-30）

关联 STORY-142／126、AC-STORY-142-02、CR111-F005-NAT-V2-01。设计先行采用 [UI v1.4 §10](../UI/文档/UI-CR111-FEAT005-语义逆向与审核接管.md#10-v14-当前增量分析遗漏以冻结快照为准)。根受检合入独立 v3 的后端／DTO 三目标；对应界面尚待独立 v5 按已登记设计补齐，不能声称 UI 已修复。

每次 `read_revision` 在校验 proposalHash 后，额外核对修订的 snapshotId 和提案 snapshotId，读取同一不可变 FrozenSourceSnapshot，派生 `RevisionView.coverage`：`analyzedFileIds:string[]`、`omitted:{fileId:string|null,relativePath:string,reason:string}[]`、`partial:boolean`。先保留全部冻结快照遗漏（fileId=null），再追加提案已验证的遗漏；后者安全路径按冻结 fileId 反查，不信任模型路径。稳定排序后，合并遗漏非空即 partial。缺快照或身份错配失败关闭，不退化成空列表。

数据库复用[语义逆向修订设计](../DB/DB-CR111-FEAT005-语义逆向修订与审核.md)，不新增字段／迁移、不改提案正文及hash、run、revision、manifest或接纳计划。投影不提供遗漏文件的伪证据。模型不能抹掉实际未分析范围，历史修订每次从同一冻结快照派生。

五项新增测试覆盖真实非UTF8和预算两遗漏、模型空列表、历史继承、合法追加、伪造元数据／路径／证据拒绝、完整源非partial。根须在当前正式组合编译实跑；UI-SCROLL-001 详情／编辑／历史的700ms、真实滚动、保宽、嵌套及焦点／选区／草稿仍须同条件成对验证。后端通过不代签软件视觉或用户验收。

## F005-D10：证据分页完整读取最小修复候选（2026-12-01）

关联 STORY-142／126、AC-STORY-142-02／05、AC-STORY-143-05、F005-UI05；依据有效 UI v1.6 §12.1～12.2“同一冻结快照从 1 读到 `lineCount`、失败/越界只保留已读前缀、不宣称完整”。本节记录本域最小修复候选、根合入事实和验证边界，不改变视觉、布局、文案层级、权限、绑定、预算或接纳行为，也不表示 AC 已通过。

### 根因与现实现缺陷

根在正式 v17 App 的 460 行真实源夹具上记录：证据读取依次请求 `1–200`、`201–400`、`401–600`；第三页终点来自 `wholeRef.endLine = Number.MAX_SAFE_INTEGER`，未按首段 metadata 的 `lineCount=460` 夹取，真实后端 `reverse_source.rs::source_lines` 以 `ANALYSIS_SOURCE_RANGE` 拒绝。界面只保留前两页 1–400，且每次 `content.split('\n')` 把页尾分隔换行解释成额外空行，DOM 计数 402、末行伪 401。驱动改写 `window.__TAURI_INTERNALS__.invoke` 未命中产品调用，因此该现象是真实产品缺陷，不能当作后页注入成功。

同一轮根审核指出首段短文件边界：即使把首段请求夹到 200 行，`lineCount<200` 的冻结文件仍会因请求 `1–200` 被同一范围校验拒绝。首段必须先用证据自身合法的 `ref.startLine..min(ref.endLine, ref.startLine+199)` 读取 metadata，取得同一冻结身份的真实 `lineCount`，再从 1 读取 `1..min(200,lineCount)`；不能把 metadata 当作放宽请求范围或跳过正文校验的理由。

### 候选方案

候选位于 `docs/tmp/CR111-feat005-pagination-fix-v59/`，仅两文件：

| 对象 | 基线 SHA-256 | 候选 SHA-256 |
| --- | --- | --- |
| `src/modules/projects/ReverseReview.tsx` | `90820e6f1e4069a262edfb34206497979e19d8cc23bde6c7d0f1a5a261f71625` | `fb468749c132a19bb17c7375e4b3c399adb7068d85afcfe08f464466e6836030` |
| `src/modules/projects/reverseReviewState.ts` | `36dae876cc020a7f361c4d147b801ee5bfe60b703113e18a6f8cc77cceb7a5b4` | `69e8a5cf14e7912848ef41e32426599f81f04814edcedb07a96a7d37b96497da` |

1. `readEvidencePage` 新增可选 `knownLineCount`，仅用于把页终点夹到 `min(ref.endLine, startLine+199, knownLineCount)`；保留 project/snapshot/manifest/sourceHash/viewHash/policy/normalizer、fileId、安全相对路径、实际起止、连续 `nextStartLine`、excerpt（恰为引用整段时）和正文行数一致性校验。
2. 新增 `readEvidenceMetadata`：首段只对证据自身合法范围读取 metadata，验证同一冻结身份、安全路径、`sourceHash`、实际范围与 `lineCount`；取得该冻结 `lineCount` 后，再以 `1..min(200,lineCount)` 读取完整文件首页。
3. `loadEvidencePages` 后续页全部使用首段冻结 `lineCount` 夹请求，并逐页复核身份、范围、24 KiB 上限、正文行数与 `nextStartLine`。后端实际少返回时按实际 `endLine/nextStartLine` 继续；若提前以 `nextStartLine=null` 停在 `lineCount` 之前，明确报不完整，不伪造完成。故障、身份变化、越界/非连续页均不加入页集合，已成功前缀保留。
4. 新增 `splitSourceLines` 按冻结页实际内容分行：页尾分隔换行不额外生成伪行；来源真正的最后空行仍保留。`ReverseReview` 以该函数渲染，并逐成功页更新 source/metadata/pages；视觉和滚动容器不变。

### 定向验证与当前边界

- 严格 mock 对 `source` 与 `sourceMetadata` 的任何 `end > lineCount` 请求直接返回 `ANALYSIS_SOURCE_RANGE`，不替后端夹取。13/13 通过：460 行三段 `1–200/201–400/401–460`、200/400/480 行整页与末页、1/2/80/199 行短文件、严格整页无伪 201、末尾换行/无换行/真正末空行、字节上限短页续读、后页失败保 1–200、越界 401–480 丢弃、快照身份变化拒绝、首段提前停在 100 不假完整、超 24 KiB 页不加入。
- 候选独立 TypeScript 检查 `tsc --noEmit` 通过（exit 0）；结果文件 `checks/pagination-state-result.json`。这些是前端状态/合同检查，不是原生 App、真实后端全链路或视觉证据。
- 根已按精确两目标记录合入：`root-integration.json` 时间 2026-12-01 10:20:26 +08:00，当前正式 `ReverseReview.tsx`／`reverseReviewState.ts` SHA 与候选 `fb468749...6030`／`69e8a5cf...97da` 一致。v17 固定 App 仍含缺陷；v18 native 文件构建于 09:55，早于本次合入，不能作为修后证据。必须另建包含合入的新 App 并记录新 EXE/runner SHA，才能在浅/深×1280/390 四配置执行真实 IPC、成对静态/滚轮动态、后页失败/越界和 UI-SCROLL-001 全矩阵。当前 AC126-05 仍为未闭合。
- 设计 v1.6 要求完整读取和正确行号，本修复照稿实现，不改设计迁就缺陷；外部模型语义质量、历史发布库迁移及用户验收不在本候选范围。


## 2026-12-01 v1.7 标题继承修复准入

受影响范围为证据／历史弹窗标题与说明。采用 UI 文档§12.8、正式 v1.7 pins；可视资源已检查并登记。独立候选仅将 `.rr-dialog-head h2` 明确为设计700/normal、两处说明行高1.6，纠正全局排版继承；不改布局与数据。实现 `src/modules/projects/reverse-review.css`，DB复用，无新滚动区域。UI-SCROLL-001两规范与700ms保宽、焦点、选区、嵌套义务继承；须用新App重跑16对状态及32动态，并实际审图，旧截图不能签新CSS。


## 2026-12-01 v22 受检集成准入

授权使用真实用户原话“可以，就这么干，授权你开发”“把需要补全的能力补全”。各候选由独立单 Feature 上下文形成，根仅核对并精确集成。 复用 UI-CR111-FEAT005-v1.7 可操作设计及既有四配置设计证据，不改变视觉基准。SC 为冻结正文分页、后页失败、超出冻结总行数及历史末行；文案只根据真实返回终点与冻结总行数生成，提前结束/起点超限保留真实错误。实现仅 ReverseReview.tsx，采用独立 v60 候选（31项断言及TSX解析已核）。DB复用既有冻结正文，不迁移。UI-SCROLL-001 采用 UI-CR049-v1，规范 SHA B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E，CR-049 SHA FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2；实际滚动、连续滚动、末次700ms隐藏、保宽、草稿/焦点/选区与嵌套隔离仍须新 App 定向补验。 容器为源码证据正文与弹窗；v22 后以 v74 验证16主对、32动态及4历史末行对，实际图审后才能签软件一致。

### 2026-12-02 证据定位修复（FEAT005）

根因已在正式 `ReverseReview.tsx` 修复：证据页异步读取期间页面只渲染加载提示，原定位 effect 没有等待 `sourceBusy=false`，导致分页结束后找不到目标行；软件定位偏移也与有效 UI v1.7 的“引用前 3 行”不一致。现仅在完整读取状态结束、成功源码页已挂载后定位到 `max(1,startLine-3)`，不改变分页、冻结身份、权限或错误前缀逻辑。`npx tsc --noEmit` exit 0；本次未构建原生包。证据与未验证边界见 [FEAT005 修复交接](../tmp/CR111-resume-dec02/feat005-result.md)。真实 WebView2 动态滚动、四配置成对视觉、AC-125-08/09 和用户验收仍未完成。

### 2026-12-02 FEAT005 独立执行：隐藏期间完成读取的定位恢复

- 工作层级为已授权正式缺陷修复；独立上下文 `feat005_current_tree_finish_dec02`，稳定身份 `NestCraft + FEAT-005`；仅实现 STORY-142/126 的源码证据弹窗定位，允许正式文件仅 `src/modules/projects/ReverseReview.tsx`。另维护本 Feature LLD、Story 验证记录与定向测试；不涉及其他 Feature 或共享注册表。
- 采用已登记 `UI-CR111-FEAT005-v1.7`，四项可视资源逐 SHA 与 `cr111-feat005-design-v17-pins.json` 相符；有效 JS 第199～200行以引用前3行定位。保留先前根跨域直接修改的过程事实，本次独立审查不追认历史提前准入。用户既有“可以，就这么干，授权你开发”“把需要补全的能力补全”覆盖本缺陷。
- 义务 F005-POS-01：完整／后页失败／越界保留成功行时，源码真正挂载后定位 `max(1,startLine-3)`；F005-POS-02：组件 inactive 时不得用隐藏的零尺寸布局消费定位资格，恢复可见后完成定位；F005-POS-03：同一次读取已定位后，隐藏／恢复保留人工滚动位置；F005-POS-04：关闭、新请求、修订变化与卸载取消过期帧，迟到请求不修改下个项目。验证使用当前正式 React 源内存转译和受控异步 IPC，不生成安装包，不签原生／视觉通过。
- 实测复现：当前源码 SHA `CEA1F920143EDCABF9944AEEF24682C8FED17FD959F08DB81D83F8657184DCC4` 在可见完成时定位409px，但 inactive期间完成→恢复后为0px，预期409px；同请求人工1000px位置本来保持。原始失败 `docs/tmp/CR111-feat005-active-position/before.json`，不删除或改成通过。
- 选定方案：定位 effect 依赖 active，帧前同时检查 active／dialog.open／读取票据；成功定位记录当前 sourceRequest，之后同请求显隐不再重定位。新读取票据使该记录自然失效；清理仍 cancelAnimationFrame。冻结分页、权限、项目/修订、sourceRequest 的异步隔离均沿用，不迁移 DB，不改设计或滚动机制。
- UI-SCROLL-001：采用 UI-CR049-v1，规范 SHA `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`；CR-049 SHA `FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`。适用区域为源码证据 `.rr-source-scroll` 与外层弹窗；真实滚动显示、连续保持、700ms隐藏、保宽、焦点/选区/草稿和嵌套隔离仍需同版原生动态证据。本次只补定位/异步功能证据，不能代该义务完成。

### 2026-12-02 F005-SOURCE-TEST-01 冻结分类修复

两条源码冻结路径此前使用 `has_test_driver` 在注释/字符串遮罩后的文本上执行宽泛 `test(` 词法匹配，`RegExp.test()` 因而丢失生产文件；把匹配放宽为“行首/语句边界”则会漏掉 `{ test(...) }`、`.only`/`.each` 和已改名的框架导入。两路径现统一调用同一分类函数，输入为原文与等长安全代码视图：

- Rust 和 Python 继续使用既有语言特定规则；JavaScript/TypeScript 用脚本化调用边界与匹配的调用括号检查，普通成员方法/成员调用跳过。测试入口覆盖裸调用、修饰调用、Vitest/Jest 命名空间及显式测试框架模块导入；导入须在安全代码视图中仍为真实 token，因此注释、模板字符串和普通字符串不触发。
- 没有改变文件名/目录策略、数据模型、快照版本字段、语义/旧词法草稿身份格式、外发内容或接纳权限。可见文件集合变化会自然形成新的文件清单、manifest 与 snapshot 身份，不能用旧 run 追认新集合。
- 回归清单覆盖 regex `.test`、普通对象/类 `test`/`describe` 方法、成员调用/换行成员调用、带真实测试与方法共存、`test.only`/`describe.each`、框架 alias import、Node `test`、Jest require、注释/模板字符串假导入，以及真实测试文件名过滤。`STORY-142` 当前两条冻结路径针对 C0 与三个 C1 lane 共 16 个产品文件逐路径、原字节哈希与安全视图核验，16/16 等值且不再有排除项。
- 当前库测试 EXE SHA `1b330e2c2c414eccf9391c57d03b183fc28a5337eb540a5dfcd4a6b2b2a16585`；`reverse_draft.rs` SHA `e0873758c62fcb4e139f20afc91f001470492e310bd14e4465802296de2d1c2d`；`reverse_source.rs` SHA `640ac3a74a4c0e05f8f28569c736ded16175664f14d0524f980b3c23c55bbbb0`。针对性通过组为旧词法 18/18、四 lane 双冻结 1/1、语义审核 34/34、语义查询 17/17；1 个环境限定 lane 用例仅在显式外部输入根下运行，基础组显示 ignored 是预期而非通过冒记。没有调用模型/生产数据，没有构建 App 或安装包。逐条运行结果见 [F005 源分类回归结果](../tmp/CR111-resume-dec02/feat005-source-filter-result.json)。
- UI 与 DB 均不适用：无用户可见变更或持久化结构变化。该修复只解除 AC-02/04 的已知源文件漏选，不签署 AC-08/09 真实模型评分、OS 隔离、整Story验收或用户验收。
