# DB-CR216：数据库设计模型存储设计

- 关联：[CR-216](../PRD/CR-216-数据库设计模型迁入数据库与一表一模型.md)、[LLD-CR216](../LLD/LLD-CR216-数据库设计模型迁移实现方案.md)、[STORY-010 AC-CR216-01～08](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr-216数据库设计模型迁入数据库与一表一模型2026-12-29)。
- 状态：**已实现（2026-12-29 授权编码，技术验证通过 · 待真实验收）**：DDL 在 `src-tauri/src/commands/design_model.rs::ensure_schema`，由 `src-tauri/src/db.rs::migrate` 调用，`SCHEMA_VERSION` 4→5。沿用既有应用 SQLite 与项目隔离，不创建第二数据库，不混入供应商 AI `model` 表。
- 定位：设计模型的事实来源由「项目 `docs/DB/*.md` 文件」改为应用 SQLite。**一个模型就是一张数据表**，名称由中文名＋表名组成；挂在 Feature 下的每个模型节点对应一条表模型记录。

## 1. `design_model`（模型头：一表一行）

| 列 | 类型 | 约束 | 含义 |
| --- | --- | --- | --- |
| projectId | TEXT | PK 组成，NOT NULL，REFERENCES project(id) ON DELETE CASCADE | 所属项目（跨项目隔离） |
| id | TEXT | PK 组成，NOT NULL | 稳定模型编号（当前 `DB-<由 modelKey 派生>`；同项目唯一） |
| modelKey | TEXT | NOT NULL，UNIQUE(projectId, modelKey) | 稳定模型键（逆向生成身份；不含 run/node/attempt） |
| tableName | TEXT | NOT NULL，UNIQUE(projectId, tableName) | 物理表名（同项目唯一；一表只能对应一个模型） |
| chineseName | TEXT | NOT NULL | 模型中文名 |
| description | TEXT | NOT NULL DEFAULT '' | 用途/说明（≤500字） |
| contentHash | TEXT | NOT NULL | 规范化模型定义（键/表名/中文名/说明/字段）SHA-256，用于幂等与冲突判断 |
| createdAt / updatedAt | TEXT | NOT NULL | ISO-8601 UTC 时间 |

展示名：`中文名（表名）`（例：`预约主记录（booking）`），不单独存冗余列，由表名与中文名统一生成，避免两处漂移。无字段结构的模型可存在（`design_model_field` 为空）。

## 2. `design_model_field`（结构化字段）

| 列 | 类型 | 约束 | 含义 |
| --- | --- | --- | --- |
| projectId | TEXT | PK 组成，NOT NULL | 所属项目 |
| modelId | TEXT | PK 组成，FOREIGN KEY(projectId, modelId) → design_model(projectId, id) ON DELETE CASCADE | 所属模型 |
| ordinal | INTEGER | PK 组成，CHECK(ordinal > 0) | 字段序号（正整数，不重复） |
| fieldName | TEXT | NOT NULL，UNIQUE(projectId, modelId, fieldName) | 字段名（合法标识符，同表唯一） |
| chineseName | TEXT | NOT NULL | 字段中文名 |
| dataType | TEXT | NOT NULL | 字段类型 |
| required | INTEGER | NOT NULL，CHECK(required IN (0,1)) | 是否必填（1=是，0=否） |
| note | TEXT | NOT NULL DEFAULT '' | 备注/约束说明 |

## 3. `design_model_feature`（模型—Feature 显式关联）

| 列 | 类型 | 约束 | 含义 |
| --- | --- | --- | --- |
| projectId | TEXT | PK 组成，NOT NULL | 所属项目 |
| modelId | TEXT | PK 组成，FOREIGN KEY(projectId, modelId) → design_model(projectId, id) ON DELETE CASCADE | 被关联的表模型 |
| featureId | TEXT | PK 组成，NOT NULL | 关联的真实 Feature 编号（FEAT-数字） |
| createdAt | TEXT | NOT NULL | 关联建立时间 |

