# RESEARCH-031：卡片/块级知识模型的开源实现对照

- 日期：2026-12-03；用途：为 [CR-137](../PRD/CR-137-知识卡片层与卡片盒语义网络.md)／[FEAT-045](../Plan/Feature/FEAT-045-知识卡片层.md) 的数据模型与改造路径提供外部证据。
- 性质：网络调研记录，非需求基线。事实以本项目正式文档为准；本文出现的产品名只作证据来源，不构成依赖或选型。
- 方法：官方文档优先，第三方评测次之；无法取得一手材料者明确标注。抓取受限的站点已在条目内注明。

## 1. 对照总表

| 项目 | 存储 | 卡片实体 | ID 方案 | 类型化机制 | 关系/反链 | 溯源 |
| --- | --- | --- | --- | --- | --- | --- |
| SiYuan | SQLite + Markdown 真源 | block（内容块） | `YYYYMMDDHHmmss-7位`，创建后不变；`root_id`/`path` 冗余定位 | `type`/`subtype` 枚举 + `attributes` 表 `custom-*` | `refs` 表物化引用边，带锚文本与原始语法 | `root_id`+`path`+`hpath` |
| Logseq（文件版） | Markdown + DataScript 内存图 | block/page | block uuid | `key:: value` 属性 | `((uuid))` 块引用 | 块即文件一行 |
| Logseq 2.0 | SQLite | node（block 与 page 统一） | 稳定 node id | tag 即 class，属性在 tag 上，实例继承；支持多父 `Extends` | 引用 + Linked/Unlinked References | EDN/SQLite 导出 |
| Obsidian | Markdown | 无卡片实体，只有文件与 `^block-id` 文本锚 | 路径/手写块 id，无全局唯一性 | frontmatter + tags；Bases 做属性查询 | wikilink/嵌入，反链为文件级 | 链接是文本，无摘录快照 |
| Tana | SaaS | node（一切皆 node） | 每节点唯一 ID，链接 URL 可见 | **supertag**：类型带 fields，同类型构成 collection | 节点引用 | 未文档化 |
| RemNote | SaaS | bullet/Rem | 未公开 | tag=class，properties 在 tag 上，templates | 层级 + tag 实例 | bullet 即原文 |
| Trilium | SQLite + 树 | note | noteId（ETAPI 使用） | labels（K/V 文本）+ relations（指向 note 的命名边） | relations 即类型化边 | note 自身 |
| Graphiti | 图数据库（用户提供） | EntityNode + EpisodicNode | uuid + `group_id` 分区 | 自定义实体/边类型与本体 | 9 类图对象，`MENTIONS` 挂 episode | episode 为溯源锚 |
| cognee | 关系库+向量库+图库 | DataPoint | 三库共享同一 UUID；`Dedupl()` 生成确定性 uuid5 | Python 类即类型；`index_fields` 决定向量化 | 嵌套字段自动成边 | pipeline 盖戳 `source_*` 字段 |
| basic-memory | Markdown + 本地 SQLite | note + observation（一行事实） | `permalink` 与路径解耦 | frontmatter `type` + `[category]` + tags | `- relation [[Note]]`，裸链接降级 `links_to`；**悬挂引用保留** | observation 定位到文件与行 |
| Mem0 | 关系库+向量库+内置图 | memory 条目 | id + 四层作用域 | 无 schema；**不建类型化关系** | 共现连接，仅参与排序 | 作用域 + metadata |
| A-Mem | 向量库+链接网络 | note（卡片盒式） | 未取得字段级说明 | 结构化属性（context/keywords/tags） | 新记忆检索历史并建链；memory evolution 回改旧记忆 | context 描述 |
| khoj / Reor / AnythingLLM | 向量库 | **无卡片抽象，只有 chunk** | chunk 内部 id | 无 | 无 | chunk→文件/行区间 |
| Microsoft GraphRAG | Parquet/CSV | entities/relationships/text_units/communities | 双 ID：UUID + `human_readable_id` | `entities.type`，可由配置固定 | 关系表 + `text_unit_ids[]` 双向反查 | text_units 为溯源单元 |

