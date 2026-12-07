# LLD-CR111-FEAT020：产物发布与持久复用

- 日期2026-11-29；状态：PUB-CONTRACT-2源码提案已封包，待根对新源实际编译/测试；正式软件源码未应用。唯一Feature020／[STORY123](../Plan/Story/STORY-140-跨批次产物发布与持久复用.md)，授权[CR111](../PRD/CR-125-Agent能力补全与真实链路验收.md)。本域13条AC为单一验收源。
- 工作树：`D:/work/NestCraft-cr107-integration`，主树只读。现阶段只文档/独立可视设计；不写源码、配置、依赖，不build/Cargo/native。根登记设计入口/总览并单独source GO后才可实施。

## 1. 当前机制与选定变化

已有`resolve_verified_artifact`复核当前producer源/计划/授权/attempt/fence/证据和产物；`freeze_artifact_consumption`冻结同批消费。现有修订表不提供独立发布目录，worker依赖字节仍来自producer临时工作树。只去掉同批限制会丢失持久来源并绕过安全语义。

选定：新增可信用户批准的不可变发布快照，永久绑定原生产身份及必要证明，复制受管内容后查询；保持同批实时依赖机制。跨批/Feature消费使用明确选中的发布作为因果叶，不等待producer的下一attempt，不把producer加入consumer执行范围。跨项目不开放。发布意味着“这一版本曾技术验证并获准复用”，不是用户业务验收、源码当前通过或部署生产。

### 1.1 2026-12-02 当前组件焦点与滚动定向结果

针对 `ArtifactPublications.tsx` v78 焦点修复，在当前正式组件、API封装、CSS、共享滚动监听器上以内存转译Edge挂载和受控IPC进行四配置定向验证。结果脚本为 `docs/Test/cr111-feat020-preview-focus-current.mjs`，机器结果及16帧在 `docs/tmp/CR111-feat020-preview-focus-current-r1/`；65/65组件行为检查通过，覆盖预览取消/Escape、原件返回与关闭焦点、切scope后的旧响应隔离，以及原件容器初始/悬停/聚焦/滚动/连续滚动/停止的按需滚动行为。正式组件SHA仍为 `227DC87969985208A0BDEAFBF2115E82D09392B2B8D2D41FCF7D0017D0557881`，测试禁止发布和撤销副作用。

该结果只关闭这些可由受控IPC证明的React组件行为缺口，不升级发布服务、权限、AC01～13、Rust/Tauri/WebView2或成对视觉状态；剩余验收以STORY-140当前验证记录为准。

## 2. 冻结领域契约 PUB-CONTRACT-2

本节为020向019/023/025提供的**拟实施**输入输出契约，尚无已实现API。JSON均camelCase、schemaVersion=1，未知字段拒绝；hash沿用现行领域类型的`sha256:`加64位小写hex格式，不将既有revision强转成另一种串。ID由宿主产生，调用方字符串不变成路径。消费者只能经领域服务读记录，不能直查blobRef。可导入类型提案随设计交接提供，正式落地仍须各责任Feature独立实施。

