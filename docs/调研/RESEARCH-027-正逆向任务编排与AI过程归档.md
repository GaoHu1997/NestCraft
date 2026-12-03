# RESEARCH-027 正逆向任务编排与 AI 过程归档

2026-12-03 · 既有能力调研 · 待评审。用户要求正向需求派发和逆向任务都先编排、再执行。任务的 AI 过程只在「编排／派发」查看，工作台与 AI 侧栏只显示普通聊天历史。

本次核查编码项目的需求受管执行和纯源码逆向。依次核对本项目、对读 GitHub 固定版本、整理方案与验收。项目依据为 `main` 的 `f11a8a4` 和当时含未提交改动的工作区。此次验证为静态源码与契约核查，实际桌面、供应商调用和历史数据迁移属于后续验证。

## 建议结论

保留「任务 → 编排／派发」两个菜单。编排保存和审阅本次计划，派发集中查看实际运行。正向和逆向都先生成可审阅的计划，由用户确认并绑定版本后执行。首期采用自动生成的任务清单，列出顺序、依赖、执行者、输入和产物。常用计划可另存模板。正向、逆向及通用流程继续沿用各自的运行机制，派发页按来源汇总。

任务的 AI 过程从派发记录点进「步骤 → 尝试」查看。编排页面上的「查看本次运行」定位到同一条记录。工作台和 AI 侧栏只查聊天归属，普通聊天的搜索、最近会话、未读、会话引用和直接读取入口使用同一宿主规则。历史任务会话根据可信的任务绑定迁移，来源不明的旧会话保持原位待核对。

## 本项目现状与差距

