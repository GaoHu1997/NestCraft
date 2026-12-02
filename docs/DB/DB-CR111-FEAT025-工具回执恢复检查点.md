# DB-CR111-FEAT025：工具回执恢复检查点

- 2026-12-01，FEAT-025／STORY-090／CR111-025-RECEIPT-01～06。
- 配套 [LLD](../LLD/LLD-CR111-FEAT025-终态回执与中断恢复.md)，复用原 platform_operation、message 与 session_context_turn，不变更业务数据库。

## 新增实体

`platform_turn_checkpoint`：主键 `(sessionId,turnId)`；sessionId 引用 session ON DELETE CASCADE；turnId 引用 message ON DELETE CASCADE。应用层核对该 message 的 role=user 及 sessionId，不允许 AI 设置恢复身份。

| 字段 | 约束／含义 |
| --- | --- |
| scopeHash | TEXT NOT NULL，本工具提交时宿主来源 stamp；仅当前 stamp 或可信已核验转换链可恢复 |
| userHash | TEXT NOT NULL，原 user 的 id／session／content／refsJson／metaJson hash，阻止中断后用户输入漂移 |
| transcriptJson | TEXT NOT NULL，当前 turn 的协议消息快照，精确原结果；不含 system／第二个 user |
| receiptJson | TEXT NOT NULL，本轮已提交工具结果列表，绑定 callId／tool／规范参数 hash／state／result／isError；历史 resultRef 以原 bytes 替换 |
| checkpointHash | TEXT NOT NULL，上述字段和 session／turn 的稳定 hash，用于损坏检测，非授权签名 |
| createdAt / updatedAt | INTEGER NOT NULL，首建／最新提交时间，不作为权限依据 |

每次工具终态和最新检查点在同一事务更新；旧终态不 UPDATE 成新事实。恢复完成通过原 session_context_turn 是否存在判断，不为同一快照创建第二套历史。恢复验证快照、原用户、原 ledger 及 scope 后，同事务插入工具展示 message 和完整 transcript；任一失败全部回滚。

## 迁移与回退

CREATE TABLE IF NOT EXISTS 幂等创建，不用忽略 ALTER 错误，没有已有列改写。旧 platform_operation 行保留；成功终态却无 transcript／检查点的旧孤儿行不能猜出原结果，阻止副作用自动重放。有正式 transcript 的旧终态继续正常。

本地备份后执行 additive 创建；测试旧schema、重复迁移、检查点事务中失败、级联删除和恢复幂等。回退保留全部表／行，不 DROP 或倒写已确认结果；旧版不可安全继续尚未恢复会话，应保留备份另起会话。个人／生产库迁移未在本包执行。

回执隐私与会话相同，包含工具参数／结果／路径，不写普通日志、不上传；测试只使用 D 盘合成 fixture 和不可执行凭据占位。

## 2026-12-02 已接受轮次生命周期增量设计

STORY-090／CR111-025-TURN-01～07；设计中，尚未迁移或改软件。新增 `platform_turn_lifecycle`，不改既有checkpoint/operation的结果含义。

| 字段 | 类型与约束／含义 |
| --- | --- |
| sessionId | TEXT NOT NULL，session外键，ON DELETE CASCADE |
| turnId | TEXT NOT NULL，原user message外键，ON DELETE CASCADE；与sessionId组成主键，应用核role=user及归属 |
| state | TEXT NOT NULL CHECK IN accepted/completed/interrupted；accepted涵盖整段运行期 |
| ownerEpoch | TEXT NOT NULL，宿主进程每次启动随机生成的身份，不用PID或时间；AI无写入入口 |
| scopeHash | TEXT NOT NULL，接受时宿主来源stamp；恢复授权仍核现行可信转换链，不能只凭该值授权 |
| inputHash | TEXT NOT NULL，原user身份/session/content/refs及受管来源标记的稳定hash；明确排除后续权威统计元数据，避免合法stats写入被误判输入漂移 |
| reason | TEXT NOT NULL DEFAULT ''；仅宿主已知安全原因，例如process-exit或run-aborted；不含异常原文/凭据 |
| createdAt / updatedAt | INTEGER NOT NULL；记录时序，不作权限或进程存活依据 |

索引 `(sessionId,state)` 用于有限会话读取及中断收敛。无需保存第二份user正文、模型内容或凭据；原记录在message/checkpoint保留。中断提示由只读消息投影生成稳定ID，不能插入原组改变已保存transcript的sourceHash。

接受事务原子写user及accepted；成功最终事务原子写assistant/统计/transcript并关闭completed；已知错误/停止路径在保存可见部分结果的同一事务内关闭为interrupted。恢复只将旧epoch的accepted一次改interrupted，已completed不回退，已interrupted不重复。当前epoch的活跃行在消息读取中不变；当前运行已明确异常终止时由宿主终止路径关闭。已有checkpoint只读对账和生命周期收敛按固定顺序并保留所有未知副作用。当前实现的源检查和定向测试编译通过，跨进程运行验证受 Windows `STATUS_ENTRYPOINT_NOT_FOUND` 阻塞。

迁移使用CREATE TABLE/INDEX IF NOT EXISTS，失败传播且不忽略SQL错误；旧历史不猜补状态，重复迁移无改写。新表可以随message/session级联删除，测试FK打开时无孤儿。回退保留新表与原行，不删除恢复事实；备份、恢复及兼容路径见LLD本增量。仅隔离测试库执行，个人/生产库未迁移。
