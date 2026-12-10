# DB-CR107-FEAT017：审批执行事实

## CR-141：原轮与工具调用绑定（2026-12-07）

用户「授权修复」，FEAT-017／STORY-007 AC-CR141-017-01。`tool_approval` 新增可空 `sourceTurnId TEXT`、`sourceToolCallId TEXT`，可信平台调用在创建冻结提案的同一事务中保存来源。读取已创建提案的等待器复核这些来源，旧入口仍可为本轮刚提交的真实申请绑定一次。[正式工作包](../LLD/WP-CR141-正式修复与集成.md)／[本域记录](../Test/REPORT-CR141-F017.md)。

同时匹配projectId／sessionId／requestId，首次只填空值；相同绑定幂等，不同turn／toolCall不得替换。本等待器仅消费operationJson为空的SSH命令审批，部署及其他受管操作继续使用各自派发／作业契约。绑定／取消采用IMMEDIATE事务，避免并发批准写入造成读后写升级失败。旧审批两列NULL，不推断／批量回填历史。绑定不授执行权，执行仍走原冻结目标与pending→executing CAS。停止只取消pending或未dispatched的executing；已派发不改成未执行。

全局队列的 `approvalRoute` 从持久来源字段派生。带会话原轮来源的命令要求当前宿主仍等待同一项目、会话、轮次、工具调用和请求，审批认领及最终发出前都核对活跃等待和取消信号。宿主等待仅存内存，重启后的旧来源记录只可核对原结果。控制通道异常与用户停止各自记录，通知确实未送达时把仍待审的原申请结为失效，执行结果未知仍保留原执行事实。

CLI 原调用在审批决定及最终派发时，同时复核宿主冻结的父／子授权；最后一次活跃与授权检查和 `dispatchedAt` 的一次写入处于同一 `IMMEDIATE` 事务。可信原调用的取消读守卫覆盖同步决定及派发事务 COMMIT，取消先完成则不写迟到决定或派发，决定／派发先完成则保留其事实；不在网络执行或 await 中持守卫。取消原因沿用现有 `note` JSON，不加列：未派发的取消记 `reason=parent-stopped|cli-request-cancelled|cli-connection-lost|cli-run-ended|cli-child-stopped`，分别表示父会话停止、原工具调用取消、CLI 连接失效、CLI 原轮结束和 CLI 子运行停止。该值只由宿主提供，迟到取消不能覆盖已有终态原因。已派发时不把执行事实改为取消，等待返回值及原 Channel 的 `cancelReason` 只说明为何结束本地等待，后续仍可保存真实执行结果。`status=executing` 且已有 `dispatchedAt` 时，结果尚未取得，`executed=null`，不得返回 false。[本次门禁与验证](../Test/REPORT-CR141-F017.md#45-cli-原轮权限在服务器最终派发时复核)。

采用原PRAGMA检查后幂等ADD COLUMN，测试只用临时库，不迁移真实便携数据。旧程序可忽略可空列，但降级前须停止本轮等待及审批执行，两个版本不得并行消费同一审批。无需新增执行表、索引或秘密字段。

## 原审批事实设计

- 关联：[LLD](../LLD/LLD-CR107-FEAT017-一次审批与冻结目标.md)、STORY-007 CR107；状态：设计就绪、待实施验证。
- 权威：复用SQLite `tool_approval`，记录批准决定、冻结目标和实际执行结果；SSH连接不是审批事实来源。

新增可空列：`targetJson TEXT`（内部主机tuple/指纹/凭据修订，不含秘密）、`targetHash TEXT`、`commandHash TEXT`、`decision TEXT`、`executorEpoch TEXT`、`startedAt INTEGER`、`deadlineAt INTEGER`、`completedAt INTEGER`。旧记录可读但无快照pending不得执行。索引status/createdAt沿用，deadlineAt辅助过期执行回收。status是执行事实，不用approved代表成功。

一次认领通过 `UPDATE ... WHERE id=? AND status='pending' AND targetHash=? AND commandHash=? AND createdAt>=?` 的受影响行数判定，只有1可进入执行；finalize还需匹配executorEpoch/status=executing。状态改变和note保存同一语句。并发失败不再执行。pending TTL 10分钟；执行硬期限60秒（连接10秒+命令30秒+收尾余量），超过期限未知，不自动复位pending。

幂等PRAGMA table_info迁移；全程参数化SQL，不覆写旧approved历史。回退前停止执行、备份DB及只读导出；新状态不与旧写入器混用。验证使用临时SQLite，覆盖迁移幂等、CAS、期限、终态、目标/命令hash变化；真实用户DB未操作。

续接新增可空列 `dispatchedAt INTEGER`（可信发送门禁时间）、`operationJson TEXT`（经校验的受管manifest快照）、`projectId TEXT`、`sessionId TEXT`（AI申请不可移交的可信检索域）。旧无scope审批不能经AI查询。`server_operation_epoch(hostId PRIMARY KEY,epoch INTEGER NOT NULL)`持久标记断开/撤销边界，与审批失效在同事务更新。发出前已认领审批可失效；已发出后不确定终态保持unknown，迟到完成不能覆盖。真实跨进程执行和宿主恢复测试以报告覆盖为准。
