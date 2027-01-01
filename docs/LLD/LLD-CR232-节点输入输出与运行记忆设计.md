# LLD-CR232：节点输入输出与运行记忆设计

- 版本：v4＋v4.1，2026-12-31；归属 FEAT-031／[STORY-134 CR232](../Plan/Story/STORY-134-画布编排与串并行分支汇聚.md#cr232)。[需求](../PRD/CR-232-流程设计器BPMN图形与显式保存.md)／[可视设计与工作包](../UI/文档/UI-CR232-流程设计器重设计.md)。
- 层级／状态：用户已明确授权最后审查及正式编码。正式源码实现完成，隔离级技术验证通过，待用户验收；采用 v4＋v4.1 的有效 UI、[数据合同](../DB/DB-CR232-流程定义与产物绑定.md)与[工作包](WP-CR232-流程设计器实现与验证.md)。下述第 1、7 节的“现有事实”保留复核时点，实际实现见第 9 节。

## 1. 现有事实与复用

1. 正式 `run_memory.rs` 已定义运行内分层目录及索引，按节点将产物存入扫描、需求、评审、设计、验收和交接层，正文留在文件中、索引包含节点／尝试／路径／Schema／hash；现行层归属由节点身份／类型推导，不代表已支持本稿手动声明任意层。
2. [统一交接设计](LLD-CR136-统一编排交接与逆向质量方案.md#3-上游边和下游的接口)及[CR-231类型化交接](LLD-CR231-多Agent编排可靠协作方案.md#4-类型化交接与上下文边界)已有输出端口、不可变产物、消费版本、摘要索引与原件回读约束。各自尚未实施部分仍保持未实施，不由本稿补写完成事实。
3. [CR-228](../UI/文档/UI-CR228-模板流程编辑与结果产物清单设计.md)已区分最终交付与内部中间产物，结束页按声明派生、运行页按实际回执显示；本次沿用该语义。
4. [CR-167](../PRD/CR-167-AI会话三层记忆架构与知识库去污优化.md)的会话／项目／全局个人作用域，以及[CR-178](../PRD/CR-178-历史记忆不得扩大当前任务.md)、[CR-180](../PRD/CR-180-会话记忆注入开关.md)是独立约束。运行工作记忆不是个人记忆层，不借本稿读写 FEAT-026 或替代其记忆开关。

## 2. 统一声明模型

| 对象 | 设计字段与语义 |
| --- | --- |
| 输出端口 | 稳定 portId、名称、引用名、kind=json/document/text/memory、用途=intermediate/final/handoff、执行本节点时是否必需、结构版本及相应配置 |
| JSON输出 | fieldId、字段名、类型、必填；一级标量可作条件，object／array整体引用，本版不提供完整嵌套Schema编辑器 |
| 文档输出 | 格式、项目／本次运行保存范围、预期相对位置；内部过程文档默认本次运行受管位置，用户最终文档可声明项目授权目录 |
| 运行记忆输出 | 本次运行作用域、所声明层级、索引与授权原件引用、未决／冲突状态；用途固定节点交接，不自动晋升为项目／个人长期记忆 |
| 输入绑定 | 稳定 inputId、输入变量名、期望类型、一个或多个 nodeId＋portId＋fieldId 来源、必需／可选、读取方式、来源聚合规则、记忆层选择 |
| 实际消费记录 | projectId／runId／nodeId／nodeRunId／attempt、精确artifactId／revision／hash、所读层／范围／回执，消费前冻结；不是动态“永远取最新” |

一个普通业务节点可同时有多个输出，格式不再互斥。数据依赖由输入绑定说明，执行依赖仍由普通连线说明；新增绑定只能选择可达上游，不暗中补线或授权。输出端口／字段用稳定ID绑定，重命名仅更新显示路径；删除、类型变化或去掉记忆层造成消费者合同失效时，保留错误引用并阻止保存，不能悄悄删掉下游或改用其他结果。

## 3. 读取、分支与汇聚

- JSON读取所选字段或整个对象；文档／文本传固定引用，按需读取正文。记忆先读选定层的索引，再按任务需要回读同一运行内的授权原件，不默认拼接所有上游正文或CLI内部上下文。摘要仅导航，不等同已验证事实，不包含私有推理、凭证或无权限过程。
- 运行记忆层采用现行名称：`00-scan`扫描与资料、`10-requirements`需求与规则、`20-review`评审与反馈、`30-designs`设计与方案、`40-acceptance`验收与证据、`90-handoffs`节点交接。输入只能选择生产者声明的层；原件仍按来源归属，不复制成消费节点的独立事实。
- 单来源：绑定一个产物／字段；集合收集：等待已激活来源完成，按声明顺序形成带来源元信息的集合；首个可用：已激活来源终态可判定后按声明顺序选择，不按网络返回速度抢选。集合中的同名字段／不同意见不做最后写入覆盖。
- 本次运行的未激活路径记不适用，不参与汇聚等待与集合。单来源若指向未激活分支：必需输入阻塞并指出原因，可选输入跳过；不能把不存在的值解释成false。失败、撤权、hash不符或读取失败属于异常，不能被“可选”或兜底来源静默掩盖。
- 条件仍在网关出线上配置，仅允许可达上游JSON标量。文档正文、记忆摘要或自然语言结论如需判断，先声明结构化判定字段。

## 4. 版本、产出校验与失败处理

1. 草稿／生效定义隔离；输入、输出、层级、提示词、连线和Schema均纳入同一整图保存。校验失败／保存失败保留草稿。
2. 节点执行时先固定输入消费版本；必需输入不存在、未产出或不可读时阻塞，记录具体来源。已停用的个人记忆功能不因自称“交接”而重新启用；运行产物只在既有运行授权范围消费。
3. 生产者正常完成、必需输出结构／文件存在性／引用校验满足后发布。本次设计只表达这些状态，不调用生成器或伪造真实文件。文件写出成功与产物读取成功分别记录；JSON字段缺失、文档未生成、记忆索引不可用不能伪报有效。
4. 重试／返工产生新尝试与新产物版本，旧尝试原件及消费记录保留。已有消费者不自动换到最新版本；尚未装配输入的消费者在装配时选择该来源节点最新尝试，再冻结精确尝试、产物版本与回执。受影响后继进入重新校验／重跑流程，沿用现行停止和副作用对账约束，不借设计改执行状态权威。
5. 文档预期位置不是实际回执。相同文件名不作为产物身份；默认使用受管版本，不覆盖历史。向项目目录发布遵循既有路径／符号链接／权限及冲突处理，不因保存声明就创建或覆盖文件。
6. 删除输出声明、解除绑定或放弃草稿只修改定义，不删除文件、记忆或历史。运行结束也不等于立刻清理内部资料；保留和清理沿用现有运行生命周期，后续若增可配置保留期需另行设计。

## 5. 数据及权限边界

本轮DB不迁移。正式实现将稳定端口／字段身份、Schema 与 bindings 写入现有流程定义快照，运行产物、消费版本和读取回执复用既有运行账本／CR-231 身份合同；没有新建表或迁移版本。旧自由文本定义继续走原执行路径，不静默补造 IO 合同；字段兼容、真实业务迁移和新版协调执行仍须整体验收。

流程定义模板只存配置、端口与引用规则，不携带真实runId／artifactId／附件内容／记忆正文／凭证。复制模板不复制运行数据；新运行重新实例化来源，复制跨项目须重新绑定本地文件与范围。

## 6. 设计复核与编辑规则

1. 编辑分三个层次。绑定选项和优化建议先留在弹窗中，应用后进入画布草稿，整图校验和保存都成功后才替换生效定义。弹窗拦截外层保存快捷键。撤销栈保存变更前的图、选中对象、页签和选中输出，放弃后以最近一次保存为准。布局缩放不纳入流程定义。
2. 列出输出端口的两类使用位置：下游输入和网关出线。输入、条件可定位上游输出。问题包含 nodeId、edgeId、tab、inputId 或 portId，按实际对象定位。删除上游仍保留下游引用，修复操作由用户选择重新绑定或撤销。字段变型后须显式重设比较值，不能把旧布尔值自动转换成数值。
3. 输入别名改动只替换本节点完整的双花括号变量，普通正文和近似变量保持。候选提示词取当前节点声明、附件名称、层名和 JSON 字段类型，采纳前可编辑。与现行 CR-136 本地整理机制一致的是保留人工控制，候选拼接仅为稿内演示，未调用正式模块。
4. 对多个记忆来源取共同层，不同层须分开绑定。来源的上下移动只改声明顺序。选择分支文档时仍按每个输入的预期类型校验，视图中明确展示缺失、无权、失效、分支未激活的不同处理。合成版本提示仅作交互样例，未固定任何真实运行。

## 7. 工作区复核与兼容设计

2026-12-31，基线 1e66a5f 加当前未提交候选，文件指纹见[复核清单](../Test/cr232-v4-design-results.json)。以下行号对应复核时点。设计依据是 [CR-231](../PRD/CR-231-多Agent编排统一交接与可靠协作优化.md)、[本次需求](../PRD/CR-232-流程设计器BPMN图形与显式保存.md)及已有有效 UI；代码用来识别集成差异。

| 现有工作区事实 | v4 决策及开发前必须补齐的差异 |
| --- | --- |
| [NodeInspector.tsx](../../src/modules/orchestration/NodeInspector.tsx#L198) 在开始和执行节点分别配置协作、协调角色。[CollaborationSettings.tsx](../../src/modules/orchestration/CollaborationSettings.tsx#L6) 定义初值，[collaboration.rs](../../src-tauri/src/commands/orchestration/collaboration.rs#L20) 解析合同 | 旧图缺少 collaboration 时仍关闭。启用后 version=1、featureId 必填、maxCalls 默认 64，autoRecovery 和 dynamic 分离。设计样例将值放在节点上；正式适配写入 start.config.collaboration、exec.config.coordinationRole。未知版本保留原值、阻止静默改写，不将样例设置灌入模板 |
| [runtime.rs](../../src-tauri/src/commands/orchestration/runtime.rs#L622) 按 planner 限制唯一输出；[run.rs](../../src-tauri/src/commands/orchestration/run.rs#L947) 在存在合同时进入提案；[plan_patch.rs](../../src-tauri/src/commands/orchestration/plan_patch.rs#L55) 另校验 dynamic、范围、权限和预算 | 只隐藏复选框可能遗留角色，故显式阻止带角色关闭开关。导入不一致图时应定位冲突并允许修正，不能静默丢弃原角色或产物。仅 AI 执行、已授权 CLI、允许提案且无业务输出才可设置协调。业务输出与计划控制互斥；已有配置受保护 |
| [plan_patch.rs](../../src-tauri/src/commands/orchestration/plan_patch.rs#L119) 提交提案、[批准或拒绝](../../src-tauri/src/commands/orchestration/plan_patch.rs#L134)；[RunView.tsx](../../src/modules/orchestration/RunView.tsx#L477) 展示运行详情 | 一份 PlanPatchV1 限本次运行及原特性。仅在普通无条件边按授权原型追加执行步骤，或调整未启动的普通执行节点名称和提示词。保留人工门、调用预算和宿主复核。批准递增运行计划 rN，拒绝保留原计划；均不改流程定义 vN。审批归 [UI-CR231-v1](../UI/文档/UI-CR231-可靠协作与计划提案设计.md) |
| [collaboration.rs](../../src-tauri/src/commands/orchestration/collaboration.rs#L162) 在该路径记录 Offered；[普通发布](../../src-tauri/src/commands/orchestration/collaboration.rs#L169) 使用 output 单端口、单个原件、text/plain:v1 或 application/json:v1 | Offered、Delivered、无回执都不能推断已读。按来源、尝试、版本和读取范围认定实际读取。保留 v3 多端口、分层读取和中间文档设计；正式开发需扩展发布清单并校验跨节点绑定。协调输出走提案通道，下游不能消费计划内容，仍可绑定更早的可达业务来源。不能将整个多输出序列化后冒充已支持各端口 |
| [flow.rs](../../src-tauri/src/commands/orchestration/flow.rs#L356) 汇聚至少 2 入，并行 2～6 条无条件出线；条件网关限 true／false 各一条。[表达式解析](../../src-tauri/src/commands/orchestration/flow.rs#L482) 支持 == 和 != | 新稿保留数量限制及不等于。能无损关联稳定字段的旧二路图可把原谓词映射到 true 出线、false 映射为默认；缺字段时不走默认。旧嵌套路径、null、无法识别的字段需保留并提示核对。新版多路顺序、数值下界、字符串包含需宿主支持。能力不足时提示阻塞，不把多路截成二路或改写为自由脚本 |
| [OrchestrationPanel.tsx](../../src/modules/orchestration/OrchestrationPanel.tsx#L280) 在编辑后 350ms 持久化草稿；[flow.rs](../../src-tauri/src/commands/orchestration/flow.rs#L548) 保存草稿会置 enabled=0 并清除 nextPlannedAt；[冻结版本](../../src-tauri/src/commands/orchestration/flow.rs#L615) 是另一步 | 保留显式保存。编辑、放弃、失败不能改变已生效版本或定时状态。正式开发需核对版本号和权限，将校验与整图生效作为可回退的单次操作；冲突或失败保留草稿。生效不授予定时或运行权限，成功保存时旧定时如何衔接须与现有启停规则对齐，开发前明确并设计可见提示 |

上述兼容、导入修复与持久化是后续准入项。演示只比较内存快照：对象键顺序不构成修改，来源、节点与出线数组仍保持顺序。协作开关与角色同草稿一起撤销或保存。无正式 DB 变更。

## 8. 验证结果

[正式实现报告](../Test/REPORT-CR232-实现与设计对照.md)记录前端构建、Rust 编译、18／18 定向测试、正式 React 组件浏览器场景、4 组设计／软件配对和 UI-SCROLL-001 动态证据。此前 [v4 设计报告](../Test/REPORT-CR232-v4-协作配置与设计复核.md)的 48 项模型检查、42 项原型浏览器检查继续作为设计基线历史；[v3](../Test/REPORT-CR232-v3-流程设计器复核与设计验证.md)与 [v2](../Test/REPORT-CR232-v2-输入输出与分层记忆设计验证.md)只作追溯。

真实 Tauri／WebView2、跨 CLI 记忆读取、模型是否遵守必读材料、Office／PDF 文件生成、权限撤回、运行恢复、定时执行、计划审批和副作用对账仍须真实软件验收；隔离组件、静态图与宿主单测不代替。

## 9. 正式实现结果

1. **界面与交互**：[FlowDesigner.tsx](../../src/modules/orchestration/designer/FlowDesigner.tsx#L189) 接入正式节点库、BPMN 画布和右栏；[DesignerCanvas.tsx](../../src/modules/orchestration/designer/DesignerCanvas.tsx#L12) 支持拖入、移动、悬浮拖线与 compact 投影；[designer.css](../../src/modules/orchestration/designer/designer.css#L2128) 在窄容器中按需显示节点库或配置栏。390px 默认只显示画布，打开一侧时关闭另一侧，投影不写回定义坐标。
2. **草稿与畸形数据**：[model.ts](../../src/modules/orchestration/designer/model.ts#L229) 将合法输入输出子集规范化为可渲染模型，[原始结构校验](../../src/modules/orchestration/designer/model.ts#L490) 仍读取原始数组报告空项、类型、路径和身份问题。畸形导入显示 27 项待修正，面板与优化弹窗不崩溃，草稿不被静默替换。
3. **显式保存**：[flow.rs](../../src-tauri/src/commands/orchestration/flow.rs#L576) 的 `save_and_activate` 在 revision CAS 后校验并原子写入草稿、冻结生效版本；失败回滚且保留前端草稿。已启用定时流程必须显式确认暂停，成功后才清空下次触发；旧运行继续引用旧版本。
4. **I/O 与记忆**：[designer_io.rs](../../src-tauri/src/commands/orchestration/designer_io.rs#L149) 保存绑定、输出、类型、路径和记忆层合同；[designer_execution.rs](../../src-tauri/src/commands/orchestration/designer_execution.rs#L524) 在装配时选择来源节点最新尝试并固定输入消费版本，校验 `outputs` 封套、JSON 字段类型和必需输出，写入文档与运行记忆后发布不可变产物。删除声明或未发布孤儿文件不会触发清理。
5. **评审输出**：[designer_execution.rs](../../src-tauri/src/commands/orchestration/designer_execution.rs#L1213) 将宿主评审结论派生为声明端口；支持 `verdict / passed / summary / issues / votes` 及计数等汇总字段，文档仅允许 Markdown／HTML。它保留旧评审界面顶层字段，同时让下游只消费显式 `outputs`。
6. **条件路由**：[designer_routes.rs](../../src-tauri/src/commands/orchestration/designer_routes.rs#L148) 从冻结封套读取可达上游字段，按声明类型比较，首个命中后只走该出线，未命中才走唯一默认；字段缺失、类型漂移、无效 JSON 或不可达来源阻断，不解释为普通 `false`。
7. **协作保护**：[PromptPanel.tsx](../../src/modules/orchestration/designer/PromptPanel.tsx#L22) 与 [plan_patch.rs](../../src-tauri/src/commands/orchestration/plan_patch.rs#L55) 保留已有业务输出和协调角色；存在协调节点时阻止直接关闭提案或整个协作。计划提案仍归运行审批，不进入下游业务来源、分支条件或最终交付。

正式定向测试 18／18、前端构建与 Rust 编译通过。浏览器和视觉证据见[正式报告](../Test/REPORT-CR232-实现与设计对照.md)。真实业务运行、文件生成和协作审批未验，不能据此提升整个 FEAT-031 状态。
