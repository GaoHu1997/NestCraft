# LLD-CR121：任务编排实现方案

> 导航增量（2026-12-02）：[CR-126](../PRD/CR-126-任务侧栏仅保留派发与编排.md)／[UI-CR126-v1](../UI/文档/UI-CR126-派发与编排两菜单.md)只保留「派发／编排」菜单。用户后续「授权修复」后，TaskViews负责唯一导航，TasksPane移除内部rail，SyncPane在派发页展开复用，OrchestrationPanel按原数据组件保活；不改变IPC、数据表、调度或权限。设计原型采用隔离演示快照，正式软件不得复制演示数据。菜单切换不得卸载草稿；UI-SCROLL-001与同条件视觉另需验证。本增量源码已修，17项组件与构建通过，完整宿主／全页视觉未验；[本轮报告](../Test/REPORT-CR126-两菜单正式修复验证.md)限定范围，旧实现结果保留。

- 关联需求：[CR-121](../PRD/CR-121-任务编排与定时流程.md)、[EPIC-010](../Plan/Epic/EPIC-010-任务编排与流程自动化.md)、FEAT-031／032、STORY-132～137。
- 本次设计范围：编排层（流程定义与版本）、调度层（cron 触发与 DAG 推进）、评审协议、运行观测、两处入口与前端模块划分。不改变既有执行账本、需求派发与验收语义。
- 调研依据：[RESEARCH-019](../调研/RESEARCH-019-任务编排与多智能体评审调研.md)。
- 状态：v2，2026-12-01 已获本范围正式编码授权；源码调研与准入补充见 §13。实现与本次范围的技术验证已完成，待验收；实际结果与未验边界见[实现报告](../Test/REPORT-CR121-任务编排实现与集成验证.md)，未代用户验收。

## 1. 当前实现与受影响模块

| 现有资产 | 位置 | 本方案如何用 |
| --- | --- | --- |
| 受管执行账本（批次／任务／步骤／attempt／依赖 gate／租约／fence／检查点） | `src-tauri/src/commands/execution.rs` | **复用**：每个流程节点运行落为一个受管执行单元，沿用其状态机与租约，不新建第二套执行状态机 |
| 执行授权、claim、fence、transition | `execution.rs` 与 `orchestration/ledger.rs` | **复用**：每次实际 CLI 调用先建立账本尝试；`runtime.rs` 再经已有 dispatch/chat 进程适配启动并回写权威状态 |
| CLI 会话、模型配置、用量统计 | `commands/chat.rs`、`providers.rs`、`usage_stats.rs` | **复用**：节点绑定现有 CLI／模型配置，用量计入现有统计 |
| 主代理派发子智能体 | `commands/subagent.rs`、`dispatch.rs` | 参考其派发与回报结构；编排不经过主代理对话，独立调度 |
| 概览页日程 `schedule.rs` | 日历数据，非调度器 | **不复用**（避免把日历当调度权威） |
| 项目工作区（code／work） | `src/modules/projects/Workspace.tsx`、`src/modules/office/` | 入口挂载点：code 项目任务页、work 项目页签 |
| 画布依赖 | `@logicflow/core`、`@logicflow/extension`（已用于知识库绘图） | **复用**，不新增画布库 |
| 独立 runner | ADR-003 已选定，**未实现** | 调度层的运行载体，M2 依赖 |

主要模块（现行完整模块见源码，另有 store、files、ledger、runtime、scheduler）：

```
src-tauri/src/commands/orchestration/
  mod.rs            # 命令注册
  flow.rs           # 流程定义、版本、校验（拓扑/环/可达）
  cron.rs           # 5 字段解析、下次运行、错过判定
  engine.rs         # 运行推进：就绪集合、激活集、汇聚 all-of、分支
  review.rs         # 评审协议状态机、轮流讨论、结论合成
  run.rs            # 运行与节点运行记录、重试、取消
src/modules/orchestration/
  OrchestrationPanel.tsx   # 列表 + 画布 + 属性面板三栏
  FlowCanvas.tsx           # LogicFlow 封装（六类节点、连线、运行态着色）
  NodeInspector.tsx        # 节点属性（执行/评审/分支/汇聚/开始）
  CronEditor.tsx           # cron 输入与 5 次预览
  RunView.tsx               # 运行列表与节点详情
  ReviewView.tsx            # 讨论消息与结论
  orchestration.css
```

