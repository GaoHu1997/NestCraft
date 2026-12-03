# DB-CR032：同步基线与语义追踪

- 关联：[CR-032](../PRD/CR-032-需求设计与代码双向变更及高保真逆向.md)、[LLD](../LLD/LLD-CR032-双向变更与高保真逆向.md)、STORY-017/018/019。
- 状态：仅逻辑数据设计，未建表／迁移／读取真实库。2026-11-19 18:26用户确认恢复端只有产品源码；**不持久化恢复语义包或全文归档，不从历史DB／索引提供恢复输入**。文件名“语义追踪”指正常同步与本次输出的事实引用，不是提前留存原始需求辅助恢复。**2026-11-23 已实施 M0 子集**：`sync_baseline`、`sync_batch`、`sync_target_journal` 三表与基线／批次／对账／条件写回命令（见 `src-tauri/src/commands/sync.rs` 与 [验证记录](../Test/REPORT-CR032-双向同步M0验证.md)）；事实抽取、逆向管线与三方合并仍未实现。

## 1. 正常持久化与重建模式隔离

| 对象 | 正常系统职责 | 删除文档重建时 |
| --- | --- | --- |
| 现行需求／PRD／LLD文件 | 业务正文权威 | 禁止读；只有评价端保留独立评价副本 |
| [DB-CR027模型版本](DB-CR027-设计资料索引与模型记录.md) | 结构化模型单权威，导出MD走受控导入 | 禁止读，不从旧模型辅助源码还原 |
| 当前产品源码 | 实现事实manifest，含允许的dirty源码 | 唯一业务输入；不复制测试／独立schema／配置 |
| 共同基线／审批／journal | 正常同步、冲突与恢复执行的结构化状态 | 历史记录禁止生成身份读取 |
| 本轮新事实图／输出映射 | 从唯一源码输入派生的证据与输出索引 | 可以新建，不能偷偷读上轮历史映射 |
| 质量报告／评价基准 | 证据文件与元数据引用，评价身份隔离 | 报告不反向喂生成端；评价原文不是恢复输入 |

同一应用SQLite可存正常状态，但纯源码重建使用空临时任务上下文，不获得旧库／缓存权限。不在JSON、注释、字符串或摘要隐藏原PRD／LLD。此前B/C恢复资源表／语义包／归档扩展建议从本次设计删除。

## 2. 拟议逻辑记录

### sync_baseline（仅正常增量）
- `id TEXT PK`、`project_id TEXT NOT NULL FK project.id`；同项目复合唯一／外键阻止跨项目引用。
- `branch_ref/head_commit TEXT NULL`、`code_manifest_ref/hash TEXT NOT NULL`，SHA-256，不能仅HEAD忽略dirty源码。
- `source_refs_json`只存资源ID／源修订／hash，不存完整正文；`coverage CHECK(complete-in-scope,partial,unknown)`；`published_batch_id`引用已reconciled批次。
- 不可变基线，项目头CAS更新。审批／授权不能由源码推造；纯源码生成身份禁止读取此表。

### sync_batch（复用现有调整批次，不并建第二业务提案）
- 稳定ID／project FK；`origin CHECK(document,code,recovery)`、同项目`causation_id`、`idempotency_key UNIQUE(project_id,key)`。
- `base_id`仅正常增量可引用共同基线；纯源码recovery必须为NULL，禁止引用历史baseline／run／proposal／trace。批次绑定当前reverse_run_policy，写入和执行边界强制验证该模式条件，不仅靠模型约定或后续读策略；`input_manifest_hash`、`proposal_ref/hash`和当前授权修订必填。
- `requirement_decision_ref/coding_grant_ref`独立引用真实记录；源码不能提供“历史已批准”；需编码任务执行前必须有有效codingGrant。
- `state CHECK(prepared,applied_pending_reconcile,reconciled,rejected,conflict,failed,cancelled)`，UTC与主体ID；租约／fencing复用runner设计。
- CR-041补充：正常文档增量复用既有需求快照，增加 `confirmed_document_snapshot_ref/hash`、`document_consistency CHECK(pending,consistent,conflict)`、`code_reconcile_state CHECK(not_required,pending,verified,failed)`。只有全部document/model目标应用并对账、确认来源与当前hash一致才可consistent；对应代码工作用该快照及旧code_manifest准入，不要求code先verified。部分落盘或后续漂移须pending/conflict并阻止新执行。
- 发布SyncBaseline仍需本批全部必要目标对账及适用代码验证／逆向核对完成；document_consistency=consistent本身不发布共同基线、不验收。recovery模式的confirmed_document_snapshot_ref及历史base_id必须为空，不借新字段向纯源码生成端提供历史资料。

