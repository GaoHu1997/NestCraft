# LLD-CR117：分特性执行与接口契约

- 关联PRD：[CR-117](../PRD/CR-117-知识自动组织与图检索闭环.md)；开发授权：用户2026-11-30 19:07“按推荐的执行，授权开发”。当前工作层级：正式编码与验证；不含远端发布、安装版替换、生产迁移及真实付费／私人正文。
- 基线：HEAD `76e6a4e1e13d0b5078dcb91f4bf8bd2d776ce241`；工作区在任务开始时已有CR-112/113/114/115、BUG016/017等未提交改动，任何writer不得覆盖、回滚或整理无关差异。
- 特性隔离：FEAT-008只写知识索引/网关契约及其测试，且唯一负责ai_tools知识工具段/schema/注册；FEAT-028只写实体图API、canonical候选及owner动作核心和图分析测试；FEAT-029只写编纂候选、审阅与生成知识UI/数据/后台。共享mod/lib/Reader接线只在受检产物满足契约后由专属集成上下文串行合并，根协调代理不直接编码。
- canonical职责澄清：FEAT-028拥有持久canonical映射、ResolutionOp和merge/split/revoke的显式owner动作核心（含expected generation/hash、幂等、撤销及源复检）；FEAT-029拥有Review UI/用户确认入口，调用该核心，不自行写canonical表。候选只生成proposed，AI工具只读，不能自动接受或给模型写权限。
- 验证调度：当前Cargo由FEAT-008独占，FEAT-028/029等待令牌；准备后依次定向验证，最后集成全量。UI设计资源由kb-compile-design唯一写，正式UI须其实际查看/hash/覆盖准入后交FEAT-029实现。

## 1. P0-A契约

### 1.1 统一有界读取

- Agent `knowledge_search` 返回当前授权库、当前发布代、命中chunk、摘要、sourceRevision/sourceHash/locator、truncated/nextCursor；不读原件扫描、不泄露未授权库数量。
- Agent `knowledge_read`和`knowledge_read_many`必须调用现有 `kb_index::gateway_read_chunk_conn/gateway_read_cursor_conn` 或 `kb_verified`受检路径，不再调用返回整篇的legacy `kb_read`。参数兼容保留 `libId/noteId`，新增可选 `cursor/offset/length`只允许向下收窄；每条结果显式 `compatMode`，无当前代拒绝。
- 当前快照优先：来源身份／源hash／授权revision／indexEpoch在准备和返回前复检；源变化、撤权、快照变化返回稳定错误，不自动猜最新文件。批量最多20条，单条与JSON预算沿现有网关；单条错误不泄露目标存在性以外的未授权信息。

### 1.2 多格式正文

FEAT-008先以现有依赖和解析模块为准，扩展 `kb_snapshot` 的canonical chunks与locator：PDF文本层（pageOrdinal/byte或unknown精度）及OOXML DOCX段落/表格、PPTX slide/shape、XLSX sheet/cell。解析失败、加密、扫描、未知结构保留原件并写coverage metadata_only/unsupported/failed；不能从预览HTML或页面截图生成正文。正文和定位版本随sourceHash、parserVersion、chunkerVersion、schemaVersion发布，实体／编纂只消费published代。

### 1.3 实体图AI接口

FEAT-028导出纯同步 `query_graph_conn`（具体命名可由writer保持），AI wrapper只允许 `projectId`并在授权检查前不返回状态／数量。复用 `GRAPH_READ.try_lock()` + `db::knowledge_connection()`，不能持有全局 `db::conn()` guard进入查询。默认 `includeSimilarity=false`；相近边即使显式加入也不进path。请求上限node≤50、edge≤100、evidence≤2、quote≤400字符、响应≤16KiB；代际、源hash和权限在返回前复核；预算不足标partial/budgetExhausted，不伪称无路径。新增canonical候选不能自动改现有mention/evidence。

## 2. P0-B编纂契约

