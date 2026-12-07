# DB-CR137：知识卡片数据设计

- 关联：[CR-137 需求](../PRD/CR-137-知识卡片层与卡片盒语义网络.md)、[LLD-CR137](../LLD/LLD-CR137-知识卡片层实现方案.md)、[FEAT-045](../Plan/Feature/FEAT-045-知识卡片层.md)。
- 状态：**P0–P4 已实现（含 AI 工具、概念卡提升、回收站），验证中**；2026-12-03 用户已确认 10 项范围决策（不允许跨库、内置+自定义 subtype、星链卡片图、显式拆卡、进回收站不进原文索引、**实体并入卡片**、枢纽成员管理、批量审阅、六类颜色）。未执行 DDL、未迁移任何真实库。
- 权威边界：**卡片正文是库内文件（`.cards/**/*.card.md`），SQLite 只存投影与关系**。原文档仍是唯一原始证据；卡片不取代原件，实体图不被改写。

## 1. 为什么卡片是文件、而关系在库

沿用本项目既有分工（[ADR-001](../LLD/ADR-001-文档正文与统一能力网关.md)）：正文与用户资产用文件，结构化状态与派生索引用 SQLite。

- 卡片正文、类型、限定条件、来源引用写在 `.card.md` 的 frontmatter 与正文里。用户可用外部编辑器改、可用 Git 版本化、可与现有 Markdown 阅读器共用。
- 关系、锚点逐字校验结果、向量、全文索引、操作账本放 SQLite。关系是**可重建的派生结构**，且需要按端点/谓词查询，放文件会导致双向写与一致性灾难。
- 重扫 `.cards/` 目录可完整重建 DB 投影；DB 丢失不导致卡片资产丢失。反向不成立（关系需账本），因此关系写入必须走账本。

## 2. 文件格式

路径：`<library>/.cards/<hub-slug>/<card-slug>-<shortid>.card.md`；无枢纽归属时放 `.cards/_inbox/`。

```markdown
---
id: c_01JG7QK2M4
type: method
subtype: method/sop
title: 单人维护的知识库用「一卡一断言」控制检索噪声
qualifier: 库规模 < 5 万条且无专职维护者
status: active
origin: owner
aliases: [一卡一断言, 原子卡原则]
sources:
  - note: 方法论/卡片盒实践.md
    chunk: 12
    startByte: 340
    endByte: 512
    quote: "每张卡片只承载一条可以独立检验的断言，否则检索会把两件事当成一件。"
    sourceHash: "sha256:..."
---

拆卡粒度不是越细越好。检索单元用断言级，展示单元仍用段落……
```

约束：

| 项 | 规则 |
| --- | --- |
| `id` | 创建时生成、此后不变；文件移动/改名不改 `id` |
| `type` | 六类之一；`subtype` 必须在库级白名单内 |
| `sources[]` | 至少 1 条（`origin=owner` 的自撰卡允许空）；`quote` 必须与原文字节区间逐字一致 |
| `status` | 文件里只允许 `active`/`superseded`/`retracted`/`draft`；`proposed`/`stale` 是库内派生状态，不写回文件 |
| frontmatter 之外 | 正文 Markdown，不含标题层级 `#`（标题即 `title`） |

`proposed`/`stale` 不写回文件的原因：它们是**相对当前解析代的状态**，写回会造成「文件内容随索引变化」和二次冲突。文件只承载作者意图。

## 3. 表结构

### 3.1 卡片投影

```sql
CREATE TABLE IF NOT EXISTS kb_card (
  libraryId TEXT NOT NULL,
  cardId TEXT NOT NULL,
  relativeUri TEXT NOT NULL,
  cardType TEXT NOT NULL CHECK(cardType IN ('claim','case','data','method','concept','question')),
  subtype TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  qualifier TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL CHECK(origin IN ('owner','model','rule','import')),
  status TEXT NOT NULL CHECK(status IN ('draft','proposed','active','stale','superseded','retracted')),
  assertionHash TEXT NOT NULL,
  contentHash TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0),
  validAt INTEGER,
  invalidAt INTEGER,
  expiredAt INTEGER,
  supersedes TEXT,
  shortCode TEXT NOT NULL DEFAULT '',
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  PRIMARY KEY(libraryId, cardId),
  UNIQUE(libraryId, relativeUri)
);
CREATE INDEX IF NOT EXISTS idx_kb_card_status ON kb_card(libraryId, status);
CREATE INDEX IF NOT EXISTS idx_kb_card_assertion ON kb_card(libraryId, assertionHash);
CREATE INDEX IF NOT EXISTS idx_kb_card_type ON kb_card(libraryId, cardType, subtype);
```