一手材料缺口：AnythingLLM 分块文档正文被 Cloudflare 拦截；A-Mem 仓库正文不可达（仅用论文摘要）；Tana/RemNote/Trilium 的 ID 生成算法无官方说明；SiYuan 无「引用计数」字段，只能由 `refs` 聚合（推断）。

## 2. 值得吸收的机制（映射到本项目）

| 机制 | 来源 | 映射到 CR-137 |
| --- | --- | --- |
| 引用物化为独立边表，并保存原始引用语法 | SiYuan `refs` | `kb_card_link` 存 `rationale` + `rawText`，换语法时可无损重写 |
| 主键不可变、定位信息冗余存放 | SiYuan `blocks` 的 `id`+`path` | `cardId` 与 `relativeUri` 分列，移动目录不改 ID |
| 类型属性放 K/V 表，不给主表加列 | SiYuan `attributes` | 新增 `kb_card_attr`，领域字段不进 `kb_card` |
| 类型定义在类型上、实例继承，且允许多父 | Tana supertag、Logseq `Extends` | `kb_card_subtype` + `hubEligible`；多枢纽归属天然支持「多父」 |
| 双 ID：机器 UUID + 人读短号 | GraphRAG `human_readable_id` | `cardId` + `shortCode` |
| 双时间轴，失效而非删除，失效时改写叙事 | Graphiti | `validAt/invalidAt` 与 `createdAt/expiredAt` 分离；`superseded` 保留旧卡 |
| 稳定 permalink 与路径解耦 | basic-memory | 卡片 ID 不随 `.cards/` 目录移动变化 |
| 最小事实单元单独索引 | basic-memory observation、cognee `index_fields` | 卡片独立 FTS/向量，不与 chunk 混索引 |
| 悬挂引用保留、目标恢复即重连 | basic-memory v0.24 修复 | 断边改 `revoked` 保留 `toCardId`，不级联删除 |
| 增量字段进 schema（`period`/`size`） | GraphRAG communities | 面的社区统计预留 `period`，避免全量重算 |

## 3. 坑与代价（均有实例证据）

1. **块 ID 写在内容里就会被内容改写弄丢**。SiYuan 把 id 同时写进 `ial`，块被拆分/合并或外部工具重写后 id 丢失，官方只能提供失效引用查询 API 兜底。→ 结论：卡片 ID 必须独立于正文，写在 frontmatter。
2. **重命名/复制导致引用失效是产品级痛点**，相关 issue 长期存在。→ 结论：ID 与路径解耦；移动、改名不改 ID。
3. **图数据库的运维成本真实存在**，有产品从外部图库回退到内置实现；文件版把整图载入内存也是后续改用 SQLite 的直接原因。→ 结论：本项目不引入图库。
4. **三库同 id 的双写最难在删除**：跨库写入若不在同一事务边界，会出现「图里有、向量里没有」，且多数实现是永久删除、无软删。→ 结论：向量只作可重建派生物，不进主存。
5. **chunk 无稳定身份**：改分块参数就要全量重建，且无法回答「这条结论出自哪一句」。→ 结论：卡片身份独立于 chunk，chunk 只作锚点容器。
6. **LLM 自动建边会腐化**：有实现被指出「链接不校验目标存在」「演化静默改写历史」。→ 结论：模型只提议；边必须有 rationale；改动留账本。
7. **权限过滤不能事后做**：分区键要在主键/索引层，否则先召回后遮蔽等于先泄露。→ 结论：`libraryId` 在每张表主键首位，检索前过滤。

## 4. 结论

- 数据模型参照「关系库 + 邻接表 + 全文索引」的成熟形态，不引入图数据库。
- 卡片契约采用「文件为权威 + DB 投影」，与既有原文/索引分工一致。
- 关系模型采用「类型化谓词 + rationale + 双时间轴 + 悬挂保留」，这是当前证据最充分的一组。
- 明确不采用：三库同 id 双写、全量内存图、无类型共现边、chunk-only 主模型。
