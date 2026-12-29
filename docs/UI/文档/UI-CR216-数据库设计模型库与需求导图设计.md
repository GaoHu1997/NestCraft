# UI-CR216-v1：数据库设计模型库与需求导图

- 关联：[CR-216](../../PRD/CR-216-数据库设计模型迁入数据库与一表一模型.md)、[STORY-010 AC-CR216-01～08](../../Plan/Story/STORY-010-需求树与详细文档预览.md#cr-216数据库设计模型迁入数据库与一表一模型2026-12-29)；归属 FEAT-003。
- 日期／版本：**UI-CR216-v1（2026-12-29，已授权编码并同步正式软件；技术验证通过 · 待真实验收）**。继承 [UI-CR066-v3.2](UI-CR066-需求思维导图与阅读视图.md) 的阅读方式、灯笼悬挂、未关联折叠网格与滚动行为，只变更模型数据口径、名称与详情/设计页模型分区。
- 唯一公开入口：[仿真原型UI.html](../仿真原型UI.html) → 编码项目 → 需求（导图／全文预览）与设计 → 模型；可操作原型资源为 `docs/UI/workbench-v4/`（需求导图 `requirements-mindmap.js`、预览 `requirements-workspace.js`、设计页 `screens-project.js`、夹具 `data.js`）。
- 设计资源指纹（SHA-256；仅标识文件版本，不代表软件视觉验收）：`data.js` `05132B014AFAD0EB292E2BCEE4381776BFEB3F447B02C7902C9209145332D592`；`requirements-mindmap.js` `95F38C9C216B969C2B856BAC7BDEEAD4610C37D009D1ECB22D117A53A26B9E6A`；`requirements-workspace.js` `0B921FE3556F23F800A61D0C4323177AC9572E074B88ECBFA72D39771178DFC8`；`screens-project.js` `406CBAF20510993CF559E4643CCA382435398782F7EB3693CC29013813FC07ED`；`main.js` `69A6F93135D2DFEF2C6E539DBF1D638DE6B64A2BCAFDD161AA0DB4E48D8D686B`；`core.js` `D50416D07066B37AFC80D6FE2216094DBE02E8B6B89463C4A53A963BF7D09981`。
- 滚动义务：**UI-SCROLL-001**（[UI-CR049-v1](UI-CR049-滚动条按需显示.md)，700ms）。适用：导图画布、模型详情 `.req-map-detail-scroll`、字段宽表 `.req-model-table-scroll`、设计页模型列表 `.design-file-list` 与模型详情正文 `.design-doc`、全文预览正文 `.req-reader`。复用既有滚动容器与全局显隐机制，本设计不新增/改动滚动条样式、不隐藏溢出禁用滚动；动态证据由 `verify-cr216-software.mjs` / 既有 `verify-cr189-software.mjs`（画布/详情/宽表三态）与原型对应验证覆盖，真实 Tauri 原生滚动未验。

## 1. 设计变更

1. **模型＝一张表**：数据库设计模型不再按 `docs/DB` 文件展示；每条模型记录对应一张表，展示名为 `中文名（表名）`（如 `预约主记录（booking）`、`活动时段（slot）`）。同一模型被多个 Feature 引用时各 Feature 下各挂一条独立灯笼；每张表各自一条节点，不再出现一个模型节点内多张表。
2. **Feature 关联来自数据库**：Feature 下方灯笼数量与归属来自 `design_model_feature`（模型 `featureIds`），不解析 Feature 文档编号；未关联模型进入顶部按钮展开的底部网格；模型不作为项目级树节点。
3. **导图节点/详情**：灯笼标题为 `中文名（表名）`；右侧详情只读展示：模型名称、说明（若有）、`表结构（N 个字段）` 六列表格（序号、字段名、中文名、类型、是否必填、备注）、元数据（模型编号、数据表、中文名、来源=设计模型库、关联特性/项目级未关联模型）。无字段如实显示「设计模型库未登记该表的字段结构」。底部操作改为「在设计页查看模型」，不再叫「打开模型文档」；不再显示 `docs/DB` 路径或「模型文档正文」。
4. **全文预览模型段落**：标题「数据库设计模型」；说明为存于应用数据库（一模型一数据表，名称为中文名（表名）），不再展示「项目源文件」。每项显示模型名、`设计模型库 · 表 <表名> · N 个字段 · 关联特性/未关联特性` 与「在设计页查看模型」。
5. **设计页「模型」分区（原 docs/DB 文件浏览）**：改为只读「设计模型库」：左侧轨道四分区不变；顶栏显示当前模型名/刷新模型/模型列表开关；右侧「设计模型」列表（每行 `中文名（表名）`，顶部说明 `设计模型库 · N 张表`）与模型信息（编号/数据表/字段数/关联特性）；主区显示模型名称、设计模型库说明、用途、字段结构六列表格与元数据（编号/数据表/中文名/关联特性/更新时间）。状态覆盖：加载中（读取设计模型…）、错误（设计模型读取失败 + 重试）、空（暂无设计模型 + 说明不再读 docs/DB）、正常。PRD/UI/方案 文件浏览、编辑/导出保持原行为；模型库只读。
6. **模型从导图/预览进入设计页**：点击「在设计页查看模型」切到设计「模型」分区并选中该模型 id（不再按文件路径定位）；对应原型 action 同步。

## 2. 状态与场景覆盖

| 场景 | 原型资源／方法 | 正式软件隔离验证 |
| --- | --- | --- |
| 每张表一个灯笼节点、标题中文名（表名） | workbench-v4 导图 PRJ-1042，3 条灯笼（booking 共享 FEAT-011/012，slot 挂 FEAT-012） | `verify-cr216-software.mjs` CR216-S1/S2；`verify-cr216-design.mjs` CR216-01 |
| 模型详情字段结构（无源文件/docs/DB 路径、无编辑） | 点 DB-001 灯笼，六列表格 6 行含 idempotency_key | CR216-S3 / CR216-02 |
| 未关联模型折叠网格与无字段提示 | 未关联按钮展开 3 卡；DB-004 无字段提示 | S4/S5；CR216-02/03 |
| 设计页模型库列表/详情/切换/空错加载态 | 设计「模型」分区模型库 | S6/S7；CR216-03；空/错/加载由组件状态分支实现（隔离验证覆盖正常与切换；错误/空未单独注入截图） |
| 全文预览模型段落 | 预览模型条目 5 个，显示名称/表/字段数/关联特性 | S8；CR216-04 |
| 导图/折叠/滚动回归 | 既有 CR-189 原型与软件验证 | `verify-cr189-design.mjs` 15/15、`verify-cr189-software.mjs` 36/36（含 UI-SCROLL-001 三态） |
| 窄屏/深色 | 复用既有 `.design-shell`/`.req-workspace` 响应式与主题令牌，未新增布局断点或固定颜色 | 既有 CR-189 700px 与主题样式回归；新增模型库使用既有类，未单独做 390px/深色截图（遗留） |

## 3. 样例真实性

原型与隔离软件夹具（`data.js` / `src/smoke/design-preview.ts`）的 PRJ-1042 五张表模型（booking、slot、user_role、notify_message、audit_trail）与 PRJ-1031 host_inspection 为**显式合成夹具**，仅演示一表一模型、名称与字段/关联展示，不代表真实项目表结构或真实数据库记录。字段/关联的真实性仅在应用 SQLite 中由宿主写入校验与回读保证；夹具不写真实数据库、不访问真实磁盘。

## 4. 验证与未验证

- 原型：`node scripts/verify-cr216-design.mjs` **7/7 通过、0 pageerror/console.error**，截图 `docs/Test/screenshots/cr216-design/`。
- 正式软件隔离预览：`node scripts/verify-cr216-software.mjs` **9/9 通过、0 异常**，结果 `docs/Test/cr216-software-results.json`，截图 `docs/Test/screenshots/cr216-software/`；`node scripts/verify-cr189-software.mjs` **36/36** 回归通过。
- 未验证：真实 Tauri/WebView2 整窗与原生滚动、真实 SQLite 迁移/模型读写、深色与 390px 新模型库截图、用户验收；不声称整个软件与设计统一。