`assertionHash` = SHA256(规范化(type + title + qualifier + body))，规范化仅做空白折叠与 Unicode 小写，不做同义改写。用于去重与合并提示，**不作主键**（正文可编辑，主键必须稳定）。

双 ID 分工：`cardId` 给机器（不可变、与路径解耦），`shortCode` 给人（如 `M-012`，库内唯一、可读、可复制进对话）。`shortCode` 冲突或缺失不影响任何查询，只是展示便利。

四个时间字段语义不同，不可混用：

| 字段 | 含义 | 来源 |
| --- | --- | --- |
| `createdAt`/`updatedAt` | 库内事务时间（写入、编辑） | 宿主时钟 |
| `validAt`/`invalidAt` | 断言在真实世界成立的时间区间 | 正文或明确元数据，**不用文件 mtime 推断** |
| `expiredAt` | 库内判定失效的时刻（被取代/撤回/证据失效） | 状态迁移时写入，只加不改 |

`expiredAt` 与 `invalidAt` 分开是刻意的：一条结论可能「世界时间上仍成立，但本库已经不用它了」，两者混用会导致历史无法回答。

### 3.2 证据锚点

```sql
CREATE TABLE IF NOT EXISTS kb_card_anchor (
  anchorId TEXT PRIMARY KEY,
  libraryId TEXT NOT NULL,
  cardId TEXT NOT NULL,
  noteId TEXT NOT NULL,
  relativeUri TEXT NOT NULL,
  parseGeneration TEXT NOT NULL,
  chunkOrdinal INTEGER NOT NULL CHECK(chunkOrdinal >= 0),
  chunkKey INTEGER,
  quote TEXT NOT NULL,
  startByte INTEGER NOT NULL CHECK(startByte >= 0),
  endByte INTEGER NOT NULL CHECK(endByte >= startByte),
  sourceHash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'primary' CHECK(role IN ('primary','supporting')),
  status TEXT NOT NULL CHECK(status IN ('current','stale','unverified')),
  verifiedGeneration TEXT,
  verifiedAt INTEGER,
  relocatedAt INTEGER,
  relocationCount INTEGER NOT NULL DEFAULT 0,
  createdAt INTEGER NOT NULL,
  UNIQUE(libraryId, cardId, noteId, chunkOrdinal, startByte, endByte)
);
CREATE INDEX IF NOT EXISTS idx_kb_card_anchor_note ON kb_card_anchor(libraryId, noteId, status);
CREATE INDEX IF NOT EXISTS idx_kb_card_anchor_card ON kb_card_anchor(libraryId, cardId, status);
```

`chunkKey` 只作调试线索，**不作外键**（自增主键在重建时会变）；定位以 `noteId + parseGeneration + chunkOrdinal + 字节区间` 为准。

`stale` 判定：当前 `kb_chunk` 对应代际的 `text[startByte..endByte]` 与 `quote` 不再逐字相等，或该 `noteId/generation/ordinal` 不存在。判定在发布事务外只读计算，写入用单条 UPDATE，不重写卡片。

**锚点重定位（关键，防解析器升级误伤）**：切片代际变化（换分块器、改标题解析）会改变 `chunkOrdinal`，但原文没变。若直接判 `stale`，一次升级就会让全库卡片失效。因此按四级顺序定位，命中即更新 `chunkOrdinal/startByte/endByte/parseGeneration` 并累加 `relocationCount`，同时写 `relocatedAt`：

1. 同代际、同 ordinal、同区间逐字相等 → 直接 `current`。
2. 同代际、该 `noteId` 任意切片内搜索 `quote` 且唯一命中 → 重定位。
3. 新代际、该 `noteId` 任意切片内搜索 `quote` 且唯一命中 → 重定位。
4. 多处命中或零命中 → `stale`，并记录候选位置（多处命中说明引文不够独特，提示补更长引文）。

