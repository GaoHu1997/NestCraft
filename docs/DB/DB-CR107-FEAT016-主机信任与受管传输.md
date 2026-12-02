# DB-CR107-FEAT016：主机信任与受管传输

关联[方案](../LLD/LLD-CR107-FEAT016-可信连接与受管传输.md)，状态：实施中、未验收。复用现有SQLite、server_host和受管秘密文件，不修改密码保存格式。

`ssh_host_trust`：`targetKey TEXT PRIMARY KEY`（host/port/user规范序列化），`host TEXT`、`port INTEGER`、`username TEXT`、`fingerprint TEXT NOT NULL`（SHA256）、`trustedAt INTEGER`、`revision TEXT`（每次确认新随机值）。唯一键约束避免同一目标并列身份。

`ssh_host_key_challenge`：`id TEXT PRIMARY KEY`、同目标字段、`fingerprint`、`previousFingerprint NULL`、`createdAt`、`expiresAt`；消费在事务中核对当前信任与当时previous一致且未过期，用一次性条件删除。更换旧key必须先撤销；AI无创建信任入口。

迁移仅创建新表，不重写旧server_host；既有主机首次连接需要确认。撤销删除对应trust但保留挑战的冲突检查，不静默覆盖。测试用独立内存Connection，不切真实数据根。备份沿现有SQLite备份；回退无需删表，不接受丢失信任=自动信任。
