# WP-CR142-FEAT008：索引目录注册的局部写入等待

- 身份：`AI_Delelovelop / FEAT-008 / cr142-parser008`；用户已授权CR142自动生成维护/四格式实现，本包仅修复必要索引与卡片持久写入的并发。旧parser与.cards命名空间修复冻结，不重改。
- 原生证据：[删除后重索引失败](../Test/cr142-feat045/native/2026-12-07T17-37-43-972Z/result.json#L270-L275)：queued、processed0、`SNAPSHOT_DB: database is locked; created_entity_rollback=Ok(())`。已定位唯一对应`kb_tantivy.rs::Writer::create`注册新目录entity INSERT；失败发生于Tantivy writer构造前，不是seal或发布。
- 允许写：kb_tantivy.rs及其专属生产回归，必要snapshot创建接入；不改共享db全局250ms、cards、权限、原件、Tantivy seal/回滚/配额逻辑，不重试非幂等目录创建。不新起全仓Cargo。

## 1. 可证伪判断

1. 最可能：新目录在原代码已安全创建后，单条注册INSERT的autocommit写锁等待被知识连接250ms限时挡住；两连接WAL writer持锁600ms时旧注册应SQLITE_BUSY(5)等待约250ms失败，局部有界等待应释放后一次成功。
2. 次可能：在已有读事务快照下升级写锁会触发BUSY_SNAPSHOT(517)立即失败，增加timeout无效；独立两conn快照测试应证实这个区别。不以泛化“database locked”推断或无脑重试。
3. 权限/磁盘/schema错误仍需原样失败，不能用局部写等待吞掉，注册后的原`delete_created`补偿路径保持。

## 2. 最小方案（验证前）

先把注册单语句原样提取到小函数建立正确生产测试seam，行为不变，运行两连接真实WAL锁红测并记录SQLite扩展码/等待时长。实测600ms writer使旧250ms注册失败，显式stale read升级517即时失败，故仅此后台entity注册短语句设置临时有界busy等待（最多5秒），写入一次后RAII恢复原conn PRAGMA实际等待值；不将同一目录创建重放。锁耗尽仍返回明确错误并走现有目录补偿，不盲重试部分成功。等待期间可能最多额外延迟约5秒到后续取消检查，不称即时取消；517仍即时失败，不修复/自动重开已有事务。

UI/DB不新增字段、权限/状态语义不变；不增加全局等待、模型调用或用户可见控件，滚动约束不适用本次局部后台SQL admission。源码与实际红绿/设置恢复/不可重复注册/失败不插入等证据保存`docs/Test/evidence-cr142/index-register008/`；最终6项生产子测试全部通过、exit0，原锁竞争红4项3通过/1失败保留。具体输入SHA、0ms 517/641ms短锁成功/5418ms预算失败及cleanup未代证边界见[最终专属报告](../Test/REPORT-CR142-FEAT008-索引目录注册并发.md)。生产Tantivy与新测试两源冻结，lead统一新候选和删除/旧failed库复验，定向测试不代签整链。