`relocationCount` 超过阈值（建议 3）时在管理面提示「该卡锚点反复漂移，建议改为更长的逐字引文或直接引用章节」。


### 3.3 卡片关系

```sql
CREATE TABLE IF NOT EXISTS kb_card_link (
  linkId TEXT PRIMARY KEY,
  libraryId TEXT NOT NULL,
  fromCardId TEXT NOT NULL,
  predicate TEXT NOT NULL,
  toCardId TEXT NOT NULL,
  rationale TEXT NOT NULL CHECK(length(trim(rationale)) > 0),
  rawText TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL CHECK(scope IN ('intra','bridge')),
  hubCardId TEXT,
  origin TEXT NOT NULL CHECK(origin IN ('owner','model','rule','import')),
  status TEXT NOT NULL CHECK(status IN ('proposed','asserted','rejected','revoked')),
  evidenceAnchorId TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  UNIQUE(libraryId, fromCardId, predicate, toCardId)
);
CREATE INDEX IF NOT EXISTS idx_kb_card_link_from ON kb_card_link(libraryId, fromCardId, status);
CREATE INDEX IF NOT EXISTS idx_kb_card_link_to ON kb_card_link(libraryId, toCardId, status);
CREATE INDEX IF NOT EXISTS idx_kb_card_link_hub ON kb_card_link(libraryId, hubCardId, status);
```

`predicate` 白名单在应用层校验（见 LLD §5.2），不用 CHECK 枚举：谓词表需要版本化扩展，写进 CHECK 会导致每次扩展都要改表。`rationale` 非空是硬约束（对齐「链接必须说明为什么连」的卡片盒原则）。

跨文档约束**不在 DDL 用触发器**：它需要联查 `kb_card_hub` 与两张卡片的 `noteId`，放在写事务里校验更可控，也避免迁移顺序耦合。DDL 只保证 `scope` 与 `hubCardId` 字段存在。

`rawText` 保存用户当初写下的原始引用写法（如 `((c_01JG… "方法 M"))`）。它与 `rationale` 不是一回事：`rationale` 是「为什么连」，`rawText` 是「当初怎么写的」，后者保证将来换引用语法时能无损重写并提示用户。

**悬挂边（dangling link）必须保留**：`toCardId` 指向的卡片被删除或合并后，边不级联删除，而是 `status='revoked'` 且 `toCardId` 原样保留。理由有两条工程事实：级联删除会静默毁掉知识网络；目标卡片重建或撤销合并后，边可以自动恢复。查询时把悬挂边单独分组显示「目标已不存在」，这本身是有价值的断链检测，而不是错误状态。

### 3.4 枢纽归属

```sql
CREATE TABLE IF NOT EXISTS kb_card_hub (
  libraryId TEXT NOT NULL,
  hubCardId TEXT NOT NULL,
  cardId TEXT NOT NULL,
  addedBy TEXT NOT NULL,
  createdAt INTEGER NOT NULL,
  PRIMARY KEY(libraryId, hubCardId, cardId),
  CHECK(hubCardId <> cardId)
);
CREATE INDEX IF NOT EXISTS idx_kb_card_hub_card ON kb_card_hub(libraryId, cardId);
```

不设 `role` 字段：第一版只有「归属/不归属」，层级与排序由视图层按谓词与创建时间决定。加入 `role` 会诱导过早建模层级。

### 3.5 卡片提及实体（合并后不再有实体节点）

```sql
CREATE TABLE IF NOT EXISTS kb_card_entity (
  libraryId TEXT NOT NULL,
  cardId TEXT NOT NULL,
  entityKey TEXT NOT NULL,            -- 规范化名称或既有 mention ID
  entityLabel TEXT NOT NULL,
  promotedCardId TEXT,                -- 该实体由哪张概念卡承接；NULL 表示纯标签
  status TEXT NOT NULL CHECK(status IN ('proposed','accepted')),
  createdAt INTEGER NOT NULL,
  PRIMARY KEY(libraryId, cardId, entityKey)
);
CREATE INDEX IF NOT EXISTS idx_kb_card_entity_key ON kb_card_entity(libraryId, entityKey);
CREATE INDEX IF NOT EXISTS idx_kb_card_entity_promoted ON kb_card_entity(libraryId, promotedCardId);
```

