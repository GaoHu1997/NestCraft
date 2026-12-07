# DB-CR113：关系来源与相近证据

归属FEAT-028／STORY-123，增量[DB-FEAT-028](DB-FEAT-028-实体关系与证据派生设计.md)。原文件仍权威，复用kb_entity_config/generation/active/cache，不引入图数据库或新业务表。

- configJson新增strategy=local|model-enhanced，读取旧配置时按已有模型身份继承增强，否则local；保存新配置不外发。
- 节点支持目录／文档／章节与模型实体，ID具命名域；真实孤立文档也保留。可附文件身份／路径供证据跳转，不能把目录当可打开正文文件。
- Edge新增origin=structure|explicit-link|model|similarity、directed、可选score；旧边默认model/directed=true。similarity无向，无谓词事实含义；score只是量化向量余弦，非置信概率。
- Evidence保留noteId/path/hash/revision/规则和位置，新增kind=path|heading|quote|vector，旧值默认quote。structure/explicit-link标resolved，model仍pending-review，similarity标non-factual，来源变化为stale。向量证据双端均保留，任一端失效整条相近不可当当前可用。
- graphJson新增相近覆盖说明（候选文档数、新鲜文档／块数、选中上限／阈值／TopK／截断与跳过原因）；缺字段的旧图默认未启用相近，不能默认覆盖完整。
- 同代发布与配置CAS不变，准备期读取有界kb_embed，验证匹配SourceChunk.legacy_hash而不是误用SHA256。仅成功候选进入同一SQLite发布事务，配置／来源改变与取消保旧。
- 每次读取先复检库启用和项目授权，继续逐文件hash失效；相近与显式引用双端任一失效则整边失效。图谱IPC独立后台读连接、32KiB流式缓冲、单次64MiB／4096来源验证预算；达到预算的证据不作为当前可用，UI明确覆盖不足，路径不误报不存在。未缓存跳过新鲜性。项目事实读取过滤similarity并清相近覆盖；旧代失效逻辑继续适用。相近不得作为事实路径或模型事实提供AI。

迁移：只做JSON兼容解码与规则指纹升级，保留原件和旧有效代，不执行批量用户数据清理。旧二进制配置deny_unknown_fields不保证读取新JSON，回退须保留新数据备份并显式转换配置或停用图谱，不能宣称任意旧版无损回读。

当前实现与验证：上述派生字段和精确legacyHash接线已实现；隔离原生25/25验证默认local共同发布、旧增强撤同意保旧、新鲜向量及错误hash跳过、双端失效。跨hash快照fixture定向1/1通过，主代理最终知识库Rust218通过／0失败／8忽略、468其它过滤（exit0，248.96s），详见[实际报告](../Test/REPORT-CR113-本地关系与已存向量验证.md)。未在用户库执行迁移或清理，旧二进制回读／恢复路径与完整项目权限组合未在本轮逐项实机验证；合成向量不证明真实BGE质量。
