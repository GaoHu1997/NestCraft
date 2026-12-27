# LLD-CR192：逆向模板补全设计资料与去除需求文档源码证据

- 关联需求：[CR-192](../PRD/CR-192-逆向模板补全设计资料与去除源码证据.md)、[STORY-142 AC-35](../Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr192)、[STORY-170 AC-57～59](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr192)。变更前基线为 [CR-151](../PRD/CR-151-多轮逆向与逐项差异确认.md) 的 `reverse@6` 自动登记与既有 `reverse@5` 18 节点模板定义。
- 范围：只影响新建 `reverse@6` 模板及其生成文档；`reverse@5` 及旧模板、已保存流程保持原行为。无数据库结构变更（复用现有编排节点/运行产物与文件写入，DB 文档不适用，原因：不新增或修改持久化结构）。

## 1. 变更前现状

1. `src/modules/orchestration/templates.ts` 的 `reverseTemplate(..., 6, ...)` 先生成含 PRD／LLD／DB／UI 资料分支的完整节点表，但在 v6 末尾只保留 `start`、`scan`、三槽 `evidence-*`、`extract`、`end` 七个节点及直线依赖，因此 v6 实际只生成需求，没有四类设计资料。
2. `src-tauri/src/commands/orchestration/reverse_coverage.rs` 的 `render()` 为所有版本生成需求文档正文：验收条件追加 `- 证据：...`，`## 来源与完整性` 含证据列表，正文末尾追加快照／清单版本与 `### 冻结源码证据` 行。v6 自动登记经 `registration_batch_v6()` 复用同一渲染，导致生成的需求文档保留源码证据。
3. 宿主 `reverse_template.rs::write_documents()` 已支持按节点 `resultAction: write-design-documents` 写 PRD／LLD／DB／UI 文件并回读；空文档时仅 DB／UI 可带非空 `notApplicable` 通过，但未区分项目是否真的有前端，也未区分 v6 与旧版本。

## 2. 选定方案

### 2.1 v6 模板补齐设计资料阶段（`templates.ts`）

- v6 保留节点扩展为：`start`、`scan`、`evidence-interaction`、`evidence-service`、`evidence-integration`、`extract`（② 自动对账并写入需求树）、`documents-fork`（③ 并行生成设计资料）、`prd`、`lld`、`db`、`ui`、`documents-merge`（设计资料汇聚）、`end`，共 13 个节点。
- 连线：`start→scan`；`scan→三槽`；`三槽→extract`；`extract→documents-fork`；`documents-fork→四类资料`；`四类资料→documents-merge`；`documents-merge→end`，共 17 条普通边。并行分支使用既有 `mode: parallel` 与 `joinId`，汇聚为本地 join；不恢复 requirements-review、documents-review、human 等人工/评审节点。
- 节点坐标：extract 行 3（y=437）、fork 行 4（y=576）、四类资料行 5（y=715）、join 行 6（y=854）、end 行 7（y=993），列沿用既有 x 布局（220/530/840/1150）。
- 文档节点沿用既有 `resultAction: "write-design-documents"`、`documentKind`、`branchId`、`parallelGroup` 配置与宿主写入目录（`docs/PRD`、`docs/LLD`、`docs/DB`、`docs/UI/reverse-<run>`）。提示词为 v6 专用：
  - 明确四类资料是本运行必需交付，不得跳过或留空；每项说明关联 Story／AC、来源版本、冲突与待补充项。
  - PRD、LLD 必须产出正文；DB 仅在确认无持久数据设计时才可空并给出非空依据；UI 仅在项目确认无前端时才可为空并给出非空依据，存在前端时必须生成 UI。缺失必交资料视为本次运行未完成。
- 输入说明改为「已自动登记的需求树与回读回执、冻结源码证据、本分类回补任务」；`reverseTemplateDescription` 同步说明同时补齐 PRD、方案（LLD）、数据模型（DB）与适用 UI。

### 2.2 需求文档不再展示源码证据（`reverse_coverage.rs`）