```ts
type PublicationStatus = 'current'|'historical'|'revoked'|'corrupt'|'unavailable';
type SourceCurrency = 'current'|'changed'|'unverifiable';
type DeliveryContextSnapshot = {
  projectId:string; taskId:string; attemptId:string; taskFence:number;
  packageId:string; packageRevision:number; planHash:string; requirementHash:string;
  sourceManifestHash:string; acHash:string; designHash:string;
  consumedBaseline:string; environmentFingerprint:string;
};
type VerifiedRevisionSnapshot = {
  revisionId:string; producerStoryId:string; artifactKey:string; declarationHash:string;
  file:{relativeUri:string;sha256:string;bytes:number};
  context:DeliveryContextSnapshot; deliveryBindingHash:string;
};
type PublicationIdentity = {
  publicationId:string; publicationHash:string; projectId:string;
  producerFeatureId:string; producerBatchId:string; producerStoryId:string;
  producerTaskId:string; artifactKey:string; revisionId:string;
  attemptId:string; fencingToken:number; packageHash:string; planHash:string;
  sourceManifestHash:string; declarationHash:string; deliveryBindingHash:string;
  archiveManifestHash:string; verifiedRevision:VerifiedRevisionSnapshot;
  proofSetHash:string; finalReviewHash:string; sourceSnapshotHash:string; publishedAt:string;
};
type ArchiveEntry = {
  fileId:string; role:'artifact'|'sourceProof'|'verificationProof'|'finalReview';
  relativeUri:string; sha256:string; bytes:number; mediaType:string;
};
type PublicationSummary = PublicationIdentity & {
  status:PublicationStatus; title:string; fileCount:number; artifactBytes:number;
  proofCount:number; totalArchiveBytes:number; technicalGrade:'technicalVerifiedPendingAcceptance';
  historicalReason:string|null; unavailableReason:string|null; revokedAt:string|null;
  sourceCurrency:SourceCurrency; archiveIntegrity:'verified'|'corrupt'|'unavailable';
};
type PublicationPreview = {
  schemaVersion:1; projectId:string; taskId:string; artifactKey:string;
  expectedRevision:string; previewHash:string; expiresAt:string;
  identity:Omit<PublicationIdentity,'publicationId'|'publicationHash'|'publishedAt'>;
  entries:ArchiveEntry[]; proofReferences:string[]; blockers:PublicationBlocker[];
  budget:{singleFileLimit:number; totalBytesLimit:number; fileLimit:number; actualBytes:number; actualFiles:number};
};
type PublicationPage = {schemaVersion:1; items:PublicationSummary[]; nextCursor:string|null};
type PublishedInputSelection = {
  successorStoryId:string; predecessorStoryId:string; artifactKey:string;
  publicationId:string; expectedPublicationHash:string; expectedRevision:string;
  historicalAcknowledged:boolean;
};
type FrozenPublishedInput = {
  schemaVersion:1; inputKind:'publishedRevision'; projectId:string;
  consumerTaskId:string; consumerFeatureId:string; consumerPlanHash:string;
  consumerAuthorizationId:string; sourceDeclarationHash:string;
  selection:PublishedInputSelection; publication:PublicationIdentity;
  artifactEntries:ArchiveEntry[]; frozenInputHash:string; frozenAt:string;
};
type VerifiedChunk = {
  publicationId:string; publicationHash:string; revisionId:string; archiveManifestHash:string;
  fileId:string; fileSha256:string; fileBytes:number; offset:number;
  encoding:'utf8'|'base64'; content:string; nextOffset:number|null;
};
```

`PublicationBlocker`为`{code:string,message:string,relatedIds:string[]}`，code使用本节错误码集合。展示身份可以缩写，预览完整值必须可展开。`ArchiveEntry.relativeUri`仅显示，读取用fileId与数据库受管映射。文件清单过大分段显示，但previewHash包含全部条目、证明角色和预算，不能仅hash第一页。

重复身份字段不是多个事实源：`verifiedRevision.context.taskId/attemptId/taskFence/planHash/sourceManifestHash`必须分别等于publication的producerTaskId/attemptId/fencingToken/planHash/sourceManifestHash，projectId/revisionId/story/key/declarationHash/deliveryBindingHash亦逐一相等。packageId/packageRevision、requirementHash/acHash/designHash、consumedBaseline/environmentFingerprint不得丢弃。服务从原VerifiedArtifactRevision构造记录，不接收客户端拼接的“已验证”身份。字节/计数为非负且受预算限制的安全整数，fence/packageRevision遵循现行Rust i64域，前端不得用浮点舍入改值。

