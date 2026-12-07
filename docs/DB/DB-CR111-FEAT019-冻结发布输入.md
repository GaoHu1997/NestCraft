# DB-CR111-FEAT019：冻结发布输入

2026-11-29设计中、未真实迁移；[Story124](../Plan/Story/STORY-141-跨批次与跨特性前置产物消费.md)／[CONSUMPTION-CONTRACT-2](../LLD/LLD-CR111-FEAT019-跨批次与跨特性前置消费.md)。复用[DB-FEAT019](DB-FEAT-019-任务执行数据设计.md)；发布/实际消费归属[DB-FEAT020](DB-CR111-FEAT020-产物发布与冻结消费.md)。

## 增量（拟实施）

execution_published_input_selection：PK(projectId,batchId,successorStoryId,predecessorStoryId,artifactKey)；publicationId/publicationHash/expectedRevision/producerFeatureId/sourceDeclarationHash/selectionHash/payloadJson/createdAt NOT NULL；historicalAcknowledged INTEGER CHECK(0,1)。batch/发布FK及服务双项目核验；consumer在本批execute、producer由完整源唯一解析。一键一版、全部payload不可原地改。索引(projectId,batchId)、(projectId,successorStoryId,createdAt)、(projectId,publicationId)。查询必须可信project，不因hash相同跨项目。

batch.dependencyManifestJson显式schemaVersion2，含全live+published，selectionHash入包preview/hash/plan/最终参数hash；旧无版本按v1。worker_receipt.dependencyJson为安装联合manifest，全consumer attempt/fence/plan/来源身份。020消费表在授权冻结后写，不替代准备selection。

建批短事务同写batch/tasks/live edges/selection/manifest/request digest，失败回滚无半包；CAS复制不持全局DB锁。原request同digest回原事实、异payload拒绝。正文/凭据/producer绝对root/长日志不入DB。撤销不删selection，只持久consumer停止/unknown原因。

## 迁移与回退

既有一致SQLite备份入口→幂等ensure_schema建表索引→空新表保旧v1→旧/新/重复/失败测试。不打开真实库、不用旧succeeded回填publication。回退停publishedRevision任务、保新表/对象只读；未知v2不能退成无依赖，旧无依赖收据精确兼容。

## CT-111-01契约具体化

publicationHash/expectedRevision等保留020的`sha256:`加64位小写hex，服务验证格式、域及完整身份，不强转大小写生成新身份。payloadJson保存权威FrozenPublishedInput/selection；sourceCurrency与archiveIntegrity来自020当前核验，不写死同一status。原工作树已清理但封存完整的历史快照可经明确确认消费；不把该源时效情形误记对象unavailable。没有新的本域持久状态/迁移变化。

## 隔离目标的持久化映射（待根验证）

`execution_published_input_batch_binding` 以 `(projectId,batchId)` 唯一关联完整 selection hash/payload、内容包 hash、packageId/revision。选择表 `selectionHash` 是 successor 的集合 hash；包保存整个批次选择 hash，两者不可互换。发布 FK 使用 `(projectId,publicationId)`。020 初始化先于派发事务；选择及包绑定与 batch/task/live 写入同一派发事务。旧数据库没有这些表时，读旧包和旧回执不创建发布 CAS。新安装收据的 `binding.authorizationId` 固定原用户授权；没有 v2 安装收据时，有发布冻结事实的任务不能降级为无依赖。未执行备份、重复迁移、回退、真实数据库或整链用例。
