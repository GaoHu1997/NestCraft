# LLD-CR121：任务编排实现方案

- 关联需求：[CR-121](../PRD/CR-121-任务编排与定时流程.md)、[EPIC-010](../Plan/Epic/EPIC-010-任务编排与流程自动化.md)、FEAT-031／032、STORY-132～137。
- 本次设计范围：编排层（流程定义与版本）、调度层（cron 触发与 DAG 推进）、评审协议、运行观测、两处入口与前端模块划分。不改变既有执行账本、需求派发与验收语义。
- 调研依据：[RESEARCH-019](../调研/RESEARCH-019-任务编排与多智能体评审调研.md)。
- 状态：设计稿，待评审；未授权正式编码。

## 1. 当前实现与受影响模块

| 现有资产 | 位置 | 本方案如何用 |
| --- | --- | --- |
| 受管执行账本（批次／任务／步骤／attempt／依赖 gate／租约／fence／检查点） | `src-tauri/src/commands/execution.rs` | **复用**：每个流程节点运行落为一个受管执行单元，沿用其状态机与租约，不新建第二套执行状态机 |
| 执行适配器（Scripted／Process／CLI／RealCli） | `execution.rs` 的 `ExecutionAdapter` 系列 | **复用**：执行节点与评审成员都通过同一适配器调用 CLI |
| CLI 会话、模型配置、用量统计 | `commands/chat.rs`、`providers.rs`、`usage_stats.rs` | **复用**：节点绑定现有 CLI／模型配置，用量计入现有统计 |
| 主代理派发子智能体 | `commands/subagent.rs`、`dispatch.rs` | 参考其派发与回报结构；编排不经过主代理对话，独立调度 |
| 概览页日程 `schedule.rs` | 日历数据，非调度器 | **不复用**（避免把日历当调度权威） |
| 项目工作区（code／work） | `src/modules/projects/Workspace.tsx`、`src/modules/office/` | 入口挂载点：code 项目任务页、work 项目页签 |
| 画布依赖 | `@logicflow/core`、`@logicflow/extension`（已用于知识库绘图） | **复用**，不新增画布库 |
| 独立 runner | ADR-003 已选定，**未实现** | 调度层的运行载体，M2 依赖 |

新增（设计）：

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
│ 入口层  code: 任务页「任务记录/编排」         │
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
- 分支节点：求值后只激活一条出边的目标；其它出边目标标 `skipped`（原因：未选中）。
- 结束节点：所有到达它的路径终态后，运行按聚合规则给终态（全部成功→succeeded；有失败→failed；有待人工→waiting_human）。
- 失败／取消不放行：下游保持 `blocked`，不出现「跳过即成功」。

### 4.2 触发与并发

- 触发来源：手动、cron、补跑。
- cron：5 字段（分 时 日 月 周），本地时区，支持 `*`、`a-b`、`*/n`、`a,b,c`、周 `0-6`（0=周日）。
- 下次运行：以当前时刻为基准逐个字段推进，跳过不存在的日期；返回未来 5 次。
- 错过补偿：应用启动时对比 `last_planned_at`，`skip` 或 `once`（补跑一次，标记触发来源=补跑）。
- 并发：默认「运行中则跳过本次」；可切「排队」，队列上限默认 1，超出记「已丢弃」并写事件。
- 实现取舍：第一版在 Rust 内自行实现 5 字段解析与推进（约 300 行，可单测），不引入 `cron` crate，避免新增依赖与许可核对；若后续需要秒级／时区 DST 复杂语义，再评估引入（须先核许可并重验）。

### 4.3 运行载体

- M1（本次可先做）：调度在应用主进程内，应用运行期间每秒检查到期；界面明确「仅在应用运行期间触发」。
- M2（依赖 ADR-003 runner）：调度迁到独立 runner，应用可关闭；主进程只做客户端。数据模型不变，仅搬执行位置。M1 未实现前不得宣称 M2 能力。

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
- 缺席／失败成员：写入 `absent_members`，规则为 `all_pass` 时直接判不通过并说明；任何规则下都不把缺席算赞成。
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

## 7. 接口契约（Tauri 命令，设计）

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

- 复用同一 `flow`／`run` 存储，`scope` 区分 code／work；办公节点输入用文件引用（`office:` 前缀快照，复用 CR-043 的注入机制），输出遵循办公保存规则（先草稿／新版本，不覆盖原件）。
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
| 评审成本 | N 人 × R 轮放大用量 | 配置时显示估算上限，运行中显示已用，硬上限可拒绝启动 |
| 结论可靠性 | 模型可能一致误判 | 规则可选、保留反对意见、可选人工终裁；不把评审当用户验收 |
| 画布复杂度 | LogicFlow 用于流程图需自定义节点 | 先做六类固定节点，不做自由图形 |
| 数据迁移 | 新表与既有表并存 | 独立迁移、可回退见 DB-CR121 |

## 12. 变更记录

- 2026-12-01：首版方案（分层、调度语义、评审协议、接口、分阶段）。