## 2. 分层与职责

```
┌─────────────────────────────────────────────┐
│ 入口层  code: 任务页「派发/编排」（CR-126）   │
│         work: 页签「文档/编排/成果」          │
├─────────────────────────────────────────────┤
│ 编排层  流程定义 + 版本 + 画布 + 校验          │
│         （草稿 → 发布，运行固化版本）          │
├─────────────────────────────────────────────┤
│ 调度层  cron 触发 → 建运行实例 → 拓扑推进      │
│         就绪集/激活集/汇聚门/分支路由           │
├─────────────────────────────────────────────┤
│ 执行层  复用受管执行账本：节点=执行单元        │
│         评审节点 = N 并行单元 + 讨论 + 结论    │
└─────────────────────────────────────────────┘
```

职责边界：编排层只管「定义成什么样」，调度层只管「谁什么时候能跑」，执行层只管「跑成什么」。三者都不伪造对方的结论——流程跑完不等于需求验收。

## 3. 流程定义与版本（编排层）

- 实体：`flow`（逻辑流程）→ `flow_version`（不可变版本，含 `nodes`、`edges`、`settings`）→ 运行引用具体 `version_id`。
- 草稿：编辑产生新草稿；发布产生新版本；已发布版本不可改。
- 校验（保存与发布都执行，发布更严格）：
  1. 有且仅有一个开始节点；
  2. 无环（拓扑排序检测）；
  3. 每个节点从开始可达、且能到达某个结束节点；
  4. 边两端存在、无自环、无重复边；
  5. 执行节点必须绑定可用 CLI 与模型；评审节点成员 ≥2；分支节点必须有条件来源与表达式；汇聚节点入度 ≥2（否则提示可合并）。
- 校验失败返回逐条问题（节点 id／边 id＋中文原因），前端定位高亮。

## 4. 调度语义（调度层）

### 4.1 就绪与汇聚

对一次运行维护节点状态：`pending / ready / running / succeeded / failed / cancelled / skipped / blocked`。

- `ready(N)` 当且仅当：N 的所有**被激活**入边上游都 `succeeded`，且 N 未被跳过。
- 汇聚节点 `all-of`：入边上游集合中被激活者全部 `succeeded` 才 `ready`；任一被激活上游 `failed/cancelled` → `blocked`（带缺失项清单）；未激活上游不参与判断。
- 分支节点：求值后只激活一条出边，其余出边标 `skipped`；不直接递归跳过目标节点。每个目标等全部入边决策确定后，全部 skipped 才跳过，存在 active 且其上游全成功才就绪。共享汇聚点不能被未选中支路误跳过。
- 结束节点：所有到达它的路径终态后，运行按聚合规则给终态（全部成功→succeeded；有失败→failed；有待人工→waiting_human）。
- 失败／取消不放行：下游保持 `blocked`，不出现「跳过即成功」。

### 4.2 触发与并发

- 触发来源：手动、cron、补跑。
- cron：5 字段（分 时 日 月 周），本地时区，支持 `*`、`a-b`、`*/n`、`a,b,c`、周 `0-6`（0=周日）。
- 下次运行：以当前时刻为基准按日历字段有界推进，跳过不存在的日期；返回未来 5 次。日与周同时受限采用标准 OR，任一含 `*` 时按另一限制；`0 0 31 2 *` 合法但无下次日期，返回空数组与说明，不报语法错误；闰年预览不能受一年搜索窗截断。
- 错过补偿：应用启动时对比 `last_planned_at`，`skip` 或 `once`（补跑一次，标记触发来源=补跑）。
- 并发：默认「运行中则跳过本次」；可切「排队」，队列上限默认 1，超出记「已丢弃」并写事件。
- 实现取舍：第一版在 Rust 内自行实现 5 字段解析与推进（约 300 行，可单测），不引入 `cron` crate，避免新增依赖与许可核对；若后续需要秒级／时区 DST 复杂语义，再评估引入（须先核许可并重验）。