`BoundProject`、`TrustedUserDecision`、`ConsumerAuthorization`是宿主内部不可反序列化的能力对象，不是可由IPC/模型传入的JSON。`ConsumerContext`由019依据真实任务记录和当前冻结计划解析，形状为`{projectId,consumerTaskId,consumerFeatureId,consumerPlanHash,packageId,packageRevision,requirementHash,sourceManifestHash,acHash,designHash}`；所有值都再次与当前源/包/计划/授权匹配。准备阶段尚无task时只做候选校验，不创建冻结消费记录。冻结的发布输入是计划级因果输入，worker安装另绑定实际consumer attempt/fence，重试沿既有新attempt授权规则验证，不能凭相同plan绕过新fence。

### 2.1 服务与权限

| 领域服务／调用者 | 输入 | 返回及复核 |
| --- | --- | --- |
| `preview_artifact_publication`；可信宿主/已绑定AI只读准备 | `BoundProject, producerTaskId, artifactKey` | PublicationPreview；完整源声明、技术评审、当前授权/attempt/fence和文件/证明，blockers非空不可批准 |
| `publish_artifact_from_preview`；仅可信主窗口决定 | `BoundProject, previewHash, expectedRevision, requestId, TrustedUserDecision` | `{operationId,state:'published'|'failed'|'unknown',publication?:PublicationSummary,error?:...}`；decision为宿主内部不透明类型，不在AI schema中 |
| `publication_operation_status`；同归属只读 | `BoundProject, requestId` | 原操作状态与已提交publication；没有记录只返回notFound，不因此自动再提交 |
| `list_artifact_publications`；绑定项目只读 | `BoundProject, {producerStoryId?,artifactKey?,cursor?,limit?}` | PublicationPage；limit默认20/最大100，游标包含过滤条件/排序键签名，不能跨项目重用 |
| `publication_detail`；绑定项目只读 | `BoundProject, publicationId, expectedPublicationHash` | Summary+完整分段ArchiveEntry/证明身份、readAllowed和阻断原因；当前权限与对象状态复核。撤销/损坏/封存缺失仍可查询本项目历史元数据，不返回原件字节，不把来源历史隐藏。正文不混入列表 |
| `read_published_artifact`；绑定项目只读 | `BoundProject, publicationId, expectedPublicationHash, expectedRevision, fileId, offset, length` | VerifiedChunk；默认256KiB/最大512KiB，每次读取先核整文件hash/bytes和所有祖先目录普通安全身份 |
| `freeze_published_consumption`；019宿主 | `ConsumerContext, PublishedInputSelection, ConsumerAuthorization` | FrozenPublishedInput；宿主自行核源拥有依赖、唯一producer归属、最新consumer包/计划/授权、历史确认及发布对象，禁止客户端自填有效决定 |
| `validate_published_consumption`；019宿主 | `BoundProject, consumerTaskId, consumerPlanHash, frozenInputHash` | `{valid:boolean,state:'valid'|'revoked'|'corrupt'|'sourceChanged'|'authorizationChanged'|'unavailable',checkedAt,blockers}`；启动前/运行轮询/交付门禁均调用 |
| `revoke_artifact_publication`；仅可信主窗口 | `BoundProject, publicationId, expectedPublicationHash, requestId, reason, TrustedUserDecision` | 单向追加revoke事件，幂等返回；reason必填≤2000字符，不删除对象/消费历史 |

读取offset/length均为字节，不按UTF-16字符切割。UTF-8页必须落在完整码点边界并返回精确nextOffset；非法边界明确拒绝。二进制content为base64，offset/length仍指解码后的原字节，返回不超过请求字节数。列表/详情分段需有稳定总数与绑定manifest的游标；批准previewHash涵盖全部条目，不能把尚未读取后页误作不存在。撤权后的项目错误统一不泄露存在性；同项目已撤销记录仍能显示原决定来源和撤销理由，但新原件读取/消费立即拒绝。

当前AI适配范围限已发布产物的目录、详情和原件，不接发布准备或发布批准、撤销、consumer授权。项目绑定由可信会话解析；即使内容hash相同，也不能从另一项目借用blob或通过猜测ID读到存在性。导出资源读取授权不扩展到producer完整工作树。023/025正式接线必须独立包，不能由020跨域修改。

### 2.2 FEAT023真实AI只读发布适配（proposal v3）

