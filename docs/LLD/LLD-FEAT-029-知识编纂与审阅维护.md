# LLD-FEAT-029：知识编纂与审阅维护实现方案

- 关联：[CR-117](../PRD/CR-117-知识自动组织与图检索闭环.md)、[FEAT-029](../Plan/Feature/FEAT-029-知识编纂与可审阅维护.md)、STORY-125/126/127；跨特性契约：[LLD-CR117](LLD-CR117-分特性执行与接口契约.md)。后端核心/host/IPC已实现；旧版本共享lib检查与22项核心契约通过。当前purpose/schema、008 ordinal resolver及owner-origin回归修复尚未重新编译；UI与公共invoke注册仍待设计/集成负责人。

- 目标：在原件与派生索引之上增加“分析→生成候选→审阅→共同发布”的可恢复知识编纂层，生成页面可读、可搜索、可追溯且不覆盖用户手写内容。

## 1. 当前实现与影响范围

当前知识库已具备受管原件、代际canonical/FTS/Tantivy、授权与有界读取（FEAT-008工作包中统一），实体关系及证据图generation（FEAT-028），但没有候选页面、source contribution、review queue或生成页发布。现有Reader／实体三维图不作为新编纂UI的基准替代；新UI必须先在唯一原型入口补可操作稿。

允许写入：FEAT-029新增Rust编纂模块、DB迁移/测试、前端知识管理组件及其设计资源、FEAT-029文档；主代理负责公共工具注册、统一IPC和目录接线。禁止改FEAT-008 writer文件、FEAT-028 writer文件、现有Reader保存／Office／PDF预览，除非在交接契约中另行分包。

## 2. 数据模型（候选，编码前核对现有DB）

- `kb_compile_task(libraryId,taskId,status,sourceManifestHash,configHash,sourcesJson,requestKey,attempt,errorCode,createdAt,updatedAt)`：状态queued/running/cancelled/failed/ready/reviewed/published，唯一active任务约束。
- `kb_compile_candidate(libraryId,candidateId,taskId,kind,path,candidatePath,baseHash,contentHash,status,generated,modelId,ruleVersion,createdAt,updatedAt)`：kind=source-summary/entity/concept/topic/index/query/research，status=draft/conflict/accepted/rejected/fileCommitted/indexPending/published/recoveryRequired/stale；candidatePath指向库外受管staging root内相对路径。
- `kb_compile_source(candidateId,libraryId,noteId,chunkId,sourceHash,parseGeneration,locatorJson,quote,grantRevision,status)`：来源逐项复核；过期source标stale，owner列表保留stale状态并隐藏失效quote/locator；非owner读权限不扩张，访问/项目授权错误fail-close。
- `kb_review_item(libraryId,reviewId,candidateId,type,title,description,affectedJson,optionsJson,state,reason,actor,createdAt,resolvedAt)`：type=source_conflict/temporal_update/stale_source/model_uncertain/duplicate_entity/missing_page/suggestion；state=pending/accepted/rejected/retry/obsolete。
- `kb_compile_op(opId,libraryId,candidateId,action,expectedHash,idempotencyKey,resultJson,createdAt)`：接受／拒绝／重试／发布操作账本，幂等和恢复依据。

- `kb_compile_stage`仅保留库外阶段文件的path、input/output hash和token用量；`kb_compile_usage(libraryId,taskId,inputChars,outputTokens,requests)`持久累计。每次网络请求前持久计入输入/request并预留最大输出额度；只有收到可信usage才按实际用量结算，缺usage保留全额reserve，失败/取消/超时/崩溃亦保留reserve；retry/cache不能清空或重新获得预算。host config含`purpose?:string`（≤4000 scalar）和`schema?:string`（≤16000 scalar）可选字段，缺省null以兼容旧JSON，纳入fingerprint和输入预算；它们只是候选目标/结构偏好数据，不能覆盖系统安全与来源协议。

所有候选／review数据按library授权，候选页路径由SafeRoot和生成前缀限制；不能从表中直接返回未授权sourceRefs。migration幂等，关闭能力不删除原件／全文／实体旧代。

## 3. 流程与接口

