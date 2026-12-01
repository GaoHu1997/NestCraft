# DB-BUG021：知识库操作授权

- 归属FEAT-008 / STORY-009 / BUG-021；扩展唯一project_library_grant，不建第二授权源。
- 增加writeAllowed INTEGER NOT NULL DEFAULT 0 CHECK(writeAllowed IN(0,1))、deleteAllowed INTEGER NOT NULL DEFAULT 0 CHECK(deleteAllowed IN(0,1))。PRAGMA table_info幂等检查，同事务迁移；现存readAllowed不变，写删绝不从readAllowed推导。
- 三权限独立，共用revision、updatedAt、actor。无记录即全部拒绝，库停用全部拒绝。
- owner UI保存全部权限；旧只传readAllowed接口保持已有写删，AI兼容set_kb_grant拒绝。
- 回退旧软件可忽略新增列，必须先关闭新写删工具；不自动DROP列或抹授权历史。没有对用户数据库执行迁移，真实迁移仅下次软件启动。
