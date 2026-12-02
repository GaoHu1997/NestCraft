# DB-CR111-FEAT017：部署派发账本

- 归属[STORY-007 CR111](../Plan/Story/STORY-007-运维审批与设置闭环.md#cr-111软件部署的一次审批与派发)，方案[LLD](../LLD/LLD-CR111-FEAT017-部署审批与一次派发.md)。2026-11-29，状态设计中，未迁移真实数据库。
- 复用`tool_approval`的原决定、冻结目标、scope、executorEpoch与派发前60秒期限；新表仅审批与016唯一job关联，不复制部署阶段/日志。

## 新表与约束

`server_deployment_approval_dispatch`：

| 字段 | 类型与约束 | 含义 |
| --- | --- | --- |
| approvalId | TEXT PRIMARY KEY，引用tool_approval.id | 原申请，不接受模型自建 |
| planId | TEXT NOT NULL UNIQUE | 016不可变计划，一次审批派发 |
| projectId/sessionId/hostId | TEXT NOT NULL | 从原scope和冻结目标导出，查询必须复核 |
| manifestHash/targetHash | TEXT NOT NULL | 服务器域64位小写hex，含完整冻结身份 |
| planRevision | INTEGER NOT NULL CHECK>=1 | 不能自动升级旧审批计划 |
| executorEpoch | TEXT NOT NULL | 内部认领能力，不出UI/AI日志 |
| phase | TEXT CHECK IN claimed/reserved/dispatched/unknown | 审批交接事实，不是部署阶段 |
| jobId/remoteRunId | TEXT UNIQUE，可空且同空同非空 | 016在首次远端I/O前预分配；绑定后不可换 |
| issuedAt/deadlineAt | INTEGER NOT NULL | 不透明ticket发放和min(claim期限,发放+20秒) |
| handoffCompletedAt | INTEGER NULL | 审批有界交接完成，不代表部署完成 |
| receiptJson | TEXT NULL，UTF-8≤16KiB | 严格typed安全收据，无脚本/凭据/日志正文 |
| revision | INTEGER NOT NULL DEFAULT0 CHECK>=0 | 本地CAS，所有更新递增 |

索引：`(projectId,sessionId,approvalId)`与`(phase,deadlineAt)`。job/run/plan不可由任意外部JSON覆盖。引用检查与新表迁移在同一连接启用；旧实例缺FK设置时服务仍显式核tool_approval和016 job关联，不依赖外键代权限。

## 事务与恢复

1. `issue`短事务二次核原claim/status=executing、decision=approved、未发出、scope/目标/工具/operation hash；插唯一claimed及原dispatchedAt门禁。竞争失败不返回ticket，不I/O。
2. `bind_job`与016创建job同数据库短事务，核request/plan/target/manifest/revision并写唯一job/run，phase→reserved；第二次相同绑定可读回，异绑定冲突。没有持久绑定不得远端写入。
3. ack后`settle`核原epoch/phase/唯一job/run及typed收据，tool_approval.status→dispatched、note和关联phase同事务提交。仅记录一次派发，业务completed=false。
4. 时限/重启/ack异常使仍claimed/reserved进入unknown，保留已有job/run。tool_approval原expire也只转unknown；下次读两表收敛为未知，不重建ticket、job或发送。晚收据不得覆盖unknown。
5. 发行ticket之前明确失败仍走原审批failed且不新建派发账本；发行ticket后任何未能严格结算的错误都保守unknown，保留已知job/run，不见Err即断言未执行。当前方案不定义未实际写入的failed-before-dispatch阶段。
6. 派发后的撤权保留dispatched事实，不删除关联或偷偷cancel远端。当前查询权限失败不返回跨域job详情；重新授权也不能重发原申请。

查询只输出当前有权的plan/job/run/hash和安全状态，无executorEpoch/凭据修订散列。完整业务stage由016查询提供；审批unknown恢复只读原job，不直接把批准结果改业务成功。

本域迁移同时建立session UPDATE/DELETE失效触发器：进入readonly/plan、改变projectId/serverId或删除session时，在权限变更同事务将软件部署pending转invalidated，ticket已发行的executing转unknown，claimed/reserved账本转unknown并递增revision；不修改dispatched和普通命令。恢复权限不恢复旧申请。原host/tool失效入口继续核查；恢复SQL显式关联`a.id=d.approvalId AND a.executorEpoch=d.executorEpoch`，避免子查询同名列误判。

## 迁移、兼容与回退

只新增表/索引，幂等检查，不改旧SSH/静态发布/旧approved历史。升级前备份，使用临时SQLite验证空库/存量/重复迁移、唯一约束、跨连接CAS和崩溃恢复。不对真实用户数据库做本阶段试验。

旧客户端不认识software-deployment或dispatched时fail closed，不借通用SSH执行marker。运行中不回退旧写入器；必要停止新派发、导出只读事实并向前修复，保留unknown和实际远端run，禁止删表伪装未执行。没有新增秘密持久化。

实际验证仅为提案SQL在Node SQLite内存库运行：幂等、唯一/成对绑定、20秒期限、16KiB、严格收据关联查询、超时/迟到、替换epoch、长job不改dispatched、撤权恢复/重绑定/删除与旧命令兼容；不是Rust迁移/并发CAS通过。未运行真实数据库或软件，详见[提案核查](../Test/REPORT-CR111-FEAT017-部署审批源提案核查.md)。

## v2同计划pending去重与范围读取（2026-11-29）

复用tool_approval，增加仅software-deployment且status=pending的partial UNIQUE expression index：projectId/sessionId/hostId、operationJson.planId、operationJson.manifestHash、targetHash。创建入口在BEGIN IMMEDIATE内核当前scope/模式/目标/manifest原字节，先expire本scope旧pending，再INSERT ON CONFLICT DO NOTHING并精确读回原申请；返回值不会刷新createdAt/TTL/决定/原字节。拒绝/过期后索引释放，可新申请；executing、曾dispatch/unknown或dispatch ledger已有plan时拒绝创建，不能借新requestId重放。既存重复软件pending不静默删除，索引迁移冲突fail closed由根处理；本v1尚未正式应用，无生产增量迁移。

manifest.target为完整target去credentialRevision的安全对象；manifest.targetHash及tool_approval.targetHash均为完整target的canonical SHA256，不能互换。根project/session/host也必须逐项匹配。view先核原approval持久scope与ledger一致，再按job/run/approval/plan/project/session/host/target/hash全关联读取本地state；输出requestId/projectId/sessionId用于只读定位，无客户端scope覆写、无epoch/credentialRevision。

真实SQLite并发验证仅执行提案抽取的SQL，不代表Rusqlite入口已运行；Rust并发用例随完整测试目标交根首次编译执行。
