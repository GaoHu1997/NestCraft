# LLD-CR216：数据库设计模型迁移实现方案

- 关联需求：[CR-216](../PRD/CR-216-数据库设计模型迁入数据库与一表一模型.md)、[STORY-010 AC-CR216-01～08](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr-216数据库设计模型迁入数据库与一表一模型2026-12-29)；数据：[DB-CR216](../DB/DB-CR216-数据库设计模型存储设计.md)；UI：[UI-CR216-v1](../UI/文档/UI-CR216-数据库设计模型库与需求导图设计.md)。
- 授权：用户 2026-12-29 直接指令「改成在数据库中存储，不用文件存储……同步修改涉及到的地方」及两项口径确认（全量迁 DB／移除文件模型路径；一表一条模型记录、展示名中文名（表名））。范围限本 CR 相关源码、原型、脚本、文档；不发布、不替换便携版、不提交。

## 1. 当前实现与问题

- 模型来源为项目 `docs/DB/*.md` 文件（`requirementModels.ts` 扫描、解析首行 `DB-编号：标题`），一个文件常含多张表却只形成一个模型；模型详情是整篇 Markdown，不能保证「一表一模型」。
- Feature—模型关系靠解析 Feature 文档中的 `DB-编号`（`declaredModelIds`），并在 `reverse_template.rs::write_model_documents` 写 `docs/DB/*.md` 后 CAS 补 Feature 文档链接；文件与 DB 无统一事实，跨文件非原子。
- 设计页「模型」分区读 `docs/DB` 文件树；打开模型是按文件路径定位。

## 2. 选定方案

### 2.1 数据层（应用 SQLite）

- 新模块 `src-tauri/src/commands/design_model.rs`：`ensure_schema` 建 `design_model`/`design_model_field`/`design_model_feature` 三表（见 DB-CR216）；`list_models` 输出模型头＋字段数组＋Feature 关联；`design_model_list` Tauri 命令（`spawn_blocking` + `with_conn`，只读）。
- `db.rs`：`SCHEMA_VERSION` 4→5，`migrate` 调 `crate::commands::design_model::ensure_schema`；`commands/mod.rs` 声明模块；`lib.rs` 注册命令。
- 展示名 `model_title(chineseName, tableName) = "{chineseName}（{tableName}）"`；`model_id(modelKey)` 沿用稳定 `DB-…`/哈希生成规则。

### 2.2 逆向 DB 写入（不再写文件/改 Feature 文档）

- 合同：`documents[]` 每项＝一张表模型，字段 `modelKey/tableName/chineseName/description?/content/featureIds`；`content` 只允许一个固定六列字段表格（`序号|字段名|中文名|类型|是否必填|备注`），必填仅「是/否」，序号正整数不重复，字段名唯一合法，表名合法且同批不重复。
- `design_model::prepare_models`：解析并校验模型 JSON、字段表格、模型键/表名/中文名/描述/Feature 编号；只读核验 Feature 原件存在唯一（不再读改 Feature 文档、不再 CAS）。缺字段/多表格/非法必填/缺 Feature/歧义/不适用+文档同时提交等均拒绝。
- `design_model::store_models`：一个 SQLite 事务内按模型逐个写入/复用：同 id 且 contentHash 相同 → 复用并 `INSERT OR IGNORE` 补齐关联；同 id 异内容或同表名被其他模型占用 → 报 `reverse_model_conflict` 回滚全部，保留原模型；写后回读模型头/字段/关联逐项核对，回执 `receipt:{readBack:true,associationsComplete:true,atomic:true,storage:"sqlite"}`。`notApplicable` 不写库不写文件。
- `reverse_template.rs`：`materialize_checked` 对 `documentKind=="db"` 一律调用 `write_design_models(pid, run, node, root, output, before)`；先 `before_write` 授权/状态检查，再单事务写 DB。删除 `write_model_documents` 文件写入、`model_link_patch`/`model_feature_cas`/`model_features` 文件关联逻辑。`write_documents` 仅处理 PRD/LLD/UI 文件资料，不再含 `"db"` 目录分支。
- 提示词合同：`MODEL_DOCUMENT_INSTRUCTION`（runtime 对所有 reverse DB 节点注入，`append_model_document_instruction` 不再只限 v6）、`reverse_default.rs` DB 提示词与前端 `templates.ts` DB 提示词统一改为新结构化合同；`templates.ts` v7 默认模板同步。
- `smoke.rs` 项目夹具不再写 `docs/DB/数据模型.md`（DB 模型由应用数据库提供）。

### 2.3 前端读取与展示

