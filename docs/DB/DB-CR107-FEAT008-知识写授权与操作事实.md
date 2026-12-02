# DB-CR107-FEAT008：知识写授权与操作事实

## CR-125 集成候选采用的授权来源（2026-12-02）

`project_library_grant` 的 `readAllowed`、`writeAllowed`、`deleteAllowed` 是独立授权的唯一来源。所有者保存任一权限时更新同一项目与知识库记录及其 revision。旧版 `kb_project_write_grant` 保留原始记录，其授权值不会复制至新的权威字段。已有主线库的读写删设置保持原值，缺失的写删列默认关闭。受管 Markdown 操作继续使用 `kb_ai_operation` 和 `kb_ai_reconciliation`，按项目、库、请求标识保留事实。以下关于 AI 撤权、读权限联动及第二授权表的说明只适用于旧版集成树。[现行范围](../PRD/CR-125-Agent能力补全与真实链路验收.md) · [独立权限数据设计](DB-BUG021-知识库操作授权.md)

## CR-107 原设计

- 归属FEAT-008／STORY009、036；授权与边界见[CR-107](../PRD/CR-107-Agent能力闭环开发授权与范围.md)，实现方案见[LLD](../LLD/LLD-CR107-FEAT008-受管知识读写.md)。日期2026-11-27，开发中、未验收。
- 保留既有`project_library_grant`作为读权限权威。新增`kb_project_write_grant(projectId, libraryId, writeAllowed DEFAULT 0, recycleAllowed DEFAULT 0, updatedAt)`，复合主键。没有记录就是无写/回收权；项目、启用库与既有readAllowed必须同时成立。只有可信所有者可新增授权或扩大读／写／回收范围；AI不得新增或扩大授权。AI仅可通过绑定项目的撤权工具撤销该项目已有库的read，撤权须在同一事务清除write/recycle并递增read grant revision。
- 新增`kb_ai_operation(projectId, libraryId, requestId, operation, requestHash, status, resultJson, createdAt, updatedAt)`，三字段主键；requestHash是规范序列化action+args的SHA-256，结果不含正文。status=`executing/succeeded/partial/failed`；遗留executing对查询/重试表示unknown，需要核对，不能自动执行第二次。原件与SQLite不构成跨介质事务，不宣称exactly-once原子发布。
- 迁移为CREATE IF NOT EXISTS，无现有列删除，不将旧read提升；迁移入口可重入。撤读同事务清写权并递增read grant revision。写服务每次重新校验，操作日志同键异参拒绝。
- 文件原件仍由受管根下Markdown保存，SQLite只存派生索引/权限/操作事实；expectedHash使用现有actual-byte FNV revision token做条件保存，不冒称密码学摘要。requestHash使用SHA-256。
- 回退可撤掉写/回收授权并停用新增工具，保留新表审计事实；不删除原件、不自动还原用户修改。生产备份、真实用户库迁移本次未执行。

续接增量：新增 `kb_ai_reconciliation(projectId,libraryId,requestId,decision,actor,reviewedAt,originalResultJson)`；前三字段唯一，decision 仅 `verified-no-effect`／`verified-result`，actor 固定 owner，时间由宿主产生。原 operation/result 不覆盖为成功，核对记录仅允许未来新请求继续，同键仍返回旧结果并附 reconciliation。幂等建表，无物理删除，保留审计；真实用户库迁移未执行。

## 2026-12-02 授权操作者来源语义复核

当前 `project_library_grant.actor` 列在既有表中可空，`kb_ai::set_grant_conn` 的共享授权写入路径把其写为固定值 `owner`；可信所有者界面与 AI 撤权共用该 setter。因此此列目前不能区分最后变更来自所有者界面还是 AI。现行权限读取不使用该列，权限仍由绑定项目、read grant、库状态及 revision 等约束决定；不得将固定 `owner` 解读为已确认的操作者或授权主体语义。

已有平台操作账本可记录平台 Agent 的撤权操作与终态，但没有据此证明所有者界面、历史 stdio 等所有通道共享统一授权事件审计。`actor` 的持久化含义及是否另行记录最后操作来源尚待方案确认；在该决定形成前不增枚举约束、不改迁移、不把历史空值/旧值重写为来源事实。静态依据与审查边界见本轮 `docs/tmp/CR111-resume-dec02/feat008-actor-audit.md`。
