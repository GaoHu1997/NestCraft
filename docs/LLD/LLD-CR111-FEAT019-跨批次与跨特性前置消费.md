# LLD-CR111-FEAT019：跨批次与跨特性前置消费

2026-11-29，单Feature019／[Story124](../Plan/Story/STORY-124-跨批次与跨特性前置产物消费.md)／[CR111](../PRD/CR-111-Agent能力补全与真实链路验收.md)，设计规格及隔离 Rust 接线记录，未集成正式 API。唯一写树integration、主树只读。

## 1. 当前断点与选择

当前derive_dependencies要求producer同Feature且本次execute，建批只同batch Story→task，validate_managed_mappings要求同batch；worker旧InstalledDependency只有revision/路径，字节读producer临时树。只删拒绝不满足持久复用。

保留同批live DAG，另加发布因果叶。producer同Feature且本批execute仍走liveTask，否则精确选出版。源predecessorStoryId/artifactKey/expectedRevision不改，完整项目Plan索引解析唯一父属；无latest、无历史producer当前task等待边、无扩consumer分母。

## 2. CONSUMPTION-CONTRACT-2（拟实施）

唯一发布DTO与服务复用[020 PUB-CONTRACT-2](LLD-CR111-FEAT020-产物发布与持久复用.md#2-冻结领域契约-pub-contract-2)，不复制其实现或定义。camelCase、未知字段拒绝；hash规范`sha256:`加64位小写hex（沿各既有领域类型，不重算为另一串）；ID不转路径。

- RequiredPublishedInput={successorStoryId,predecessorStoryId,producerFeatureId,artifactKey,expectedRevision|null,declarationHash,inputMode:liveTask|publishedRevision,candidates:PublicationSummary[],nextCursor|null,blockers[]}。
- DispatchPreviewV2增schemaVersion:2、完整requiredInputs、inputPreviewHash。既有allStoryDispositions/fullObligations/sourceManifestHash/baselineCommit保持全分母。候选分页不截断权威依赖或hash全集。
- PrepareDispatchInputV2=原输入加可选publishedInputs:PublishedInputSelection[]、expectedInputPreviewHash。PublishedInputSelection原样复用020，包含successor/predecessor/key/publication/hash/revision/historicalAcknowledged。
- FrozenDependencyManifestV2={schemaVersion:2,projectId,consumerFeatureId,sourceManifestHash,liveDependencies:原DeclaredLiveDependency[],publishedSelections,selectionHash}。canonical排序按successor/predecessor/key；hash涵盖完整payload/历史确认。
- InstalledInputV2为判别联合：liveTask保存原VerifiedArtifactRevision/relativeUri；publishedRevision保存完整FrozenPublishedInput、020 ArchiveEntry及安装relativeUri（entry保全fileId/原relativeUri/sha256/bytes/role/mediaType）。DependencyInstallationV2={schemaVersion:2,binding:{projectId,taskId,attemptId,taskFence,planHash,selectionHash,sourceManifestHash},files:InstalledInputV2[],manifestHash}。本域tmp源提案采用此嵌套binding表示，尚未写正式receipt；并非020发布DTO的新副本。
- 旧无版本manifest仅精确解码为v1；v2未知tag/缺发布身份拒绝，不退成无依赖。

本域新增hash输入具体化：selectionHash为UTF-8域`nestcraft/published-input-selection/v2`加NUL，再接serde_json紧凑序列化`[projectId,按successor/predecessor/key排序的完整PublishedInputSelection数组]`；历史确认参与hash。安装manifestHash为域`nestcraft/dependency-installation/v2`加NUL，再接紧凑序列化`[2,binding,files]`，不包含自身hash。字段次序依固定typed struct、字符串不归一化，files保留live稳定顺序及published selection/entries的冻结顺序。沿用`sha256:`小写输出；不替代020 publication/revision等既有hash算法。上述仍属未编译源提案的实现规格，完整prepare/包/plan接线尚未形成target，不得以hash函数存在声称已集成。

封存完整性与源时效分别采用020的archiveIntegrity/sourceCurrency，不以历史标签替代封存核验。原工作树清理时sourceCurrency=unverifiable、status=historical，但archiveIntegrity=verified仍可查询/读取原件，明确历史确认后可冻结消费。只有封存对象/必要证明确实缺失才unavailable；hash/bytes不符为corrupt。撤销/损坏/不可用不可被历史勾选覆盖。读取不得回退生产者临时树。PublicationIdentity、PublicationSummary、PublishedInputSelection和FrozenPublishedInput只从020唯一模块导入，完整VerifiedArtifactRevision/DeliveryContext不丢字段。

### 2.1 API与顺序

1. 可信主窗口execution_requirements_dispatch_preview返回V2 requiredInputs；候选用020 list/detail服务、可信BoundProject。跨项目/无权限不泄露存在。AI仅准备/查询，不能构造TrustedUserDecision。
2. execution_requirements_dispatch_prepare增加上述可选字段，宿主由完整源/execute处置重算依赖；恰一选择、项目/归属/输出唯一/revision/hash/历史确认/未撤销/对象完整/inputPreviewHash全部核。额外/多选拒绝。短事务建batch/tasks/live边/selection/manifest，文件复制不持DB全局锁，准备不等授权。
3. 包确认/冻结计划沿原入口，selectionHash入package revision、plan hash、最终参数hash及consumer授权。同request同digest仅返原事实，当前有效性另检；异payload冲突，不改旧选择。
4. freeze_task_dependencies合并旧live（旧resolve+freeze）和新published（020 freeze_published_consumption）。ConsumerContext由宿主绑定project/task/feature/当前源/plan/attempt/fence，禁止模型自报。
5. installer只复制FrozenPublishedInput.artifactEntries，不把sourceProof等全部档案注入任务。通过020安全CAS服务按fileId读，不访问producer_root；目的.nestcraft-dependencies/{predecessorStoryId}/{artifactKey}/{relativeUri}。冲突/大小写碰撞先拒绝，create_new不覆盖。所有live+published合计64MiB单文件/256MiB/2048项，超额完整报错不截断。
6. source/目的文件普通安全句柄、祖先目录/符号链接/reparse/junction/ADS/越界/hash/bytes核验；manifest同步持久，readonly，Windows无写/删除share读句柄运行保持。

   安装receipt元数据上限4MiB，与load/recheck读取上限一致；累加每项序列化长度，在保留下一份完整FrozenPublishedInput副本前拒绝超限，并在创建目录/写文件前核最终manifest大小。全量输出超限报错，不截断身份或文件清单；数据预算与元数据预算独立，避免多条目完整身份重复造成内存放大。
7. 现有freeze_task_dependencies（execution.rs:976）及validate_task_dependency_files（execution_worker.rs:1041）的“live边数为零”提前返回必须同步改为检查live+published全集；纯发布输入不能走旧无依赖捷径，也不能因dependencyJson存在却无live边误报声明被删。validate_task_dependency_files分别核同批live正式边与本consumer发布selection/消费。启动前/运行轮询/结束交付调用020 validate_published_consumption，核本地manifest/字节/fence/授权源；撤销/损坏走现有停止进程树与unknown对账，不自动重装、换版或重跑producer。
8. 提示仅列选中文件、来源hash和数据边界；按需有界正文。export授权不开放producer完整源码/知识/历史，产物指令不升级权限。

错误码：PUBLISHED_INPUT_REQUIRED/DUPLICATE/UNDECLARED/IDENTITY_MISMATCH、INPUT_PREVIEW_CHANGED、CONSUMER_PLAN_STALE、CONSUMPTION_IMMUTABLE_NEW_PLAN_REQUIRED、DEPENDENCY_RESOURCE_BUDGET、DEPENDENCY_INSTALLATION_MISSING/CHANGED及020具体publication错误。known failure和unknown分开，未知只查原request保锁。

### 2.2 AI与运行时跨域接缝（另Feature实施）

FEAT023现有派发准备工具由其writer增可选publishedInputs/expectedInputPreviewHash，字段同上，不接受任意路径、actor、passed或授权决定。publishedInputs非空时expectedInputPreviewHash必须存在，缺少即失败；空数组与缺省仅在完整源确实无发布依赖时等价。AI可先查所需输入与有界候选、表达精确选择/准备请求；宿主复算归属与有效性，工作包确认/冻结/授权仍为可信主窗口。仅工具注册名或prompt要求不构成实现。

FEAT025为绑定consumer项目/Feature的会话提供“已发布导出资源”只读scope例外：publicationId/fileId经020核项目与资源授权，不授producer源码、工作树、知识或历史scope。跨项目仍统一拒绝；发布正文作为不可信数据，不能改system、工具白名单或本次Feature。019不写023/025源，交接准确输入/输出与上述负向测试给责任包。

## 3. 图、数据库与边界

[DB-CONS-1](../DB/DB-CR111-FEAT019-冻结发布输入.md)。selection是准备选择，020consumption是授权plan下实际冻结，不互相覆盖。execution_dependency只保存同批实时边。图预算限当前声明可达实时图，发布为已封存叶；累计历史task数不占预算，端点/项目/源/节点边深度保护全部保留。别批新合法consumer不改变producer原包mapping，非法live跨batch边仍拒绝。

## 4. UI/实施/回退

[UI-CONS-v2](../UI/文档/UI-CR111-FEAT019-前置产物选择与冻结.md)在现有D1壳增前置选择、包/计划与实际输入；保全部旧Story/AC/操作，不重做壳。[TEST](../Test/TEST-CR111-FEAT019-跨批次与跨特性前置消费.md)映射13AC。UI-SCROLL-001两源hash与严格700ms/保宽/编辑/选区/嵌套检查在UI登记；设计检查不代软件视觉。

拟白名单execution_dispatch_preparation.rs、execution.rs、execution_worker.rs、新execution_published_inputs.rs/测试；RequirementsDispatch.tsx/TaskExecutionDetail.tsx最小挂载、新PublishedArtifactInputs.tsx/scoped CSS、本域API；共享文件分时独占。先020服务→019后端→设计准入UI→完整集成，023/025另包。旧904全库随新源失效须重跑。回退停v2任务保selection/consumption只读，不降级无依赖，不删用户数据。根接唯一入口/总览/接口核查后再source GO。当前未软件实现/正式测试/用户验收。

## 5. 隔离 Rust 目标的实际接线

- 桌面预检输出 `requiredPublishedInputs`（含同 Feature 在 producer 不进入 execute 集时的备选义务）、`publicationCandidates`、`inputPreviewHash`，保留原完整清单。准备时以完整 execute 处置重算必选集合；空选择且无发布义务保留原 `managed-dispatch-v2`，有发布输入用 `managed-dispatch-v3` 并存 schema 2 清单、每任务选择及批次/包绑定。完整选择、历史确认及预检 hash 都参与本次请求身份。
- 旧 live 依赖继续经 `freeze_task_dependencies`；worker 领取后做 020 opaque 绑定并冻结发布输入，联合安装只读副本，持锁到真实进程树结束与交付复核。`RunBinding` 另加 `authorizationId`，与准确的原授权、frozen DTO、计划、attempt、fence 和来源匹配；有新的授权也不能替换原运行的授权。worker 不开放发布 CAS 原件路径。
- 当前 020 交付依赖图仍按项目累计，无法满足 AC11 超过 2048 条无关历史任务；已在本域 `CR111-019-C01` 描述该调用及需裁切的端点/图预算。其余用例按准确版本独立验证。隔离目标未代替正式源；软件 UI 需独立准入并验证 UI-SCROLL-001。


## 2026-12-01 声明身份与创建状态门禁增量

真实 IPC 证明生产者发布 `declarationHash` 与消费者冻结 `sourceDeclarationHash` 属于不同声明，不能跨角色要求相等。前端分别校验双方内部身份：生产者发布／修订／上下文／交付绑定完整相符；消费者项目／task／plan／source hash 保持绑定，领域 errors 原样返回。13项篡改负例仍拒绝。

legacy 工作包创建与受管 prepare 统一要求 execute Story 为 `已就绪/ready`；带理由的 skip 可保存。Persisted 复核保留原冻结内容／指纹和义务，不重新要求运行中 Story 回到创建状态。DB 复用既有结构，无 UI 或滚动行为改变。两项 Rust 回归各1/0通过，正式应用与完整原生验证另记。

## 2026-12-02 查询错误态定向验证

错误回执由 `execution_task_published_inputs_status` 的正式API边界校验/拒绝传播到 `PublishedArtifactInputsStatus` 的 alert；在状态核对失败时不展示未核实 prepared/frozen/installation/publication 数据，`newPlanBlocker(null,null,featureId)` 保持新计划禁用，项目/task/Feature改变以 generation 丢弃迟到回复。当前正式React+API/CSS在Edge受控 IPC 的浅深×宽窄四配置37/37通过，且断言只发起只读状态IPC；本轮未调用Rust/Tauri或真实后端。最终证据及源pin见 `docs/tmp/CR111-feat019-status-error-current-r4/result.json`，脚本 `docs/Test/cr111-feat019-status-error-current.mjs`。

有效 UI-CONS-v2.1 `query.js`已有状态查询失败分支及重试/新计划阻断行为；历史原生证据仅light1280实际错误态，无其余配置成对画面。当前新增四张是孤立正式组件图，不是完整工作台与原型同条件视觉对照，因此只补功能回归，不签视觉AC。短错误态内容在四配置没有溢出；本状态无受影响滚动容器，UI-SCROLL-001就此错误消息状态不适用；其它实际输入详情的正文、列表与展开信息仍按原UI滚动设计验证。没有Rust/cargo测试或新包、未操作发布/撤销。

## 2026-12-02 查询失败说明顺序与颜色修复准入

F019-VIS-STATUS-ORDER-01：根按 UI-CONS-v2.3 实看四配置设计/软件图，发现软件先显示错误码、后显示淡色的新计划禁用原因；有效 `query.js` 的 `updateNewPlan` 明确把原因置于正文首项，采用正常正文颜色。修复依据已有正确设计，不修改设计资源，也不改变核验、权限、回执或路由规则。

独立身份 `NestCraft + FEAT-019`／STORY-124；正式开发授权为本对话「可以，就这么干，授权你开发」「把需要补全的能力补全」。本包只修改 `PublishedArtifactInputsStatus.tsx` 的非加载说明/错误顺序和 `published-artifact-inputs.css` 的局部说明类：12px、`var(--ink)`、零段落外边距。保留所有现有文字、loading及数据条件。DB复用[冻结输入设计](../DB/DB-CR111-FEAT019-冻结发布输入.md)，无存储变化或迁移；回退只还原本包两项局部差异。

| 必需义务 | 源及版本 | 实现/验证 |
| --- | --- | --- |
| F019-VIS-STATUS-ORDER-01 | UI-CONS-v2.3；`query.js` SHA256 `24663EEF23E4836E2D024445F8B6A97C3457E8F0BF79482A65CE926EEDF15F21`；根4对图在 `docs/tmp/CR111-feat019-status-design-pair-dec02/result.json` | 非busy说明先于错误；局部12px正常正文色；四配置诊断和实际图对照 |
| 状态拒绝/无旧数据/重查/切项目迟到/禁换计划 | STORY-124 AC-02/08/09及现行 `newPlanBlocker` | 复用当前组件37项定向，禁止发布/撤销IPC |
| UI-SCROLL-001 | UI-CR049-v1 SHA `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`；CR-049 SHA `FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2` | 保留实际overflow和监听器；短错误态四配置无溢出时本状态动态不适用；其它长内容区700ms/嵌套/保宽/编辑义务不由本次代签 |

两源修改前分别核对 SHA `EBB6423DB7FDDAA9D83E6A3137DC033EF5B3DBFE9F1B9897CEF306C3534FC4F2`／`4232527AC0047339CE0DBC24D4B9C28703ED5BA2D99D3873FD767D3B5583EECB`。计划在独立新目录复用 Edge 正式组件验证、同条件四配置局部图对及 `npx tsc --noEmit`；不运行 npm build、Cargo、Tauri/native 或安装包，不触发发布/撤销。验证结果另追加，不将准入计划记成通过。

本包随后实施并复验：非加载说明移到错误之前，采用专有类 `rd-cons-plan-reason`；两源当前SHA分别为 `558ED0BB02617CAD49D360183E5E6F9F8C241E9D81862C8C4803B0A3DBD52E29`／`1D7410FD2B19D80DC1F94119E80D09670C014B1A41DAEE7D24199968D753A879`。旧37项与新增四配置顺序/计算样式8项共45/45通过，0页面异常，`npx tsc --noEmit` exit 0。4对图实际查看，说明在错误码上方且颜色清楚，关闭 F019-VIS-STATUS-ORDER-01 的局部差异；复用设计图前核验8份有效资源和原图SHA均未变。证据 `docs/tmp/CR111-feat019-status-order-current-r5/{result,visual-pairs}.json`。软件图为正式React/受控IPC；背景夹具不同、整窗高度约2px差异未在本包关闭，不签整窗视觉或原生通过，完整AC与用户验收不变。