### sync_target_journal（本次执行恢复，不供源码推理）
- `(batch_id,target_id)`PK，受管目标ID；`kind CHECK(document,model,code,index)`。
- base／new revision与hash、暂存引用、`apply_state CHECK(staged,applied,pending,conflict,compensated)`。
- 等于预期base／new才能继续，第三方hash冲突，不覆盖人工新稿；索引失败重建不回写源。跨介质不宣称ACID。

### source_fact_index／trace_link_index（当前输入派生）
- `(project_id,run_id,fact_id)`PK；事实类型、结构化值、源码snapshot／文件／符号／范围hash、observed／inferred／unknown／conflicting。
- 关系calls／reads／writes／validates／authorizes／transitions；输出需求／AC与源码多对多引用，名称不当稳定业务主键。
- 当前事实图可以生成Story／Feature／Epic并校验一致性；纯源码恢复启动时不得读历史追踪索引，原ID无法得知就新建输出ID并标非原编号。
- 没有测试／schema／文档来源字段可被冒充源码证据，身份按inputPolicy强制过滤，不靠模型自报sourceKind。

### reverse_run_policy／quality_report_ref
- `input_kind`固定product-source-only；输入manifest引用／hash、禁止列表、无历史context／无network补资料标志、解析器／模型／提示版本。
- 原生文件／shell／工具同策略隔离，manifest按职责识别，不以扩展名或src目录名许可隐藏测试／payload。
- 报告引用／hash、评价策略版本、分层结构／规则／AC／技术／DB指标、未知／不可恢复数量；明细正文存报告文件。
- 状态valid／invalid_leakage／partial／failed；缺读取审计或读到禁用输入不得计有效实验。评价基准仅评价身份可见，生成端禁止读。

## 3. 安全与迁移恢复计划

1. 以后获得编码授权后，在独立副本备份和增量迁移，复用既有项目／授权／模型／产物表，不创建新数据库。本次没有SQL脚本／真实库操作。
2. 正常业务存储和纯源码恢复身份分离；读源码不授权读旧文档／DB，读权限不授权隐式留存完整原文。重建上下文只允许本轮源码输入和本轮派生证据。
3. 文件CAS、DB journal／outbox事务、崩溃hash对账；第三方新稿不被补偿覆盖，全部目标同步才发布新基线。
4. 当前派生索引损坏可从本轮允许源码重建；不能从旧索引恢复原始业务意图、授权或验收记录。
5. 清理文件不等于取消业务实体。没有旧墓碑的纯源码重建不能猜历史取消状态；正常增量保留其现有审计，不把它喂给恢复端。
6. 回退不删除新增用户稿／记录，关闭不兼容入口，单独授权结构回退。业务SQL迁移仍由对应特性独立设计和授权，本设计不执行它。
7. 验证同项目FK、CAS／幂等／崩溃、输入职责过滤、历史索引拒读、评价端隔离与输出引用；[测试映射](../Test/TEST-CR032-双向变更与逆向保真验证.md)未执行真实库测试。

变更记录：2026-11-19 CR-032；18:26撤下保留语义包／归档建议，纯源码输入已确认，正常同步与重建权限分开。

<a id="source-read-data-v2"></a>

## 4. 读取契约v2的数据扩展（待确认／未实施）