1. `kb_compile_start(libraryId, requestId, selection)`：selection项仅为稳定`{noteId,ordinal}`；host用当前active canonical body ordinal解析物理chunkKey，再调用FEAT-008 canonical source adapter；无活动代、ordinal缺失或来源不匹配统一fail-close，不让前端提交物理chunkKey。任务锁定当前稳定manifest/source identity及模型配置/正文同意/预算。
2. `compile_analyze(taskId)`：按canonical chunk分批结构化分析实体、概念、连接、冲突、页面建议；缓存key含chunk hash、model/rule/config，不保存思维过程。
3. `compile_generate(taskId)`：以分析和受检source context生成FILE候选与REVIEW块；每次写临时候选，验证frontmatter、路径、sourceRefs、容量、禁止绝对路径，避免直接覆盖。
4. `compile_preview(candidateId)`：返回有界diff、来源引文、baseHash/currentHash和状态；用户编辑基线变更则conflict。
5. `compile_review_action(reviewId/action)`：动作幂等，接受／拒绝／重试／合并／拆分只写审阅账本；接受生成页前复检所有source、授权和目标expectedHash。
6. `compile_publish(candidateId)`：候选/阶段缓存/发布临时文件均位于库外 `data/index/compile/<libraryId>` 的host绝对受管root，不能被普通扫描提前索引。用户显式接受后，复用现有SafeRoot受管CAS保存普通库内 `generated/<kind>/*.md`，journal记录fileCommitted/indexPending，再以同owner window调用统一snapshot `kb_index_start` / `kb_index_status`；只有completed且文件/来源仍受检才记录published。索引失败/未知保留recoveryRequired，不宣称FS/DB/index原子；旧published文件若被CAS改写，旧索引证据source hash验证必须fail-close，不能以旧正文继续当前事实。未published候选不得提供给AI作为当前编纂事实。隔离trait JournalPublisher保留仅测试事务幂等，不作为生产指针/正文权威。生产journal使用持久 `indexAttempt/indexRequestId`；显式恢复递增attempt后新建snapshot请求，已发布状态查询仍执行当前snapshot、source fence、来源和文件hash复核。来源SourceRef沿用既有字段但采用稳定canonical identity：`id=csrc1:<hex(library)>:<hex(note)>:<ordinal>`、`chunk_id=<ordinal>`、`parse_generation=canonical-v1:<sha256>`；ordinal来自当前active body块，物理chunkKey/parseGeneration不进入身份，索引重建不应使未改来源误判stale。
7. `compile_cancel/resume/list`：取消不清旧发布，重启从task checkpoint继续；状态与实际文件对账，未知结果不重复覆盖。

用户显式保存回答／研究结果进入candidate kind=query/research，标`generated=true`，不作为原始source重新编纂；研究结果可直接搜索但应避免递归入库。FEAT-028的canonical候选由Review处理，不自动发布为事实。

## 4. AI、权限与安全

- 发送正文前复检库启用、project grant/owner consent、配置和预算；任何错误不返回正文或未授权统计。模型请求失败不自动降级为“有候选”。
- 生成页中的内容视为派生知识，引用必须指向source revision/hash/locator；模型生成文字与原文引文分离显示。相近边／模型候选／结构边不伪装成来源事实。
- 外部网页／工具内容标`trust=external`，优先级低，不能循环提升来源可信度。路径穿越、symlink/reparse、超限ZIP/文本和异常frontmatter fail-closed。

## 5. UI准入和设计

先完成UI-CR117：知识库管理新增“编纂”入口，不改变Reader默认阅读／编辑；页面包括任务列表、候选预览diff、来源证据抽屉、Review队列、冲突状态、发布确认、错误／取消／空态／无权限、研究回写表单。视觉沿现有NestCraft工作台tokens，不复制外部产品；使用 `dammyjay93/interface-design` 的层级/状态/可访问性原则。

滚动义务：UI-SCROLL-001／UI-CR049-v1／700ms；候选列表、diff正文、证据、review、配置、研究表单分别验证静止隐藏、实际滚动显示、连续重置、停止隐藏、嵌套隔离和草稿／选中／焦点保持；1440/900/390浅深配对。没有成对证据不得标UI通过。