- `render(row, acs, validation, local_gaps, candidate_hash, include_evidence)` 增加展示开关；`registration_batch_v5`（`registration_batch`，审核版）传 `true` 保持历史正文不变，`registration_batch_v6` 传 `false`。
- v6 渲染：验收条件只保留 Given／When／Then 与 `验证状态：unverified`；`## 来源与完整性` 保留结构／覆盖状态、本实体／子树缺口、全局未解决项与受管候选引用，不写 `- 证据：`；不追加快照／清单版本与 `### 冻结源码证据` 列表。
- 内部安全/追踪字段不变：候选 `evidenceRefs` 仍由宿主校验与冻结源码比对，登记批次每条 `requirements[].evidenceIds` 与顶层 `evidenceRefs` 仍生成并用于 `verify_evidence`、增补映射与回读，不因文档不展示而取消。该边界由 CR-192 用户澄清确认。

### 2.3 UI 资料适用性宿主校验（`reverse_default.rs`、`runtime.rs`、`reverse_template.rs`）

- `reverse_default::frontend_present(&snapshots)`：用现有 `project_profile` 从本次冻结快照 `__sourceScope.paths` 与 `__reverseSources` 的 facets 记录判断 `facets.interaction == "present"`；不复用历史项目画像缓存，不读取新数据。
- `runtime.rs` 在调用 `reverse_template::materialize_checked` 时仅对 `reverse@6` 传入 `Some(frontend_present)`，其他模板传 `None`。`materialize_checked` 与 `write_documents` 增加该可选参数。
- `write_documents`：当 `documentKind == "ui"` 且收到空 `documents`、项目确认存在前端（`Some(true)`）时返回 `reverse_document_invalid：项目存在前端，UI资料为必交，不能用不适用代替`；确认无前端（`Some(false)`）或旧模板（`None`）沿用既有 DB／UI 非空 `notApplicable` 规则。PRD／LLD 空文档仍报错。
- 失败传播沿用现有 DAG：文档节点校验失败即节点 failed，汇聚与其后节点 blocked，运行不能以成功结束；不新增人工确认或额外持久化状态。

## 3. 兼容性、复用与取舍

- 复用现有 v5 模板中的四类文档节点定义、并行 fork/join、`write-design-documents` 本机文件写入与回读、`project_profile` 源码 facet 判定、`materialize_checked` 调用链；不新造第二套资料写入器。
- 旧 `reverse@5`：模板构建逻辑不变（仍 18 节点），`registration_batch` 输出仍带证据；已保存旧流程按原配置执行。
- `reverse@6` 内部证据、需求登记幂等与本地修改保护逻辑不变；仅展示层移除证据。
- 未引入新依赖、配置或数据库迁移；回退只需还原本 CR 对模板与三处渲染/校验代码的修改，不影响已写入的 Markdown 文件历史。

## 4. 实现与验证清单

