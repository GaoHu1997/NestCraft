# DB-CR139：外部执行器轮次与提交保护

- 版本 DB-CR139-v1，2026-12-04。范围为 WP-139-11／[STORY-176](../Plan/Story/STORY-176-新增执行器普通会话适配.md) 的 AC-02、04～06、08、11。当前为数据设计，尚未执行迁移。
- 实现依据与外部约束见 [LLD-CR139 §5～6](../LLD/LLD-CR139-执行器目录与会话适配方案.md)。实例和能力由包 15／14 通过现有设置存储管理。

## 1. 消息投影与轮次身份

`session` 持有 `cliId`、`runner`、`draft` 及原生绑定字段。`message` 的主键 `id`、会话外键 `sessionId`、`role/content/metaJson/refsJson/gitContextJson/createdAt` 是现有消息记录。`execution_session_turn` 的 `id` 是 turnId，`outcome` 只接受 `confirmed/blocked/archived`，由 CAS 结算和消息在同一事务中写入。会话视图会读最近结算轮的 `outcome/reasonCode`。现状见 [db.rs](../../src-tauri/src/db.rs#L273)、[db.rs](../../src-tauri/src/db.rs#L789)、[chat.rs](../../src-tauri/src/commands/chat.rs#L228)、[chat_binding.rs](../../src-tauri/src/commands/chat_binding.rs#L310)。

消息增量使用 `message.metaJson.executorEventV1`。保存 `instanceId`、`turnId`、`attemptId`、`generation`、已知的消息／工具身份，以及规范化时间、阶段、用量来源与覆盖；未知值为缺省或 `null`。原生会话引用留在后端绑定。稳定消息 ID 需包括原生身份所在域，并按已核验的 replay/live 归并规则生成。原生 ID 缺失时只能用该目标确认过的恢复边界。每条可见消息或工具只保留一份规范化投影。纯传输心跳、原始反向帧、未脱敏 payload 和逐 token 增量不写入消息表。结算、失败以及需跨重启展示的事件，将状态持久化到消息或轮次关联记录。诊断只保留脱敏原因码。

现有回读保留 `metaJson` 字符串，现行部分结算 upsert 会整值覆盖。新版读取兼容旧字段，upsert 按对象合并既有和未知键，只更新当前适配器负责的版本化键与规范化消息，核对同一 `id/sessionId/role`。`turnId`、`usage`、`toolId` 等已有消费者字段维持兼容。新版用量独立表示单轮 token、上下文、会话累计费用以及 `partial/unknown`，读取不能把缺失换成零。见 [chat.rs](../../src-tauri/src/commands/chat.rs#L864)、[chat.rs](../../src-tauri/src/commands/chat.rs#L3198)、[MessageList.tsx](../../src/modules/chat/MessageList.tsx#L119)。

## 2. DSH 提交保护

考虑给 `execution_session_turn` 加列。该表当前在结算时才插入，且 `outcome` 非空并直接影响会话视图。预写结算行会迫使所有轮次写入与投影区分临时结算，包括其他 CLI。采用独立的窄表 `dsh_turn_delivery_v1` 保存发送前的保护记录，沿用已有消息和结算账本。两张表的轮次以 turnId 关联。预登记发生时结算记录还未创建，因此不对结算表建立同步外键。该布局待代码实施时验证约束和迁移。

| 字段 | 约束与含义 |
| --- | --- |
| `turnId`, `sessionId`, `attemptId`, `generation` | `turnId` 为主键，其余字段必填。`sessionId` 在会话存续时关联 `session(id)`，采用逻辑关联以保留未决删除记录。未解决轮不创建重发尝试，受检新尝试使用新 turnId。 |
| `instanceId`, `bindingFingerprint`, `bindingRevision`, `grantRevision` | 必填。阻断指纹由规范化原生数据命名空间与原生会话 ID 取完整摘要，路径别名、版本或配置更新不能改写指纹。已有展示短摘要、当前实例以及兼容键分别留存，修订用于 CAS。数据目录映射不明时不恢复旧绑定。 |
| `userMessageId` | 会话存续时必填并关联对应用户消息。发送原文只在现有消息和草稿中保存，删除会话时清除此引用。 |
| `deliveryState` | `pending`、`unknown`、`notSubmitted`、`submitted`。持久 `pending` 在原进程失去所有权时按 `unknown` 投影。`submitted` 只证明目标接受了相应输入。 |
| `stopState` | `notRequested`、`awaiting`、`confirmed`、`unknown`。停止和提交分别核验。 |
| `blockedReason`, `proofKind`, `proofDigest`, `createdAt`, `updatedAt`, `resolvedAt` | 原因与证据类型为后端枚举，证据摘要可空；解决时必须有可信证据类型和结算时间。摘要不包含提示词、密钥、原生会话原值或原始帧。`resolvedAt IS NULL` 是读门禁。 |

按 `sessionId` 和完整 `bindingFingerprint` 建未解决记录部分索引。检查两种身份下的全部未解决行，覆盖同一平台会话切配置以及误用旧绑定的路径。业务状态枚举用 SQLite `CHECK`。表由应用 DB 层统一读写，前端只收判定、原因和可用动作。正常停止、拥有者退出和重启恢复均走同一门禁。旧会话重建命令也需在更改绑定前检查。会话复制或新建只创建新平台 ID，不能复制原生引用或原生会话目录身份。删除未决会话时，消息、草稿和会话按现行规则删除，同事务只保留最小未决阻断信息（原生绑定摘要、未决类型、时间和必要审计标识）。不保留原文、草稿或原生引用，且删除操作不能解除原生身份拦截。已解决记录可按现行会话删除策略收理。应用之外手动启动的原生任务不在宿主管控范围内。

## 3. 顺序、失败及恢复

1. 首先检查会话访问、运行权限、未解决记录和本轮独占。原生类型恢复前须取得应用实例间共享、按受管会话／命名空间及绑定身份核验的独占持有权，确认没有前任进程仍持有并运行。进程内 `RUNNING` 表只作局部互斥。同库跨进程写入以事务和 ownership generation 栅栏复核，进程存活所有权另由受管锁和可核验证据保障，超时不视为安全接管。首轮建立空原生会话后即验证并 CAS 绑定可信原生 ID。没有原生 ID 或稳定绑定时不发送。
2. 在一个事务里复核绑定、授权和未解决状态，写用户消息及 `pending` 记录。界面草稿只在后端确认受理后按现有规则清理，按草稿修订避免覆盖此后输入。提交不确定时，已提交本地用户消息仍提供原输入，和最新草稿独立，重启后分别可取。DB 提交成功后，当前唯一 attempt 才可写出一次 `session/prompt`。发生短写、断线、RPC 失败、结算失败或重启，遗留的 `pending` 已能拦截后续发送。仅能证明未写出有效输入时才按未提交处理。
3. 活动结束或停止后，按原生证据更新交付与停止两个维度。可靠结算需要证明输入未入队，或该输入已经执行／已从队列移除且后续无需处理。正常结算还需核对对应轮次与后代状态。`session/close` 确认静止后仍单独核对旧输入。判断后按原 attempt／generation／绑定及授权修订 CAS，事务一次完成适用的消息更新、轮次结算和解除阻断。任何证据或事务失败保留阻断。迟到事件只能按已有归档规则记录。
4. 重启后在自动队列、手动重试、发送、恢复或清除旧绑定前，重新从 DB 判定。没有内存运行记录并不解除阻断。核验未解决时保留历史与草稿，由用户选择「新建并保留草稿」或直接明确选择「新建并重发此输入」。后者只向成功创建、确认不同且通过同一预检的新绑定发送明确选定的旧输入。新线程创建失败即返回，保留原历史与最新草稿。旧会话及旧原生绑定继续隔离，直到原有证据要求满足。

## 4. 迁移、回退和验证

在现有会话与轮次迁移后原子且幂等地创建表、检查及索引。无存量回填。用临时 SQLite 验证升级、新旧历史回读、迁移幂等、事务失败回滚、重启门禁、原身份不泄漏，以及删除后只保留未决阻断信息。部署前用 SQLite Backup 或停写并正确覆盖 WAL 证据保存备份。回退先停新发送，保留未决记录、历史和绑定，核对宿主已拥有的进程。只有能可靠拒绝 DSH 发送的旧版本可读新库，否则只能以受检只读方式检查或回到备份并保留当前库供后续核对。恢复备份不会撤销已发往原生执行器的操作。

故障注入至少覆盖 DB 提交失败、提交前崩溃、提交后未写、部分写入、已入队却 RPC 报错、关闭后队列残留、终态消息与解除拦截事务失败、晚到回调、修订及路径别名变化、两个应用实例争用、同 ID 重复，以及重启、删除、重建和直接发送。验证旧绑定不会再次发送，原输入与同时编辑的新草稿独立可取。数据迁移和真实 DSH 隔离验证在授权后的 WP-139-11 执行。

## 5. 2026-12-23 MCP broker 副作用账本复用

FEAT-011／STORY-176 AC-13 的 broker 复用既有 `platform_operation`，不新增 SQL schema，也不新增 CLI 对账 UI。字段保持 `sessionId/turnId/operationHash/tool/state/startedAt/finishedAt`；`operationHash` 由宿主按工具名称与规范 JSON 参数计算，不写 command/env/token 或参数原文。serverId、配置指纹与 schema 由宿主 Authority 的冻结目录及执行前重检绑定，不由客户端提交身份。

只有当前原轮、权限、目录及单次审批有效时才登记 `started`。确定的 tools/call 回执保存 `succeeded` 或 `failed`；传输错误、可能已发送、畸形回执或回执持久化失败均保守保留 `unknown` 或原 `started`。这两种状态都阻断后续 broker 操作，不能用新 callId、重新批准、后续 turn 或进程重启消除。宿主矩阵在重新打开同一隔离 SQLite 后验证重复/unknown 阻断；该证据不等于真实 DSH 队列、跨应用实例或删除后原生绑定隔离已通过。

数据回退不删除账本或未决原生绑定。保留已有会话历史和草稿；完整恢复与原生身份阻断仍按 §2～4 的原要求验收。当前普通 DSH 门禁关闭，不以新增 broker 的局部数据库测试放行整体验收。
