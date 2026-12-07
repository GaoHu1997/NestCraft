# DB-CR111-FEAT020：产物发布与冻结消费

- 日期2026-11-29；设计中、未迁移真实数据库。归属[STORY123](../Plan/Story/STORY-140-跨批次产物发布与持久复用.md)，契约[LLD PUB-CONTRACT-2](../LLD/LLD-CR111-FEAT020-产物发布与持久复用.md#2-冻结领域契约-pub-contract-2)。
- SQLite沿用应用连接与本域ensure_schema；现有`execution_artifact_revision`和同批消费表保持原义。不得凭旧succeeded自动回填发布。

## 表与约束（拟实施）

| 表 | 字段与约束 |
| --- | --- |
| execution_artifact_publication | publicationId TEXT PK；projectId、producerFeatureId/batchId/storyId/taskId、artifactKey、revisionId、publicationHash、archiveManifestHash、requestId、requestDigest、payloadJson、createdAt均NOT NULL。UNIQUE(projectId,requestId)，同ID异payload拒绝；payload仅有界身份/摘要，不含正文/凭据/调用方路径。 |
| execution_artifact_publication_file | publicationId/projectId/fileId联合归属；role限定artifact/sourceProof/verificationProof/finalReview；relativeUri、sha256、bytes≥0、mediaType、blobKey（受管相对键）。PK(publicationId,fileId)，UNIQUE(publicationId,role,relativeUri)并预检大小写碰撞；FK发布记录及服务双项目复核。 |
| execution_artifact_publication_event | eventId TEXT PK；projectId、publicationId FK、type published/revoked、actorRef/source/decisionRef、reason、createdAt。published只一条，revoked单向一次；服务构造可信来源，客户端不能传actorRef。 |
| execution_artifact_publication_operation | projectId/requestId联合PK；digest、kind publish/revoke、previewHash、state preparing/committed/failed/unknown、publicationId可空、errorCode、createdAt/updatedAt；taskId/artifactKey可空，仅由宿主在publish写入，供重启任务详情定位原操作。相同request只允许同payload；重启按DB/对象核验确定结果，不凭mtime猜成功。 |
| execution_published_artifact_consumption | PK(projectId,consumerTaskId,consumerPlanHash,predecessorStoryId,artifactKey)；publicationId FK、publicationHash、actualRevisionId、producerFeatureId/batchId/taskId、sourceDeclarationHash、historicalAcknowledged 0/1、consumerAuthorizationId、frozenInputHash、payloadJson、createdAt。整个冻结payload不可原地改版。 |

索引：publication(projectId,producerStoryId,artifactKey,createdAt,publicationId)、(projectId,producerFeatureId,createdAt)；event(projectId,publicationId,createdAt,eventId)；consumption(projectId,consumerTaskId,consumerPlanHash)及(publicationId,projectId)。列表稳定排序createdAt+publicationId，游标绑定项目/过滤。

读取按可信项目绑定和导出资源scope重新复核；所有FK两侧项目一致，不因hash相同跨项目读取。撤销事件即时派生状态，不删除发布、对象或消费记录。当前源核验/历史/对象损坏属于可复核派生状态，不能将上次cached current永久缓存。payload完整保留现行VerifiedArtifactRevision/DeliveryContext和源/证明/最终评审摘要；沿用`sha256:`小写hex。源目录已清理派生sourceCurrency=unverifiable/historical，封存全部可核时仍可读；unavailable限封存资源无法读取，不能因producer目录缺失直接置unavailable。

## 文件存储与事务

应用受管`execution-artifacts/<projectHash>/objects/<sha256>`，仅内部生成键；staging同卷临时目录。archive manifest有版本、规范排序和完整条目hash。包含产物、源证明、验证证明及最终评审必要资源；单文件≤64MiB、整包≤256MiB、条目≤2048。正文不塞DB、不截断证明。

复制以安全句柄核文件及祖先、拒绝symlink/reparse/junction/ADS/越界。sync_all+原子rename后重核生产源与preview，短事务提交publication/files/event及operation committed。复制期间不持全局DB锁；DB事务前孤立对象不可见且不自动删。响应未知先查原operation，不能通过再次执行producer修复发布。

## 迁移与回退

1. 用既有应用备份入口建立一致SQLite备份；不要在有活动writer时简单复制WAL数据库。
2. 本域ensure_schema事务内幂等创建新表/索引，保留旧表、旧revision与旧消费字节；新表初始空。
3. 用旧DB、新DB、重复升级、崩溃重开及事务失败夹具核验。旧记录显示“旧版记录，未发布”，不自动补可信事件。
4. 回退停用新发布/消费功能并保留新表及对象只读；含publishedRevision的新计划不交给旧程序降级执行。真实用户库迁移待软件实现和授权，不预写已执行。
5. 没有默认孤立对象清理/物理删除任务；日后另行制定保留策略，不删除仍被证据或消费引用的内容。

2026-11-29：上述SQL与Rust迁移/恢复实现在tmp提案，尚未应用到真实库。payloadJson上限4MiB；外键用联合(projectId,publicationId)，实际清单唯一(publicationId,relativeUri)，大小写由服务全清单检查。v2在四张事实表拒绝UPDATE/DELETE；v3另在INSERT冲突键上阻断REPLACE隐式删除（不要求连接开启recursive_triggers）。撤销改为显式不存在才追加，重复请求仍保留原事件；冻结已存行继续精确校验完整payload，不通过replace更新。operation表可更新以支持preparing→unknown及同事务commit；缺绑定publication的committed返回损坏，unknown只查原请求。v3独立内存SQLite实际执行结果见[验证报告](../Test/REPORT-CR111-FEAT020-产物发布源提案v3.md)，不是Rust集成或真实库迁移。

AI读取复用相同事实表及CAS，授权基于现行`session`/`project`/`capability`，无新增AI授权表、事务写入、建目录或物理删除。每次list/detail/read重读权限，保留同项目撤销元数据但拒绝新原件字节。
