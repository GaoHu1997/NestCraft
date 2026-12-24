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
