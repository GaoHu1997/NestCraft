# LLD-CR137：知识卡片层实现方案

> **2026-12-04 P4 收尾（feature/FEAT-045-knowledge-cards-p4）**：① 注册只读 AI 工具 `knowledge_cards`（search/card/hub，项目侧只返回已确认卡片与断言边），并加入平台权限、策略、工具组与白名单；② 实现高频实体提升为概念卡候选（≥3 张卡片，生成 `proposed` 概念卡并回填 `promotedCardId`）；③ 实现卡片回收站（删除移入 `.cards/.recycle/`、列表、恢复），状态与提升记录联动。新增 2 项 Rust 测试（编译通过，执行仍受本机 `0xc0000139` 阻断）。仍未接供应商设置页、未做真实 Tauri 窗口验收。

> **2026-12-04 P3 模型抽取（feature/FEAT-045-knowledge-cards-p3）**：新增 `kb_cards_extract_model`，按块调用模型输出 `{cards:[type,title,body,qualifier,quote]}`，逐卡校验类型/长度/引文逐字命中后以 `origin=model,status=proposed` 入库；未配置时返回 `KB_CARD_MODEL_UNCONFIGURED`。本机用 `http://127.0.0.1:3425`（OpenAI/Anthropic 双协议，模型 `group/glm-5.3-flash`）直连实测：Python 样例 5 卡 5/5 引文命中；Rust 端到端探针（`cargo run --example card_probe`，临时 SQLite + 真实 HTTP）生成 4 张候选卡（method/data/claim/question），引文全部逐字命中。未在 Tauri 窗口内执行。模型配置当前通过 `KB_CARD_MODEL_ENDPOINT/KEY/NAME/PROTOCOL` 环境变量注入，尚未接入供应商设置页。

> **2026-12-04 P1/P2 增量（feature/FEAT-045-knowledge-cards-p2）**：新增确定性规则抽取（定义句/步骤段/表格行/结论句/案例段/问答六类候选，去重并生成同文档 supports 建议）、卡片检索（枢纽优先、无枢纽回退标记）、质量统计（锚点实时复核/孤儿/重复/枢纽覆盖）、枢纽面数据；前端新增规则抽取、搜索、质量、面面板。`cargo check --lib --tests` 与 `npm run build` 通过；Rust 测试仍受本机 `0xc0000139` 未执行。P3 模型增强抽取与 AI 工具接线未实现。

> **2026-12-04 P0 实现（独立工作区 feature/FEAT-045-knowledge-cards）**：已落地卡片文件（`.cards/*.card.md`）与 SQLite 投影、逐字锚点校验、跨文档枢纽约束（`contradicts`/`rebuts` 例外）、枢纽成员增删、待审阅队列、卡片星链与详情浮层、新建卡片入口。`cargo check --lib` 与 `npm run build`（tsc + vite）通过；4 项 Rust 单元测试已编译，但本机 `cargo test` 进程启动即报 `0xc0000139 STATUS_ENTRYPOINT_NOT_FOUND`（既有 `kb_links` 测试同样失败，属环境问题），**测试未执行**。未做真实 Tauri/WebView2、真实库迁移与用户验收。

