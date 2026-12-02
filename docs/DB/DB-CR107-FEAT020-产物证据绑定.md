# DB-CR107-FEAT020：产物证据绑定

- 日期：2026-11-27。关联：[LLD](../LLD/LLD-CR107-FEAT020-产物证据与待验收门禁.md)、既有执行账本与工作包；授权见 CR-107。
- 本增量只附加交付证据，不增加第二套任务状态。原 `execution_task`、attempt/fence、work_package、obligation 为权威。

## 增量表

`execution_delivery_evidence`：id、projectId/taskId/attemptId/taskFence、bindingHash、obligationId、methodRef、outcome、evidenceHash、summary、logUri/logHash、payloadJson、createdAt。唯一键 `(projectId,taskId,bindingHash,obligationId,evidenceHash)`。内容追加不覆盖，bindingHash 包含工作包/源/计划/制品/AC/设计/消费基线/环境；旧记录不匹配新绑定即失效。payload仅证据元信息和成对资源引用，不存完整日志。

`execution_delivery_report`：id、projectId/taskId、bindingHash、reportHash、reportJson、createdAt，唯一键 `(projectId,taskId,bindingHash,reportHash)`。报告是小型结果索引，不是完整长日志或需求正文；完整日志由受管文件保存，读取复核 hash。查询同时复检当前绑定和文件，不把历史成功继续当当前通过。

`execution_delivery_command`：projectId/taskId/bindingHash/obligationId/methodRef 联合主键，state（started/passed/failed/unknown）、evidenceId、error、createdAt。先持久化 started 再进入受管命令执行器；同绑定已完成返回原证据，任一未收敛 started/unknown 阻止同任务其他绑定或义务再启动命令。日志写入、结果封存或回调失败不能删除该意图使操作重新执行；执行器异常按 unknown 保留，不从错误字符串推定命令未执行。本增量无自动对账解除入口。

回执结算补修不新增表。命令认领要求自动提交连接，避免外层事务在真实执行后回滚意图。封存日志后，同一 SQLite 事务追加 `execution_delivery_evidence` 并更新对应 `started` 意图的状态和 `evidenceId`，两者一起提交；结算失败保留原 `started` 意图，已写文件只是孤立日志。读取判断命令证据时，重新核对当前绑定、方法、状态与 `evidenceId`；历史单边记录未迁移为通过。

本服务不存用户验收签名、不改需求文档状态；技术通过返回待验收。调用方必须先验证可信 project/task、当前 attempt/fence、确认包与执行授权。证据写入与报告登记在当前连接中完成；日志先写、hash校验后登记，失败不发布有效记录。孤立未登记日志可由后续受管清理，不能触发副作用重跑。

CR107-DLV-01／06 补修不新增表。受管 worker 现有 `execution_worker_receipt.artifactJson` 附 `workspaceRevision`，包含实际基线、跟踪补丁 hash，以及每个变更路径的跟踪属性和现存文件 hash；删除保留路径并将文件项记空。交付绑定由 v1 升到 v2，历史回执和证据保留可读，缺完整变更集的旧回执不得放行。`execution_dependency.requiredArtifactKey` 仍为逻辑键；缺少可信逻辑键到具体修订的绑定时，返回阻塞，不猜测文件路径或回填数据。

## 迁移与恢复

### C107-ART-03 可信逻辑修订与消费快照增量

按本次补充协调接口，在 delivery 自有 `ensure_schema` 追加 `execution_artifact_revision`（revisionId 主键、projectId、producerTaskId、producerStoryId、artifactKey、bindingHash、payloadJson、createdAt）及 `execution_artifact_consumption`（projectId/consumerTaskId/consumerPlanHash/predecessorTaskId/artifactKey 联合主键、expectedRevision、actualRevisionId、payloadJson、createdAt）。payload 是规范身份与文件元信息：完整 DeliveryContext、源声明hash、路径、SHA-256、字节数；不保存正文或完整日志。actualRevisionId 外键指向已登记可信逻辑修订。

