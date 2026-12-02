# BUG-034：Codex 原生子代理计数与派发记录缺失

- 日期：2026-12-02（Asia/Shanghai）；类型：缺陷只读诊断与修复方案；负责人：主代理；优先级：P1。
- 状态：2026-12-02 用户明确「授权编码修复」。FEAT-011 独立执行范围为普通 CLI 事件、持久历史与持续运行观察，核心验证通过、待验收。以下前五节为原诊断及方案。
- 来源：用户反馈便携目录 `D:\devlop\NestCraft_portable` 的会话 `sess-231f01847830489dbfe809bc2161fd0b` 派发子代理后，顶部没有显示数量，思考过程也没有派发记录。
- 唯一责任归属：[FEAT-011](../Plan/Feature/FEAT-011-会话历史与后台任务.md)／[STORY-032](../Plan/Story/STORY-032-AI会话正式实现.md) 的 CLI 事件与消息历史。展示消费者关联 [FEAT-012](../Plan/Feature/FEAT-012-子智能体进展与会话用量.md)／[STORY-080](../Plan/Story/STORY-080-子智能体只读详情.md)，不是第二父项。
- 关联现行范围：[CR-062](../PRD/CR-062-AI侧栏子智能体只读详情.md)、[CR-122](../PRD/CR-122-便携版子智能体与会话展示反馈.md)、[CR-124](../PRD/CR-124-AI新会话复用与失败历史保持.md)。本轮是协调诊断，不构成跨 Feature 编码包。

## 1. 检查范围与版本

只读打开指定会话 SQLite（URI `mode=ro`，包含现有 WAL），读取该会话的四份 Codex 原生日志、相关解析与展示源码，以及 Codex 对应版本的协议源码。没有重跑模型、启动子代理、读取凭证内容或修改部署数据。

- 部署版本 0.0.9，EXE 60,044,800 字节，SHA-256 `D5169C52A13650D3CF8862AAA3A1C1F33CD1F3F67F216340532DD562BA6057F0`，与当天发布记录一致。
- 源码 HEAD `7d338fb6f66622cde812aab7b6b7a157b20fa424`；共享工作区有其他任务持续修改，不能将当前源码等同于部署 EXE 或干净 HEAD。本轮只写本文及文档关联。
- 会话 `runner=cli`、`cliId=codex`，模型 `magpie-2/group/glm-5.3-flash`；原生主线程 `01a234a2-51e1-76f0-90a1-e0b5b8e1dc76`。
- CLI SDK 与原生日志均为 Codex `0.172.0`。Tauri／Rust＋React／TypeScript／Vite；已有 `npm run build` 与 Cargo 检查入口，本次未运行软件测试或构建。
- 宿主没有可用的 `update_plan`（调用不支持、工具检索无匹配）；本轮按“规则与版本→现场与链路→方案”三个检查点记录进度。

## 2. 现场事实

主日志位于部署 `data/chat/codex-profiles/<指定会话>/sessions/2026/12/02/rollout-2026-12-02T10-43-02-01a234a2-51e1-76f0-90a1-e0b5b8e1dc76.jsonl`。下表只摘录必要身份和结果，不复制完整提示／私有会话进仓库。

| 检查项 | 实际结果 | 证据位置 |
| --- | --- | --- |
| 首批派发 | 三次 `spawn_agent` 因指定 `reasoning_effort=low` 被 CLI 拒绝，没有创建成功代理 | 主日志 14～20 行；错误称该模型不支持该档位，这不是本次计数缺失的根因 |
| 随后重发 | 三次派发成功，昵称 Lagrange、Leibniz、Ohm，三个真实子线程 ID | 主日志 24～33 行，`CollabAgentToolCall` 在 28／30／32 行；返回 agent_id 在 29／31／33 行 |
| 子代理返回 | 三项均返回 7；等待和关闭保留完成结果 | 主日志 38／48／54／58／61 行；三个子日志第 13 行有最终正文 |
| NestCraft 持久历史 | 第一轮只有四条 assistant，tool_use／tool_result 均为零 | `message`，sessionId＋`turn-e796610d7b2a4d0a95bdf1cac04ec152` 查询；后续浏览器轮有正常 MCP 工具记录 |
| 实际执行器 | 三份子日志 `source.subagent.thread_spawn.parent_thread_id` 都指向上述 Codex 主线程；版本和模型相同 | 三个子日志第 1／6 行 |
| 最终标签偏离事实 | 主代理把三项写成 Codex／Claude／Grok | 主日志 65 行及第一轮末条 assistant；实际没有启动 Claude／Grok 子 CLI 的证据 |

真实三个子线程分别是 `01a234a3-14cb-75f2-a827-96ef6bce51de`、`01a234a3-16ec-7ef1-a3bf-41cf7129faf7`、`01a234a3-1f3b-7052-a3b2-76f1b376e1b3`。计数应基于成功创建的这些身份，不把前三次失败尝试计入。

## 3. 根因与证据限度

### 3.1 Codex 协作事件没有接入转换层

