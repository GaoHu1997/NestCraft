# DB-CR032：逆向分片检查点与证据回执

关联 [IPC 修复工作包](../LLD/WP-FEAT005-CR032-IPC修复.md)，2026-12-04 用户明确授权修复并直接验证。复用现有 `reverse_analysis_run`、`reverse_source_receipt` 与请求回执，不修改旧候选、源码或接纳记录。

`reverse_analysis_stage` 保存每个阶段经过结构及已发送证据校验的局部提案，主键 `(runId,stage)`，外键 `(runId,projectId)` 引用现行运行。字段为 `projectId,runId,stage,proposalJson,proposalHash,createdAt`。阶段仅供复核与失败定位，不自动发布或接纳；本轮最终提案仍由既有完整语义验证和候选 CAS 产生。用户取消和 fence 失效时拒绝继续写入。

使用幂等建表，历史读取兼容，回退旧程序保留该表，不回放网络。每阶段最多512KiB，最多32阶段；运行声明总发送量上限16MiB（包含实际重试和重放），预览/目标 hash/发送同意绑定该预算。读取回执上限4096，仍按实际完整行、hash和已发送请求计算证据；分阶段移除旧上下文时，不再把未发送的旧正文错误记作本次外发。

验证包括取消后拒绝写阶段、阶段哈希/JSON、真实请求字节归因、旧表回归与后续模型失败仍保留先前阶段。

## 2026-12-12 统一编排域级扫描与增补冻结（正式编码准入合同）

