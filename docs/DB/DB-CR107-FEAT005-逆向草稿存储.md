# DB-CR107-FEAT005：逆向草稿存储

- 归属 FEAT-005/STORY-019；[方案](../LLD/LLD-CR107-FEAT005-代码证据逆向草稿.md)，增量于2026-11-27获用户明确开发授权后实施。
- 复用现有 `sync_batch` 和 `sync_target_journal`，不建立第二业务状态机、不创建新数据库。
- 附件表 `reverse_draft`：`id TEXT PK`、`projectId TEXT NOT NULL`、`batchId TEXT UNIQUE NOT NULL`、`manifestHash TEXT NOT NULL`、`algorithmVersion TEXT NOT NULL`、`snapshotJson TEXT NOT NULL`、`draftJson TEXT NOT NULL`、`draftHash TEXT NOT NULL`、`createdAt INTEGER NOT NULL`，`UNIQUE(projectId,manifestHash,algorithmVersion)`。外部项目读必须同时约束 projectId/id。附件只保存本轮允许源码派生内容，不保存原文注释/字符串或旧需求。
- 表通过本 Feature `ensure_schema` 增量创建；历史批次不回填，不提升状态，不改原有行。删除附件不删除已写文档；恢复只能从附件与实际目标 hash 对账，不覆盖第三方文件。
- 候选正式文件仍是资料事实来源，DB只保存生成附件、同步状态和journal。资料接纳后初始 `待澄清`，不写历史已确认/已完成。
- 逆向生成核心函数没有 Connection 参数，无法读取本表/旧baseline。入口可为请求幂等查询同次生成的附件；重建结果并不取旧内容作为生成输入。此应用级分离不等于OS级独立生成身份，CR-032盲测仍未验证。