revisionId 为该规范绑定 JSON 的 SHA-256；只有正式源声明、当前可信 worker 封存文件、当前产物/源/attempt/fence/授权/基线和全部交付门槛通过时才登记。数据只追加，同主键不同 payload 拒绝；当前文件变化使重新核算的修订不匹配，旧行仅可作历史。消费API再次核查前置当前 succeeded 与实时交付，比较 expectedRevision，并复查消费者计划/授权后冻结实际修订；同消费主键换修订拒绝，须新计划。消费快照不代表产物已复制或消费者实际执行，后者由 FEAT-019 接线验证。

兼容：幂等建表，不从旧文件名、receipt/报告JSON或 succeeded 状态回填逻辑修订。无producer输出声明的旧依赖保持阻塞。事务只包数据库追加，不持有事务运行命令；本域不提供迁移用户数据/清理历史或自动重放接口。回退停用服务并保留两表只读历史，不删除、覆写现行执行表。

由执行域 service 的 `ensure_schema` 幂等创建；现有数据库不回填记录、不提升权限或任务。测试使用内存DB/临时文件。代码回退保留表，无删除/重写生产数据动作。本轮不执行用户数据迁移或发布。

### C107-VER-01 独立命令验证计划与授权（实现前契约）

本域 `ensure_schema` 将幂等增加 `execution_verifier_installation`（id/root/identityJson/identityHash/actorRef/createdAt/revokedAt）、`execution_verifier_plan`（planHash/projectId/taskId/bindingHash/payloadJson/createdAt）、`execution_verifier_authorization`（id/planHash/actorRef/source/createdAt/expiresAt/revokedAt）和 `execution_verifier_launch`（id/planHash/authorizationId/state/createdAt/endedAt/error/evidenceId）。安装/计划仅追加，授权撤回为单向时间戳；started 认领先提交，运行期间不持连接锁，重启恢复为 unknown，禁止重放。实际命令继续使用原 `execution_delivery_command` 和 `execution_delivery_evidence`，证据与启动/命令回执在一个结束短事务提交；任一失败回滚且 durable started 仍阻断。计划 JSON 保存精确 argv、程序/启动器/沙箱文件身份、配置与副本清单、当前 DeliveryContext 与制品绑定、具体义务和有效期，不保存凭证或日志正文。固定计划 hash 和独立用户授权均须当前有效，implementation 授权不能代替。无 UI 或共享状态机变更；回退停用服务保留所有历史，不自动清理未知意图。

C107-VER-02 的当前投影不增加或修改数据表。安装/计划/授权/启动/证据按原真实主键关联，终态 capture 仅取原已结算命令证明；缺失或损坏 proof 保持空值和原因。只读重核不写报告、任务状态或恢复账；started→unknown 仍只允许持单宿主锁的应用启动恢复。查询保留原 launch 的授权 ID，不用后来授权代替原证明。没有 verifier 附表的旧库返回空集合及当前交付错误，不为了显示页面自动建表或迁移成功。

逻辑修订的追加归显式消费冻结：`resolve_verified_artifact` 只核当前事实与已有登记的冲突，`freeze_artifact_consumption` 在消费者授权/源/正式依赖核对后登记修订及其消费快照。延迟输入复检可调用前者，实时只读查询不会因此生成新修订记录；既有登记保持 append-only 历史，不回填或删除。

### C107-VER-03：v4 结项与兼容

本次复测没有新增表、列、索引或数据迁移。私有 verifier runner 升为 `nestcraft-command-verifier-v2`，安装身份摘要包含 runner 与 verifier 版本；计划冻结同一版本。启动前版本/身份复检不匹配时拒绝运行，因此旧版计划不被静默续用，需在受信主窗口重新登记安装、冻结新计划并另行授权。历史 installation/plan/authorization/launch/evidence 只保留原值供审计，不回填为 v2 成功、不覆盖旧授权，也不自动清除 started/unknown；未知启动仍只能按既有启动恢复语义处理并禁止副作用重放。验证结果与兼容边界见[本域 v4 报告](../Test/REPORT-CR107-FEAT020-独立生产验证器-v4验证.md)。