### 4.3 运行载体

- M1（本次可先做）：调度在应用主进程内，应用运行期间每秒检查到期；界面明确「仅在应用运行期间触发」。
- M2（依赖 ADR-003 runner）：调度迁到独立 runner，应用可关闭；主进程只做客户端。数据模型不变，仅搬执行位置。M2 未实现前不得宣称关窗后的后台调度能力。

## 5. 评审节点协议（执行层 + 评审）

状态机：

```
pending → gathering(独立评审，并行 N 人) → discussing(轮次轮转) → concluding → done(verdict)
                                                     ↘ waiting_human(人工终裁) → done
任意阶段 → failed(缺席/超时/预算耗尽，verdict=未完成)
```

- **独立评审**：每个成员一个并行执行单元，输入同一 `input_ref`（上游产物引用或文件快照），提示词＝角色提示词＋统一评审要求；输出结构化 `{verdict, reasons[], issues[]}`。成员间此阶段不可见。
- **讨论**：轮次 `r=1..R`（默认 1，上限 3）。每轮按成员顺序（或并发）给每人一份「他方上一轮意见」摘要＋自己的上轮意见，要求输出 `{stance: agree/disagree/supplement, points[]}`。所有消息落 `review_message`。
- **结论合成**：
  - `all_pass`：全员 verdict=pass 才算通过；
  - `majority`：通过票 > 总有效票/2；
  - `chair`：指定主席成员裁决；
  - `human`：运行转 `waiting_human`，由用户决策并记录 `decided_by/decided_at/reason`。
- 缺席／失败成员：写入缺席及原因，规则为 `all_pass` 时判不通过并说明；主席缺席或全部无有效票不能形成完整结论，记 incomplete。任何规则下都不把缺席算赞成，也不沿用该成员旧轮通过票。
- 预算：节点级 `max_tokens`／`max_cost`；到达即停止后续轮次，verdict=`未完成`，记录停止轮次。
- 越权：成员执行沿用其 CLI 权限挡位与项目授权；讨论消息只含本节点输入与他人意见，不含跨会话内容。

结论对象（供分支消费）：

```json
{ "verdict": "pass|fail|incomplete", "rule": "all_pass|majority|chair|human",
  "summary": "…", "issues": ["…"], "dissent": ["…"],
  "votes": [{"member":"claude","cli":"claude","verdict":"pass","reason":"…"}] }
```

## 6. 运行观测与失败处理

- 记录：`flow_run`（触发来源、计划时间、实际开始、结束、终态、预算用量）＋ `flow_node_run`（节点、状态、attempt、起止、失败分类、日志引用、产物引用、消费的上游版本）。
- 失败分类：`config_missing / permission_denied / quota_or_model / timeout / exec_failed / review_rejected`。
- 重跑：`retry_node`（同运行内新 attempt）、`resume_from`（从该节点继续，复用已完成上游）、`rerun_all`（新运行）。旧记录只追加不覆盖。
- 取消：`cancel_run` 置未启动节点 `cancelled`，运行中节点请求停止并区分「停止中／已停止」。
- 幂等：同一节点 attempt 的副作用防重沿用执行账本的 effect 去重与 fence。

## 7. 首版接口分解（历史）

本节为编码前的职责分解，保留追溯；命令名称和签名已在正式集成中统一为 `orchestration_*`，现行契约见 §14，不按本表短名调用。