- 输入：FEAT-008 published chunks + locator/sourceHash；模型配置、正文发送同意、input/output/request预算；FEAT-028实体和关系候选。模型消息中的正文只作为数据，结构化分析与生成指令隔离。
- 输出：受管生成页候选（source-summary/entity/concept/topic/index），每页包含frontmatter `generated=true`、sourceRefs、generationId、model/rule版本、status=draft；候选变更不直接覆盖用户编辑。existing页expectedHash不匹配转conflict。
- 任务：持久状态queued/running/cancelled/failed/ready/reviewed/published；同库单任务或明确定义的幂等key；重启可恢复且不重复发布。取消、配置变化、源变化保旧有效代，缓存只在成功发布后写入。
- Review：candidate diff、来源证据、冲突类型、接受／拒绝／重试／拆分／合并动作及操作者；动作幂等并记录reason。发布前重新校验源权限、sourceHash、原件路径和目标文件expectedHash。删除来源不能仅删来源数组后继续把未重算正文当无条件有效。
- 回写：用户显式保存回答或研究结果才进入候选；研究生成页直接可检索但不能循环作为原始来源重新编纂；生成内容在回答引用中标generated，不能当独立source事实。

## 3. P1契约

- 相关度只排序／解释，不创建事实边：direct link、shared source count、Adamic-Adar、type affinity各贡献可见，score非概率；similarity不进事实path。
- 社区使用零新依赖的有界确定性算法或明确已有依赖，必须标真实算法、上限、迭代和truncated；孤立、稀疏、桥梁只是待探索线索。P1不阻塞P0。
- Review冲突区分source_conflict/temporal_update/stale_source/model_uncertain/duplicate_entity；validAt/invalidAt只有正文或明确元数据支持才填，mtime不等事实时间。

## 4. UI准入

FEAT-029新增管理/审阅界面必须先有可操作稿并登记在唯一 `docs/UI/仿真原型UI.html` 入口；采用 `UI-CR049-v1` / `UI-SCROLL-001` / 700ms，覆盖候选列表、diff、来源证据、配置、空／加载／错误／冲突／无权限／发布成功／被拒绝、浅深1440/900/390。`dammyjay93/interface-design`已加载；视觉基准沿现有知识库工作台，采用边界层叠、4px网格、克制青绿色动作色，不能用新页面替代既有阅读器。

## 5. 验收与恢复

## 8. FEAT-028 实体图读取、身份解析与图分析（CR-117）

归属FEAT-028唯一writer；Story AC-STORY-123-17～22。本包只读既有 published EntityGraph 和 canonical 映射，不改 `ai_tools.rs`/Reader/UI/`knowledge.rs`/`kb_snapshot.rs`。AI入口由FEAT-008 writer依据下列导出接线；FEAT-029调用owner service，不直接写canonical表。

### 8.1 AI 同步有界查询

- 导出：`pub fn knowledge_graph_ai_query(project_id: &str, library_id: &str, query: &EntityQueryAi) -> Result<EntityGraphAiResult,String>`。为Rust/MCP直接复用保持同步；内部用`GRAPH_READ.try_lock()`、`db::knowledge_connection()`；`pub(crate) fn query_graph_conn(conn:&Connection,project_id:&str,library_id:&str,query:&EntityQueryAi)`承载纯连接查询逻辑。
- query的kind=overview/search/neighborhood/path；方向、谓词、origin、expectedGeneration/sourceRevision沿用现有实体查询语义。AI projectId必填，API无owner bypass。授权、启用、source root、generation/config在任何状态/count前与返回前复检。运行期只读函数不得触发DDL；canonical schema只由`entities::migrate()`于启动迁移处初始化。
- 最大50 node、100 edge、每edge最多2 Evidence、quote≤400 Unicode scalars、完整JSON UTF-8≤16KiB；请求超上限拒绝而非扩限。响应如需缩减须`truncated/coverage`可见；path无法完整装入预算则返回budget/error，不伪造found=false。
- 默认不含similarity。显式include时标non-factual，始终禁止进入directed path；AI图工具当前只读。
- 费用为同步SQLite/受管源hash复核，无模型调用；GRAPH_READ并发冲突返回可重试KB_ENTITY_BUSY。