- 关联：[CR-137](../PRD/CR-137-知识卡片层与卡片盒语义网络.md)、[DB-CR137](../DB/DB-CR137-知识卡片数据设计.md)、[FEAT-045](../Plan/Feature/FEAT-045-知识卡片层.md)。
- 状态：**草案，待评审；无编码授权**。10 项范围决策已确认（见 [PRD §11](../PRD/CR-137-知识卡片层与卡片盒语义网络.md#11-决策记录)），其中 **D6 决定实体并入卡片**；UI 设计稿 [UI-CR137-v2](../UI/文档/UI-CR137-知识卡片星链与卡片浮层.md) 已出。本文只定义方案，不改正式源码。
- 本次要解决的问题：现有知识库只有「文档—切片—实体」三件，缺少可引用、可类型化、可桥接的原子卡片，导致「先找方法再找案例」无法实现。

## 1. 结论先行

不新建图数据库，不重做索引，不删除实体数据。在现有「原文 → 切片」管线上**增加一条卡片管线**，并把实体并入卡片成为唯一图谱节点：

```
原件（权威，不参与语义连线）
   └─ kb_chunk（既有切片：章节/字节区间/代际/源hash）
         └─ kb_card（新增：类型 + 断言正文 + 限定条件）
                ├─ kb_card_anchor ──► 逐字证据（复用切片，不复制正文）
                ├─ kb_card_link（类型化 + rationale + 跨文档必须经枢纽）
                ├─ kb_card_hub（枢纽归属：方法/概念卡）
                ├─ kb_card_entity ──► 实体提及（仅索引，不单独成图）
                └─ kb_card_fts / kb_card_embed（检索）
```

四条硬约束贯穿全文：

1. **卡片是文件**（`.cards/**/*.card.md`），DB 是投影；原文仍是唯一证据源。
2. **跨文档必须经枢纽**；`contradicts`/`rebuts` 例外。
3. **模型只提议、owner 才接受**；模型候选不得触碰 `origin=owner` 的卡片。
4. **失效而非删除**：原文变了，卡片降级为 `stale` 并进复核队列。

## 2. 现状基线

已核对的代码事实（用于判断复用点与改动边界）：

| 能力 | 位置 | 复用方式 |
| --- | --- | --- |
| 知识库与切片 | `kb_index.rs:44` 迁移、`kb_index.rs:54` `kb_chunk`（`noteId/parseGeneration/ordinal/startByte/endByte/text/heading/sourceHash`） | 锚点直接用这组字段定位，不再新切分 |
| 有界读取与游标 | `kb_index.rs` 的 `gateway_read_chunk_conn`／`gateway_read_cursor_conn`／`fit_response` | 卡片锚点回读走同一网关，天然有字节预算 |
| 全文索引 | `kb_tantivy.rs`、`kb_index.rs` 的分区 FTS 与 `tokenizerVersion` | 卡片新增独立分区表，复用同一分词与重建流程 |
| 向量 | `kb_semantic.rs`（本地 BGE、int8、RRF 混合） | 卡片向量复用同一模型与维度，新增表不加依赖 |
| 文档引用图 | `kb_graph.rs:199` `build_graph`、`kb_graph.rs:335` `kb_graph` | 作为「候选桥接信号」，不直接变卡片边 |
| 实体—关系—证据 | `kb_entities.rs:82` `EntityNode`、`:85` `Evidence`、`:100` `EntityEdge`、`:145` `migrate`、`:552` `graph_read_full` | 证据三件套（quote/range/sourceHash）与发布事务模式直接照搬 |
| 实体图 AI 查询 | `kb_entity_graph_api.rs:301` `knowledge_graph_ai_query`，限 50 节点/100 边/每边 2 证据/16 KiB | 卡片查询沿用同一预算模型与错误语义 |
| 所有者账本 | `kb_entity_canonical.rs` 的 `ResolutionOp`（幂等、expected hash、undo） | 卡片的接受/合并/拆分/撤销照此实现 |
| 编纂候选页 | `kb_compile.rs`（source-summary/entity/concept/topic/index 候选，可审阅发布） | 提供「整页转卡」入口与审阅交互骨架 |
| 权限与代际 | `kb_snapshot.rs`、`project_library_grant`、撤权 epoch 复检 | 卡片读取必须走同一复检，不得新开旁路 |
| AI 工具 | `kb_tools.rs` 的 `knowledge_search/read/links/graph/list` | 新增 `knowledge_cards` 系列，不改既有五个工具语义 |

**关键差距**：`kb_chunk` 不可编辑、不可独立引用、无类型；`kb_compile` 产物是整页；实体边是「实体—实体」，无法表达「这张案例卡使用方法卡 M」。因此卡片层不是重命名，而是新增实体与新增边类型。

## 3. 领域模型

### 3.1 卡片边界判定（可执行，不靠感觉）

一张卡片的判定三问，全部为「是」才成立：

1. **可独立**：不读原文也能理解主语、时间、条件（允许读卡片 `qualifier`）。
2. **可检验**：能回答「它错了吗」，即存在反例或数据可推翻。
3. **单一**：换一个主语后，该断言不再成立（否则是两张卡）。

不满足时**不拆**，退回「段落锚点」——检索仍能命中切片，只是没有卡片。这比强行拆出一堆半句话更可用。

### 3.2 类型与关系

类型固定六类（`claim/case/data/method/concept/question`），领域差异用 `subtype`，两级到顶。类型与问题模板的对应见 [PRD §4.2](../PRD/CR-137-知识卡片层与卡片盒语义网络.md#42-卡片类型由回答哪类问题定义)。

关系谓词采用「成熟本体优先、自创兜底」策略，避免每次讨论都重造词表：

| 分组 | 谓词 | 出处 |
| --- | --- | --- |
| 论证 | `supports`、`contradicts`、`qualifies`、`rebuts` | IBIS / Toulmin / 论证挖掘常用三类关系 |
| 例证 | `exemplifies`、`counterexample` | 案例卡→方法卡/主张卡 |
| 使用 | `uses_method`、`applied_to`、`measured_by`、`provides_data_for` | CiTO 的 `usesMethodIn`/`providesDataFor` 语义 |
| 结构 | `part_of`、`prerequisite`、`step_of` | 方法卡内部步骤 |
| 概念 | `defines`、`specializes`、`generalizes`、`contrasts_with` | SKOS `broader/narrower/related` 的收敛 |
| 版本 | `supersedes`、`derived_from`、`merged_from` | PROV-O `wasRevisionOf`/`wasDerivedFrom` |

`custom:<name>` 保留给领域扩展；每库最多 10 个自定义谓词，需登记 `label` 与 `inverse`（可选）。映射表在配置里版本化，新增谓词不迁移历史边。

**每条边必须有 `rationale`**：这是在实现「链接必须说明为什么连」。没有 rationale 的边在卡片盒里只是噪音，删掉比留着好。

### 3.3 枢纽

- 枢纽资格：`cardType ∈ {method, concept}` 且 `kb_card_subtype.hubEligible=1`。
- 归属：`kb_card_hub(hub, card)` 多对多；一张普通卡可归属多个枢纽（如同时属于「检索策略」与「知识组织」）。
- 桥接校验（写事务内执行，失败整体回滚）：

```
if scope == 'bridge' and predicate not in ('contradicts','rebuts'):
    require hubCardId != null
    require hub.cardType in ('method','concept') and hubEligible
    require belongs_to(from, hub) and belongs_to(to, hub)
    require from.noteId != to.noteId          # 跨文档才算 bridge
    require from.libraryId == to.libraryId == hub.libraryId
```

- 同文档边：`scope='intra'`，规则可自动 `asserted`（可撤销），仍需 rationale（由规则模板生成，如「同章节共现」）。
- 跨文档边：一律 `proposed`，owner 接受后 `asserted`。

### 3.4 实体并入卡片（D6）

**一套节点、一套边**：卡片是图中唯一节点；实体不再是节点，只作为卡片的 `mentions` 索引存在。

| 层 | 合并前 | 合并后 |
| --- | --- | --- |
| 图节点 | 实体节点 + 卡片节点 | 只有卡片节点 |
| 图边 | 实体事实边 + 卡片关系边 | 只有卡片关系边 |
| 实体作用 | 独立可视化与查询 | 卡片标签；用于「找提到 X 的卡片」与检索加权 |
| 实体主页 | 实体详情面板 | 需要时建 `concept` 卡承接；不是自动为每个实体建卡 |
| canonical 合并 | 实体级 merge/split | 概念卡级 merge/split，账本语义不变 |

落地规则：

- 卡片保存 `mentions[]`（实体名 + 可选既有 mention ID），写入 `kb_card_entity`，**不再创建独立实体图投影**。
- 读接口不再返回独立实体节点/边；检索时实体只用于过滤与加权（「提到 X 的卡片」）。
- 原有 `kb_entities` / `kb_entity_graph_api` 保留为后台索引与迁移来源，但 UI 不再暴露独立实体图层；是否为概念卡的提升候选由 `kb_entity_promotion` 记录。
- 概念卡与被合并实体的映射保留在 `kb_card_entity.promotedCardId`，概念卡合并/拆分时同步更新该映射，并写同一操作账本。
- 实体图换代不影响卡片：`mentions` 名称匹配失败仅让实体标签显示「已过期」，卡片本身与锚点不受影响。

### 3.5 锚点与重定位

锚点不是「记下位置」，而是「保证这条引文今天仍在原文里」。因此定位按四级顺序，**优先内容、其次位置**：

1. 同代际 + 同 ordinal + 同区间逐字相等 → `current`。
2. 同代际、该文档任意切片内 `quote` 唯一命中 → 重定位（更新 ordinal 与区间）。
3. 新代际、任意切片内 `quote` 唯一命中 → 重定位并更新 `parseGeneration`。
4. 零命中或多处命中 → `stale`，多处命中时把候选位置交给 UI 让用户挑。

这条设计直接来自对现有切片的观察：`kb_chunk` 的 `parseGeneration` 会随分块器/标题解析升级整体换代，而原文没变。若只按 `ordinal` 校验，**一次解析器升级会把全库卡片判为失效**，用户会立刻放弃这个功能。用逐字引文做重定位键，代价是锚点必须存 `quote`（本来也要存，用于证据展示），收益是升级不误伤。

引文长度要求：≥8 个汉字或 ≥15 字符；过短的引文（如「如下」）多处命中率高，直接拒绝建锚点。

同一锚点重定位超过 3 次 → 管理面提示改为更长引文或改为章节级引用。这不是错误，是「引文不够独特」的信号。

## 4. 卡片生产管线

三条入口，优先级从高到低：

### 4.1 owner 手写（P0）

- 新建卡片：选类型 → 填标题与正文 → 从阅读器选区「加入证据」写入 `sources[]`。
- 选区即锚点：阅读器已有字节区间与 chunk 映射，直接写入 `startByte/endByte/quote/sourceHash`，零成本获得可核验证据。
- 文件落 `.cards/_inbox/`，用户可再移动到枢纽目录。

### 4.2 编纂页转卡（P0）

现有编纂候选页（来源摘要/概念页/主题总览）作为输入，提供「拆为卡片」动作：

- `source-summary` 页 → 1 张 `claim`（摘要断言）+ n 张 `claim`（各段主张），每张保留该页的 `sourceRefs` 作为锚点候选。
- `topic` 页 → 1 张 `concept` 或 `method` 卡（`hubEligible=1`），作为枢纽。
- `concept` 页 → 1 张 `concept` 卡。
- 拆分是**用户显式操作**，不自动执行；拆分结果进 `proposed`，保留与原页的 `derived_from` 边。

### 4.3 规则抽取（P1，无需模型）

按确定性规则从切片生成候选卡，覆盖高价值结构：

| 规则 | 触发 | 产出类型 |
| --- | --- | --- |
| 定义句 | `X 是/指/称为 Y`、`X refers to` | `concept` |
| 步骤段 | 有序列表 + 章节标题含「步骤/流程/如何/操作」 | `method`（子卡 `step_of`） |
| 表格数值 | Markdown 表格/CSV 表体 | `data`（每行一卡，带表头作口径） |
| 结论句 | 「因此/综上/结论是/表明」+ 完整句 | `claim` |
| 案例段 | 章节标题含「案例/复盘/实践/实验」 | `case` |
| 问答段 | 「问题：… 答：…」结构 | `question` + 答案卡 |

规则产出 `origin='rule'`、`status='proposed'`，需 owner 一键接受；单词条失败不影响整批。规则版本写入 `ruleVersion`，升级后旧候选自然失效（复用实体抽取的指纹机制）。

### 4.4 模型增强抽取（P3，默认关闭）

- 复用 `EntityConfig` 的预算/同意/缓存/指纹机制（`kb_entities.rs` 的 `config_hash`、`cache_key`、`prepare_with_cache_scope` 模式）。
- 输出必须是 `Extraction { cards: [{type, title, body, qualifier, anchors:[{quote, ordinal}], links:[{to, predicate, rationale}]}] }`，**只允许引用输入切片内的逐字引文**，否则整轮拒收（与实体证据同一标准：`validate_extraction`）。
- 进 `proposed`，绝不直接 `active`。
- 明确写入文档的风险：GraphRAG 官方文档承认 claim 层「generally requires prompt tuning to be useful」；因此上线前必须做 100 段小样本人工评估（自足率、断章取义率），达不到阈值就只保留规则抽取。

## 5. 关系与桥接的建立

### 5.1 候选生成（不自动成边）

- 同文档：共享实体、共享锚点、章节相邻、显式 `[[wikilink]]`。规则生成 `proposed`，owner 接受后 `asserted`。
- 跨文档：仅生成「桥接建议」——找共同实体/共同近邻，提议「把 A 与 B 都归到枢纽 H」。**不直接生成跨文档边**，因为跨文档边必须有人解释。
- 现有 `kb_graph` 的文档引用：若文档 A 引用文档 B，且两文档各有卡，生成「桥接待办」而不是自动边。

### 5.2 谓词推断

第一版不做自动谓词推断（准确率不可控）。规则只给「相关」信号，谓词由 owner 在 UI 选择，或由模型在 P3 给出 `proposed` 建议并附理由。谓词与 `rationale` 必须同时提交，UI 不允许只选谓词不写理由。

### 5.3 编辑与撤销

- 边的增删改都写 `kb_card_op`，带 `idempotencyKey`。
- `merge`：保留 `merged_from` 边，被合并卡 `superseded`，其入边重指向（账本记录 before/after 快照）。
- `split`：新卡继承锚点，原子卡 `superseded`，两卡间 `derived_from`。
- `undo`：按 `beforeJson` 恢复，`undo` 自身留不可再撤销的账。

### 5.4 悬挂引用与断链

- 目标卡被删除/合并后，指向它的边**不级联删除**，改为 `revoked` 并保留 `toCardId` 原值。
- 目标卡恢复（撤销删除、撤销合并）时，对应边回到 `asserted`，无需用户重建。
- 查询默认不返回 `revoked` 边，但管理面必须能看到「断链数」与清单；断链是维护信号，不是数据错误。
- 同理，锚点指向的原文被删除时卡片进 `stale`，不删除卡片与其边；重新导入同名文档后，重定位逻辑会自动重连。

## 6. 检索路由

### 6.1 双通道召回

```
query
 ├─ 低层通道：卡片 FTS(title/body/aliases) + 卡片向量 → topN 卡片
 └─ 高层通道：枢纽 FTS + 枢纽向量 + 枢纽下卡片聚合文本 → topM 枢纽
```

高层通道对应 LightRAG 的「高层关键词」思路：抽象问题（「这个领域怎么做知识组织」）应该命中枢纽，而不是碰巧出现关键词的某张数据卡。

### 6.2 展开与组装

1. 枢纽命中 → 取 `belongs_to` 卡片 + `asserted` 出边（`uses_method`/`exemplifies`/`provides_data_for` 优先）→ 卡片 → 锚点 → 原文片段（前后各 1 句）。
2. 无枢纽命中 → 低层卡片直出；仍无 → **回退现有切片混合检索**（FTS+BGE+RRF），不降低现状可用性。
3. 排序：谓词权重 × 命中位置（title > body）× 枢纽跳数（1 跳优先）× 时效（`stale` 降权，不剔除）。
4. 组装结果必须分段标注：`asserted` 事实、`proposed` 候选、`stale` 过期、`similarity` 相近（非事实）。四段不得混排。

### 6.3 预算

沿用实体图 AI 查询的预算模型：卡片 ≤20、边 ≤40、每卡锚点 ≤2、引文 ≤400 字符、原文片段 ≤800 字符、总响应 ≤16 KiB；超限返回 `truncated`/`budgetExhausted`，不静默截断也不伪造「无结果」。

### 6.4 AI 工具

新增只读工具（不新增写权限）：

| 工具 | 作用 | 关键参数 |
| --- | --- | --- |
| `knowledge_cards` | 检索卡片与枢纽，返回卡+证据+位置 | `query`, `type?`, `hubId?`, `limit` |
| `knowledge_card` | 取单卡全文、锚点、入出边 | `cardId` |
| `knowledge_hub` | 取枢纽及其下卡片、覆盖统计 | `hubId` 或 `query` |
| `knowledge_card_neighbors` | 有界邻域（≤2 跳） | `cardId`, `depth ≤2`, `predicate?` |

约束：`projectId` 必填、授权复检在返回前、不返回 `proposed` 候选（项目侧）、不返回未授权库的计数。

## 7. 代码落点

| 模块 | 文件 | 职责 |
| --- | --- | --- |
| 卡片模型与 CRUD | 新增 `src-tauri/src/commands/kb_cards.rs` | 文件解析/写回、投影更新、状态机、校验 |
| 卡片迁移 | 同文件 `migrate()` | 幂等建表，由 `lib.rs` 启动调用（不改 `db.rs` 既有表） |
| 规则抽取 | 新增 `src-tauri/src/commands/kb_cards_rules.rs` | 六类规则、指纹、批量 |
| 模型抽取 | 新增 `src-tauri/src/commands/kb_cards_extract.rs` | 复用实体抽取的预算/缓存/同意/校验骨架 |
| 关系与枢纽 | 新增 `src-tauri/src/commands/kb_cards_graph.rs` | 桥接校验、邻域、候选边、账本动作、枢纽成员管理 |
| 实体并入 | 新增 `src-tauri/src/commands/kb_cards_entities.rs` | `mentions` 解析、实体→概念卡提升候选、`promotedCardId` 映射；不改既有实体图查询 |
| 检索 | 新增 `src-tauri/src/commands/kb_cards_search.rs` | 双通道、RRF、预算裁剪 |
| AI 接线 | `kb_tools.rs` + `ai_tools.rs` schema | 四个只读工具，复用 `kb_entity_graph_api` 的预算实现 |
| 编纂转卡 | `kb_compile.rs` 增量 | 「拆为卡片」动作，调用 `kb_cards.rs` |
| UI | 新增 `src/modules/knowledge/CardGraph.tsx`、`CardDetail.tsx`、`HubMembers.tsx`、`CardReviewQueue.tsx` | 单一卡片图；实体只作提及 chip，不再有图层开关；需先过 UI 设计准入，见 §8 |

**不改**：`kb_index.rs` 的切片语义、`kb_entities.rs` 的既有抽取与证据结构（仅停止其 UI 图层消费，保留后台查询与迁移能力）、`kb_graph.rs` 的文档引用图、`files` 的受管根与回收站、`project_library_grant` 的授权字段。

## 8. UI 落点与准入

已出设计 [UI-CR137-v2](../UI/文档/UI-CR137-知识卡片星链与卡片浮层.md)（[可操作稿](../UI/knowledge-cards-cr137/index.html)，[验证 48 项](../UI/knowledge-cards-cr137/design-validation.json)），覆盖：

1. 卡片星链：六类语义色、枢纽外环、矛盾虚线、类型图例筛选。
2. 卡片浮层：卡号与来源、断言标题、类型/状态、成立条件、正文（6 行截断可展开）、证据引文与「查看原文位置」、带 rationale 的关系列表、动作区。
3. 状态：空库/读取中/读取失败/无权限、待接受候选、证据过期、深浅主题、390 宽底部抽屉。
4. 单一卡片图：不再有「实体图/卡片图」图层开关；实体以卡片浮层里的「提到的实体」chip 呈现，点击可筛选。
5. 滚动条：`UI-SCROLL-001` 仅在滚动时显示，停止 700ms 隐藏。

**已出稿**：枢纽成员管理面板、批量审阅队列（v2 新增）。**尚未出稿**：领域面/时间面布局，实现前需补。

**2026-12-17 增量（UI-CR137-v3 微星节点）**：v2 的节点球体渲染已被 v3 取代。`CardGraph.tsx` 按 v3 绘制普通 4 CSS px／枢纽 7 CSS px 单色实心点，景深系数 `clamp(dist/max(60,depth), 0.88, 1.12)` 不乘投影 `scale`；移除径向渐变、高光、光晕与常驻外环；悬停／选中为距外沿 3px 的同色细环（0.85／1.05px）；命中半径与视觉尺寸分离（鼠标 11px／触控 22px，最近中心优先，位移 >3px 不选中）。记录：[WP-CR137-FEAT045](WP-CR137-FEAT045-微星节点.md)／[验证报告](../Test/REPORT-CR137-FEAT045-微星节点验证.md)。无接口、数据或滚动容器变更。

## 9. 对现有知识库的改造路径

这是用户最关心的落地部分，按「不动存量、并联增量」推进。

### 9.1 阶段 0：盘点与基线（不改数据）

- 统计每库文档数、切片数、实体数、链接数、链接解析率。
- 抽样 50 段做人工标注：「这段应产出几张卡、什么类型」。这是后续抽取质量的**唯一基线**，没有它就无法判断拆卡是否划算。
- 记录现状检索质量（20 条真实问题，Recall@5 与引用正确性），作为 P2 的对照。

### 9.2 阶段 1：卡片可用（P0）

1. 建表 + 扫 `.cards/` 目录（库内新建隐藏目录，与现有受管目录同级）。
2. 手写卡片 + 阅读器选区加证据 + 锚点跳转。
3. 编纂页「拆为卡片」。
4. 卡片 FTS 与向量接线，管理面能看到卡片数、孤儿卡、锚点失效数。

此阶段结束即可回答「卡片对我有没有用」，再决定是否继续。

### 9.3 阶段 2：规模化（P1）

1. 六类规则抽取，跑全库，产出 `proposed` 候选。
2. 批量审阅（接受/合并/拒绝）。
3. 同文档关系自动建 `proposed`。
4. 去重：`assertionHash` 冲突合并。

### 9.4 阶段 3：面与桥接（P2）

1. 枢纽卡（方法/概念）+ 归属维护。
2. 跨文档桥接候选与校验。
3. 双通道检索 + 回退 + 四个 AI 工具。
4. 方法面/领域面/时间面视图。

### 9.5 阶段 4：模型与治理（P3）

1. 模型增强抽取（小样本评估通过后开启）。
2. 质量看板、失效复核队列、拆分合并账本 UI。

### 9.6 存量数据的处置

| 存量 | 处置 | 不做什么 |
| --- | --- | --- |
| 原文与切片 | 不动，直接作锚点 | 不重新切分、不重写正文 |
| 实体图 | 作为 `mentions` 与概念卡提升候选的输入；不再单独出图 | 不删除实体数据、不改写实体 ID；不自动为每个实体建概念卡 |
| `[[wikilink]]` | 转「桥接待办」候选 | 不自动变成跨文档卡片边（会绕过枢纽规则） |
| 编纂页 | 提供显式「拆为卡片」 | 不自动拆、不覆盖已接受内容 |
| 向量索引 | 新增卡片命名空间 | 不改既有 chunk 向量、不换模型 |
| 授权 | 继承库授权 | 不新增卡片级授权、不允许项目侧写 |

## 10. 验证方案

| 项 | 方法 | 阈值 |
| --- | --- | --- |
| 锚点逐字命中 | 对全部 `active` 卡锚点做 chunk 文本比对 | ≥99% |
| 卡片自足率 | 50 张随机卡人工盲评 | ≥85% |
| 断章取义率 | 对照原文方向人工判定 | ≤5% |
| 重复率 | `assertionHash` 冲突/新增 | ≤3% |
| 枢纽覆盖率 | 跨文档 `asserted` 边经枢纽比例 | ≥95% |
| 桥接正确率 | 50 条跨文档边人工判定「枢纽是否合理」 | ≥80% |
| 检索增益 | 20 条真实问题，卡片路由 vs 切片基线 Recall@5 | ≥+10% |
| 回退不劣化 | 无枢纽命中时与现状对比 | 不低于基线 |
| 失效正确性 | 改写/删除原文后卡片状态与检索过滤 | 100% 正确 |
| 权限 | 撤权/恢复/跨项目读取 | 零泄露 |
| 性能 | 1 万卡库的双通道查询 p95 | ≤300 ms（本地） |

不达标的处理：抽取质量不达标 → 关闭模型抽取只留规则；检索增益不达标 → 卡片只做人工导航入口，不进 AI 工具；索引膨胀超预算 → 先只索引 title+qualifier，正文走按需读取。

## 11. 风险与取舍

| 风险 | 依据 | 对策 |
| --- | --- | --- |
| 命题化索引膨胀 | Dense X 中命题数约为段落 6.2 倍 | 卡片是选择性抽取，不追求全量命题化；设每文档上限 |
| 抽取质量不足 | GraphRAG 明示 claim 层需 prompt tuning | 先规则后模型；100 段小样本评估门槛 |
| 卡片盒「建了没人维护」 | 卡片盒方法论的常见失败 | 默认模型/规则提议 + 一键接受；孤儿率告警；不强制手写 |
| 与编纂页职责重叠 | 两者都在「生成知识」 | 明确分工：编纂页面向人读，卡片面向检索；编纂页可由卡片聚合（后续） |
| 跨文档规则过严导致用不起来 | 强制经枢纽会挡住合理直连 | `contradicts`/`rebuts` 例外；桥接候选一键建枢纽 |
| SQLite 规模 | 150 万卡估算 1.5–2.5 GB | 正文留文件，DB 存投影；超 50 万卡按库分片 |
| 实体合并后信息丢失 | 原实体图有约 4 千级实体，全部提升为概念卡会淹没图 | 只提升高频/高连接/被引用的实体；其余作标签；原实体数据保留可回查 |
| 概念卡与实体不同步 | 概念卡改名后旧 mention 名称匹配失败 | `promotedCardId` + 别名表；失效只降级标签，不破坏卡片与锚点 |

## 12. 未决项

1. 卡片目录是否进入现有 `knowledge_note_index`（作为普通 note 参与全文索引）还是独立命名空间。倾向独立：避免卡片污染原文检索，也避免原文删除逻辑误伤卡片。
2. 卡片文件是否纳入现有回收站与 CAS 冲突保护。倾向纳入（复用即可，无需新机制），但需确认 `.cards/` 是否被现有扫库忽略。
3. 枢纽是否允许「无正文的纯结构卡」。倾向允许，但必须写「为什么这些卡属于它」。
4. 跨库枢纽（一个方法卡服务多个库）明确不做，留待独立需求。
5. `question` 卡是否需要「已解决」状态机。第一版用 `status` 复用即可。

## 13. 依据与参考

本节只列**本方案实际采用的机制**及其出处，不替代具体设计；未核实项已标注。

| 出处 | 采用的机制 | 用在哪 |
| --- | --- | --- |
| [Notecards in a nutshell](https://dl.acm.org/doi/10.1145/30851.30859)（CHI'87） | 卡片 + **类型化链接**构成语义网络；卡片类型与链接类型是两套可扩展层次；导航视图与归档容器分离 | §3 模型、§4.2「面」不是新数据 |
| [Dense X Retrieval](https://aclanthology.org/2024.emnlp-main.845/)（EMNLP 2024） | 命题级检索的实证收益（Recall@20 相对提升约 10）与代价（索引约为段落 6.2 倍、约 3% 命题不自足） | §3.1 拆卡判定、§11 风险、§10 阈值 |
| [GraphRAG](https://arxiv.org/abs/2404.16130) 及[官方数据流说明](https://microsoft.github.io/graphrag/index/default_dataflow/) | 分层抽取（切片→实体/关系→可选 claim→社区摘要）；官方明确 claim 层默认关闭、需提示词调优 | §4.4 模型抽取放 P3、§11 风险 |
| [LightRAG](https://arxiv.org/abs/2410.05779) | 低层（具体）与高层（主题）双通道检索 | §6.1 双通道召回 |
| [RAPTOR](https://arxiv.org/abs/2401.18059) | 摘要节点与叶节点同处一个可检索空间 | §4.2 摘要卡、§6 检索 |
| [KAG](https://arxiv.org/abs/2409.13731) | 图与原文互索引，节点必须能回到原文片段 | §3.5 锚点、§2 不脱离原文 |
| [Zep: 时序知识图谱](https://arxiv.org/abs/2501.13956) 与[双时态实现说明](https://www.getzep.com/blog/beyond-static-knowledge-graphs/) | 事务时间与世界时间分离；冲突时**失效而非删除**，保留旧事实 | §3、[DB §3.1](../DB/DB-CR137-知识卡片数据设计.md#31-卡片投影) 四个时间字段 |
| [Nanopublication schema](https://github.com/Nanopublication/Guidelines/blob/master/nschema.ttl) | 断言 / 断言溯源 / 发布信息三段式；内容寻址天然去重 | DB §3.1 `assertionHash`、§3.2 锚点 |
| [CiTO](https://sparontologies.github.io/cito/2018-02-12/cito.html) | 引用意图作为谓词（usesMethodIn / providesDataFor / disputes / corrects 等） | §3.2 谓词表 |
| [IBIS / gIBIS](https://dl.acm.org/doi/10.1145/58566.59297) | issue / position / argument 节点 + supports / objects-to / specializes / replaces 链接 | §3.2 论证组谓词、`question` 类型 |
| [Toulmin 模型](https://icar.cnrs.fr/dicoplantin/layout-of-argument-toulmin-e/) | claim / grounds / warrant / **qualifier** / **rebuttal** 分离 | 卡片 `qualifier` 字段、`rebuts` 谓词 |
| [W3C PROV-O](https://www.w3.org/TR/prov-o/) | `wasDerivedFrom` / `wasRevisionOf` / `invalidatedAtTime` | 版本组谓词、时间字段 |
| [W3C SKOS](https://www.w3.org/TR/skos-reference/) | broader / narrower / related | 概念组谓词 |
| [Is Semantic Chunking Worth the Computational Cost?](https://arxiv.org/abs/2410.13070) | 语义分块相对定长分块的收益不稳定 | §11「不要过度工程化分块」 |
| [Remembering the Sentence: A Co-Curated Claim Graph](https://dl.acm.org/doi/full/10.1145/3805696.3846030)（JCDL 2026，**仅读摘要，未读正文**） | 段落 `CONTAINS_CLAIM` 原子 claim，保留可回溯脊柱 | 卡片↔原文的锚定思路 |

两条**未采用**的路线，记录理由以免反复讨论：

- 不引入图数据库。现有关系查询是「按端点取一/二跳」，SQLite 邻接表 + 索引足够；引入图库会带来第二份真相与运维成本，收益只在深路径查询。规模上限见 [DB §5](../DB/DB-CR137-知识卡片数据设计.md#5-容量估算)。
- 不做全量命题化。Dense X 的收益来自「把整库切成命题」，代价是 6 倍索引；本方案只对高价值结构建卡（定义句、步骤、表格行、结论句），其余留在切片层。