FEAT023调用`commands::execution_artifact_publications::ai_read::{list,detail,read}`，参数为真实`&ToolContext`、SQLite `&Connection`及本模块严格DTO。每次调用和任何I/O返回前重新核session仍绑定同一个代码项目、权限态为已知、具体AI工具capability仍启用；FEAT023仍用既有`allowed_tool_names_for_session`控制按需工具组可见性。`readonly`/`plan`均可读；该模块没有任何写入或权限提升API。list/detail复用发布service，并在返回活动状态前复核撤销事件；read复用`read_published_artifact`并在校验字节后重查撤权。未知DTO字段拒绝；参数不能携带project/session/actor/approved/task/root/decision。完整方法、DTO、错误和六项权限测试源见[只读合同v3](../tmp/CR111-feat020-ai-read-contract-v3.md)。

当前SQLite没有独立发布读取grant表；不虚构角色/批准记录。可验证授权限于DB中实际会话→项目绑定、已知permissionMode、三个只读工具各自的`capability`开关，以及调用方FEAT023现行组可见性。缺失/跨项目会话、非code项目、未知permissionMode、禁用/损坏开关表均失败关闭。若后续业务要求比项目会话更细的发布授权，须另立明确需求及数据设计，不能由本adapter默默假定。

### 2.3 错误码

`PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED`、`PUBLICATION_REVOKED`、`PUBLICATION_CORRUPT`、`PUBLICATION_UNAVAILABLE`、`PUBLICATION_SOURCE_HISTORICAL_ACK_REQUIRED`、`PUBLICATION_PREVIEW_CHANGED`、`PUBLICATION_RESOURCE_BUDGET`、`PUBLICATION_PROOF_INCOMPLETE`、`PUBLICATION_OPERATION_UNKNOWN`、`REQUEST_PAYLOAD_CONFLICT`、`CONSUMER_SOURCE_CHANGED`、`CONSUMER_PLAN_STALE`、`CONSUMPTION_IMMUTABLE_NEW_PLAN_REQUIRED`。可确定失败与unknown分开；不得把超时当确定未写入。

## 3. 持久发布与原子性

1. 服务读取当前技术交付和源拥有输出声明，构造全条目previewHash；输出、源快照、规定验证证明与最终diff评审都必须存在并可读。缓存快照不能冒当前源。
2. 用户确认精确预览，宿主记录requestId/digest和可信决定，按项目散列进入应用受管`execution-artifacts`存储类别；不接受外部root/URI。
3. 同卷staging按普通文件/祖先目录/链接/重解析点/大小/hash复制，sync_all，按内容寻址原子rename。包括证明的预算固定单64MiB/总256MiB/2048项；超额逐项列明，不截断证明。
4. 再核源、attempt/fence、计划/授权、评审与previewHash；短SQLite事务同时提交发布记录、manifest及published事件。不在复制时持全局DB锁。
5. DB发布前留下的孤立对象不可枚举为已发布；不自动清理以免误删证据。提交后响应丢失按原request读取已提交记录，不能重跑producer或测试命令。
6. 后续读取不触碰producer临时工作树。内容hash包含规范化元数据和有序文件manifest，domain separator为`nestcraft/artifact-publication/v1`，projectId及生产全身份在内；publicationHash不得由客户端选择。批准时间/actor作为记录与决定事件受保护，禁止由AI伪造。

## 4. 历史、撤销与消费接缝

原生产源/声明后来变化或producer新attempt不删除快照；能复核已变化显示historical，源已清理或无法核实显示historical并明确`sourceCurrency=unverifiable`，不能猜成current。封存完整性与源时效分别派生：`archiveIntegrity=verified`表示文件及必要证明仍全部可核；unavailable仅用于封存对象或必要证明无法读取，corrupt用于其hash/大小不符。原工作树清理、原producer不可运行本身不把完整封存包变成unavailable，否则会违反持久复用目标。只读审阅历史原件无需先批准消费，启动消费仍要求新计划明确历史确认。撤销/封存损坏/封存不可用不可被历史勾选覆盖。原producer实时交付状态保持原判断，不因发布而永久通过。

