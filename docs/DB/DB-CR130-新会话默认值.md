# DB-CR130 新会话默认值数据契约

复用 SQLite 全局 `setting_default` 与会话 `session`，不新增表和列。涉及 [CR-130](../PRD/CR-130-AI新会话默认值.md) 与 [实施工作包](../LLD/LLD-CR130-AI新会话默认值.md)。

| 位置 | 数据与读取范围 |
| --- | --- |
| `setting_default(scope='global', key='chat.lastModel')` | JSON 模型选择，字段为 `providerId`、`modelId`、`effort`。最近一次显式成功选择产生记录，跨项目读取。 |
| `setting_default(scope='global', key='chat.defaultPlatformPermission')` | `readonly`、`limited` 或 `full`。缺项采用受限。 |
| `setting_default(scope='global', key='cli.preferences.<id>')` | 现有 CLI 配置 JSON，复用 `permission` 档位。无配置时使用该 CLI 的默认模式。 |
| `session.permissionMode` | 既有 CLI 档位继续用原 ID。平台新档位以 `platform:` 前缀分域。存量平台会话的空值或旧 CLI 裸值按历史兼容处理。 |

普通会话新建或切换运行时将初始化值写入当前会话。保存默认值只更新设置。运行开始后使用当轮读取的快照。自动恢复及空稿复用继续依赖已保存会话。被停用或不可用的值由各自的候选检查处理。旧客户端能打开同一数据库。回退应用版本时先结束在途会话，使用数据库备份进行隔离验证，尤其检查旧版本对平台前缀值的读取及执行边界。