**实体不是图节点**。`kb_card_entity` 只承担两个作用：① 卡片提到了哪些实体（检索过滤与加权）；② 需要独立讨论的实体由哪张概念卡承接（`promotedCardId`）。

`entityKey` 优先使用既有实体图的 mention ID；没有对应 mention 时用规范化名称（trim + Unicode 小写 + 空白折叠）。**不建实体表、不建实体边表、不新增实体图投影。**

### 3.5.1 实体提升为概念卡

```sql
CREATE TABLE IF NOT EXISTS kb_entity_promotion (
  libraryId TEXT NOT NULL,
  entityKey TEXT NOT NULL,
  cardId TEXT NOT NULL,               -- 承接它的概念卡
  method TEXT NOT NULL CHECK(method IN ('manual','rule','model')),
  status TEXT NOT NULL CHECK(status IN ('proposed','accepted','rejected')),
  reason TEXT NOT NULL DEFAULT '',
  createdAt INTEGER NOT NULL,
  PRIMARY KEY(libraryId, entityKey)
);
```

提升候选规则（只在需要时建卡，不批量生成）：

1. 该实体在 ≥3 张卡片中出现，或连接 ≥3 个其他实体；
2. 正文中存在定义句（「X 是/指/称为…」）；
3. 用户显式要求「为这个实体建卡」。

达标只生成 `proposed` 候选，owner 接受后才建概念卡并回填 `promotedCardId`。被提升的实体，其卡片上的 chip 变成可跳转的概念卡链接；未提升的实体仍是纯标签。

### 3.6 类型专属属性

```sql
CREATE TABLE IF NOT EXISTS kb_card_attr (
  libraryId TEXT NOT NULL,
  cardId TEXT NOT NULL,
  name TEXT NOT NULL,
  value TEXT NOT NULL,
  valueType TEXT NOT NULL CHECK(valueType IN ('text','number','date','bool','url','card')),
  createdAt INTEGER NOT NULL,
  PRIMARY KEY(libraryId, cardId, name)
);
```

领域差异放这里，**不给 `kb_card` 加列**。理由：数据卡要「单位/口径/样本量」、案例卡要「客户/时间/结果」、方法卡要「工具链/前置条件」，逐类加列会让主表随领域漂移，且加字段就要迁移。K/V 表的代价是无法对 `value` 建强类型约束，因此：`valueType` 由应用层校验，数值比较只用于已声明 `number` 的属性，不做跨属性排序。

第一版只允许 `text/number/date/bool/url`；`card` 类型（属性值指向另一张卡）留到关系谓词不足以表达时再启用，避免与 `kb_card_link` 形成两套关系。

### 3.7 历史与账本

```sql
CREATE TABLE IF NOT EXISTS kb_card_revision (
  libraryId TEXT NOT NULL,
  cardId TEXT NOT NULL,
  revision INTEGER NOT NULL,
  contentHash TEXT NOT NULL,
  beforeJson TEXT NOT NULL,
  afterJson TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  createdAt INTEGER NOT NULL,
  PRIMARY KEY(libraryId, cardId, revision)
);
```

```sql
CREATE TABLE IF NOT EXISTS kb_card_op (
  libraryId TEXT NOT NULL,
  operationId TEXT NOT NULL,
  idempotencyKey TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('accept','reject','merge','split','retract','supersede','revoke_link','undo')),
  actor TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  expectedGeneration TEXT,
  expectedContentHash TEXT,
  beforeJson TEXT NOT NULL,
  afterJson TEXT NOT NULL,
  undoOf TEXT,
  resultJson TEXT NOT NULL,
  createdAt INTEGER NOT NULL,
  PRIMARY KEY(libraryId, operationId),
  UNIQUE(libraryId, idempotencyKey)
);
```