019冻结选择入依赖manifest、包预览hash、planHash和request digest；发布不写成`execution_dependency`等待当前producer的边。`FrozenPublishedInput`绑定consumer权限与完整源，实际副本来源是020归属核验后的封存文件。旧实时输入保持原路径；安装同时保留64MiB/256MiB/2048条、create_new、readonly/句柄、祖先目录/符号链接防护和启动/运行/结束复核。

撤销立即使新的读取/授权/启动失败；运行consumer沿既有授权轮询收敛停止及未知对账，结束交付再次核验。020提供事件和校验服务；019负责进程停止、fence和实际副本。历史已完成记录保留原事实和撤销标识，不静默改旧成功为不存在。相同冻结键不可换版本，新选择必须新计划/授权。

## 5. 设计、实现边界与验证

- 可视设计：[UI-PUB-v1](../UI/文档/UI-CR111-FEAT020-产物发布与持久复用.md)。在现有任务详情“已封存产物”附近挂本域可复用区，不重做壳。新增前需根接唯一公开入口、登记总览及实际图审，当前未source GO。
- 数据：[DB](../DB/DB-CR111-FEAT020-产物发布与冻结消费.md)；测试：[TEST](../Test/TEST-CR111-FEAT020-产物发布与持久复用.md)。现有文件/逻辑修订与技术评审复用，不增外部对象服务或依赖。
- 拟白名单：新增`execution_artifact_publications.rs`及测试、本域`execution_delivery.rs`挂载、`ArtifactPublications.tsx`/scoped CSS、任务详情最小挂载、本域API模块；`lib.rs`/共享API登记需根分时给对应Feature唯一writer。消费调度019、能力目录023、运行时025均另包。
- UI-SCROLL-001完整义务见Story123 AC12，规范/CR hash固定；设计动态检查不代软件成对验收。
- 正式crate全库必须新源实跑，不继承旧904结果；完整本机producer→发布→清理/重启→跨批/跨Featureconsumer进程读取→交付联测，不仅测metadata。用户验收、推送/发布及生产迁移不在本阶段。

## 6. 变更记录

2026-11-29：从现有可复用机制及明确断点形成PUB-CONTRACT-1、完整生命周期与领域边界。续接实读现行Rust类型后升级PUB-CONTRACT-2：保持既有hash串、保全VerifiedArtifactRevision/DeliveryContext、将封存完整性与源时效分离，保证清理原目录后可复核封存字节；此前尚未正式编码，属于编码前契约纠错。当前规格/设计阶段，没有软件实现、API可用或验收通过声明。

## 7. 冻结期源码提案交接（2026-11-29）

按授权在`docs/tmp/CR111-feat020-source-proposal/`建立proposal v2：17个完整目标（5修改/12新增）；独审后未封pins。本轮先将v2全部实际targets/base/delta保存至`history-review-v2/`，再把唯一混合`lib.rs`重基到当前集成源码，仅添加本域host初始化和9条IPC注册；加可信AI只读adapter及6个权限测试源，修复真实delivery消费fixture重复`packageHash`列。v3现含18目标（5修改/13新增）、23个本域`#[test]`函数源；精确base/target/最小delta及pins见当前manifest。未应用正式源、未编译、未运行Rust。

采用目录模块`commands::execution_artifact_publications::{contract,service,store,host}`。`execution::delivery::publications`仅re-export同一模块，供019现有导入兼容；不另造CAS或revision。消费运行态通过delivery子模块复用执行域当前confirmed工作包、coverage及authority校验，不采用queued-only确认UI的blockers；consumer的whole-set manifest、实际attempt/fence安装及停止/交付门禁仍由019接线。完整适配体与签名已在本域contract-handoff落盘，019文件未修改。

