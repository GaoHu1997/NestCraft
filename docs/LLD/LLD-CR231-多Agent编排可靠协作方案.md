# LLD-CR231：多 Agent 编排可靠协作方案

2026-12-31 · v1.2 · 用户已回复“授权”，承接按CR-231正式修改软件、先P0后P1、界面先设计的明确范围。关联 [CR-231](../PRD/CR-231-多Agent编排统一交接与可靠协作优化.md)。进入独立Feature工作包实施；本文DTO及候选结构的真实落地以[执行与集成记录](WP-CR231-执行与集成.md)为准，不能将尚未接线的设计写为已实现。

## 1. 目标与选定架构

沿用“工作流控制外层、CLI 处理节点内部工具循环”。公共层提供关联、交接校验、检查点及效果对账；协调 CLI 只产生受约束的计划提案；宿主独占授权、计划发布与状态转换。保持 execution_* 为受管任务执行权威、orchestration_* 为流程投影，普通聊天仍由自己的会话模型管理。


definition／授权 → 宿主校验 → 节点适配器 → CLI → 原始产物封存 → 交接合同校验 → 后继

中断 → 禁止新 writer → 核对进程／基线／检查点／效果 → 允许安全恢复或保留阻塞

## 2. 已核对的实现与复用边界

| 位置 | 核对事实 | 本次设计动作 |
| --- | --- | --- |
| [engine.rs](../../src-tauri/src/commands/orchestration/engine.rs#L115) | DAG 按有效边推进，支持人工、汇聚与受限返工 | 不替换调度器；局部计划变更仍经同一校验 |
| [ledger.rs](../../src-tauri/src/commands/orchestration/ledger.rs#L13) | 节点桥接 execution 领取、幂等与 fence | 加公共关联与检查点映射，不复制状态机 |
| [run.rs](../../src-tauri/src/commands/orchestration/run.rs#L3695) | 按有效父边获取上游尝试及 hash，支持文件引用 | 加版本化端口合同及消费回执 |
| [subagent.rs](../../src-tauri/src/commands/subagent.rs#L1) | 临时派发不进受管账本、不继承父历史 | 加关联适配；旧路径不被自动升级为业务任务 |
| [scheduler.rs](../../src-tauri/src/commands/orchestration/scheduler.rs#L121) | 应用重启清算进行中节点，等待显式重跑 | 先引入只判定的对账，再对新合同开放安全恢复 |
| [execution.rs](../../src-tauri/src/commands/execution.rs#L1297) | 已有 save_checkpoint、恢复检查及 worktree 基础函数；生产进程由 worker 模块承担 | 复用并验证跨编排／子任务接线；已有函数不等于新路径可用 |
| [node_tool_broker.rs](../../src-tauri/src/commands/orchestration/node_tool_broker.rs#L1) | 宿主工具代理校验节点权限，不把用户连接凭证交给 CLI | 保持工具与副作用执行边界 |

受管执行模块已有的 worker、checkpoint、worktree 与锁设计均需按实际调用验证；本轮不把所有旧文档的“未实施”描述当作当前源码事实，也不把底层存在当作新适配已完成。

## 3. 公共身份与单一权威

公共封套的逻辑字段如下；实际Rust Binding及JSON布局以[DB §6](../DB/DB-CR231-协作关联与恢复对账数据设计.md#6-v11公共层实际物理差异)和生产模块为准：

| 字段 | 规则 |
| --- | --- |
| schemaVersion／traceId | 固定版本1；trace贯穿一次逻辑任务的所有尝试，重试不换根 |
| projectId／sourceKind／sourceId／sourceAttempt | 来源为 workflow_node 或 chat_subagent；全部由宿主生成并验证 |
| parentTraceId／parentBindingId | 可空；只表达委派关系，不授予上下文读取权；不得跨项目引用 |
| featureId／workPackageRef | 只读临时任务可空；正式编码必须是一个明确 Feature 及有效工作包 |
| executionTaskId／executionAttemptId／fence | 未受管时为空；三者绑定有效账本后才可调用受管副作用接口 |
| authorizationRef／inputManifestHash／planRevision | 当前授权与冻结输入；计划修订是运行级不可变版本 |
| retentionMode | metadata_only 或 authorized_artifacts；前者仅约束新增协作账本不持久化正文；原聊天／工具历史留存策略不变 |

绑定表只管理关联，不再维护一套 running／succeeded 状态。查询按来源权威投影；无法找到原记录时返回不可用及原因。重试新建尝试关联，旧事件只追加。任意 CLI 上报身份不覆盖宿主身份。

聊天来源采用自身 parentSessionId＋parentTurnId＋agentId＋generation 作为来源唯一键；不得只用可能复用的 agentId。创建请求先持久化幂等回执再启进程；启动前失败／启动后未回执分别可查，不根据 UI 重连再发一次。

## 4. 类型化交接与上下文边界

HandoffV1 至少包括：binding、portId、schemaId／schemaVersion、producerRevision、artifactRefs、evidenceRefs、unresolvedIssues、completeness、validationReceipt。artifactRef 含项目、生产尝试、受管相对路径或存储ID、字节数、sha256、权限来源和可用性。哈希证明字节一致，不能证明语义正确。

1. 普通自由文本使用 text/plain:v1 端口，不强行解析为业务 JSON；结构化端口声明 Schema 及 required／optional。
2. 先保存不可覆盖原件并校验，再在短事务核对来源、有效 fence／来源代次、授权与修订并发布清单。事务提交前消费者不可见；文件孤儿留待对账。
3. 消费者只取有效入边的确切生产尝试；必需端口缺失、错误 Schema、过期基线、越界／撤权、正文缺失或 hash 不符均阻塞。未激活支路不制造缺件。
4. 消费回执区分 offered、delivered、read、validated，交给提示词不能记为已阅读。宿主控制读取工具时记录实际区间；CLI 不提供读取证明时写 unavailable，不伪造 read。
5. 长正文按可核对范围分页；导航摘要仅帮助定位。当前不新增语义折叠服务，不承诺从未采集或已脱敏内容恢复原件。
6. 返工建立新尝试和新产物修订，沿实际消费引用使受影响后继失效；已运行的下游先停止并核对副作用，再调度新尝试。不相关分支可继续。
7. 旧输入引用、旧模板及评审合同按冻结版本读取。不得静默把旧 JSON 升级为通过新合同的业务产物。

## 5. 恢复与副作用对账

复用 execution_checkpoint 的 task／attempt／fence、planHash、stepCursor、输入与产物清单、HEAD 和 dirtyDiffHash。编排检查点额外引用 nodeRunId、输入端口消费版本和来源代次；没有足够信息的旧运行不推导检查点。

| 中断后的可证事实 | 判定与动作 |
| --- | --- |
| 已有有效终态和完整产物回执 | 校验后修复投影，不重新调用模型／外部工具 |
| 未开始；或仅只读效果且可安全重放 | 原运行显式允许安全恢复、当前授权／基线有效、旧 owner 已停，才创建新尝试 |
| 文件已写、DB 发布未提交 | 对照意图、目标、内容hash及操作ID；匹配后补回执，冲突保留待处理 |
| 外部请求已发送但没有可信结果 | effect_unknown；不重发，先查询同一外部幂等键或人工核对 |
| 旧 writer 是否停止未知、输入变化、授权撤销 | blocked；不分配新 writer，不复用旧输入冒充当前输入 |
| 用户取消或旧合同无恢复许可 | 不自动恢复；保留检查点及显式继续路径 |

对账结果是恢复决策，不是新增执行终态枚举；复用原状态机表达 blocked／retry_wait等，并以错误码与决策记录说明原因。一次恢复使用请求幂等键；账本原子领取、来源代次 CAS 与旧进程物理停止分别验证，fence 不能撤销进程已产生的外部效果。

原生 CLI resume 仅在实例、供应商／模型、权限、原生线程引用和运行目录均兼容时使用；失败可依据完整检查点重建新 CLI 调用。缺证时阻塞。保留 CR-222 无固定业务超时，不把租约到期或无进展直接当成模型任务超时；不承诺应用关闭期间运行。

## 6. 受约束的动态协调（P1）

采用既有exec节点的coordinationRole=planner，不增加节点类型。实际PlanPatchV1包含schemaVersion、basePlanRevision、featureId、requestId、objective、reason、reserveCalls、operations；operations仅add或replace，操作字段按Rust枚举使用edge_id/node_id/prototype_id/title/prompt。add沿现有普通无条件边插入exec，继承prototype的CLI／模型／权限／资料及输入输出合同；replace仅替换未启动exec的title/prompt。协调CLI不能直接改数据库或启动任意进程。

宿主仅允许追加或替换未启动节点；进行／终态节点及其已消费产物不可改写。校验合法 CLI／模型、当前能力准入、单 Feature、输入可读范围、无普通环、必要人工门、派发次数及剩余可观测预算。跨 Feature 提案输出独立工作包待批准，不在当前执行会话落地。

计划发布使用 expectedRevision CAS；提案幂等键相同仅返回原结果。每次改图保留旧版、提案、校验及受影响范围。超过既定授权、费用可测性不足以执行已要求的硬费用策略、需要新权限或新资源时等待人工决定；不自动降低门槛。新配置显式给出最大追加节点／模型调用／返工次数；不允许未设置上限的自动派发。未消耗的并发预算预留在取消／失败后结算，未知用量仍标未知。

## 7. 并行编码隔离与集成（P1）

工作流写任务调用受管 worker 的工作区准备及范围验证，不在 orchestration 中重新实现 git worktree 生命周期。固定 source HEAD、输入清单和单 Feature 工作包；用户当前 dirty 工作区不作为可信基线自动复制。无 Git／不能隔离时明确能力不可用；只在已有授权明确允许的串行目录写入模式下工作，不能自动降级。

只读取证可以共享不可变快照；writer 使用独立工作区、资源归属及有效执行权。共享文件冲突进入集成协调；集成在允许的本地分支串行进行，运行与当前修订绑定的回归。用户分支、未提交修改及敏感目录保持保护，不自动提交／推送／发布。任务失败或完成先确认进程停止；检查点、产物和用户修改未妥善保存前不删除工作区。

## 8. 按 Feature 隔离的工作包

下表为Feature边界。执行身份projectId采用仓库绝对路径D:/github/AI_Delelovelop；各包固定唯一featureId，基线HEAD为1e66a5f2ad466aa4a72740262211086655df24ce。独立上下文／分支／工作区及源指纹在[工作包](WP-CR231-执行与集成.md)逐项登记；此会话为需求／方案协调与受检集成层，不直接跨Feature编码。

| 包 | 责任与可修改正式文件候选 | 义务及依赖 |
| --- | --- | --- |
| WP231-E19 | FEAT-019；execution.rs及execution_*所属模块；公共关联／检查点／恢复判定／工作区适配 | STORY-059 CR231-01～04、STORY-041 CR231-01～06；先公共合同，再恢复；不改聊天或编排UI |
| WP231-E31 | FEAT-031；orchestration 下 types／flow／run／ledger／files／runtime／scheduler／run_memory，必要新适配模块 | STORY-170 CR231-01～06、STORY-254-01～05；依赖E19公共合同；不改execution状态权威、不擅改review算法 |
| WP231-E25 | FEAT-025；subagent.rs、platform_agent.rs及既有子任务能力适配模块 | STORY-129 CR231-01～05；依赖E19；仅关联及新模式适配，不递归、不复制父历史 |
| 集成协调 | 核验各包产物及运行下述测试，不直接跨包修代码 | 每个失败回责任包；P0通过后才开启P1；不创建／派发子代理冒充已完成的独立上下文 |

共享类型由E19定义版本化序列化合同，E31／E25消费；应用 db.rs／命令注册若确需改动，由实际所有者包登记到文件白名单后串行集入，不让多个包并行覆盖共享文件。

## 9. 义务、场景与 UI 准入

| 义务 | 采用源／范围 | 准入与验证 |
| --- | --- | --- |
| O231-01 | CR-231及各Story所有CR231 AC；本LLD-v1／DB-CR231-v1 | [测试矩阵](../Test/TEST-CR231-多Agent编排可靠协作验收.md)逐AC映射，不按多数通过宣布完成 |
| O231-02 | 单Feature身份、旧writer停止、授权实时复检 | E19→E31／E25集成；旧回调／并发恢复／跨项目负例 |
| O231-03 | CR-115自包含／CLI执行边界；CR-222无固定超时 | 新模式、旧模式、长任务、取消及重启回归 |
| O231-04 | UI-SCROLL-001；UI-CR049-v1；SHA256 a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c | 本轮设置／交接列表／diff／窄屏容器已实现并有成对动态证据；未新增弹窗／原生插件，完整桌面未验 |
| O231-05 | 新公共字段和接口不得改变旧API缺省语义 | 旧任务、旧保存模板及旧客户端夹具验证 |

读取基线：[UI-CR049](../UI/文档/UI-CR049-滚动条按需显示.md)、[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)。后续可视场景覆盖：关联任务／子 Agent 历史、交接缺件及撤权、恢复可用／效果未知／旧进程未停、局部计划待批准／过期／越界、工作区冲突、loading／empty／error／disabled。本轮采用[UI-CR231-v1](../UI/文档/UI-CR231-可靠协作与计划提案设计.md)，唯一入口query=collaboration-cr231，先稿后软件。设计与软件隔离组件同条件成对验证通过；未新增聊天历史界面、弹窗或完整进程管理界面，不能声称这些存量场景均已覆盖。

本轮UI准入、设计资源指纹及对应软件文件见E31交付清单和设计说明。滚动验证包括初始隐藏、悬停／聚焦不唤醒、仅目标滚动容器显示、连续滚动续时、停止700ms隐藏、嵌套隔离、宽度及输入／选区保持；提供成对动态证据，不能只以截图无滚动条通过。

## 10. 数据、部署与回退

[DB-CR231](../DB/DB-CR231-协作关联与恢复对账数据设计.md) 定义公共关联、发布与消费记录、恢复决策和运行计划修订；复用现有 checkpoint 与执行数据。增量表／文件／Git在隔离夹具验证；完整历史旧库副本升级和生产库迁移未执行，不自动更新生产库。

先实施禁用执行的新合同校验和影子关联，再开新任务显式选择。回退停止新入口与自动恢复，确认writer停止，保留全部历史与新表；旧合同继续按原路径运行。新合同运行不降级给不理解其含义的旧客户端写入，不删除新数据换取降级。

## 11. 验证与交付次序

1. 已完成方向确认及正式编码授权、Story AC与接口／数据／测试设计，三个Feature独立实施并受检集入。
2. P0公共合同与两入口接线已实现，真实SQLite／Git／子进程和适配负例通过；未知效果不重放。
3. UI-CR231-v1可操作设计及软件组件对照通过；无新增聊天历史展示。
4. P1计划CAS／预算／越界／工作区接线已实现并定向验证；活动writer返工保持等待或阻塞，未实现单writer主动停止及效果核对。
5. 根执行集成构建及既有功能回归；真实IPC／CLI与三组业务对照未执行，逐AC保留未验，Story保持验证中。

每个阶段使用 [TEST-CR231](../Test/TEST-CR231-多Agent编排可靠协作验收.md)。不预设提速比例、质量分或降低费用已达成。
