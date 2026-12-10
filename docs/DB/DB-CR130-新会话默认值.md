# DB-CR130 新会话默认值数据契约

复用 SQLite 全局 `setting_default` 与会话 `session`，不新增表和列。涉及 [CR-130](../PRD/CR-130-AI新会话默认值.md) 与 [实施工作包](../LLD/LLD-CR130-AI新会话默认值.md)。

| 位置 | 数据与读取范围 |
| --- | --- |
| `setting_default(scope='global', key='chat.lastModel')` | JSON 模型选择，字段为 `providerId`、`modelId`、`effort`。最近一次显式成功选择产生记录，跨项目读取。 |
| `setting_default(scope='global', key='chat.defaultPlatformPermission')` | `readonly`、`limited` 或 `full`。缺项采用受限。 |
| `setting_default(scope='global', key='cli.preferences.<id>')` | 现有 CLI 配置 JSON，复用 `permission` 档位。无配置时使用该 CLI 的默认模式。 |
| `session.permissionMode` | 既有 CLI 档位继续用原 ID。平台新档位以 `platform:` 前缀分域。存量平台会话的空值或旧 CLI 裸值按历史兼容处理。 |

普通会话新建或切换运行时将初始化值写入当前会话。保存默认值只更新设置。运行开始后使用当轮读取的快照。自动恢复及空稿复用继续依赖已保存会话。被停用或不可用的值由各自的候选检查处理。旧客户端能打开同一数据库。回退应用版本时先结束在途会话，使用数据库备份进行隔离验证，尤其检查旧版本对平台前缀值的读取及执行边界。

## CR-141：后台逐模型思考记忆

用户2026-12-07「授权修复」及后台记忆补充，归 FEAT-014／STORY-024 AC-CR141-014-02／03，普通会话消费关联 FEAT-011／STORY-032。复用同一 `setting_default`，无需 DDL 或存量迁移。[工作包](../LLD/WP-CR141-正式修复与集成.md)／[当前实现与验证](../Test/REPORT-CR141-F014.md#6-现行回归结果)。

新增全局键 `chat.modelEfforts.v1`，值为 `{version:1,entries:[{providerId,modelId,effort}]}`，最多2048项；`effort` 可空，表示该模型合法的不下发值。供应商及稳定模型身份共同作为记忆键，路由组只去除 `::openai`／`::anthropic` 这个内部协议后缀；普通真实模型名不改写。读取不写入，浏览／搜索、历史加载及权限更新不改变记忆。

成功的显式等级选择更新对应模型条目和最近模型指针；只选模型而未手动选等级时使用有效记忆，缺项或失效就用模型配置默认值，自动默认不沉淀为永久显式等级。重复选当前模型不重置。旧库只有 `chat.lastModel` 时可用其同模型等级，首次兼容写入保留旧最近项。版本／数量／格式错误拒绝保存，数据库写入失败不宣布成功；模型与思考等级保存保持同一事务及期望身份校验。

模型记忆仅后台保存，正常恢复不呈现“有效记忆”说明。回退版本前结束在途请求；旧程序忽略新键即可继续读取既有最近模型，不清除新记忆或批量修改会话。定向数据库14项、正式回调36项及原生重启验证分别记录实际版本，不把兼容说明代作迁移／运行证据。