对象以普通安全句柄和Win32同卷WRITE_THROUGH、不覆盖的原子移动封存，完整源/证明复核在DB写锁外，提交事务内重核权威fence及窗口存活；未知操作不重放。源根复用authority解析，兼容既有file URI；原工作目录清理不影响封存字节读取。UI滚动复用正式`src/components/scrollbar.ts`与主题base规则，未改变共享机制。正式应用仍须根接设计入口/总览、签发精确sourceGO，并在新源上执行真实测试和逐状态软件对照。

候选完整解析前后读取同一连接`PRAGMA data_version`，短写事务再比较，任何其它连接在复核与提交间新增失败证明/撤销/使包失效都令本次不提交；已准备请求保留unknown只对账。UI提交前仅持久保存项目/任务下原requestId与pending/unknown，重启先查该请求，旧已完成操作不能遮住本地未知请求。JSON的既有i64数值不改合同，前端对所有数值进行safe-integer守卫，超出精确域明确拒绝，不批准舍入身份。

## 8. 独立审查修复与剩余边界（2026-11-29）

审查缺陷`BUG-CR111-FEAT020-01`：原`check_publication_selection`调用`collect_requirement_sources`后在项目全量`docs/Plan`中重数生产者Story/Feature。修订提案以发布时由`resolve_verified_artifact`、所属task/feature、完整技术评审与封存身份建立的不可变producer绑定，不在消费预检重扫历史；consumer仍按当前有效、source-owned依赖明确选择。target含真实delivery fixture重复历史Story副本用例，未执行。

审查缺陷`BUG-CR111-FEAT020-02`：原consumer validate只确认冻结授权未撤销/过期，未确认仍为当前计划最新有效授权。冻结及每次validate现在比对当前最新未撤销授权ID并要求记录未过期；宿主不由过期最新授权回退。真实delivery fixture新增追加授权后返回`authorizationChanged`及独立CAS损坏返回`corrupt`，尚未执行。

审查缺陷`BUG-CR111-FEAT020-03`：SQLite schema旧版未强制publication/file/event/frozen-consumption事实表不可更新删除，只有服务调用惯例。v2为四张表增加拒绝UPDATE/DELETE的幂等SQLite trigger，操作状态表保留恢复更新；新增直接SQL攻击测试，尚未执行。

当前跨域剩余边界：`check_consumer`仍调用现有`compile_feature_manifest`读取consumer现行依赖；该共享resolver内部全量枚举`docs/Plan`。FEAT020本次只修复发布归属预检，未改共享需求源resolver或FEAT019工作线程。要让冻结消费路径也严格只遍历reachable graph，需要ROOT/责任域调整resolver与019输入契约后再联验；当前不得把此项写成已解决，也不得跨域修改019 worker。消费AC仍未完成。

证据计数更正（依据根最新原始日志）：v1有14个`#[test]`函数源，即`tests.rs` 8项、`service::focused_tests` 2项、delivery 4项。根v1先实跑核心8+delivery4；18:13又用精确filter执行两个focused tests，`CR111-root-020-tests-v1-focused-result.json`为2/2通过，故v1合计14/14真实通过，只适用于v1。v2因append-only和两项真实delivery修复为17个源，均未编译/运行。v3 AI只读adapter再新增6项，当前23个本域测试源。根须显式运行`commands::execution_artifact_publications::`和`commands::execution::delivery::publication_integration_tests::`并绑定新exe，不把v1结论代签v3。

审查实际读完v1完整17目标；根隔离Rust测试副本的FEAT020 12个后端目标中，11个与v1 target逐SHA匹配；`lib.rs`另含FEAT005 setup/handler接线，按集成组合源处理，不能计作与FEAT020单域target同hash。5个前端目标不属于Rust测试副本。宿主初始化位于DB初始化后，9个命令注册在Tauri handler，普通AI工具目录未注册publish/revoke；worker适配只调用020服务，不绕CAS取对象路径。上述是只读源码事实；v2源未编译/运行，窗口/项目授权与原生/UI及FEAT019实际worker联测未验。

### 8.1 reachable消费图共享请求

