# LLD-CR233：三模板宿主投影与安全适配

- 日期／状态：2026-12-31 起草；2027-01-01 用户确认并授权编码，**实现已完成，隔离级技术验证通过，待用户验收**。
- 归属：[CR-233](../PRD/CR-233-三套内建编排模板适配新设计器.md)／FEAT-031／[STORY-134 CR-233](../Plan/Story/STORY-134-画布编排与串并行分支汇聚.md#cr233)。
- 设计：[UI-CR233-v1](../UI/文档/UI-CR233-三模板适配新设计器.md)。本方案依赖 CR-232 已实现的 FlowDesigner、显式保存、类型化普通 I/O 与条件路由，不重写这些基础能力。

## 1. 现状与问题

1. [templates.ts](../../src/modules/orchestration/templates.ts) 的正向模板仍以字符串 `true/false` 和 `kind:"return"` 表示评审分支；逆向 `reverse@9` 依赖 `reverseContract`、workspace 文件和专用 result action；重构 `refactor-assessment@2` 依赖九章报告与评分合同。三者右栏均没有 CR-232 的明确端口。
2. [designer_execution.rs](../../src-tauri/src/commands/orchestration/designer_execution.rs) 只看到非空 `io.outputs` 就会追加普通 `{"outputs":...}` 协议并重写模型输出。该行为适合普通模型端口，不适用于宿主自主校验、写文件和封存结果的专用节点。
3. [designer_io.rs](../../src-tauri/src/commands/orchestration/designer_io.rs) 以 `IO_LEGACY_OUTPUT_CONFLICT` 阻止普通新 I/O 与旧专用输出混用。正确方向是显式区分执行模式，不能弱化冲突检查。
4. [designer_routes.rs](../../src-tauri/src/commands/orchestration/designer_routes.rs) 的类型化网关拒绝 `kind:"return"`；但现有 `run::apply_returns`、退回次数、责任节点、`onReturnLimit:"continue"` 与重构补充分支依赖退回边。
5. 默认模板只在首次数据库初始化时种入，只改前端生成器不会适配已有用户库；按名称静默更新又会覆盖普通可编辑模板。

## 2. 选定合同

在节点 `config.io` 中增加两个明确模式：

```json
{
  "version": 1,
  "inputMode": "declared",
  "outputMode": "model"
}
```

- `declared`：使用 CR-232 的普通上游输入绑定与 `assemble_input`。
- `host`：输入仍由现有专用执行链装配；不调用普通输入装配替代，也不把宿主只读原件映射成可编辑绑定。
- `model`：保留普通模型输出协议和 `prepare_output`。
- `host`：模型保持原专用交付合同；宿主完成校验、写文件、回读、登记或评分后，生成独立投影封套。

旧节点没有 `config.io` 时继续走完整旧路径。接口校验要求 `(inputMode, outputMode)` 只能为 `declared/model` 或 `host/host`；不提供半启用组合，避免一端借用新版而另一端改写旧合同。

## 3. 宿主投影封套

宿主投影写入运行受管目录的独立文件，例如：

```text
.nestcraft-runtime/io-projections/<nodeRunId>/<attempt>/projection.json
```

封套至少包含：

| 字段 | 含义 |
| --- | --- |
| `schemaVersion` | 投影合同版本，当前为 1 |
| `runId` / `nodeId` / `nodeRunId` / `attempt` | 精确运行身份 |
| `sourceOutputHash` | 被校验原始输出或受管文件的 hash |
| `ports` | 由模板声明、宿主实际发布的可消费端口 |
| `receipt` | 校验、写入、回读、登记或评分的宿主回执摘要 |
| `publishedAt` | 宿主封存时间 |

投影文件一旦发布不可原地修改；重试生成新 attempt 的新文件。`artifact.io` 记录路径、hash、端口和 receipt。下游 `bind_source` 与 `select_edge_condition` 先按 hash 校验投影，再解析字段；原始报告、分页文件、登记回执和评分台账保持原位置、原内容，不被投影覆盖。

### 3.1 逆向投影

- `scan`：模型原始 `surface_inventory` → 宿主分页校验、规范化重分页与源 hash 校验 → `status`、`surfaceCount`、`unresolvedCount`、唯一入口账本文档、扫描记忆。
- `evidence-*`：三槽分页 → 宿主完整性与引用校验 → facet、覆盖计数、分页摘要、扫描/交接记忆。
- `extract`：候选与自动登记回执 → `createdCount`、`updatedCount`、`conflictCount`、待核差异、候选映射文档、需求记忆。
- PRD／LLD／DB／UI：模型 JSON 正文 → 宿主限定目录写入并回读 → 文档端口、content hash、适用/不适用回执、设计记忆。
- `score`：模型评分 JSON → 宿主 ID/字段/重复项校验和台账写入 → 评分状态、目标数、已评数、未评/非法数；不输出模型未给的分数。

### 3.2 重构前分析投影

- 分析节点：沿用原模型结构化结果或专用汇总；只有宿主已核验的覆盖与计数进入端口。
- `report`：宿主组装并保存的完整九章 Markdown → 文档端口 + 版本、content hash、回读回执。
- `score`：宿主解析后的分项、总分、评分状态、是否继续定向补充。低分与评分失败不阻止报告交付。
- 退回条件只读取宿主生成并校验的 `score_projection.continue`，不直接解析模型自然语言。

## 4. 类型化退回边

1. 类型化网关允许普通出线之外最多一条 `kind:"return"` 出线；退回线仍必须配置可达上游 JSON 标量条件和目标责任节点。
2. 正常结束线作为唯一默认分支。退回线不设为默认分支；字段缺失或类型不匹配时暂停判断，不落入默认成功。
3. `run::apply_returns` 保持退回计数与责任节点语义，最多 `maxReturns` 次。达到上限后沿非退回后继继续，并保留原问题。
4. `select_edge_condition` 对退回线执行与普通条件相同的类型校验，但出线路由结果交给 `apply_returns`，不按普通 DAG 后继直接启动。
5. 流程校验、模板编辑器校验、前端模型校验和 ConditionPanel 共用同一合同；返回值兼容旧字符串表达式，但不能把新退回线降级为旧 `"true"` 分支。

## 5. 模板编辑器与身份

1. `TemplateFlowEditor` 由旧 `FlowCanvas`／`NodeConfigDrawer`／线上插节点编号切换为正式 `FlowDesigner`，保留模板独立草稿、显式保存、失败保稿、离开确认、项目切换保护与范围锁定。
2. 新建三套内建模板时，在开始节点或定义顶层写入稳定 `builtinKey` 与 `builtinRevision`；它们只用于识别和展示，不使模板变成只读。
3. 旧模板没有标记时，只按 `templateRef + templateVersion + 已知合同形状`识别候选。仅名称相同、结构已被大幅修改或来源不明时不提供自动适配。
4. 适配在客户端内存草稿中完成并展示差异。保存请求增加 `expectedUpdatedAt` 或规范化定义摘要；条件不匹配时返回冲突，不覆盖其他窗口修改。
5. 转换只补齐可证明的缺失项；无法无损转换的连线、未知端口、重复网关和用户自定义表达式保留原值并标记人工处理。存在阻断项时不能保存“已适配”状态。
6. 不扫描或改写既有流程任务和历史运行；适配模板仅供以后新建流程使用。

## 6. 数据与兼容

- 不新建数据库表。`inputMode/outputMode`、`builtinKey/builtinRevision` 和投影引用写入现有流程定义快照；投影与 receipt 使用运行受管文件，并复用运行产物账本。
- `templateSave` 增条件更新字段；旧调用不传时保持原行为，新编辑器必须传入。
- `reverse@1..9`、`refactor-assessment@1..2` 的已保存定义继续可读可运行；没有新标记时不自动迁移。
- `config.io` 未设置模式时，按 CR-232 已发布语义解释为普通 `declared/model`，但迁移工具不得给专用节点补空普通 I/O。

## 7. 代码拆分与验证

1. 前端模板模型：`templates.ts`、`types.ts`、`designer/model.ts`、`ConditionPanel.tsx`、三模板宿主端口展示。
2. 模板编辑器：`TemplateFlowEditor.tsx` 接入 FlowDesigner；复用文件导入、主题、滚动和状态。
3. Rust I/O：`designer_io.rs`、`designer_execution.rs`、`designer_routes.rs`，分别增加模式校验、投影发布与读取。
4. 专用链：逆向 scan/evidence/extract/documents/score 和重构 report/score 的完成函数写入投影回执。
5. 路由：`engine.rs`、`run.rs`、`flow.rs`、`refactor_report.rs` 支持类型化退回与继续路径。
6. 模板保存：`template.rs`、`store.rs`、`api.ts` 增加 CAS 和适配标记。

验证至少包含：三模板结构快照、宿主投影不触发普通 output 封套、原始文件 hash 不变、投影 hash 可校验、下游绑定/条件读取投影、正向与重构退回、达到上限继续、字段类型失效暂停、旧模板只转草稿不写库、CAS 冲突、用户改动保留、现有定向测试回归、TypeScript／构建／Rust 编译、浅深／390／滚动动态设计和软件对照。真实 Tauri/WebView2、真实模型、文件系统与业务 SQLite 整链仍须单独验证。

## 8. 最终实现

1. [templates.ts](../../src/modules/orchestration/templates.ts) 为 `forward@2`、`reverse@9`、`refactor-assessment@2` 写入稳定内建标记和普通／宿主 I/O 模式。正向评审失败线读取 `review_result.passed == false`，重构评分线读取 `score_projection.continue == false`；两条线均保留责任节点、退回次数和达到上限继续语义。
2. [TemplateFlowEditor.tsx](../../src/modules/orchestration/TemplateFlowEditor.tsx) 使用正式 `FlowDesigner`，三模板各有会话内草稿。编辑既有模板时保存请求携带读取时的 `expectedUpdatedAt`；[template.rs](../../src-tauri/src/commands/orchestration/template.rs) 使用 `WHERE id=? AND updatedAt=?` 条件更新，冲突不写库并保留编辑内容。
3. [template-adaptation.ts](../../src/modules/orchestration/template-adaptation.ts) 只按稳定标记或已知旧合同识别候选。预览明确显示目标 `forward@2`；确认只在内存生成未保存草稿，未知或无法无损转换的结构保留原值并列为阻断项。
4. [designer_host_io.rs](../../src-tauri/src/commands/orchestration/designer_host_io.rs) 将投影写入 `.nestcraft/orchestration-runs/<runId>/io-projections/<nodeId>/<attempt>/projection.json`，以 `create_new` 和内容比对保证同 attempt 不覆盖、重试使用新目录；最多 32 MiB，写入后立即回读并校验字节一致。
5. 投影的 `sourceOutputHash` 由宿主对本次原始交付 `source_output` 直接计算，不采用模型或专用回执自报的 `sha256`／`hash`。文档端口必须有写入路径、摘要和成功回读；记忆端口保存本次实际层、来源路径、完整宿主回执和同一 `sourceOutputHash`。
6. 下游输入和条件路由先按冻结的 `projectionHash` 回读投影，再校验端口 `valueHash`、节点尝试和 `sourceOutputHash`。字段缺失、来源失败、类型变化或摘要不一致会暂停判断，不会落入默认分支。
7. 逆向文档端口名称直接使用节点标题，已修正“PRD资料资料”的重复拼接；适配弹窗目标版本显示 `forward@2`，避免把旧 `forward@1` 误写为适配目标。

## 9. 验证结果

- `npm run build` 最新源码通过；Vite 仅保留仓库既有动态导入告警。
- 三模板纯模型专项 **10/10** 通过，覆盖内建标记、两类退回条件、宿主端口、旧模板目标版本和适配只生成草稿。
- Rust 宿主投影 **7/7**、模板保存与兼容 **17/17**、类型化条件路由 **4/4**、重构报告 **11/11** 通过。投影测试包含回执没有摘要时仍由宿主计算 `sourceOutputHash` 的逆向评分记忆场景；重构报告测试验证评分字段先于终态写入，避免终态节点不可变约束导致回执丢失。
- 正式 `TemplateFlowEditor`、`FlowDesigner`、`OutputPanel`、`ConditionPanel` 在隔离 IPC 壳中的浏览器检查 **12/12** 通过；三模板、两类退回线、宿主投影、只读验收记忆、旧模板未保存草稿、CAS 冲突保稿、深色、390px 和 `UI-SCROLL-001` 均有截图。退回线已按设计切换为橙色虚线与独立箭头，条件标签同步使用退回色语义。结构化结果见 [cr233-software-results.json](../Test/cr233-software-results.json)，逐项 AC 对照见 [REPORT-CR233 实现与设计对照](../Test/REPORT-CR233-实现与设计对照.md)。
- 本实现未连接真实 Tauri／WebView2、业务 SQLite、真实模型或 CLI、系统文件选择器与真实文件执行链；这些边界需在用户验收前或验收中单独复核。URL、截图和隔离 IPC 不得被解释为整链通过。