### 8.2 Mention与Canonical解析

- 原图`EntityNode.id`仍作为不可变mention id；其`noteId/kind/label/qualifier`、graph generation以及每个当前来源Evidence共同构成解析输入。禁止改写原图ID、边端点或Evidence。
- `CanonicalCandidate`只提议：strict候选需norm(label)+kind+qualifier全相等、至少两篇不同note且都未resolution；其余模型/人工候选需由FEAT-029提供候选证据并保持proposed。标准化仅trim、Unicode lowercase和空白折叠，不做繁简、拼音或embedding归一；score无校准概率。候选必须带基代及来源。
- Canonical数据使用新`kb_entity_canonical.rs`幂等表：canonical实体、mention resolution映射、resolution operation账本。`entities::migrate()`启动调用该子模块迁移，不改`db.rs`；读取不迁移。映射表不复制／覆盖mention或原关系。
- Owner service导出`OwnerAuthority::authorize_owner(libraryId)->actor`；actor来自受信宿主capability，不接收action request的actor字符串。FEAT-029的Review host adapter实现该trait；AI只读查询类型不持有该能力。
- `apply_owner_resolution(conn, libraryId, authority, request)`支持显式merge/split/revoke/undo。request有`action, mentionIds/groups, targetCanonicalId?, expectedGeneration, expectedGraphHash, idempotencyKey, reason, undoOf?`；服务先owner授权，再核active graph hash/代、所有mention存在、源Evidence当前有效/同库。单事务写映射、canonical状态、immutable op before/after和receipt；重复idempotencyKey+同digest返回原receipt，不同digest拒绝。撤销通过undoOf恢复before映射且自身亦留账。候选生成绝不接受映射。
- 图读取返回mention原身份及可选canonicalId注记；对未映射/歧义节点不合并显示。项目AI看不到proposed candidate、owner actor或resolution operation详情，仅读已接受映射的canonical注记；FEAT-029 Review读候选和操作结果。

### 8.3 P1相关度与社区线索

- Relatedness不新增事实Edge。候选节点对只由directed facts的无向端点、共同有效source refs、共同邻居产生；公式贡献为direct link、sharedSourceCount、Adamic-Adar `Σ1/ln(max(degree,2))`、typeAffinity（同kind=1，否则=0.5）；输出分项及`nonCalibrated=true`。
- 候选节点上限1000、事实边5000、候选pair 20000、每source pair最多100；超限稳定排序截断并标记。similarity/过期/无有效Evidence边不提供fact seed。type affinity仅给已入候选的pair加权，不独自生成全图边。
- 社区算法明确采用确定性同步Label Propagation (LPA)，最多10轮；node与neighbor按id排序，投票并列取字典序最小label；不称Louvain、不宣称模块度优化。图以相关分排序边、最大5000边；节点≤1000；输入或迭代预算触顶标`truncated`。
- 洞察输出仅为exploration cue：isolated degree≤1；sparse community n≥3且mean internal degree<2；bridge为邻接≥3个不同社区。每项带node ids、算法/阈值与coverage，不是事实或质量判断；FEAT-029可将其呈为Review候选。

### 8.4 本Feature独立验收

除STORY AC外，执行包使用隔离SQLite和临时合成源：AI大图响应字节/列表预算、项目撤权与source hash变化、第二并发busy、generation race；canonical strict候选同名异义/跨文档、多来源、expectedHash冲突、merge/split/revoke/undo幂等及失败回滚；相关分项真实公式、相同输入LPA确定性、轮数/节点/边/pair截断、similarity不造事实边。Cargo测试期间必须由主代理授予独占窗口；当前不得与FEAT-008并跑，不跑全量。

UI-SCROLL-001不适用（纯Rust后端，不新增滚动区）。