源码实读已确认全Plan依赖可达：`collect_requirement_sources`扫描整棵`docs/Plan`并将全局未知/错误写入完整性；`compile_feature_manifest`以全源集合建目标Feature封套；`execution_authority::validate_package`重建并逐项验证完整Story/AC/场景分母；`execution_delivery::publication_consumer_package`再调用authority复核；本域`check_consumer`随后再次全Feature编译依赖。无关历史副本或坏文档会改变hash/ready而误阻当前已确认consumer包，不能缩分母规避。精确责任请求及保全完整分母的接口条件见[根请求](../tmp/CR111-feat020-reachable-source-root-request-v1.md)。本Feature不改共享resolver/019；STORY123 AC-10实际消费保持未验。


## 2026-12-01 v22 发布焦点修复准入

授权：用户“可以，就这么干，授权你开发”“把需要补全的能力补全”。独立FEAT020/STORY123候选v78，根核精确源差异、类型检查和36项焦点策略检查通过。问题复现：v77真实撤销后详情关闭activeElement为BODY；异步打开前busy禁用触发按钮，Modal挂载时再读activeElement已失真。有效设计PUB-UI-07已要求关闭/Escape返回原触发控件，继承现行UI-CR111-FEAT020-PUB-v1及其资源，不新增视觉风格或业务范围。

方案：异步前保存真实触发元素与稳定键，关闭后busy解除再恢复；原件返回清单聚焦原打开按钮、撤销取消聚焦详情撤销按钮；切Modal不由旧卸载回调抢焦点；scope/Modal代次使迟到读取失效。仅ArtifactPublications.tsx，target SHA 227DC87969985208A0BDEAFBF2115E82D09392B2B8D2D41FCF7D0017D0557881。不改发布、撤销、未知恢复、权限或DB。

UI-SCROLL-001继承UI-CR049-v1（B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E），CR-049（FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2）；发布目录、弹窗、文件清单、原件、理由editor仍保持700ms与保宽/草稿/选区/嵌套义务。v75真实24软件动态（20通过4无溢出NA）保留；本修复后v22只读验证关闭/返回/取消焦点及必要受影响动态。不得重播已完成撤销，以v77已撤销副本验证。静态策略检查不代原生界面验证，整批仍验证中，未用户验收。

## 2026-12-02 原件元数据布局修复方案

STORY-140 AC-04/08/09/11/12采用UI-CR111-FEAT020-PUB-v1.1。正式基础层没有重置dl/dd，原件元数据被浏览器默认40px缩进影响；在原件专用class内明确归零外边距，保留设计128px标签列、窄屏单列和自然hash折行。元数据仍展示fileId/修订/整文件hash/总大小/编码/当前字节偏移，编码标签统一可读。`nextOffset !== null`展示“当前仅展示本页，继续读取下一段”，终页展示“原件内容已全部读取”；不以正文长度猜测完整性。

原型用≤4096字节页演示7,139字节合成文件；正式API原有256KiB默认请求/512KiB领域上限不变。UI按实际返回nextOffset切换状态，受控IPC允许返回4095字节前缀以与设计做同数据截图；这不等于正式7KiB文件本来就分页。复用现有发布DB/API/授权及完整性网关，不做迁移。设计资源及四配置预览已在软件修改前完成并登记总览，UI-SCROLL-001沿用既有700ms及焦点/宽度/嵌套要求；只修原件局部，不调整其他弹窗的默认布局。首轮成对验证查到旧正文节点让末页继承首段的120px滚动位置。现行原型切换分段时本就从新段开头显示，据此只在成功切换字节偏移或原件时更新正文节点，保持当前页滚动过程中焦点、选区及布局不变。

最终 Edge 受控 IPC 四配置共40帧，核对同一原件首末页、页面间分离位置及原件动态滚动；定向组件验证与 TypeScript 检查通过。正式 Tauri／WebView2 同条件证据与真实分页上限以上文件仍待验。结果详见[FEAT-020原件验证记录](../tmp/CR111-resume-dec02/feat020-original-metadata-result.md)。