关联[LLD§7](../LLD/LLD-CR032-双向变更与高保真逆向.md#source-read-v2)及STORY-142。2026-12-03只读核查现行[建表与JSON字段](D:/github/AI_Delelovelop/src-tauri/src/commands/reverse_analysis.rs:56)，本次未改Rust类型、SQL、真实库或历史回执；本节不把前文2026-11-19拟议状态误作现有数据库全貌。

| 记录 | 现有复用点 | v2拟议含义与约束 |
| --- | --- | --- |
| 非空完整行正文读取 | `reverse_source_receipt.receiptJson`及既有范围／hash列 | 保存实际范围、实际完整行字节与版本；请求目标、EOF、hasMore、truncatedBy等在版本化JSON扩展。仅成功正文写入，不以空结果／失败凑范围 |
| 实际模型请求 | `reverse_analysis_request_receipt.receiptJson/sourceSendsJson` | 继续关联真实发送的正文回执；摘要／预览／错误单独计量，不能当作完整行已发送 |
| 单工具执行事件 | `reverse_analysis_event.eventJson` | schemaVersion、toolContractVersion、toolCallId、工具名、脱敏参数、status、code、recoverable、实际范围／字节、阶段耗时；搜索和EOF也使用事件，不生成伪源码回执 |
| 运行契约 | 现有运行意图／配置摘要及当前运行事件 | 冻结本次契约版本；新运行用v2、旧运行保留原始契约与hash解释。需在实现前核对序列化与摘要计算，不能给旧运行补造版本事实 |
| 派生行索引／搜索游标 | 本轮冻结内容派生缓存 | 只绑定当前snapshot／安全视图hash、查询及排序；失效后重建，不写为旧需求／历史事实，不从实时目录或旧语义库恢复 |

错误／搜索／EOF事件与成功源码回执分开，避免现有非空范围约束被空范围绕过。当前Rust结构存在严格反序列化，实施时须新增版本化读取分支并核验查询方，不能仅因底层是JSON就直接写任意字段。

首选复用现有表及JSON存储，预期不需SQL结构迁移；这是待验证的设计判断。实施前验证新旧回执读写、严格字段解码、请求digest、幂等与查询兼容，如需结构变化则另补迁移／备份／回退步骤后执行。原始四轮证据、旧snapshot／source／excerpt hash不重算、不覆盖；新方案不改变生成身份禁止读取历史文档／评价基准的约束。

<a id="source-memory-data"></a>

## 5. 冻结分块和代码索引的数据设计（待评审）

读取修复沿用 §4。下表为按需加载阶段拟议的增量 SQLite 结构和衍生索引。沿用既有 `reverse_source_snapshot` 作为运行与快照的外键父表。旧记录仍是完整 JSON，新运行改用标记格式的分页清单。同一快照身份可在双读期间并存两种存储表示，由运行记录固定选择。存储格式与工具契约分别版本化。[LLD-CR032-双向变更与高保真逆向.md](../LLD/LLD-CR032-双向变更与高保真逆向.md#source-memory-design)

| 记录 | 键、字段及约束 |
| --- | --- |
| 冻结快照头 | 父键 `(snapshotId, projectId)`，存储格式、根目录身份摘要、`manifestHash`、策略及规范化版本、行偏移和分块格式、数据根摘要、遗漏计数。发布后不可变。保留内容哈希定义，存储完整性摘要独立校验。 |
| 文件与遗漏清单 | 文件主键 `(projectId, snapshotId, fileId)`，规范相对路径在同快照唯一，路径索引支持分页和直接查找。文件保存原文及脱敏视图哈希、UTF-8 字节数、语言、总行数、遮罩区间和内容引用。遗漏按规范路径及理由分页。 |
| 脱敏正文块 | 同项目、同可信根与策略下以 `viewHash` 唯一定位内容对象。分块序号及起止字节可索引，保存块哈希、字节长度与脱敏 UTF-8 BLOB。目标每块不超过 64 KiB，边界可落在一行中。正文元数据按固定间隔记录一基行号对应的字节位置。本次读取拼接相关块，验证块摘要并只取完整行。 |
| 索引代 | 保存 `(projectId, snapshotId, manifestHash, indexVersion)`、状态、索引覆盖、排序及词元版本、发布校验值和受管位置。搜索文档保存路径、标识符、词元和行定位。搜索代校验失败时回退同一快照的脱敏分块。 |

暂存快照通过检查后在 SQLite 事务中提交。索引先构建到独立暂存目录，落盘校验后通过数据库发布指针。崩溃恢复仅打开已发布并通过检查的代。读取时核对绑定的数据根及块的归属和哈希。持久索引归属从快照派生，路径范围以宿主清单为准。

证据页沿用既有项目和运行授权。撤权停止新的读取。回收须等待活跃租约释放，并满足历史证据保留义务。备份保留 SQLite 与 WAL 的一致状态及索引代清单，恢复后可重建索引。

迁移按旧格式回归、增量建表、同输入双读、切换新运行四步进行。先备份旧库，测试重复迁移、升级中断与磁盘不足。旧宿主无法可靠解释新存储格式，软件回滚时先停新写入并恢复迁移前副本，将迁移后的历史另保留给兼容版本审阅。应用内回退通过选择新运行后端或停用索引完成。SQL、磁盘容量、断电恢复和迁移均待实现验证。


## 6. 实时读取的数据边界（2026-12-03）

新原生逆向按 `semantic-source-live-v1` 在原范围表保存规范相对路径、根实体摘要和遗漏；正文、真实行数和文件哈希均由本次读取取得。表和 DTO 保持兼容，无 SQL 迁移。已发片段继续由原回执关联真实区间、源文件哈希和片段哈希。原冻结记录维持旧版本。第 5 节分块存储和 Codebase Memory 暂缓。
