# DB-CR145：AI 会话 Worktree 绑定

[CR-145](../PRD/CR-145-AI会话独立Worktree.md) · [LLD-CR145](../LLD/LLD-CR145-AI会话独立Worktree.md)

- 在现有 `session` 之外增加 `chat_session_worktree`。`sessionId` 是主键并外键关联 `session.id`（随会话删除绑定记录）；`placementId` 是已选模式的唯一标识，用于首次绑定时并发核验。`sourceRoot` 固定选中时的源项目根；`checkoutRoot`、`cwd`、`gitDir`、`commonDir`、`baseCommit` 同批写入，五列同为空表示已选择、待首次创建。没有记录代表本地原目录，旧会话不回填。
- 首次绑定用同一 `placementId` 的待创建记录作条件更新；实际 Git 目录由宿主创建，不接收模型或页面传入的路径。重开保留 cwd；如果目录关系无法核验，不能把目录改成项目主目录或重新检出旧工作树。
- 迁移在 SQLite 正常初始化过程幂等建表；新旧会话和项目索引不迁移，旧物理目录不移动。已绑定目录是用户工作成果，删除会话后保留目录和 Git 元数据；回退源码也不删除工作树。验证旧会话无绑定、重复初始化、冷重读、会话删除后的目录保留。
