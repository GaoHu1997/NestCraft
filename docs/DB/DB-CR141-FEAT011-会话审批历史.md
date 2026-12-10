# DB-CR141-FEAT011：会话审批历史

## CR-149 后台语义标题状态（2026-12-09）

本增量复用 `session.title`、`message` 与 `setting_default`，不新增 DDL、索引或历史数据批量迁移。新建普通会话的同一事务写入 `scope=session:<id>`：`chat.title.source.v1=initial` 与 `chat.autoTitle.sidecar.v1=pending`；本地摘要成功将来源变为 `fallback`。侧车领取后值改为 JSON，字段为 `state=running`、`generation`、`messageId`、完整首条用户消息 `inputHash`（SHA-256）和 `expectedTitle`。网络只发送最多4 KiB截取文本，hash始终覆盖完整原文。

写回事务要求来源仍为 `fallback`、marker完整相等、标题等于预期、ordinary且无feature，重新读取首条消息 ID／hash。成功写 `session.title`、`source=generated`、`state=generated`；失败或输入变化写 `state=failed`，保留现有标题。人工改名在原改名事务中删除自动资格／侧车／补齐备份，保存 `source=manual`；删除会话再清来源。更新标题不修改 `session.updatedAt`、置顶、排序游标、消息或用量。

既有可读标题不补 marker，历史占位补齐只运行旧本地流程并清除侧车资格。重启不领取 running／failed／generated，不自动重复收费请求。代码回退可停用侧车模块与触发点；新增键对旧版本无必读依赖，已生成标题保持可读，不做无依据的标题还原。权限仅宿主内部事务，无模型工具写入入口。

## BUG-047 会话标题补齐记录（2026-12-09）

复用 `session.title` 和 `setting_default`。历史补齐事务先核对普通会话身份、首条用户消息与 `chat.autoTitle.v1=pending`，保存标题后移除资格，并在同一个 `session:<id>` 作用域写入 `chat.autoTitle.backfill.v2`。备份保存旧标题 `before`、生成标题 `after` 和原资格时间 `pendingAt`。已有会话的 `updatedAt`、置顶及消息记录保持原值。退出后从剩余资格开始，失败事务原样保留。手动改名或删除会话同时清除资格和备份，避免条件恢复覆盖手动操作。数据库表和索引沿用现有定义。[chat_title.rs](../../src-tauri/src/commands/chat_title.rs#L41)

- 需要回退历史补齐的数据时，先停用自动补齐并备份数据库，只恢复仍保留备份且当前标题等于 `after` 的记录，恢复旧 `before` 与 `pendingAt` 后删除对应备份。真实用户数据库的回退未执行。

- 日期：2026-12-07，Asia/Shanghai；归属 FEAT-011／STORY-032，AC-CR141-011-01／02。
- 授权：用户「授权修复」及来源会话输入区审批；实现责任见 [WP-CR141 §5.12](../LLD/WP-CR141-正式修复与集成.md#512-f011-回执事实持久化窄接线)，验证见 [取消回执报告](../Test/REPORT-CR141-F011-取消回执.md)。
- 复用现有 SQLite `setting_default` JSON，不新增表、列、DDL 或生产数据迁移。服务器执行事实仍以 [F017 账本](DB-CR107-FEAT017-审批执行事实.md#cr-141原轮与工具调用绑定2026-12-07) 为准；本记录是宿主审批通知的只读历史，不授予执行或再次决定权限。

记录范围为 `scope=session:<sessionId>`，键前缀 `chat.approval.v1.`，键后缀由完整 `sessionId/turnId/toolId/requestId/agentId/generation` 身份数组的 SHA-256 产生。值保存 `version=1`、不可替换的身份、原请求来源／工具／可审参数、`pending` 或一次提交的结算状态、创建／结算时间及有界详情。记录入口只接受可信宿主原轮事件，不接受前端或模型写入。

服务器结算新增可选 `executed`、`serverStatus`、`cancelReason`，原请求和结算来源都为 server 时才保存。`executed=false` 表示未执行；`null` 表示最终执行结果未知，不能显示为未派发。已派发停止等待的 `serverStatus=executing`、`executed=null` 和合法宿主原因共同用于准确只读显示。五种原因只接受父会话停止、CLI 单请求取消、连接断开、原轮结束及子代停止的内部码；未知／非法字段不持久化。

已结算记录不被重复或迟到事件覆盖；来源不相符不能借字段冒充服务器回执。重新读取时把合法事实映射为消息元数据 `approvalExecuted`／`approvalServerStatus`／`approvalCancelReason`。旧记录缺这些字段保持未知，无自动回填。过往 pending 若无活跃原轮，显示通道不可用，原参数可查看，不能恢复成可批准请求。历史卡不混入模型输入。

新增字段由旧程序忽略，原JSON版本继续兼容；删除会话沿原专属清理，不删除用户任务正文或产物。回退前结束当前运行并备份数据库，不让两个版本并行决定同一请求。测试使用新临时SQLite，覆盖同轮往返、独立重开、旧数据、非法／非服务器字段、重复终态和真实来源；本轮不操作用户真实会话数据库。