| 命令 | 入参 | 出参 | 说明 |
| --- | --- | --- | --- |
| `flow_list` | projectId, scope(code/work) | FlowSummary[] | 列表：名称、触发、启用、最近运行、下次运行 |
| `flow_get` | flowId | FlowDetail | 含最新草稿与已发布版本 |
| `flow_validate` | FlowDraft | Issue[] | 逐条问题 |
| `flow_save` | FlowDraft | {draftId, revision} | 乐观并发（revision） |
| `flow_publish` | flowId, draftRevision | {versionId} | 发布前强制校验 |
| `flow_run_now` | flowId | {runId} | 手动触发 |
| `flow_set_schedule` | flowId, enabled, cron, catchUp, overlap | {nextRuns[]} | 暂停／恢复／改 cron |
| `run_list` | flowId?, status?, limit | RunSummary[] | 分页 |
| `run_get` | runId | RunDetail（节点、日志、讨论、结论） | |
| `run_cancel` | runId | {state} | |
| `run_retry_node` | runId, nodeId, mode | {runId, attempt} | mode: retry/resume/rerun |
| `review_decide` | runId, nodeId, verdict, reason | {state} | 人工终裁 |

错误统一 `{code, message, hint, focus?}`，`focus` 指向节点／边／字段以支持定位。

## 8. 办公项目接入

- 复用同一 `flow`／`run` 存储，`scope` 区分 code／work；办公节点选择项目内真实文本文件，并在运行开始冻结正文与 SHA-256。现有 `office:` 内存仿真引用不等于磁盘文件，本次不直接沿用该前缀；窄集成边界见 §13.3。输出为新 Markdown 草稿，不覆盖原件。
- 入口：办公页签「编排」，不自带需求树字段。
- 内置模板（第一版 1 个）：资料汇总 → 生成周报 → 评审 → 存成果。

## 9. 实现步骤与并行边界

1. 数据层：DB-CR121 表与迁移（独立 Feature 工作包，先落 schema 与单测）。
2. `cron.rs`：解析／预览／错过判定＋单测（可并行，不依赖 UI）。
3. `flow.rs`：校验与版本（依赖 1）。
4. `engine.rs`：推进与汇聚／分支（依赖 2、3；用 ScriptedAdapter 跑无副作用状态机测试）。
5. `review.rs`：协议状态机（依赖 4；用假成员跑讨论与结论测试）。
6. 前端 `OrchestrationPanel` 与画布（依赖 3 校验接口；可先对 mock 数据开发）。
7. 接入 code 任务页与 work 页签（依赖 6）。
8. M2 runner 迁移（独立授权与验证，不在本批）。

禁止多个工作包同时改 `execution.rs`；如需扩展其接口，由执行账本负责人统一改并回归其现有测试。

## 10. 验证

- 单元：cron 边界（月末、闰年、周、`*/n`）；拓扑校验（环、孤岛、多开始）；汇聚判定（全成功／部分失败／跳过上游）；结论规则（全员／多数／主席／缺席）。
- 状态机：用 ScriptedAdapter 跑完整流程，断言节点状态序列与不放行语义。
- 集成：真实 CLI 单节点与双成员评审（需授权环境）。
- UI：设计一致性对照＋滚动条场景（UI-SCROLL-001）＋窄屏与键盘。
- 详表：[TEST-CR121](../Test/TEST-CR121-任务编排设计验证.md)。

## 11. 未决项与风险

| 项 | 说明 | 处理 |
| --- | --- | --- |
| runner 未实现 | cron 关窗执行不可承诺 | M1 明确标注；M2 另立工作包 |
| 评审成本 | N 人 × R 轮放大用量 | 配置时显示调用次数上限，返回后累计用量，达到阈值停止后续轮次；本轮并发调用可能超出阈值 |
| 结论可靠性 | 模型可能一致误判 | 规则可选、保留反对意见、可选人工终裁；不把评审当用户验收 |
| 画布复杂度 | LogicFlow 用于流程图需自定义节点 | 先做六类固定节点，不做自由图形 |
| 数据迁移 | 新表与既有表并存 | 独立迁移、可回退见 DB-CR121 |

## 12. 变更记录

- 2026-12-01：首版方案（分层、调度语义、评审协议、接口、分阶段）。

## 13. 编码前补充与执行准入（v2，2026-12-01）

授权依据：用户明确「授权你执行以下编码……先看 github 类似的是怎么实现的，然后完善方案后再执行编码」，指定本 CR 的六个故事。源码证据与取舍见 [RESEARCH-019 §7](../调研/RESEARCH-019-任务编排与多智能体评审调研.md)。现行范围为 M1；外部后台 runner 不在本次编码范围。