- 依据：用户明确「继续，我需要不断提高相似度，另外如果本身就有史诗/特性/用户故事等，需要在平台有的基础上增补遗漏缺失的。所以流程还需要调整。然后给我一个调整完成的最终相似度。授权你编码等，我只要结果」，随后批准[LLD §10.7](../LLD/LLD-CR136-默认逆向模板与项目适配.md#107-域级扫描与已有需求增补正式实施2026-12-12)。这是新授权，旧3槽失败及较早仅设计结论不改写。
- 归属：FEAT-031／STORY-170管理scan运行检查点及冻结交接；FEAT-005／STORY-142、143管理已有树映射与create-only增补。复用既有run／node／execution ledger及inputSnapshots，不新建业务SQLite表、不迁移生产数据；以下新增受管文件schema是本次持久化设计，不表示已经实现。

### 域级扫描受管状态

- 位置：当前项目`.nestcraft/orchestration-runs/<runId>/memory/00-scan/batches/<nodeId>-<nodeAttempt>/`。路径逐段验证，canonical root与run/attempt绑定；存储在受管run目录，不能依赖即将删除的scratch。
- `plan.json`：schemaVersion=1、projectId/runId/nodeId/nodeAttempt、snapshotId／manifestHash／sourceHash、batchPlanHash、promptHash／toolPolicyHash、域级batchIds及每路径hash／UTF8读取窗口引用。完整冻结路径恰分配一次，128KiB只读窗口不等于一次CLI调用；按目录与端侧稳定分配、约2MiB域目标，最多12个域，不排除长尾；单巨大文件可在同域包含多窗口。
- `journal/<sequence>-<hash>.json`：create_new＋写满＋sync_all的不可变事件，记录begin/call/repair/seal/fail/cancel及调用身份。原页及receipt内容寻址create_new，不覆盖旧版本。必须先持久化journal再原子替换checkpoint；同内容复用须先核hash，损坏或链接拒绝，不截有效前缀。
- `checkpoint.json`：完整JSON原子替换；保存上述所有身份、originalStartedAt／nodeDeadlineAt／runDeadlineAt、requestCount／repairsUsed（全scan共最多2次）／usage／workingBytes、writerFence与lease状态、sealed/pending/failed域及页hash／receipt。每次begin、seal和发布都复核可信run/attempt/取消/权限/deadline/fence；旧writer、迟到结果和同路径换hash不放行。
- 工作成功页原文总量≤8MiB，失败原件保留预算≤8MiB、journal及计划/检查点元数据合计≤2MiB、最多256事件，超限拒绝继续而非清理旧证据；最多12域／14个CLI调用（含节点共用2修正）。实际tokens与cache沿既有策略计量，未知usage记未知不记0、不宣新增token硬门。
- 最终宿主确定性合并、原全量inventory校验及≤100最终文件／原页与规范输出各≤8MiB门保持；批封套不混入最终共享元数据。未完成域不发布完整inventory、不提前进入三槽。
- 崩溃恢复：读journal及不可变seal回执重建，并重验全部hash、原预算与writer停止证明；只能继续原run剩余额度。无法证明旧writer已停、原deadline或权限时明确blocked，不自动跨进程续跑；普通retry刷新预算不作为本模式恢复实现。备份／回退保留整个run目录只读，旧程序可忽略新文件，不重放网络。

### 已有需求冻结与增补持久合同

- 启动时冻结完整需求源清单及平台可见树，保留sourceUri／entityId／kind／parent／title／status、每原件documentHash与完整字节、issues／manifestHash，绑定project/root/run与读权限；原件仍磁盘事实源，requirement_index仅派生投影，不直接upsert。
- 启动capture早于runId产生，基线正文先create_new／hash核验封存于当前项目`.nestcraft/orchestration-baselines/<fileHashHex>.json`，inputSnapshots.__requirementsBaseline只存受管ref；文件名用完整原件fileHash的验证后64hex段，不是logical baselineHash。**所有数据哈希保留真实store格式sha256:hex，只有文件/目录名段剥前缀**；logical baselineHash按不含自身canonical JSON计算，完整文件fileHash按实际字节计算，两者不能混用。load_baseline核可信root、相对路径、文件身份/原件hash及完整schema再返回正文。run创建后可再封存同字节canonical handoff；模型scratch固定PROJECTION为pretty导航索引，documents只有原件路径/hash/bytes，无inline content，实际正文独立写.nestcraft-baseline-docs/<fileHashHex>.md以便按行完整读取；原JSON长字符串不得当可读正文。模型只收到引用，业务基线允许匹配，不允许评分A或答案。超过既有8MiB输入／工件限额时在首次业务写入前阻断，不截断成完整基线。旧程序不读取新基线，无run引用的基线只作只读工件，不自动执行／提交。
- `augmentation-plan:v1`绑定candidateHash／baselineHash／snapshot／mappingVersion：候选key→reuse/create/needs_review、真实existingEntityId/parent、expectedDocumentHash、依据和冲突。reuse零写入；create-only新增；部分AC和冲突只保留受管补充建议，不更新已有Story或擅自创建重复Story。
- 增补回执/journal绑定run/key及计划hash，保真实编号／sourceUri／newHash、created/reused/needsReview、partial及未知副作用。重放先对账，不删除假回滚。原基线每文件hash、标题、父项、状态及人工字段保持，当前清单=原T0＋同run所有完整且验证通过的complete journal新增允许集；不能只扫本planHash目录把上轮自身新增误判外部变化。每条journal核原T0/plan/request/run、文件hash、实体ID/type/parent；外部漂移／人工编辑拒绝。
- 每新extract可从**原run快照**调用effective_snapshots，构造原T0＋可信自身增量的另封存有效baselineRef（__originalRequirementsBaseline保原ref）；只当前生成/计划/语义review使用，不改原run输入或原T0评分。不能拿上轮effective view当原T0。materialize独立从原T0重建允许集并核有效ref和当前集合，不信客户端“我已读”或任意换base。仅完整complete可进有效基线，未知intent不自动提升；同plan可证写后崩溃仍需精确对账。
- 宿主entity identity采用候选实体局部事实及其Given/When/Then AC、真实parent/type，不含全局candidateHash／无关gap数，原render全文仍保完整写后核验，不能仅按title自动合并。回执count只数真实create/reconciled/reuse可见实体，suggestionCount及allCandidatesVisible/processed分开；全pending可处理但visible=false，不称需求页已登记。
- 根目录／项目级编号与增补提交锁用于串行化同源写者；逐次复核父项存在、hash及现有ID冲突，工具create-only保护路径。不是文件系统/数据库跨进程原子事务，不承诺取消绝无竞态；不能证明排他或发生partial时只对账，不盲重发。
- 不新增通用需求表字段或破坏已有接纳模式，旧run/key marker路径保持兼容；源格式/映射版本变化使计划失效，回退只停用新模式并保留新受管文件和已真实新增条目，不覆盖或删除人工内容。

### 验证门槛

域缺页／坏JSON／跨域路径／全局ID冲突／profile冲突、原hash漂移、seal/原子checkpoint故障、晚到writer、取消、截止时间与上限耗尽都须负例；增补测试覆盖全已有零新增、已有E/F缺S、部分AC待审、同名不同业务、跨run重复、编号竞争、原件字节保持与部分写入对账。新源代码及真实平台运行完成前只记设计准入，不将上述合同当已实现强制保证。

<a id="cr151"></a>
## CR-151 多轮续扫与逐项确认（2026-12-13，已授权实现）

[需求](../PRD/CR-151-多轮逆向与逐项差异确认.md)／[方案](../LLD/LLD-CR151-多轮逆向与逐项差异确认.md)。沿用项目受管目录、不可变文件与[同步批次](DB-CR032-同步基线与语义追踪.md)。正式接纳新增项目内的 SQLite 对照／决定／计划／目标日志，由 `reverse_reconcile_store::ensure_schema` 在现有应用库内按需建立；旧版检查点、增补计划及其只增不改约束保持原义。本节仅数据设计，无界面或滚动区域。

新版本按项目、规范根目录和分支隔离。以下记录分开保存，均绑定格式版本、受管相对路径和 SHA-256，原子发布，索引可从已核回执重建。

| 记录 | 身份、有效范围与更新条件 |
| --- | --- |
| 来源检查点 | 每轮保存完整路径清单、域、依赖闭包及内容哈希（含未提交改动）、策略版本、页清单、证据坐标、未核原因和来源 Run。增补新 Run 由宿主重验权限、范围、策略、原件和全部依赖，只引用仍有效的完整事实并签发本轮回执。变更、缺页、依赖不明的范围重扫。旧租约、预算和写权不继承。已闭合域可先出待审草稿，保留全量分母。 |
| 逐项对照 | 宿主为业务锚点分配稳定映射 ID，记录实体类型、真实 E/F/S/AC 编号、父链、字段、上次逐项确认的本地值与源码行为各自的引用和摘要。标题或 Run 变化不换身份。无历史对应时基线留空，多义映射待核。旧关联查不到原件时保留映射，区分有凭据的删除、去向待核与读取失败，三者均不能直接转为新增。 |
| 提案与决定 | 以映射 ID 或新候选锚点、字段、本地与行为摘要、父链及规则版本归并相同差异。提案另存证据和原件版本。记录操作者、时间、选项及所选差异哈希。保留本地或拒绝只抑制同一差异，任一相关值变化重开。暂缓仍待审，决定不充当后续写权。 |
| 写回回执 | 按项目及确认计划哈希幂等，记录目标、预期版本、写前后哈希和真实编号。复用零写入，新增只建缺项。旧项仅按逐项确认的字段差异条件写回。有当前共同基线走 `sync_batch` 及 `sync_target_journal`，首次无共同基线走单独确认的受管接纳日志，禁止伪造基线。 |

发现阶段只见冻结源码。严格 `source-only` 不读取跨 Run 历史。提交前再验权限、源码、父链和目标版本。中断后逐目标对账，已写跳过，仍为原值且授权有效才可续写，第三方版本停为冲突。部分成功不发布共同基线。回退停用新记录，保留历史与已写原件，不自动删除或覆盖。

逐条 AC 的持久映射附于需求映射记录，绑定项目、需求身份、候选条件身份与真实本地 AC 编号。新字段默认空以兼容旧 JSON；旧组级确认只在编号或正文唯一对应时建立关联，不能按数组位置或模糊相似度推测。每次确认仅合并所选条件的源码／本地基线及映射；新建 Story 记录全部已接纳条件。写回读到的真实编号是映射依据。删除、重复编号或多义关联使相关项停在待核，不创建替代项。旧记录与正式文档不做批量重写，失败保留旧基线；停用新逻辑保留日志，不删除已写数据。
