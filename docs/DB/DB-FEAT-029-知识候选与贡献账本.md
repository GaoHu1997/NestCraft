# DB-FEAT-029：知识候选与贡献账本

- 关联：[FEAT-029](../Plan/Feature/FEAT-029-知识编纂与可审阅维护.md)、[CR-117](../PRD/CR-117-知识自动组织与图检索闭环.md)、[LLD-FEAT-029](../LLD/LLD-FEAT-029-知识编纂与审阅维护.md)。本设计采用受管SQLite账本+库外staging；host主代理负责生产公共注册与配置持久化接线。
- 原件与统一索引仍由FEAT-008权威；本Feature只存候选、来源、审阅、用量和发布对账记录。

## 1. 逻辑对象与迁移

| 对象 | 关键字段 | 约束 |
| --- | --- | --- |
| compile task | libraryId/taskId、status、sourceManifestHash、configHash、sourcesJson、requestKey、attempt/error | 同库活动任务唯一；取消/失败可恢复；不能回收published；预算累计不可因retry清零 |
| compile candidate | candidateId、taskId、kind、generatedPath、candidatePath、baseHash/contentHash、status、model/rule | candidatePath为host staging root下相对path；状态draft/conflict/accepted/rejected/fileCommitted/indexPending/published/recoveryRequired/stale |
| candidate source | candidateId、libraryId、noteId、chunkId、sourceHash、parseGeneration、locatorJson、quote、grantRevision、status | 多来源逐条状态；源变/撤权标stale；AI只消费当前支持证据 |
| review item | reviewId、candidateId、type、title/description、state、actor/reason | 类型区分source conflict、temporal update、stale source、model uncertain、duplicate、missing page与suggestion；动作可审计 |
| compile op | opId、candidateId、action、expectedHash、idempotencyKey、result | accept/reject/retry/publish幂等 |
| compile stage | libraryId/taskId/stage/inputHash/outputPath/outputHash/tokens | 输出正文放库外 `data/index/compile/<libraryId>/stages/<task>/`，DB不另存正文 |
| compile usage | libraryId/taskId/inputChars/outputTokens/requests | 发出前持久扣输入与请求次数并预留output allowance；只有收到可信usage才按实际token结算，缺usage/错误/取消/未知保留预留；缓存命中不重复扣模型调用，但task累计已用额度不重置 |
| host publication journal | libraryId/operationId/candidateId/ownerLabel/path/contentHash/state/indexTaskId/indexAttempt/indexRequestId/receipt/errorCode | state=saving/fileCommitted/indexStarting/indexPending/published/recoveryRequired；失败或未知索引必须新attempt显式恢复；文件已保存不代表已发布 |

所有候选/Review数据含libraryId并校验host owner/read capability。owner可见candidate stale状态；失效来源的quote/locator隐藏，其他有效来源可显示；来源授权被撤销时项目访问仍fail-close。schema迁移幂等，候选状态不改变原件/旧index写权限。

## 2. 文件、索引与事实边界

- 候选、阶段缓存、发布临时文件均位于库外host提供的绝对受管root `data/index/compile/<libraryId>`，普通知识扫描器不会枚举它们。模型不能决定staging root。
- 用户显式accept后，通过现有受管SafeRoot的普通Markdown CAS保存器写库内 `generated/<kind>/*.md`；拒绝覆盖manual edits。最终文件保持普通Markdown和generated provenance，不建立另一份compile_page active body pointer。
- 文件CAS与snapshot是跨文件系统/SQLite的分步流程，不宣称原子：journal先记录saving；CAS成功为fileCommitted；调用现有统一snapshot start后为indexPending；只有status phase=completed、coverage完整、任务owner/library一致且来源/文件hash再次验证成功后才published。任何失败/结果未知进入recoveryRequired。
- 文件变化前先让旧source fence失效；若CAS/index中断，旧快照不能被当作当前证据。恢复按journal和现snapshot task状态继续，不扫描猜测成功，不重复覆盖。
- 未published候选不提供给AI作为当前编纂事实。FEAT-008普通扫描manifest排除generated内容作为原始来源；生成页的索引采用FEAT-008显式published/generated纳入语义。

## 3. 权限与生命周期

- 模型只返回analysis/FILE/REVIEW结构，不可提交actor或owner权限。读授权与owner capability区分；host从当前会话owner capability导入。
- 发模型请求前复核库启用、正文同意、provider/model配置和持久预算；每次请求前扣max reservation，网络失败、取消及无usage响应均不恢复额度。明确usage只可将reserve结算为更小的实际token值。
- 研究/回答显式提交后标generated；不得重新成为原始来源。FEAT-028 canonical merge/split/revoke只走其owner动作服务，本表不写canonical表。
- reject保留候选/审阅账本。撤权、源hash/parse generation变化会使相关candidate stale；正文不得通过list/preview泄漏失效source quote。

## 4. 迁移、恢复与验证

新增表使用`CREATE IF NOT EXISTS`、外键、唯一幂等索引及必要的stage hash兼容迁移。库外stage文件不可自动删除仍被journal引用的项。启动恢复把遗留running任务记failed/interrupted并要求明确retry；发布恢复先核验目标文件hash和snapshot task，不可推断索引成功。

## 5. host配置与验证状态

## CR-129 项目派生知识自动发布增量

`kb_compile_project` 是新的单成果队列。`operationId` 主键，`projectId + libraryId + digest` 唯一；绑定授权版本、目标路径、库外暂存路径、内容 SHA-256、当前来源清单、快照 taskId、状态和回执。状态为 queued/building/published/failed。来源由已绑定项目的 canonical 来源适配器取得，必须携带读到的 sourceHash；generated 不能成为来源。新工具仅创建 `generated/topic/<operationId>.md`，不得覆盖已有目标。

全文快照通过该 taskId 读取暂存覆盖，不改现行活动代；最后的激活事务内复核授权版本和来源原件，保存新文件，同时更新快照指针与发布回执。任何正常失败回滚数据库并删除刚创建且哈希一致的目标；重启时中断快照触发队列恢复，检查并删除该任务新建的未发布文件。不存在文件与 SQLite 的跨介质原子提交承诺：进程断电后在恢复运行前可能留有新文件，恢复依据账本清理；从不删除或覆盖历史原件。旧候选、审阅记录和人工发布账本无迁移，新增表幂等创建。

`kb_compile_host_config(libraryId,configJson)`存储`purpose?:string|null`与`schema?:string|null`偏好字段；旧配置缺字段时默认为`null`。purpose最多4000、schema最多16000 Unicode scalar，拒绝NUL；两字段参加配置fingerprint和模型输入预算，作为普通preferences数据传递，不能覆盖系统安全/来源协议。

已验证：共享库检查`pwsh-ab332351036947d6` exit 0；旧配置/新字段定向回归计划加入，但尚未在最新代码执行。未验证：host publication journal真实文件/snapshot集成四项测试，命令为`cargo +1.95.0 test --manifest-path src-tauri/Cargo.toml --test kb_compile_host_contract -- --nocapture`；需等FEAT-008稳定canonical来源验证与共享Cargo窗口可用后执行。此前22项核心契约通过不覆盖当前ordinal resolver及purpose/schema变更。

