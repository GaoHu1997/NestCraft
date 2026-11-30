# DB-FEAT-028：实体关系与证据派生设计

> **本轮开发授权更新（2026-11-29）**：用户明确「不。本次授权你开发」，授权六项知识库调整及正文实体关系图谱正式实现。以下“仅设计／未授权”描述保留为此前阶段记录，当前以本段为准；实现状态、实际验证及尚未验项以本轮各Feature报告为准，不视为用户已验收。按AGENTS §7.2.1分别进入FEAT-009、FEAT-008、FEAT-028独立执行上下文；主代理负责设计准入、公共接线与集成验证。


- 状态：已实现幂等派生表与统一发布接线，技术验证中；下表为历史逻辑设计，实际字段与权限／查询见后续2026-11-30章节。归属[FEAT-028／STORY-123](../Plan/Story/STORY-123-正文实体与关系抽取及溯源.md)，需求[CR-111](../PRD/CR-111-知识库导航精简与索引图谱联动.md)。
- 权威仍为原文件；下列仅逻辑结构，正式字段／迁移和索引须在编码前结合现有DB核对并评审。本设计不要求引入图数据库。

| 派生对象 | 必需内容与约束 |
| --- | --- |
| entity | libraryId、entityId、canonicalName、type、aliases、extractionRevision；同名不同类型／不同语境不得直接合并，候选合并需保留依据。 |
| relation | libraryId、relationId、subjectId、predicate、objectId、status、extractionRevision；方向／谓词明确，只能引用同库有效实体；status区分模型候选、已核验、冲突、过期。 |
| evidence | relationId、sourceFileId、chunkId、sourceHash／revision、heading、range、quote、extractorModel／version、ruleVersion；每条有效关系至少一条可核对来源，删除来源减少支持而不是丢失其他来源。 |
| extraction task／publication | 复用现有任务身份，新增逻辑能力状态、输入清单修订、模型／规则版本、分块完成与失败、usage、budget、publishedRevision；幂等键按库＋片段hash＋模型／规则版本构造，重试不重复计费或重复插边。 |

实体／关系按libraryId／修订查询；证据按sourceFileId＋sourceHash失效，支持relationId反查。统一发布协调绑定正文来源修订和实体图谱修订；旧代在无读者后回收，取消／失败未发布候选可清理。模型返回的置信标记不能当统计校准概率，原句不支持的关系应丢弃或保留为不可用候选。

权限复用当前库及项目授权，返回实体、关系或证据前都复检；未授权库的节点数量、别名和摘要也不泄露。不自动持久化凭证或模型完整思维过程，按用量／任务记录保存必要审计。

后续迁移需备份、幂等建表／兼容旧版、指针发布恢复与回退开关；关闭新能力不影响原件、全文或文档引用。真实崩溃恢复、删除／撤权、增量与重复请求测试本轮均未执行。

## 2026-11-30 实际字段与准入（取代上方“尚未实现”状态）

本轮用户明确授权开发，采用现有SQLite版本化派生数据，无新图数据库／依赖。为控制增量，entity／relation／evidence对象以同一代graphJson持久化，读取层严格解码、预算裁剪与授权过滤；后续独立规范化表不属于本轮范围。

| 物理表 | 字段／主键 | 约束与语义 |
| --- | --- | --- |
| kb_entity_config | libraryId PK, configJson TEXT NOT NULL | 显式providerId、modelId、protocol、sendBodyConsent、inputCharBudget、outputTokenBudget、maxRequests；无密钥。保存校验已启用文本模型／协议／密钥覆盖资格；密钥仅后端当次读取。 |
| kb_entity_generation | (libraryId,generation) PK, epoch INTEGER, configHash TEXT, graphJson TEXT | 图包含有类型节点、主体／谓词／客体关系、每条原文证据、sourceRevision／generation。原句范围为解析片段内UTF8字节区间，不伪装原始Office二进制文件偏移。所有模型结果pending-review，无精确置信概率。 |
| kb_entity_active | libraryId PK, generation INTEGER, epoch INTEGER | 与全文active代同一发布事务更新；准备和HTTP不持有发布事务；配置hash变化拒发布。 |
| kb_entity_cache | (libraryId,cacheKey) PK, resultJson TEXT | key包含规则版本、模型／预算／同意配置、实际供应商请求路由的指纹、noteId、原件hash与解析主片段正文的逐字hash。不含每轮重新分配的片段行ID。只有已发布候选写入；删除／配置变化不复用，当前发布仅保留本轮片段缓存。 |

增量缓存按唯一未命中的键计算请求次数、字数与输出额度。同一文件的完全相同正文只复用抽取结果，每个出现位置仍用当前代的片段ID、章节、原句范围和来源修订生成证据；不折叠空格或标点，以保持逐字原句可校验。规则升级通过指纹使旧缓存自然失效，不需要迁移表或删除上一代数据。

实体ID采用库＋来源文档＋类型＋名称＋消歧上下文的SHA256；先保护同名异义，不声称已做跨文档实体自动对齐。关系ID采用主体ID＋谓词＋客体ID；同关系在一个来源不同片段可保留多证据。每条证据附文件ID／路径／标题／章节、chunkId、逐字quote及片段内范围、原件hash、共同sourceRevision、provider／model／ruleVersion；未在片段逐字匹配或原句不含主体／客体名称则整轮拒发布。

原件仍权威。每次图读取按安全根路径核对来源字节hash（支持sha256与legacy fnv）；变更／删除／不可读证据标stale，项目读取过滤过期证据及失去全部支持的节点／边。配置变化的旧图仅管理者可查看，项目读取不返回。所有读取先复检库启用和项目readAllowed，越权时不返回状态／数量／证据。UI命令为所有者界面，项目工具调用必须传projectId，不能以所有者路径代替项目授权。

迁移为幂等CREATE TABLE IF NOT EXISTS，保留既有全文／链接／原文件；在全文发布事务内写实体新代与指针，失败事务回滚保留旧代；只有成功发布才回收上一实体代。回退采用停用实体调用并继续读原件／旧全文，数据可保留供恢复；本轮不执行真实用户数据迁移、清库或远端发布。实际验证见[FEAT028报告](../Test/REPORT-CR111-FEAT028-开发与验证.md)。
