# DB-CR143-FEAT018：需求流程来源与幂等

- 日期2026-12-07；归属FEAT-018／STORY-038 AC-03～05、09～11；正式编码授权及独立工作区见 [工作包](../LLD/WP-CR143-FEAT018-需求流程执行.md)。
- 复用 [DB-CR121](DB-CR121-任务编排数据设计.md) 的 `orchestration_flow` 草稿、运行/版本与旧任务，不修改或删除历史记录。

## 新增实体

`requirement_flow_request` 主键 `(projectId,requestId)`，projectId外键到project、flowId可空并以 `(flowId,projectId)` 外键到现有flow。字段包括绑定名称、稳定范围与预期范围哈希的requestHash，绑定选中集合、资格、排除、来源/设计/AC哈希、代码基线的scopeHash，以及记录根目录与受检来源指纹的版本化snapshotJson。state为`planning|failed|saved`，成功后记录flowId，errorCode记录错误类别，createdAt/updatedAt使用UTC毫秒。正文仅用于构造规划输入，SQLite回执保留可复核的指纹和身份。

索引 `(projectId,scopeHash,state)` 定位已生成的同范围草稿，`(projectId,flowId,state)` 定位启动时的权威回执。同键同请求返回持久flowId，同键异请求拒绝。已有scopeHash对应成功稿时关联其flow。主应用同项目生成互斥。保存前核对项目根、范围和代码指纹，`BEGIN IMMEDIATE` 内再核幂等、项目根、来源哈希及传统活动任务，草稿与回执同事务提交。模型调用在数据库锁外，失败只记录failed。

schema2回执JSON及 `start.config.requirementSource` 投影包含 `{schemaVersion,scope,scopeHash,rootUri,storyIds,planningStoryIds,eligibleStoryIds,excluded,executionBlockers,sources,baseline}`（投影另附requestId）。storyIds为完整选中成员；终态保留在excluded，未确认/缺AC或执行设计保留为executionBlockers，仍可规划且不能启动。sources保存来源指纹；正文只进入规划输入。该可编辑副本不是幂等唯一权威，用户改图或删投影不改变独立回执。schema1原字段、原hash仍兼容读取；无需物理迁移或重写旧事实。开始固定手动、enabled=false，不发布、不授权、不执行。

## 迁移与恢复

增量 `CREATE TABLE/INDEX IF NOT EXISTS` 在本命令首次使用及数据库初始化调用，先有编排表；已有记录无需迁移或回填。生成中退出的请求保留planning，进程内无存活生成时原请求可重试真实规划，仍由同一持久键和提交复检保证最多一个草稿；不宣称模型网络请求恰好一次。failed可同键重试，来源或名称变化必须换requestId并重新preview。

隔离测试验证空库建表、重复初始化、事务失败零部分flow、两连接同scope提交重用同稿、同键异内容拒绝；不运行用户数据库。回退软件可忽略新增表，不主动DROP或删除回执；备份/恢复用户数据库属于发布操作，本轮未执行。
