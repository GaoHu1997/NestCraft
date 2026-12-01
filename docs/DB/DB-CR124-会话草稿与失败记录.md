# DB-CR124：会话草稿与失败记录

- 归属FEAT-011／CR-124；2026-12-01授权编码。复用session、message、execution_session_turn，初期无schema迁移。
- 普通项目草稿：同projectId、serverId为空、sessionRole=ordinary，featureId／nativeThreadRef／nativeConfirmedTurnId为空，无message、execution_session_turn。BEGIN IMMEDIATE事务内查找并插入；候选按正文草稿非空优先、updatedAt／id稳定排序。复用不覆盖配置。主机／执行／项目外创建保持原约束。旧重复记录不在无数据预览时自动删除。
- CLI输出：每轮保存稳定turnId与输出开始时间；message.id由turnId与segment索引组成，INSERT ON CONFLICT仅更新同会话同消息内容／meta，不改最初createdAt。同轮部分文本在同segment更新，工具开始／结果按顺序占独立segment；平台现有调用无turnId时保持旧写法。事务提交后才确认已保存。
- metaJson沿用thinking／usage／toolId／input／isError，增加turnId及kind=turnFailure的失败终态消息。失败卡role=system，经前端转换为error；不把错误摘要拼成助手的正常答复。
- 失败轮无输出无线程时允许CREATE_FAILED；已有线程／输出用STREAM_FAILED，超时用TIMEOUT。原失败审计保留，可信线程身份与轮次成功分离，CAS及授权快照保护不变。
- 输出检查点每至少1秒有变更时短事务落库；终态补齐。保证正常终止路径保存已有输出；崩溃最后一个尚未提交检查点不承诺零损失。
- 定向恢复使用唯一源事件身份生成稳定消息ID，备份后只插缺失项，核验现有重复ID一致，不覆盖内容；记录独立恢复审计，原失败轮保留。不存在的最终答复不生成。恢复前停止目标会话运行、重新核对输入／项目／模型／时间；全库回滚不用于运行中的用户库，回退仅删除本次新增的准确ID并CAS撤销本次绑定。
- 实际：目标会话7条补入、1条独立LOCAL_THREAD_VERIFIED审计、绑定修订0→1；原始消息与CREATE_FAILED轮不改。安装外一致性备份与副本回退／并发拒绝已验证；[正式报告](../Test/REPORT-CR124-编码验证与历史恢复.md)。回退需核对所有目标会话字段及原始消息／轮次，存在新修改即拒绝。