[chat.rs](../../src-tauri/src/commands/chat.rs) 的 `parse_cli_line` 在 Codex `item.started/updated/completed` 下只处理 `agent_message`、`reasoning`、`todo_list`、`command_execution`、`mcp_tool_call`；未知类型进入空分支，没有 `collab_tool_call`。

Codex 0.172.0 协议源码确认：原生日志／线程项 `CollabAgentToolCall` 经 JSONL 输出处理器转换成 `ThreadItemDetails::CollabToolCall`；snake_case 序列化后为 **`collab_tool_call`**，带 `tool`、`sender_thread_id`、`receiver_thread_ids`、`prompt`、`agents_states`、`status`。支持 spawn_agent、send_input、wait、close_agent。原生日志与 stdout 的字段形式不同，不能把日志整行直接当 stdout 夹具。

因此本轮协作调用未进入 `StreamOutcome` 的工具／子代理投影：没有派发历史，也没有 `type=subagent` 推送。这与现场“第一轮工具记录为零、但原生日志确实有三子线程”一致。

**限度**：现场 stdout 未留存，没有实时 Channel／桌面捕获；上述结论由版本协议、原生日志、持久历史与源码因果核对支持。编码前仍必须采集同版本实际 stdout 或隔离合成上游驱动的真实 CLI 输出，核验所安装二进制的精确字段。不能声称已完成实时复现或整个软件视觉验证。

### 3.2 顶部与过程区缺失来自同一条断链

- [ChatPanel.tsx](../../src/modules/chat/ChatPanel.tsx) 仅收到 `type=subagent` 时调用 `upsertSubagent`；顶部数量取 `curRt.subagents.length`，零项隐藏。当前行为解释了没有顶部计数，单改显示条件无法恢复真实代理信息。
- [MessageList.tsx](../../src/modules/chat/MessageList.tsx) 的过程块消费消息和工具对；没有事件／消息就没有派发记录。既有 `mergeSubagentCalls` 只识别 `toolName=subagent` 与平台字段 `agentId`，也需要明确原生协作事件的标准化契约。
- CLI 子代理适配 [subagent.rs](../../src-tauri/src/commands/subagent.rs) 同样不处理 collab 类型。其内部再派生代理涉及多级范围，应登记限制，不借本次一级展示修复擅自开发多级面包屑。

### 3.3 历史保持与执行器标签是关联问题

子代理运行态目前只在内存；重启后顶部不会自动从工具历史恢复。CR-062／CR-115 没有承诺完整子代理持久化。修复新事件不会自动补回这个旧会话已经漏存的消息，也不能把一条历史 spawn 当成现在仍在运行。

实际 CLI 应固定为 codex，任务名称可不同，但不能根据自然语言标签显示成 Claude／Grok。若要跨三种 CLI 派发，需由具有相应平台派发能力的路径完成；本次不擅自改变会话 runner、重跑任务或扩大工具权限。

## 4. 选项、风险与推荐

| 选项 | 风险与结果 | 决定 |
| --- | --- | --- |
| 修改顶部条件或从助手文字猜数量 | 没有真实身份与状态；可能把失败尝试算成功，无法补派发过程 | 不采用 |
| 解析 Codex 协作事件，标准化为工具历史与子代理事件 | 修复共同根因；必须区分调用完成与子代理完成、防重和保留真实执行器 | 推荐 |
| 自动回填指定旧会话 | 涉及部署数据写入；日志与 stdout 形态、调用 ID／item ID 不同，错配会重复历史 | 本轮只给方案；形成预览后按明确授权执行 |

建议先固定契约，再按责任 Feature 实施：

1. **FEAT-011／STORY-032 事件与历史**：为 collab_tool_call 建立 started／updated／completed 标准化；保存独立 toolUse/toolResult，派发成功才按 receiver_thread_ids 注册 `cli=codex` 的子代理，稳定关联父 turn、调用和原生 thread 身份。spawn 调用 completed 只说明派发结束；代理终态取 agents_states，pending_init／running、completed、errored、interrupted、shutdown／not_found 分别诚实映射，未知不假定成功。wait／send／close 是独立动作，不反复创建代理或覆盖已有完成结果。
2. **FEAT-012 展示消费**：沿用有效计数、过程卡和只读详情；规范化与原始调用来源同时可查，单次派发合成一张卡；不同调用与代次不合并。只有父流上报的状态／结果时，详情明确过程未上报，不伪造完整子对话；模型／tokens／耗时未知保持未知。若需额外读取子线程过程，先确认数据范围、身份与设计。
3. **历史兼容**：新增调用记录复用现有 message/metaJson，编码前补 DB 契约；本轮不新增完整子代理表。重开历史可读已持久化的派发过程，顶部实时数量恢复另确认范围。指定旧会话如需回填，先一致性备份、生成新增条目预览，按父线程、项目、turn 与调用去重，只补有证据的项、不执行任何工具；保留原 assistant 标签作为历史，不篡改为正确事实。

