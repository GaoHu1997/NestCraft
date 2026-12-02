# DB-CR107-FEAT017：审批执行事实

- 关联：[LLD](../LLD/LLD-CR107-FEAT017-一次审批与冻结目标.md)、STORY-007 CR107；状态：设计就绪、待实施验证。
- 权威：复用SQLite `tool_approval`，记录批准决定、冻结目标和实际执行结果；SSH连接不是审批事实来源。

新增可空列：`targetJson TEXT`（内部主机tuple/指纹/凭据修订，不含秘密）、`targetHash TEXT`、`commandHash TEXT`、`decision TEXT`、`executorEpoch TEXT`、`startedAt INTEGER`、`deadlineAt INTEGER`、`completedAt INTEGER`。旧记录可读但无快照pending不得执行。索引status/createdAt沿用，deadlineAt辅助过期执行回收。status是执行事实，不用approved代表成功。

一次认领通过 `UPDATE ... WHERE id=? AND status='pending' AND targetHash=? AND commandHash=? AND createdAt>=?` 的受影响行数判定，只有1可进入执行；finalize还需匹配executorEpoch/status=executing。状态改变和note保存同一语句。并发失败不再执行。pending TTL 10分钟；执行硬期限60秒（连接10秒+命令30秒+收尾余量），超过期限未知，不自动复位pending。

幂等PRAGMA table_info迁移；全程参数化SQL，不覆写旧approved历史。回退前停止执行、备份DB及只读导出；新状态不与旧写入器混用。验证使用临时SQLite，覆盖迁移幂等、CAS、期限、终态、目标/命令hash变化；真实用户DB未操作。

续接新增可空列 `dispatchedAt INTEGER`（可信发送门禁时间）、`operationJson TEXT`（经校验的受管manifest快照）、`projectId TEXT`、`sessionId TEXT`（AI申请不可移交的可信检索域）。旧无scope审批不能经AI查询。`server_operation_epoch(hostId PRIMARY KEY,epoch INTEGER NOT NULL)`持久标记断开/撤销边界，与审批失效在同事务更新。发出前已认领审批可失效；已发出后不确定终态保持unknown，迟到完成不能覆盖。真实跨进程执行和宿主恢复测试以报告覆盖为准。
