# LLD-CR113：本地关系构建与已存向量相近层

- 归属 FEAT-028／STORY-123；[现行需求](../PRD/CR-113-无需模型的本地关系图与小模型相近层.md)。本包不改 FEAT-008 调度政策；复用统一任务 entities 阶段及 PreparedGraph／publish_tx 同代发布。
- 变更前事实：kb_entities::prepare 先验证供应商／模型及同意，空配置使统一任务在发布前失败；图与渲染并无模型必然依赖。EntityConfig 配置门禁生产片段的[探针](../../scripts/probe-cr113-local-config.mjs)复现旧门禁 KB_ENTITY_MODEL_UNCONFIGURED，新默认 LOCAL_DEFAULT_OK；二者仅是生产逻辑片段验证。当前正式实现默认本地、增强可选，完整隔离IPC和最终回归结果见[实际报告](../Test/REPORT-CR113-本地关系与已存向量验证.md)，不把源码推断当完整应用复现。

## 1. 构建与兼容

新增 strategy=local|model-enhanced。新库默认local；旧JSON缺strategy时，已有非空providerId/modelId自动继承model-enhanced（即使已撤回consent，仍保持增强被拒语义），其余继承local。避免静默取消旧配置或自动恢复已撤回同意。协议／预算沿用既有验证；local不解析端点、不读密钥、不调用HTTP或ONNX。显式增强仍验证consent和预算，失败保旧。

正式 prepare 签名不变：在锁内只读配置／缓存／有界已存向量，锁外构建本地图与可选模型候选，合并同代派生图。配置指纹包含策略和规则版本。模型缓存仍仅成功发布后写入。用独立本地模块控制增量；现有模型关系单测保留专门的模型管线 seam，生产合并另测。

结构节点有稳定域前缀与库内身份：目录按库＋相对目录，文档按库＋noteId，标题按库＋noteId＋顺序／标题。同名标题不会跨文件合并。保留没有关系的真实文档节点。原件路径安全由既有受管片段保证。路径包含用原件元信息，标题和引用用连续片段流，正确处理CRLF、跨片段行／链接、fence及重复标题。单行1MiB及总图预算显式拒绝或覆盖标记，不能静默截断成成功全覆盖。

## 2. 已存向量消费（不调用语义检索API）

现有semantic_search会embed查询并扫全表，RRF融合score不是可作余弦阈值的值，因此不复用它生成关系。只读kb_embed，要求noteId/path与本轮来源相同，revision=当轮legacyHash，modelId/modelVersion/dim与现行BGE常量一致，BLOB长度512且非零。旧、不完整、模型版本错误行跳过。不读取模型文件、不ensure_model／model_available／rebuild，不新增worker或启动调度。

快照sourceHash是原字节SHA256；legacyHash是同一原始字节流的FNV1a64。语义worker read_source使用files::hash原始字节FNV，并写入revision；两者算法常量相同。仅精确接线：SourceChunk加legacy_hash；entity_sources SELECT增加m.legacyHash字段，不改变FEAT-008查询/调度/政策。必须用UTF8 BOM、CRLF、中文及错误hash向量回归验证，不用解析正文重算FNV冒充原始字节hash。

固定最多128篇/每篇前4块/总512块，最多130816块对（同篇跳过）。i8向量按实际范数计算余弦，文档对取可用块对最高值；阈值0.82，稳定排序，每篇度数≤3，总边≤128。相似边directed=false，仅作为“语义相近”图层；双端都附文件hash与向量块key/模型口径，任一端过期则整个相近边不能作为当前相近展示。输出覆盖（参与／有向量／选中篇块／截断）和跳过提示。128篇预算仅限制相近层，不截断基础结构覆盖。

## 3. 数据／查询／UI

见[数据](../DB/DB-CR113-关系来源与相近证据.md)。沿用graphJson，不新建数据库。origin标记structure/explicit-link/model/similarity；模型待核验；结构resolved；相近non-factual。旧图字段缺失默认model/directed=true，保持旧语义。项目读取不把相近边混入事实输出；邻域对相近双向，path只走directed边。查询可筛origin，UI默认不显示相近、显式勾选；覆盖信息不可伪称完整。

[UI-CR113-v1](../UI/文档/UI-CR113-本地关系与可选增强.md)先设计后软件，复用既有Three.js／布局／方向细线，三维与模型类型解耦。相近用无箭头线，详情明确非事实，搜索／清单可访问。来源打开复用现有onOpen（结构路径不可伪装原句精确定位），只读元信息或行引用如实说明。

### 读取侧来源复核

图谱 IPC 使用独立后台 SQLite 连接和单个读取槽；不在全局业务 DB Mutex 内读取正文。每次查询在来源身份/修订去重后，通过受管文件句柄以32KiB固定缓冲流式计算 SHA256 或原字节 FNV，重新核对原件实体身份、大小、修改时间和受管根。来源被改、删或不可访问则过期；显式引用和相近双端任一无效整边失效；配置/代际/授权在返回前复检。

每次读取最多64MiB／4096个唯一来源验证，超限显示覆盖不足，不把未复核依据交给项目AI；有向路径过滤失效关系，预算不足时不声称找不到路径。保护预算不是性能或全库覆盖承诺。相近候选持有来源引用，不复制正文。

## 4. 文件边界与验证

本Feature：kb_entities.rs、kb_entity_local.rs/测试、knowledge-entities.ts、EntityKnowledgeGraph.tsx／专属CSS、EntityGalaxyScene.tsx的无向线必要适配及图谱测试。精确共享接线仅kb_snapshot::entity_sources映射legacyHash和匹配的跨hash回归。禁止修改BUG016新增semantic worker/lib/knowledge/memory同段、Reader、Office／PDF／Markdown保存、公共入口／索引及四份既有dirty文档。

测试：local默认零外部调用、空库/无双链/无标题/fence/跨chunk/重名；旧配置与撤同意兼容；仅新鲜向量/旧hash/模型版本/零向量/双端失效/Top3/阈值/预算；相近不进有向路径或AI事实；授权零计数泄漏；同代发布/取消/失败保旧；原模型谓词证据单测。设计与软件以1440/900/390浅深同条件截图及真实滚动验证；构建不代视觉。

回退：停止新UI调用可继续读旧图／原件；新增JSON字段向前兼容，新版回退旧版前保留配置／图备份，旧版deny_unknown_fields不承诺读取新配置。不得清用户库规避兼容；需要回退软件时可导出并转回旧模型配置，保留原件及上一有效发布。实际结果见[验证报告](../Test/REPORT-CR113-本地关系与已存向量验证.md)：设计26/26、隔离原生25/25（0JS异常、loopback模型请求0），跨hash快照fixture定向1/1；主代理最终知识库Rust218通过／0失败／8忽略、468其它过滤（exit0，248.96s）。正式源已停止修改，未重复Cargo或原生测试，未替换用户安装版。核心技术证据齐备不代表完整视觉、真实BGE阈值质量、小型生成模型语义或完整权限组合已验；VIS-113-01～03未关闭，Story维持验证中。