UI 编码前须核对现行 [UI-CR122](../UI/文档/UI-CR122-子智能体与会话展示调整.md)／[UI-CR062](../UI/文档/UI-CR062-AI侧栏子智能体只读详情.md) 对原生代理、调用失败与缺少过程的覆盖，补可操作场景／版本与总览后再开发。不能以“只补后端”为由跳过实际受影响展示的准入核对。

滚动义务采用 [UI-SCROLL-001／UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)，规范 SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`。适用主会话过程区、计数下拉、子代理只读详情及嵌套原始参数／结果；实际滚动显示、停止 700ms 隐藏、嵌套隔离与草稿／选区保持列入实施包，不用静态截图代验。

## 5. 待实施验证与检查点

以下是验证建议，尚未执行、未记通过，不替代 Story 正式 AC：

- 同版本真实 stdout／隔离上游链路：三次成功 spawn 后顶部 3 项、过程三张派发卡；前置失败三次保留可读失败而不增成功计数，模型和 CLI 均真实。
- running→结果、wait／close、重复 completed、乱序与旧代次：计数不膨胀、不产生重复调用卡，不把调用完成当任务完成。
- 无输出／状态未知／失败／取消／只保留历史：未知明确，历史工具过程重开可读，不伪造实时运行态；普通 MCP、命令、平台 subagent、Claude 既有子事件回归。
- 相同视口、主题与条件对照设计和软件；下拉／详情／过程区按 UI-SCROLL-001 完成动态证据，主会话不中断、草稿／选区保留。
- 指定旧会话回填演练：备份、预览、重复运行增量零、撤回清单；真实数据写入须明确授权。

| 检查点 | 本轮结果 |
| --- | --- |
| 规则、工作区、部署与 CLI 版本 | 已核对；其他工作保持 |
| 指定会话与事件／展示链路 | 已完成只读诊断；现场 stdout 和视觉未捕获 |
| 选项、根因修复方案与边界 | 已形成；未编码、未回填、未部署、未改变历史验收结论 |

## 6. 编码准入与计划（2026-12-02）

- projectId `AI_Delelovelop`，featureId `FEAT-011`，STORY-032／BUG-034 与 [BUG-035](../PRD/BUG-035-会话CLI固定时长中断.md)。允许修改普通 CLI 解析及生命周期 `chat.rs`、解析与进程回归测试、会话消息与运行观察显示 `ChatPanel.tsx`、`MessageList.tsx` 和必要样式。共享工作树保留他人改动。
- [UI-BUG034-v1](../UI/文档/UI-BUG034-原生子代理与CLI运行观察.md) 已完成设计浏览器检查并登记，适用 O34-01／02、O35-01、UI-SCROLL-001。沿用原有数据结构，调用存既有 tool_use/tool_result，metaJson.input 与结果包含 `source=codex_collab`、原生 tool 和身份快照，客户端以轮内稳定工具 ID 匹配，历史不投影为活跃进程。
- 验收：同版本 CLI 子代理进入顶部与过程，失败不计数，等待／关闭独立、重放去重、历史留存。长时间及无活动不杀进程，运行观察可打开过程，真实结束和手动停止可结算。验证用隔离 CLI、前端与适用滚动动态证据。
- 计划：①确认根因和可操作设计已完成；②实现并核对契约；③定向回归、构建、交付。平台派发超时作为 FEAT-025 独立执行包登记，不借此 FEAT 会话编码。

## 7. 实际实现与验证

2026-12-02，已按上述授权落地：`chat.rs` 转换协作工具为带轮内稳定ID的工具历史与子事件；父流只上报状态／结果时不伪造子过程。顶部按已注册身份计数，`MessageList` 将同次原生spawn和实时事件合成一次调用，wait／close保持独立；执行器固定使用真实codex。未知输出与计量保留未知。普通CLI删除总时长截止，平台子代理由独立 [FEAT-025执行包](WP-FEAT025-BUG035.md) 核对首发／续接与查询等待。

可见观察采用 [UI-BUG034-v1](../UI/文档/UI-BUG034-原生子代理与CLI运行观察.md)：5分钟无可见活动或运行30分钟时显示最近活动和查看过程；任一阈值不终止进程。复用原停止入口，查看过程不换输入节点。历史失败／TIMEOUT记录保持真实，不改写指定会话。

实际验证已取得设计9项、软件组件11项、普通会话后端15项与平台生命周期11项通过；真实Codex0.172.0配本地合成上游6次请求正常退出，捕获三spawn与wait，固定stdout夹具纳入回归。最终新增夹具回放通过，构建及交付进度见 [REPORT-BUG034](../Test/REPORT-BUG034-原生子代理与CLI持续运行修复.md)。首次测试副本需追加Common Controls v6 manifest方可在Windows启动，源构建产物未改变。没有宣称全量视觉或用户验收，部署数据与原EXE未由本轮替换。

最终构建已通过，0.0.9独立交付包为60,545,536字节，SHA-256 `12298DD09BACC8B430AF772E3B1E9DA886D945C18C92D1153E0DE6FCD045D446`，隔离MCP冒烟3/3。原部署程序与会话数据未由本轮替换。