### 13.1 先行修订

- 定义、运行、执行权威三层：运行引用不可变发布版本；编排状态为 DAG 投影，实际 CLI 尝试必须有受管执行 task/attempt 引用及 fence；不得另建无授权的任意进程接口。
- 调度事务：发布版本、时间游标和计划时间冻结；唯一键 `(projectId, flowId, plannedAt)` 防重复 tick；暂停保留历史，恢复从当前时刻计算；重启补跑一次最多一个事件，跳过/队满必须留事件；运行等待人工也算占用。
- 日历计算使用已依赖 `chrono`，无新增依赖；本地日期缺失跳过，重复本地时间按 UTC 计划时间分别去重；预览与触发同一解析器。
- 汇聚必须等所有入边的选择明确；未决支路不能当未激活。失败传播为 blocked，不能被 skipped 覆盖。运行终态等全部激活节点终止，并至少有一个激活结束节点。
- 重试记录新 attempt，消费上游的 attempt/快照固定；重跑路由节点先作废受影响后继，旧 attempt 结果只记审计，不覆盖当前投影；取消请求后显示停止中，进程与账本确认终止才显示已停止。
- 评审每阶段／轮次冻结输入，独立阶段不含其他成员意见，讨论只含上一轮；结构化输出包含更新后的 verdict/reasons/issues/stance。多数为有效非缺席票严格多数，平票不通过；没有有效票记未完成。主席缺席不通过自动推定；人工裁决保留模型票与反对意见。
- 评审有完整 `pass/fail` 判定时，协议节点成功且输出 verdict，分支可走通过/返工；只有执行错误、预算耗尽、无法形成所选规则结论时记 incomplete 并阻塞。单纯「评审不通过」不能把返工分支永远阻断。
- 预算在每批调用前核查，回报后计量并停止后续轮次；配置是轮次间停止阈值，不是供应商单次调用硬限。本轮已发的并行调用可能超出阈值，界面必须明确说明；未知计量不按零计，设置相应阈值时停止后续讨论并 incomplete。已知完全没有计量能力的渠道需在配置中说明限制，但不能把所有正常 token 预算评审无条件拒绝。成本估算按 `N × (1+R)` 次调用（独立一轮＋R讨论轮，规则合成不额外调用模型），保留主席/人工依据，不增加隐藏调用。
- 长 CLI、文件读取和等待不持 SQLite 全局锁；短事务 claim/续租/结果写入后释放。落库使用绑定参数，分支表达式仅允许字段与常量比较，不执行脚本或 shell。
- 办公输入用规范化项目内路径及内容 SHA-256 固定快照；符号链接／路径穿越必须拒绝。输出落新草稿，不覆盖输入，评审失败不宣称保存成果；原生格式转换未接入须显示未接入。

### 13.2 工作包、修改边界与检查点

协调上下文只负责需求、设计、契约、汇总与集成验证；按 AGENTS §7.2.1 创建两个独立执行上下文，稳定 projectId=`AI_Delelovelop`：

| 工作包 | 范围与责任 | 允许修改 |
| --- | --- | --- |
| [WP-FEAT031-CR121](WP-FEAT031-CR121.md) | STORY-132/133/134/136/137；流程、调度、DAG、运行、办公；共享集成唯一写入者 | `commands/orchestration/` 非 review 文件、`src/modules/orchestration/` 非 Review/review 文件、必要 db/lib/commands 注册、Workspace/store 路由、该范围测试 |
| [WP-FEAT032-CR121](WP-FEAT032-CR121.md) | STORY-135；评审协议、持久化、成员与讨论界面；不越权改流程/调度 | `commands/orchestration/review*.rs`、`src/modules/orchestration/Review*.tsx`、`review*.ts/css`、该范围测试 |

已有 Office 部件及 CR-125 文档/设计未提交改动保持原样；共享 docs/README 只追加 CR-121 相关状态，不覆盖他人变化。源码准入需对应工作包记录 UI-CR121-v2 已展示、场景与 hash、对照计划。设计与执行资源分离，先设计后实现。