| 项 | 位置 | 验证 |
| --- | --- | --- |
| v6 模板节点/连线/提示词 | `src/modules/orchestration/templates.ts` | `node scripts/verify-cr155-executors.mjs`、`node scripts/verify-cr143-flow-edit.mjs` |
| v6 文档去证据、保留内部绑定 | `src-tauri/src/commands/orchestration/reverse_coverage.rs` | 单测 `reverse_v6_content_omits_source_evidence_but_keeps_internal_binding` |
| 前端存在时拒绝 UI 不适用 | `reverse_default.rs`、`runtime.rs`、`reverse_template.rs` | 单测 `v6_ui_not_applicable_is_rejected_when_frontend_exists` |
| 类型与编译 | 前端/后端 | `npx tsc --noEmit`、`cargo check --lib --offline` |
| 界面设计 | `docs/UI/orchestration-cr143/reverse-v6.js`、[UI-CR143 §CR-192](../UI/文档/UI-CR143-通用编排与节点会话.md#cr-192-reverse6-补全设计资料2026-12-24ui-cr151-v4) | 脚本语法检查与设计说明；完整桌面视觉／动态滚动未验证 |

未执行／未验证：真实模型端到端逆向运行、文档实际落盘的 CLI 全链路、桌面视觉与 UI-SCROLL-001 动态对照。以上保持待验证，不因脚本或编译通过而宣称已完成。

<a id="cr207"></a>

## CR-207：逆向需求标准化（本轮授权，不替换便携版）

- 单特性执行身份：项目 a387421a-3117-4522-bc4c-9c2c059fdb4c／FEAT-005／STORY-142 AC-36～40；main@a941d96 加既有未提交修改。范围与授权以 [CR-207](../PRD/CR-207-逆向需求统一格式与逻辑设计.md) 为准。本轮用户同时明确授权生成、校验、写入与模型关联的跨文件必要改动；归属仍为逆向生成责任，不编码 FEAT-003 导图或通用编排功能。
- 真正 v6 路径：reverse_facts → reverse_synthesis → reverse_reconcile::candidate_requirements → reverse_reconcile_store::create_document。旧 §2.2 的 registration_batch_v6 去证据不是实际自动落盘唯一路径，保持历史结果，本轮补上实际路径。
- 名称：事实合同增加可选但新提示词必需的 epicTitle/featureTitle/storyTitle，分别是业务领域目标、完整能力、动作＋业务对象；宿主不将触发条件直接作为新标准名称。旧封存事实缺字段保留旧身份，并明确未知，不猜测归并或截断名称。新字段不进入现有 actor/outcome/goal/trigger 身份哈希，避免纯显示变化漂移身份。
- 逻辑：结构化 logicalDesign 含 inputs/outputs/calculations/steps/branches/precision 六个字符串数组，各项须有具体内容或明确待核验/不适用依据。新增字段完整贯通严格字段白名单、跨组归并、capability、candidate与渲染。未知不套用示例参数，不把缺源标逻辑完成。
- 正文：候选投影与本地投影对称保留三级/四级章节，外层保留唯一“业务说明”以复用受管字段CAS；create_document按kind产生真实编号标题、Story AC、相关文档/验证结果，不再给Epic/Feature空AC，不再嵌入证据。已保存旧文档不批量迁移；安全对账保人工变更。
- 模型：v6 DB生成项增加 modelKey/title/featureIds；外层documents仍为原合同，旧资料不自动补造关联。host按稳定键分配 DB编号，校验实际登记的Feature，create-new与读回后安全补Feature相关文档；内部证据仍保留。已有同键异正文、人工冲突或CAS变化不覆盖；两次文件副作用不是原子事务。关联补丁保留所有原元数据/正文、幂等去重，读取源hash后再次比对；停止与权限复检继承before_write。
- UI准入：先建立并实际查看 [UI-CR207-v1](../UI/文档/UI-CR207-逆向需求标准正文.md)，唯一入口 ?design=requirement-standard-cr207，登记总览后改源码。UI-SCROLL-001采用UI-CR049-v1，700ms，正文/模型表/窄屏动态验证；不改正式滚动机制。
- 允许源码：reverse_facts.rs、reverse_synthesis.rs、reverse_reconcile.rs、reverse_reconcile_store.rs、reverse_coverage.rs、reverse_template.rs、templates.ts及对应定向测试；必要模块注册仅本生成helper。runtime/run的既有改动不回退、不覆盖；F003三导图文件不修改；无数据库迁移、依赖或便携data变更。
- 验证：定向Rust测试贯通事实→实际Plan文件，缺项/非法字段/证据/旧版本/人工保护/重复执行；DB模型编号→Feature链接→既有F003 parser；前端类型检查；合成生成正文在真实阅读器隔离渲染，同条件设计对照。真实模型、真实Tauri和用户验收未执行时保持未验证。
- 独审收敛：新DB合同通过runtime的v6专用追加进入实际prompt，已保存定义不改；编号不符合消费端完整语法的原键按hash分配。父子链接不写入预计划正文，实际子项落盘回读后独立CAS补链，回执为parentAssociations；已写关系记录在既有orchestration_event，人工删除保留待核验；不确定字段计划先reconcile到ready/applied再应用。链接去重忽略围栏/缩进代码/注释。业务/AC字段证据过滤覆盖所有实际渲染值；数据续行隔离与围栏感知回读保留逻辑章节。
- 最终状态：TypeScript类型、CR143 38/38、CR155 8/8、既有模型解析8/8通过；Cargo正式库及测试类型检查最终38.88秒exit0。Rust运行测试未启动：测试程序编译此前两次超时，隔离manifest构建后rustc以0xC0000006退出。软件视觉/真实模型未验证，见[REPORT-CR207](../Test/REPORT-CR207-逆向需求标准化验证.md)。源码已修改，不替换便携版；原记录的未提交状态截至本次发布集成前，提交/CI结果以v0.0.18发布记录为准。
