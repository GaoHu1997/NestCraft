# DB-CR118：模型路由组配置

- 归属 FEAT-014／STORY-128；范围见 [CR-118](../PRD/CR-118-模型路由组与自动切换.md)，实现见 [LLD](../LLD/LLD-CR118-模型路由与上下文保持.md)。
- 复用现有 SQLite `setting_default(scope='global',key='model.routing.v1')`，值为版本1 JSON：`{version:1,groups:[{id,name,enabled,strategy,members:[{providerId,modelId}]}]}`。只存引用，不存密钥、端点副本、正文或历史。
- ID 由设置草稿生成 `route-UUID`，后端校验 `route-` 前缀、ASCII字母数字与连字符及80字节上限，更新保持；组名 trim 后非空且大小写归一不重复；策略 order/rotate/speed；最多64组，每组1～32个不重复真实文本模型。保存新引用需在模型管理存在，存量已失效引用可保留以便用户修正，启用状态与可用性分开。
- save/delete 在同一DB事务读改写，避免跨窗口丢失其他组。无新表／DDL，不迁移真实供应商与会话。损坏版本明确失败，不当作空配置覆盖。
- 轮转游标／流速EWMA和采样时间仅进程内；不写正文、凭证和隐私会话。旧会话仍存 providerId=`__route_groups__`／modelId=`稳定组ID::协议`；组删除或停用时拒绝调用，不替换成真实模型。
- 回退保留该键与会话引用；恢复功能即可继续。清理该键只影响路由配置，不删除历史和供应商；非本轮自动操作。

- 2026-12-01 CR122单项显示：展示按稳定组ID合并；内部和存量会话仍保存 `id::protocol`，合法已选协议优先保留。无DDL/数据/凭证迁移，不把内部候选数量当作用户模型数量。见[工作包](../Test/WORK-CR122-路由组单项显示.md)。

- `model_routing_speeds`只返回成员供应商／模型ID、token/s及采样时间。样本10分钟过期；未测、无用量及中断不记为0，不落库。私有续接绑定成员、端点／凭据的不可逆指纹；进程重启后不复用无法证明的私有身份。