## 6. 验证、回退和未决

- 隔离合成中文资料：同源重复、跨文档同实体、同名异义、冲突版本、删除／撤权、用户手写冲突、模型失败、取消重启、研究生成循环。
- 必测：编纂幂等、旧发布保留、hash冲突、source stale、权限零泄露、JSON／文件预算、生成页索引可搜、接受／拒绝审阅可恢复。
- 质量A/B单独冻结问题集，比较关键词／向量／图扩展与编纂候选引用支持，不以模型单测替代真实语义质量。
- 回退：停用compile工具和UI，保留原件、旧索引、实体旧代及候选账本；不删除用户页，不恢复SQLite覆盖新写入。
## 7. 当前验证状态

### CR-129 当前任务的自动发布（早期方案，已替代）

本节保留早期实施记录。现行方案改用 [LLD-CR129](LLD-CR129-知识库管理与三维图谱方案.md) 的宿主项目工具、库外暂存与单个新页面的快照提交；旧多候选项目自动发布分支拒绝进入。正式验证见 [REPORT-CR129-FEAT029](../Test/REPORT-CR129-FEAT029-自动发布验证.md)。

2026-12-02 用户已授权编码；本独立执行上下文只处理 FEAT-029。现有编纂是主窗口所有者显式启动的操作，配置、来源清单及正文发送同意由该操作固定；现有 API 未绑定项目 ID。项目 AI 的普通知识写入已经走 `kb_permissions` 的宿主绑定项目和独立写授权。不得从“库里存在写授权”猜测此次编纂属于哪个项目。

本次可独立实现的范围：只对本版本新建、由所有者显式启动并登记自动发布上下文的任务，生成后直接执行既有来源与目标校验、文件 CAS、共同索引和回执确认，移除该轮候选的人工接受门。自动发布账本绑定任务、来源和所有者，不调用人工 `accept` 动作；已有候选、旧任务重试和生成回答提交不自动加入。仅一个任务的候选可进入此流程，每条来源仍有效且没有冲突才执行；失败记录确切原因，候选不冒充发布成功。

外发请求继续沿用已保存模型、显式正文发送同意、来源清单与累计预算。该改动不主动发起全库编纂、不自动挑选项目、不把所有者授权转成项目 AI 写授权。无人值守编纂的触发方式、模型配置的可达入口和对应项目绑定仍须由协调层确定；不能以后台发布管道实现替代该缺口的验收。

数据增量仅为 `kb_compile_host_auto`：`libraryId + taskId` 唯一，绑定 `ownerLabel + actor` 和本次任务的候选 IDs，状态用于后台结果/错误记录。迁移不为任何旧任务登记自动模式。UI 不新增可见控件，UI-SCROLL-001 对本后端范围不适用，原界面滚动义务由入口与图谱执行包验证。

- 已验证（对应旧代码版本）：`cargo +1.95.0 check --manifest-path src-tauri/Cargo.toml --lib`，job `pwsh-ab332351036947d6` exit 0；`cargo +1.95.0 test --manifest-path src-tauri/Cargo.toml --test kb_compile_contract -- --nocapture`，job `pwsh-11a0148325cc42b7` exit 0，22 passed/0 failed。
- 后续未验证代码：Config的可选`purpose/schema`、selection改用FEAT-008 `canonical_chunk_key_by_ordinal`、owner URL单测修复；已补回归用例，等待FEAT-008释放共享Cargo窗口。
- host journal四项合成测试位于`src-tauri/tests/kb_compile_host_contract.rs`，正式命令：`cargo +1.95.0 test --manifest-path src-tauri/Cargo.toml --test kb_compile_host_contract -- --nocapture`。该测试依赖`commands::knowledge::{compile,compile_host,snapshot}`公共模块，不依赖`tauri::generate_handler!`注册；窗口驱动IPC/真实provider则需要主代理将全部IPC导出接入invoke handler后做独立集成验证。
- 未执行：UI/视觉/滚动条，真实provider/付费请求，真实用户库迁移，exe发布与用户验收。