执行计划：①规则/现状/源码调研；②方案、数据、可操作状态稿与版本核查；③两个Feature按契约实现；④49项Rust、原生32+33项与实际CLI6项；⑤同条件软件对稿与滚动动态；⑥47条AC、最终指纹及文档同步，均已完成。状态为待验收，未代用户确认。当前宿主没有update_plan工具，本节与工作包承接持续计划及外部检查点。

本轮恢复补记：工具服务两轮出现 encrypted_content 错误，旧writer均已停止。保留单Feature上下文，FEAT-031按互不重叠的前端/后端责任拆小，FEAT-032接续协议与组件。预算表述依STORY-135-07纠正为返回后累计及轮次间停止，不扩大费用承诺。


### 13.3 办公窄集成与评审输入隔离

办公当前文档模型为内存仿真，本次不重做既有文档系统。编排属性提供项目真实文本文件的目录树选择（受项目授权），运行开始前一次性冻结全部节点所引文件；草稿写入项目受管目录的新文件，并在成果页追加“流程成果草稿”及正文预览。原生Office/PDF转换未接入，显式拒绝，不能用仿真文件冒充真实输入。共享Workspace/App/store类型仅窄接入口。

评审仅文本通道：Claude关闭原生工具、插件/自动上下文与MCP；Codex使用每调用独立目录/配置根、严格配置、空工具目录（shell禁用、patch类型空、图片/网络/多代理/插件关闭、project_doc_max_bytes=0）、不续接其他线程。本机Codex0.172.0对本地假上游实测请求tools=[]，注入未声明exec_command返回unsupported call，合成哨兵未进入下一请求；证据归正式验证报告。不同版本严格配置不兼容必须明确失败，不退回高权限；Grok无证据前不开放评审。上述为原生CLI能力约束，不冒充操作系统完整进程沙箱。

### 13.4 结束待人工闭环与运行对稿
PRD §5.1与初始UI已定义结束状态“待人工”，集成审查发现后端进入waiting_human后没有完成该节点的命令，前端选择也缺失。按原需求补齐：专用 orchestration_end_decide(projectId,runId,nodeRunId,status,reason)，仅接收当前运行当前end尝试、状态waiting_human、用户授权有效、非空理由，status为succeeded/failed；事务中首个决定写事件（local-user/时间/理由）与节点output，再推进运行。取消、终态、旧attempt、跨项目、重复决定均拒绝，不覆盖历史、不调用模型，不复用review接口偷换评审语义。运行详情按UI-v2增量稿提供确认卡，决定后展示留痕。无需新增表，复用节点output与append-only事件。验证覆盖成功/失败、理由、重复、取消、跨项目及多结束汇聚。
当前计划：调研/方案、编码、49项Rust、原生32+33项、实际CLI6项、最终构建、适用视觉及47项AC同步均已完成；待用户验收。

### 13.5 项目并发槽确定语义
同项目活跃运行（running/waiting_human/stopping）的 start.parallelism 取最小值，queued未开始不参与；全部执行及评审调用共用项目计数。新低上限加入时不终止已开始调用，后续调用等到计数低于有效上限再启动；运行终止后不再施加该上限。选此方案是为了兑现AC134-04的项目上限；按调用方各自阈值会让8槽流程突破另一个活跃2槽流程的限制，因此不采用。等待期间执行节点ready，评审节点保留phase并在reason说明等待项目并发槽，不能声称成员进程已启动。无需新增数据库字段或项目设置。

### 13.6 项目默认授权与显式撤销（2026-12-02）
用户明确要求编排执行默认可用，不需要先手动授权，并反馈授权／撤销入口不可见。授权判断改为：`orchestration_authorization` 无项目记录时视为已授权；存在记录时仍要求 `enabled=1` 且 `rootUri` 与项目当前根目录一致。显式撤销写 `enabled=0` 并保留理由、操作者、时间和目录；恢复写 `enabled=1`。撤销后执行、发布、人工决定、cron 启动均继续走既有 `store::authorized` 拒绝路径，已有运行按运行记录处理。默认授权不新增表或字段，也不自动写入授权记录；执行账本仍记录 `authorization_ref=orchestration-project:{pid}`。前端把状态与撤销／恢复按钮放在编排模块栏常驻位置，编辑、运行、评审视图均可见；流程列表底部不再重复入口。

