# DB-CR142-FEAT045：自动整理完成指纹

- projectId `AI_Delelovelop`，featureId `FEAT-045`，STORY-179；2026-12-07；正式编码已授权。
- 继承[DB137](DB-CR137-知识卡片数据设计.md)，[工作包](../LLD/WP-CR142-FEAT045-自动卡片.md)。只在卡片模块幂等建表，不修改原件/解析切片/其他Feature表。

## 派生表

`kb_card_auto_document`：主键 `(libraryId,noteId)`；`fingerprint TEXT NOT NULL` 包含文档sourceHash、parseGeneration/解析正文指纹、规则版本；`ruleVersion TEXT NOT NULL`；`state TEXT NOT NULL`（done/failed）；`error TEXT NOT NULL DEFAULT ''`；`attemptedAt INTEGER NOT NULL`。state=done包括零候选；失败不标完成，下一轮可重试。待处理按无记录优先，再按attemptedAt排序，使前50篇永久失败不饿死后续文档。统计将当前指纹失败文档计入质量看板。

`kb_card_file_projection`：主键 `(libraryId,cardId)`；`fileHash TEXT NOT NULL` 保存完整权威文件字节SHA，重扫未变文件不删除/重建锚点；解析源丢失时仍保留引用、noteId及stale证据。只在文件字节变化时同步投影；作者状态active与派生stale分开。自动更新只改sources位置字段并保留其余原始文本，不重新序列化owner正文。

锚点表向后兼容补充 `parseGeneration TEXT NOT NULL DEFAULT ''`、`relocationCount INTEGER NOT NULL DEFAULT 0`、`relocatedAt INTEGER`。多命中候选不新增人工纠正表，本期歧义标stale并保留原引文。

生产回归另发现DB137 §3.5.1既定 `kb_entity_promotion` 没有任何建表实现，导致现有提升／删除／恢复回归失败；本模块幂等补齐既定字段（libraryId/entityKey复合主键、cardId/method/status/reason/createdAt）。这是既有卡片功能初始化修复，不扩展实体提升行为。

## 一致性

- 权威active卡为 `.cards/*.card.md`；stale仅SQLite派生。完成指纹与该篇投影在同一事务提交。
- 整篇先计算并复核引文，文件同目录临时文件写全+sync+原子rename，不以直接覆盖作为rename失败回退。取消在篇间和提交前检查。
- 修改文件前比完整文件hash、来源修订及权限；冲突失败关闭。owner卡同断言去重不覆盖正文、origin、状态或实体。规则卡同断言只合并来源，手动模型proposed不自动提升。
- 未提交失败时补偿还原自己写入的完整文件；若外部字节已变化不覆盖第三方，报告冲突；完成标记不落。进程硬崩溃可能留下完整权威文件，下次重扫恢复投影，绝不留下截断卡片。
- 原件删除或引文零/多命中只失效，不删除卡片和旧证据；多锚点按卡整体计算，任一required证据失效即stale。
- 撤权前后校验，project请求无数量/进度旁路；owner由现有库管理入口发起。

## 迁移与恢复

- 新表/列均幂等；仅在隔离SQLite夹具验证，不迁移用户真实知识库。
- 回退代码停用自动整理即可；卡片文件仍可阅读，旧实现忽略新增派生表/列。
- 删除派生记录只导致下次重算；权威文件不删除。备份/实际库恢复/万人规模性能尚未执行。