| 维度 | 当前源码与设计 | 建议调整 |
| --- | --- | --- |
| 正向 | 需求页已有范围、验收与依赖预检。准备工作包时已有批次回执，之后在任务详情确认工作包、冻结计划、单独授权并启动。预检还有「创建特性会话」捷径，会调起共用聊天组件。[RequirementsDispatch.tsx](../../src/modules/projects/RequirementsDispatch.tsx#L298) · [TaskExecutionDetail.tsx](../../src/modules/projects/TaskExecutionDetail.tsx#L278) · [ChatPanel.tsx](../../src/modules/chat/ChatPanel.tsx#L807) | 把已有预检、工作包和依赖串入可见编排草稿。草稿和待授权工作包能恢复。实际启动请求受理后才显示派发，既有批次回执仍可追溯。将预检中的特性会话捷径改为进入编排。 |
| 逆向 | 「源码逆向」来自需求页或新项目引导。当前先选模型、核对配置和同意发送，再直接调用启动命令。宿主在启动中绑定实时源码范围并开跑。后续已有源码证据、候选修订和独立接纳。[Workspace.tsx](../../src/modules/projects/Workspace.tsx#L234) · [ProjectHome.tsx](../../src/modules/projects/ProjectHome.tsx#L123) · [ReverseReview.tsx](../../src/modules/projects/ReverseReview.tsx#L514) · [reverse_host.rs](../../src-tauri/src/commands/reverse_host.rs#L501) | 两个入口都先打开带项目的编排草稿。发送前显示源码范围、排除规则、模型目标、预算、步骤和产物。保存、离开和重新编辑均可恢复。候选接纳继续单独确认。 |
| 运行归档 | 已有编排画布、发布版本、手动／定时运行、节点输出和评审。通用编排运行固定发布版本，节点可关联受管执行的任务和尝试。派发页读任务列表，通用编排有自己的运行页，逆向在审核入口跟踪运行。现有任务列表按项目查询，也可能包含编排内部任务。[OrchestrationPanel.tsx](../../src/modules/orchestration/OrchestrationPanel.tsx#L138) · [run.rs](../../src-tauri/src/commands/orchestration/run.rs#L80) · [ledger.rs](../../src-tauri/src/commands/orchestration/ledger.rs#L100) · [Workspace.tsx](../../src/modules/projects/Workspace.tsx#L837) · [execution.rs](../../src-tauri/src/commands/execution.rs#L2742) · [reverse_host.rs](../../src-tauri/src/commands/reverse_host.rs#L256) | 派发首页按「正向开发／源码逆向／流程运行」显示实际派发。内部任务和重试在相应运行下展开，用现有稳定绑定去重。每次运行可回看原计划版本。 |
| 会话归属 | 工作台和 AI 侧栏共用聊天组件。会话分页按项目／服务器及标题查询，元数据和消息也能按会话 ID 直接取。受管 Codex 的内部路径会向同一个 `session` 表写入 `executor`，并另建表关联执行回执。这构成任务记录进入普通历史的路径，安装版是否已出现及影响数量尚未核验。源码逆向已有独立账本。[ProjectChatHost.tsx](../../src/modules/workbench/ProjectChatHost.tsx#L9) · [chat.rs](../../src-tauri/src/commands/chat.rs#L319) · [chat.rs](../../src-tauri/src/commands/chat.rs#L493) · [chat.rs](../../src-tauri/src/commands/chat.rs#L802) · [execution_consumer_scope.rs](../../src-tauri/src/commands/execution_consumer_scope.rs#L368) · [reverse_analysis.rs](../../src-tauri/src/commands/reverse_analysis.rs#L45) | 由宿主登记聊天或任务的归属。普通聊天查询与任务过程查询各自复核可见范围，工作台和侧栏复用同一限制。`sessionRole` 还涉及运行权限，按它一刀切会同时隐藏手动创建的特性会话。 |
| AI 过程 | 正向详情有事件、审批和封存产物，受管执行保存标准输出和错误日志。通用编排有节点日志和评审记录，逆向有安全事件、模型请求回执和源码读取凭据。三个来源尚无通用的 AI 过程展现。[TaskExecutionDetail.tsx](../../src/modules/projects/TaskExecutionDetail.tsx#L350) · [execution_worker.rs](../../src-tauri/src/commands/execution_worker.rs#L2681) · [RunView.tsx](../../src/modules/orchestration/RunView.tsx#L53) · [reverse_analysis.rs](../../src-tauri/src/commands/reverse_analysis.rs#L58) | 统一呈现步骤、尝试、已采集的 AI 可见输出、工具操作摘要、授权、耗时、失败原因和证据引用。缺失、截断、未上报区分显示。 |

现有两菜单来自 CR-126。项目已有先编排再派发的建议，主要面向正向与通用流程。本轮补充源码逆向、任务会话归属和历史兼容方案。[CR-126-任务侧栏仅保留派发与编排.md](../PRD/CR-126-任务侧栏仅保留派发与编排.md#范围与决定) · [LLD-CR126-派发编排一体化建议.md](../LLD/LLD-CR126-派发编排一体化建议.md#1-建议用户流程)

## GitHub 机制对照

| 参考项目 | 固定版本实读结果 | 值得采用的机制 |
| --- | --- | --- |
| GitHub Spec Kit | `451edb8` 将计划、任务清单、实施作为独立命令。执行读取 `tasks.md`，按依赖、顺序和并行标记处理，先检查清单状态。它提供的是规格到实施的模板流程。[plan.md](https://github.com/github/spec-kit/blob/451edb8cbf4cb12cb2971b4de9a0c316ff1d22c9/templates/commands/plan.md#L1) · [implement.md](https://github.com/github/spec-kit/blob/451edb8cbf4cb12cb2971b4de9a0c316ff1d22c9/templates/commands/implement.md#L145) | 给用户一份可保存的编排清单，让执行有明确输入。 |
| Vibe Kanban | `85f224c` 将执行进程绑定到工作区会话，按执行进程提供原始和规范化日志接口。工作区的会话历史按执行进程集合构造。[execution_process.rs](https://github.com/BloopAI/vibe-kanban/blob/85f224ca8c2b5789f9f0c3a0e0478407a143dad7/crates/db/src/models/execution_process.rs#L222) · [execution_processes.rs](https://github.com/BloopAI/vibe-kanban/blob/85f224ca8c2b5789f9f0c3a0e0478407a143dad7/crates/server/src/routes/execution_processes.rs#L138) · [useConversationHistory.ts](https://github.com/BloopAI/vibe-kanban/blob/85f224ca8c2b5789f9f0c3a0e0478407a143dad7/packages/web-core/src/features/workspace-chat/model/hooks/useConversationHistory.ts#L29) | 让任务过程按运行归档，实际日志与用户可读过程分层。工作区会话归属机制可参考，本项目按自己的两菜单呈现。 |
| Argo Workflows | `50aa01c` 区分工作流模板和实际提交实例，提供引用模板的限制和按工作流读取日志的接口。[workflow-templates.md](https://github.com/argoproj/argo-workflows/blob/50aa01c700927e6fbcd2b96c372391ef99273016/docs/workflow-templates.md#L194) · [workflow-restrictions.md](https://github.com/argoproj/argo-workflows/blob/50aa01c700927e6fbcd2b96c372391ef99273016/docs/workflow-restrictions.md#L4) · [workflow_server.go](https://github.com/argoproj/argo-workflows/blob/50aa01c700927e6fbcd2b96c372391ef99273016/server/workflow/workflow_server.go#L773) | 分开可编辑计划和执行实例，运行能回查所用版本和日志。 |
| Tencent LoopForge | 复核既有固定版 `ed86688`。执行优先读取运行快照，节点就绪等待入边决策。既有调研还核对了人工门、节点产物与运行轨迹。[workflow_graph.go](https://github.com/Tencent/LoopForge/blob/ed86688fa5c15dcf2815d19ae2fc775474c3058b/internal/engine/workflow_graph.go#L32) · [workflow_routing.go](https://github.com/Tencent/LoopForge/blob/ed86688fa5c15dcf2815d19ae2fc775474c3058b/internal/engine/workflow_routing.go#L318) · [RESEARCH-019-任务编排与多智能体评审调研.md](RESEARCH-019-任务编排与多智能体评审调研.md#L107) | 让执行依据确认时的步骤与依赖推进，人工确认放在发送源码、授权开发或接纳成果等真实边界。 |

本次通过 Git 浅克隆核对固定源码。以上证据支持各自所列机制。纯源码逆向的隔离、计划和验收仍以本项目的需求为准。

## 首期建议的流程与取舍

1. **正向。** 在需求页选择 Feature 或 Story → 生成编排草稿 → 核对 Story／AC、设计版本、基线、文件范围、依赖、执行者和验证方法 → 确认计划和已有编码授权 → 派发。先沿用单 Feature 执行约束。后续若有跨 Feature 编排需求，可在计划层协调并拆给独立工作包。
2. **逆向。** 从需求页或新项目打开逆向草稿 → 核对允许源码路径、排除项、模型／协议／发送目标、预算及预期产物 → 确认发送并运行 → 收集或分析源码证据 → 生成候选 → 人工审核并按原接纳流程落盘。预览可用宿主的只读范围盘点生成，预览阶段模型调用数和发送正文数应为零。已确认计划绑定源码范围、模型配置及规则版本。实际读取沿用现有按需机制，并记录文件读取依据。范围、版本或配置变化需重新核对，展示时区分范围清单和已读取文件，避免把路径快照当成全文快照。候选的来源证据继续用于判断已观察事实、推断和未知。[reverse_source.rs](../../src-tauri/src/commands/reverse_source.rs#L757) · [CR-032-需求设计与代码双向变更及高保真逆向.md](../PRD/CR-032-需求设计与代码双向变更及高保真逆向.md#L56)
3. **归档。** 保存草稿进入编排，派发受理后形成一条运行记录。详情绑定项目、来源计划修订、实际运行 ID、步骤及尝试。重复提交同一请求复用原结果。停止、失败、重试和结果未知均可回查。过程页优先复用已有日志及安全事件。逆向过程默认呈现安全环节、可公开模型输出和证据引用，原始模型请求、凭证及内部推理应排除，历史过程也不作为新一轮纯源码分析输入。旧日志无法还原的地方显示「未采集」。

首期建议共享计划入口、运行列表和只读过程组件，保留各域的执行账本。直接合并底层调度和持久化会增加逆向权限、候选接纳、历史回放及恢复语义的迁移范围。给逆向加一个启动确认弹窗虽然改动较小，但现有链路已经确认模型与发送，此方案仍缺可恢复的计划、依赖范围和稳定运行归属。

建议先定计划与运行的归属契约，在唯一原型补齐用户路径和状态。实现时先让派发页可以读取旧任务和新任务的过程，验证同一个任务能被稳定定位，再按可信关联切换聊天可见性，避免收走旧入口后过程无处可查。正向和逆向分别接入计划预览与宿主确认，候选审核沿用已有能力。通用手动流程纳入同一运行投影，定时兼容按既有授权和计划版本跟踪。

## 可验证的交付条件

| 场景 | 预期 |
| --- | --- |
| 保存／关闭／刷新 | 正向、逆向都找回原编排草稿。实际派发和模型请求计数均不增加。 |
| 显式派发与版本变化 | 双击或刷新后重查同一请求只对应一次运行。被确认的输入、计划版本或模型配置变化时，旧授权不触发新范围。运行回看原计划版本。 |
| 从派发追到过程 | 正向、逆向及编排运行可从项目派发记录打开。节点与尝试挂在各自运行下。状态区分已排队、运行中、失败、停止与未知。中断后同一记录可查，重试有独立尝试。 |
| 普通聊天回归 | 工作台和 AI 侧栏对任务记录的列表、搜索、最近、未读、引用、直接 ID 读取一致。普通聊天与手动特性聊天继续可用。禁止跨项目读取任务过程。 |
| 旧记录与缺失数据 | 有可信关联的旧会话能从原任务找回，来源不明的留在原入口待核。未采集过程、截断日志和无结果的失败能从真实回执区分。 |
| 纯源码与候选接纳 | 运行输入只含允许的产品源码与当轮规则。普通聊天、历史执行过程、旧文档及评价基准均不进入模型。候选带证据且独立接纳。流程体验验收与当前 90%／95%／98% 高保真目标分别验证。 |

后续设计应覆盖草稿、待确认、源变化、无权限、取消、失败／未知、历史／无记录和窄屏／浅深主题。计划、派发树、过程时间线和证据等超长区遵循 `UI-SCROLL-001`，采用 UI-CR049-v1（SHA-256 `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`）。正式实现前登记设计版本和实现范围，验收用动态成对证据检验初始隐藏、滚动显示、停止隐藏和嵌套隔离。[UI-CR049-滚动条按需显示.md](../UI/文档/UI-CR049-滚动条按需显示.md#L8) · [CR-049-滚动条仅在滚动时显示.md](../PRD/CR-049-滚动条仅在滚动时显示.md#L8)

本篇是调研建议。需求派发关联 FEAT-018／019，纯源码逆向关联 FEAT-005 与隔离模型调用契约，通用流程关联 FEAT-031，聊天投影关联 FEAT-021。实际桌面验收和历史数据迁移尚无本次结果。[FEAT-018-需求派发与项目任务追踪.md](../Plan/Feature/FEAT-018-需求派发与项目任务追踪.md) · [FEAT-019-依赖调度与受管执行.md](../Plan/Feature/FEAT-019-依赖调度与受管执行.md) · [FEAT-005-项目接管与逆向草稿.md](../Plan/Feature/FEAT-005-项目接管与逆向草稿.md) · [LLD-CR111-FEAT025-纯源码隔离模型调用.md](../LLD/LLD-CR111-FEAT025-纯源码隔离模型调用.md#L137) · [FEAT-031-流程编排与定时触发.md](../Plan/Feature/FEAT-031-流程编排与定时触发.md) · [FEAT-021-会话中心工作台.md](../Plan/Feature/FEAT-021-会话中心工作台.md)

## 2026-12-03 编码授权后补查

[Codex 的线程来源字段](https://github.com/openai/codex/blob/081295be9d4f8733980d003ed84ec17b47834d8b/codex-rs/state/migrations/0030_threads_thread_source.sql) 独立于 ID。其协议测试覆盖默认只列交互来源和显式读取子代理来源。[OpenCode 会话关系](https://github.com/anomalyco/opencode/blob/1a8580d778bd8ebadd12a66ee0c36790b87ebadb/packages/cli-rs/crates/store/src/sessions.rs#L400) 通过明确父关系定位会话族。结合本产品的旧任务数据，CR-133 采用有前缀的宿主生成 ID、既有回执绑定做归属和访问检查。旧 ID 不重写。[CR-133-正逆向编排与任务会话归档.md](../PRD/CR-133-正逆向编排与任务会话归档.md)