迁移处理：旧表缺 `rootUri` 列时，新增列后删除授权表旧记录；此后每次 schema 初始化清理 `enabled=0 AND rootUri=''` 的记录。原因是旧版默认拒绝曾把项目历史授权统一写成 `enabled=0`，升级后无法从无目录记录区分用户当时是否主动撤销；若保留，会把旧默认拒绝永久误当作用户撤销。显式撤销始终写入当前项目根目录，不会被该清理命中。升级前确曾主动撤销的旧记录因无目录而无法区分，本方案按历史默认拒绝迁移处理为无记录默认授权，用户可再次撤销；不在迁移中伪造目录或推断用户意图。这是已知兼容假设，不涉及表结构破坏或业务表重写。

验证覆盖无记录默认放行、旧迁移置零记录恢复默认授权、显式撤销拒绝、恢复放行、显式授权目录变化失效；后端定向测试52/52。真实便携版已核编辑／运行常驻入口与撤销对话框，但未实际撤销或执行流程；技术验证通过，用户验收未完成。

## 14. 现行 IPC 契约

源定义：[mod.rs](../../src-tauri/src/commands/orchestration/mod.rs)、[types.rs](../../src-tauri/src/commands/orchestration/types.rs)、[api.ts](../../src/modules/orchestration/api.ts)。所有读取/变更含项目归属核对；项目默认获得编排执行授权，显式撤销后执行/发布/人工决定被拒绝。前端禁用不替代后端校验。时间为Unix毫秒，显示用本地时区。

| 命令 | 参数 | 返回 |
| --- | --- | --- |
| `orchestration_capabilities` | projectId | Capabilities，含authorized、reasons、reviewClis及运行边界；无授权记录时为已授权 |
| `orchestration_authorize` | projectId, enabled, reason | Capabilities；enabled=false 为显式撤销，enabled=true 为恢复并绑定当前项目rootUri |
| `orchestration_flow_list` | projectId, scope | FlowSummary[] |
| `orchestration_flow_get` | projectId, flowId | FlowDetail，含definition/publishedDefinition及revision |
| `orchestration_flow_validate` | definition | ValidationIssue[]，含code/message/focus |
| `orchestration_flow_save` | input: projectId/scope/id/name/description/revision/definition | FlowDetail；旧revision拒绝 |
| `orchestration_flow_publish` | projectId, flowId, revision | FlowDetail，新增不可变发布版本 |
| `orchestration_flow_schedule` | projectId, flowId, enabled | FlowDetail；cron与策略随发布定义，暂停保留预览 |
| `orchestration_cron_preview` | expression, after? | times/timezone/note |
| `orchestration_run_now` | projectId, flowId, requestId | RunDetail；手动请求幂等 |
| `orchestration_run_list` | projectId, flowId?, status?, limit? | RunSummary[] |
| `orchestration_run_get` | projectId, runId | RunDetail，含当前节点、历史尝试、边、事件、评审 |
| `orchestration_run_cancel` | projectId, runId | RunDetail；停止中直到进程回收 |
| `orchestration_run_retry` | projectId, runId, nodeId, mode | RunDetail；mode=retry/resume/rerun |
| `orchestration_review_decide` | projectId, runId, nodeRunId, verdict, reason | RunDetail；verdict=pass/fail，保留模型票 |
| `orchestration_end_decide` | projectId, runId, nodeRunId, status, reason | RunDetail；status=succeeded/failed，首决定不可覆盖，output.humanDecision留痕 |
| `orchestration_files` | projectId | ProjectFile[]，项目内文本路径列表 |
| `orchestration_artifacts` | projectId | 草稿引用列表；正文沿用项目文件读取接口 |

命令拒绝为中文错误字符串，包含权限/配置/版本冲突等稳定原因；保存拓扑问题可用JSON问题数组返回以定位。首版统一错误对象未作为现行接口返回，不在调用方臆造hint字段。