## 6. 发布宿主决策（2026-11-30协调澄清）

- FEAT-029候选、模型阶段缓存与不可变临时artifact放在**库外**应用数据根 `index/compile/<libraryId>/` 受管暂存目录，不能被普通库扫描／语义任务／图抽取提前发现。此前库内`generated/.candidates`仅为早期隔离core参数，不是生产目录方案；宿主必须传staging root并在测试验证草稿不会入库。
- 用户接受后才向库内 `generated/<kind>/*.md` 执行原有受管CAS保存。journal区分 `fileCommitted → indexPending → published`，失败／未知为 `recoveryRequired`；文件与索引没有跨介质原子事务，不假称旧文件未变或旧sourceHash仍有效。existing文件变化时旧索引按既有来源保护fail-closed。
- 复用现有统一snapshot更新任务的start/status/cancel，真实完成和source/expectedHash复检后才标published。FEAT-008不为编纂另造外部事务式索引，FEAT-029不得旁路写FTS/Tantivy或另造索引权威。隔离JournalPublisher trait可验证幂等，但不能代替此生产接线。
- 自动编纂选原始来源时排除generated、候选和stage；生成知识仍可按generated标记检索，引用不冒充独立原始资料。

## 7. FEAT-008 P0-A执行契约（writer补充）

### 6.1 统一内部适配器

所有受管知识消费入口必须调用同一组内部函数，不能按调用通道复制权限逻辑：

- `knowledge_search(projectId, query, libIds?, limit<=5)`：走`kb_verified::search`，返回命中chunk、摘要、`sourceHash/parseGeneration/locator/coverage`、`hitRef`、`sourceVerified`、`incomplete/excludedLibraries`。
- `knowledge_read(projectId, libraryId, noteId? | hitRef/cursor, maxBytes<=8192)`：走`kb_verified::read`，旧`libId`映射到`libraryId`，旧`noteId`为首块兼容入口并标`compatMode`；`offset/length`只能收窄当前片段，不重新定位或猜最新代。
- `knowledge_read_many(projectId, items<=20)`：逐项调用同一`read`，逐项错误可见，完整envelope和全批字节预算受限；不再调用返回整篇的`knowledge::kb_read`。
- `knowledge_list`只列当前项目已授权且启用库；不把管理视图`kb_grants`的未授权名称／数量带入AI消费。

三入口范围：`ai_tools.rs`的workbench MCP、`platform_agent.rs`平台runtime及CLI派发注入的workbench MCP均调用上述适配器；本writer只改知识四工具段，公共非知识工具不动。实体图wrapper由FEAT-028单独提供，FEAT-008只提供canonical只读消费接口。

### 6.2 canonical parser接口

parser输出：`format/parserVersion/coverage/blocks/locators/warnings/errorCode`。每个block包含`chunkId/ordinal/text/heading/startByte/endByte/locator`；正文UTF-8连续覆盖，locator为格式原生位置或`precision=unknown`。PDF文本层与OOXML只读解析必须在snapshot builder阶段完成，不能从Reader/预览HTML回填。

- OOXML最小范围：复用已有`zip`展开护栏；新增最小XML解析依赖前固定版本和许可证。DOCX段落/表格，PPTX slide/shape，XLSX sheet/cell与cached/formula文本；不运行宏、不计算公式、不读外链。
- PDF最小范围：固定Rust文本层解析库、版本、许可证和中文／坏／扫描／加密夹具；无文本层或解析失败分别写明确coverage，不把metadata-only作为正文通过。
- 所有parser/chunker/locator/schema版本进入member/Meta；版本变化触发新generation，失败保留上一active。

### 6.3 交付与恢复

本Feature允许文件和文档范围以checkpoint为准；不改实体图、UI、Reader、Wiki/编纂。每阶段在`docs/Test/cr117-feat008-checkpoint.md`登记文件指纹、定向测试命令、通过/失败/未执行和未验证项。Cargo测试由本writer独占；不运行用户资料、真实模型、付费请求或安装版替换。