- `src/api/index.ts`：新增 `DesignModelField/DesignModelItem/DesignModelList` 与 `designModelList(projectId)` invoke `design_model_list`。
- `src/modules/projects/requirementModels.ts`：重写为 DB 投影：`DesignModel {id,modelKey,title,chineseName,tableName,description,fields,featureIds,source,createdAt,updatedAt}`；`readDesignModels(projectId)` 调用 `design_model_list`（同项目在途合并、失败抛出，结构无效显式报错）；`resolveDeclaredModels` 按 id/modelKey；`featureModelIdsFrom(models)` 由 `featureIds` 构造 Feature→模型列表；`modelFieldsMarkdown` 生成字段表格 Markdown 供详情复用既有渲染/宽表滚动；删除所有 `fsListTree`/`fsReadFile`/`docs/DB` 解析逻辑。
- `RequirementsReading.tsx`：预览/导图加载 `readDesignModels(project.id)`；Feature 关联改为 `featureModelIdsFrom(models)`，删除读取 Feature 源文档解析 `declaredModelIds` 的 effect；全文预览模型段落描述为数据库设计模型、显示名称/表名/字段数/关联特性；按钮「在设计页查看模型」。
- `requirementMindmap.ts`：Feature 灯笼来源改为数据库 `featureModelIds`；模型按 id 或 modelKey 匹配（不再别名/多文件）；标题取 DB 模型 `title`；缺模型占位文案「未找到设计模型（待核对）」。一张表模型一个灯笼节点，共享模型多 Feature 各一条。
- `RequirementMindmapPane.tsx`：模型详情由字段结构化数据渲染（名称、说明、表结构字段表格、模型编号/数据表/中文名/来源设计模型库/关联特性）；无字段如实提示；不显示需求编辑按钮（只读）；删除「模型文档正文/docs/DB」文案；「在设计页查看模型」调用 `onOpenModel(model)`；未关联网格显示名称与表。
- `Workspace.tsx`：`designFocus` 支持 `modelId`；`onOpenModel` 切设计页并定位数据库模型；`DesignPane` 在 `section==="DB"` 早分支渲染「设计模型库」：加载 `readDesignModels(project.id)`，右侧模型列表（标题=中文名（表名））与模型信息，主区只读详情/字段表/关联特性；加载/错误/空态；DB 分区不再调用目录树会话/不读 `docs/DB`；其它分区 PRD/UI/LLD 文件浏览保持。`onOpenModel` 不传文件路径。

### 2.4 夹具与原型

- `src/smoke/design-preview.ts`：移除 docs/DB 模型文件种子与 Feature 文档注入 DB 编号；新增内存 `design_model_list` 夹具（PRJ-1042：DB-001 booking 预约主记录→FEAT-011/012；DB-002 slot 活动时段→FEAT-012；DB-003 user_role、DB-004 notify_message、DB-005 audit_trail 未关联；PRJ-1031 host_inspection）。
- `src/smoke/ui-suite.ts`：模型按钮文案同步「在设计页查看模型」。
- `docs/UI/workbench-v4/{data.js,requirements-mindmap.js,requirements-workspace.js,screens-project.js,main.js,core.js}`：夹具改一表一模型、详情字段六列、文案去源文件；新增设计页「模型」模型库只读界面与切换动作。

## 3. 影响、边界与风险

- 兼容性：`reverse@≤5` 旧 DB 文档合同（`documents name/content`）或仍写 `docs/DB` 的旧流程现在校验失败，不再静默写文件；历史项目 `docs/DB` 不再展示为模型。该口径由用户确认「全量迁 DB，移除文件模型路径」。
- 权限/安全：`design_model_list` 仅按 projectId 只读，不返回其它项目；逆向写库前仍走运行授权/取消检查，事务失败回滚；不执行表字段 SQL、不改业务库；模型内容不包含凭证。
- 性能：模型列表为项目小表查询（3 表主键/索引），无 `docs/DB` 目录/文件 I/O；前端按项目合并 in-flight。
- 回退：代码回退需保留 DB 三表数据不删；文件源已移除，回退旧版本时旧版本会重新读 `docs/DB`（可能看不到 DB 中模型，不丢数据）。功能级回退只需停用新读取/写入路径并另立迁移授权。

## 4. 验证与交付

| 项 | 方法 | 结果 |
| --- | --- | --- |
| DB 规则/幂等冲突/字段解析 | `NESTCRAFT_TEST_MANIFEST=1 cargo test --manifest-path src-tauri/Cargo.toml --lib --offline cr216_ -- --test-threads=1` | 9/9 通过 |
| 旧流程提示词注入 | 同上过滤 `cr207_saved_v6_db_prompt` | 1/1 通过 |
| 构建与类型 | `npx tsc --noEmit`、`npm run build`、`cargo check --lib --tests --offline` | 均通过（exit 0；构建仅既有 chunk 体积警告） |
| 软件隔离 | `node scripts/verify-cr216-software.mjs` | 9/9、0 异常；截图 `docs/Test/screenshots/cr216-software/` |
| 原型设计 | `node scripts/verify-cr216-design.mjs` | 7/7、0 异常；截图 `docs/Test/screenshots/cr216-design/` |
| 辅助回归 | `verify-requirement-model-links.mjs` 4/4、`verify-bug023-models.mjs` 6/6、`verify-cr189-software.mjs` 36/36、`verify-cr189-design.mjs` 15/15、`verify-cr066-project-root.mjs` 45/45 | 通过 |

未执行/未验证：真实 Tauri/WebView2 桌面整窗、真实 SQLite 迁移与 `design_model_list` 原生 IPC、真实模型逆向 DB 节点运行、用户验收。本 CR 不替换便携版、不提交、不发布。