沿用 canonical 账本模式（[DB-FEAT-028](DB-FEAT-028-实体关系与证据派生设计.md#cr-117-所有者显式实体解析与可撤销账本)）：同一 `idempotencyKey` + 同摘要返回原回执；摘要不同拒绝；`undo` 自身也留账；先复核 `expectedGeneration`/`expectedContentHash` 再写，防止覆盖他人编辑。

### 3.8 向量与全文

```sql
CREATE TABLE IF NOT EXISTS kb_card_embed (
  libraryId TEXT NOT NULL,
  cardId TEXT NOT NULL,
  modelId TEXT NOT NULL,
  dim INTEGER NOT NULL CHECK(dim > 0),
  vector BLOB NOT NULL,
  contentHash TEXT NOT NULL,
  updatedAt INTEGER NOT NULL,
  PRIMARY KEY(libraryId, cardId, modelId)
);
```

全文用现有分区机制新增卡片表：`kb_card_fts_<partitionNo>`，与 `kb_chunk` 的 FTS 分区同规则生成表名（只由 `kb_library_state.partitionNo` 整数派生，不拼接输入），字段 `cardId/libraryId/title/body/aliases/typeToken`，分词沿用 `tokenizerVersion`。`tokenizerVersion` 变化时卡片 FTS 与切片 FTS 同批重建。

### 3.9 类型白名单

```sql
CREATE TABLE IF NOT EXISTS kb_card_subtype (
  libraryId TEXT NOT NULL,
  cardType TEXT NOT NULL,
  subtype TEXT NOT NULL,
  label TEXT NOT NULL,
  questionTemplate TEXT NOT NULL,
  hubEligible INTEGER NOT NULL DEFAULT 0 CHECK(hubEligible IN (0,1)),
  builtin INTEGER NOT NULL DEFAULT 0 CHECK(builtin IN (0,1)),
  disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)),
  createdAt INTEGER NOT NULL,
  PRIMARY KEY(libraryId, cardType, subtype)
);
```

内置六类在迁移时按库幂等写入（`builtin=1`）；库级自定义最多 12 个，`builtin` 行不可被用户删除，只能置 `disabled=1`。被停用的 subtype 不再允许新建卡片，但既有卡片保留原值，不追改。`subtype` 为空表示只使用基础类型。

## 4. 权限、失效与恢复

- **不跨库**：`kb_card`／`kb_card_anchor`／`kb_card_link`／`kb_card_hub`／`kb_card_entity`／`kb_entity_promotion` 全部以 `libraryId` 为联合主键首列，写事务校验所有端点同库；跨库引用直接拒绝（D1）。
- **实体不单独出图**：没有实体节点表；`kb_card_entity` 只是卡片属性。原 `kb_entity_generation` 保留为抽取来源与审计，不再被图谱读取接口消费（D6）。
- 所有读取先校验 `knowledge_library.enabled` 与 `project_library_grant.readAllowed`；未授权时不返回卡片、边、计数、证据。卡片属于库，不单独授权。
- 撤权后 `kb_card_anchor.verifiedGeneration` 不清理（证据是事实），但项目侧读取一律过滤；恢复授权后按当前代重新校验锚点。
- 原文删除：`knowledge_note_index` 行移除 → 锚点无法校验 → 卡片 `stale`；不级联删除卡片。
- 卡片文件删除：投影行标记 `retracted` 并保留 30 天，期间可在回收站恢复（D5）；关系保留但不可读，避免恢复后边全丢。卡片不进入原文全文索引命名空间。
- 迁移为幂等 `CREATE TABLE IF NOT EXISTS`，不修改任何既有表；回退只需停用卡片读取路径，文件与既有索引不受影响。
- 未在真实库执行迁移与清理；正式迁移前需备份并做一次 1 万卡规模的写入/查询压测。

## 5. 容量估算

| 规模 | 文档 | 卡/文档 | 卡片总数 | 锚点 | 关系 |
| --- | --- | --- | --- | --- | --- |
| 小型 | 1 千 | 8 | 8 千 | 1.6 万 | 1 万 |
| 中型 | 1 万 | 12 | 12 万 | 24 万 | 18 万 |
| 大型 | 10 万 | 15 | 150 万 | 300 万 | 250 万 |

按 SQLite 行宽估算，150 万卡约 1.5–2.5 GB（含正文与锚点引文），需确认磁盘预算；超过 50 万卡建议按库分片或把 `body` 移出主表。**这也是把卡片正文放文件的实际理由之一**：库体积增长留在文件系统，DB 只保留可查询投影。