- 索引：`idx_design_model_project(projectId)`；`idx_design_model_feature_project(projectId, featureId)`；主键覆盖 `(projectId, modelId, featureId)`。
- 关系语义：模型与 Feature 是多对多；每条关联在导图呈现为挂在该 Feature 下方的一个灯笼节点，节点对应一张表模型；未在关联表中的模型进入「未关联模型」。关联写入前只读核验 Feature 原件存在且唯一，不再改写 Feature Markdown；不再从 Feature 文档解析 DB 编号。
- 无硬外键到 Feature 文件（Feature 事实在 Markdown）；Feature 删除后关联行保留为孤儿，由导图输入过滤，不合成/不删除其他模型。

## 4. 写入与回读

- 逆向 DB 节点（reverse@6/7，DOCUMENT/DB）输出结构化 `documents[]`：每项一张表，字段 `modelKey/tableName/chineseName/description/content/featureIds`；`content` 必须且只能含一个固定六列表格（序号/字段名/中文名/类型/是否必填/备注，必填仅「是/否」）。
- 后端 `design_model::prepare_models` 只读校验格式、表名/字段合法性、同批同表/同键、Feature 原件唯一；通过后一次 SQLite 事务写入模型、字段与关联并回读逐字段校验，`receipt.readBack=true, associationsComplete=true, atomic=true, storage=sqlite`。
- 幂等与冲突：同项目同 `id` 且 `contentHash` 相同 → 复用并补齐缺失关联（INSERT OR IGNORE）；同 id 异内容、同表名被其他模型占用、同批次重复表/键、Feature 缺失/歧义或任何校验失败 → 整体回滚，保留数据库原模型，不覆盖，不写文件。
- `notApplicable`：仅确认无持久数据设计时 `documents=[]` + 非空 `notApplicable` 通过，不写数据库、不写文件。

## 5. 读取接口

- Tauri 命令 `design_model_list(projectId)`（`design_model::list_models`）：按项目读取全部模型（按表名/id 排序），每项返回 `id/modelKey/tableName/chineseName/title(=中文名（表名）)/description/fields[{ordinal,name,chineseName,type,required,note}]/featureIds/createdAt/updatedAt`。只读，不写库、不扫描 `docs/DB`。
- 需求工作区/全文预览/导图调用该命令；前端由 `featureIds` 构造 Feature→模型列表映射，不再读取 Feature 源文档解析编号。设计页模型分区调用同一命令并只读展示。

## 6. 迁移、兼容与回退

1. 随 `db.rs::migrate` 正常初始化幂等建表（`CREATE TABLE IF NOT EXISTS`），`SCHEMA_VERSION` 4→5；旧库升级后首次启动建新表，不影响既有 project/session/requirement_index/model 等表。
2. **历史文件不迁移**：既有项目 `docs/DB/*.md` 保留为普通设计文档，不自动导入为设计模型、不再作为模型来源；旧 Feature 文档中的 `DB-编号`/相关文档链接不再用于挂接模型。需要旧模型进入导图时，需由逆向 DB 节点重新生成写入（或后续另行授权导入器）。
3. 备份/回退：应用 SQLite 备份即覆盖三表；回退代码需保留三表数据并停用新命令，或单独迁移回退；不得静默删除已生成的 DB 模型。功能回退风险仅为 `design_model_list` 调用失败（返回错误，UI 显示读取失败并可重试，不伪空）。
4. 经用户 2026-12-29 问答确认选择「全量迁到 DB，移除文件模型路径」，不提供历史文件只读兼容路径。

## 7. 验证记录

- Rust 定向单测 `cargo test --lib cr216_`：9/9 通过（`design_model.rs` 6 项：一表一模型/名称/字段/幂等冲突/表名唯一/项目隔离/ID；`reverse_template.rs` 3 项：DB 合同文本、拒绝文件式 legacy 文档、notApplicable 不写库不写文件）；`cr207_saved_v6_db_prompt` 1/1（旧流程也追加当前 DB 合同）。
- 隔离软件 `node scripts/verify-cr216-software.mjs` **9/9、0 pageerror/console.error**，结果 `docs/Test/cr216-software-results.json`，截图 `docs/Test/screenshots/cr216-software/`；原型 `node scripts/verify-cr216-design.mjs` **7/7、0 异常**，截图 `docs/Test/screenshots/cr216-design/`；模型解析/投影脚本与 `verify-cr189-software.mjs` 36/36 回归通过。
- 未验证：真实 Tauri/WebView2 桌面整窗、真实 SQLite 迁移与 `design_model_list` 原生 IPC、真实模型逆向 DB 节点运行、用户验收。
