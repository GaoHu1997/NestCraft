# BUG-031：子智能体工具缺失与主会话无结论诊断

- 日期：2026-12-02（Asia/Shanghai）。类型：跨特性只读诊断与修复方案。
- 状态：**2026-12-02 用户「授权修复」，正式源码修复与验证中；下文只读诊断保留为历史证据。未替换便携EXE，未用户验收。**
- 负责人／优先级：主代理／P1（用户要求的三张图片未交付，主会话缺少结果说明）。
- 来源：用户反馈部署目录 `D:\devlop\NestCraft_portable` 中，会话 `sess-31adea710bf24dc3bfcb6922417f16d8` 的子智能体提示无生图工具，主页面没有回复，需要进入子代理查看。
- 关联：[CR-115](../PRD/CR-115-平台主代理派发CLI子智能体.md)、[CR-086](../PRD/CR-086-平台能力统一供给.md)、[CR-122](../PRD/CR-122-便携版子智能体与会话展示反馈.md)、[CR-124](../PRD/CR-124-AI新会话复用与失败历史保持.md)。
- 业务归属：[FEAT-025](../Plan/Feature/FEAT-025-平台主代理运行时.md)／[STORY-129](../Plan/Story/STORY-129-平台主代理派发CLI子智能体.md) 负责派发与工具配置，[STORY-089](../Plan/Story/STORY-089-平台主代理会话与模型调用.md) 负责主代理请求与收尾；[FEAT-011](../Plan/Feature/FEAT-011-会话历史与后台任务.md) 负责失败历史保持；[FEAT-012](../Plan/Feature/FEAT-012-子智能体进展与会话用量.md)／[STORY-080](../Plan/Story/STORY-080-子智能体只读详情.md) 负责子任务结果可见性。当前只作协调诊断，不作为跨 Feature 编码包。

## 1. 检查范围与版本

只读检查指定会话的 SQLite 记录、三个已关联子代理的原生日志和相关源码；未修改部署目录、会话、配置、凭证或正式源码，未重跑任务或调用付费生图服务。

- 源码 HEAD：`7d338fb6f66622cde812aab7b6b7a157b20fa424`；工作区存在其它任务的未提交改动，且检查期间有并行变动，不能把工作区等同于干净 HEAD。
- 部署 EXE：60,044,800 字节，SHA-256 `D5169C52A13650D3CF8862AAA3A1C1F33CD1F3F67F216340532DD562BA6057F0`，与当天 0.0.9 发布记录一致。
- 部署数据库以 SQLite URI `mode=ro` 打开，不复制可能漏 WAL 的单独主库，不打印凭证表。
- 运行栈：Tauri／Rust、React／TypeScript／Vite。已有构建入口 `npm run build`。本次只读诊断未执行构建、软件测试或视觉验收。
- 宿主没有提供 `update_plan` 工具（检索无匹配），本次以会话中的三步计划及本文检查点记录进度。

## 2. 现场已确认事实

用户原请求：派发 Codex／Claude／Grok 三个子代理，每个生成一张「哆啦A梦大战钢铁侠」图片，然后交付。

| 对象 | 现场结果 | 证据与限度 |
| --- | --- | --- |
| 主会话 | 1 条 user、9 条 assistant、11 条 tool_use、11 条 tool_result；assistant 正文合计只有 31 字，即「我先并行派发三个子代理，分别用不同视觉方向生成这张对决图。」 | 部署 `data/db/workbench.db` 的 `message`，按 sessionId 查询；其余 assistant 正文为空，没有最终结果说明或持久失败说明 |
| Codex | 明确返回「无生图工具」；列出的函数没有 `generate_image`／`image_gen`；5 次 exec 均遭 helper 启动失败 | `data/chat/codex-profiles/agent-7563dcb174be474d9d6c99504d011dbb/sessions/2026/12/02/rollout-2026-12-02T10-09-47-01a23483-df30-7d51-8120-cbb1581feb21.jsonl`；第 19／20／29／36／43 行记录 `orchestrator_helper_exit_nonzero` |
| Claude | 明确返回「无生图工具」；ToolSearch 多轮检索未找到 | `data/chat/claude-profiles/agent-db40e4ed4e8347fdae9aff1121fc48c4/projects/D--devlop-NestCraft-portable-data-demo-projects-v1-booking/15f6df80-2d6c-4eca-8085-f42916baa346.jsonl`；第 25／26／34 行为检索调用 |
| Grok | 已登记工具目录不含 `workbench` 或 `generate_image`；输出只有准备执行的英文说明。CLI 试调 `image_gen` 后留下取消记录 | `data/chat/grok-profiles/agent-f80c4cfc1756426684e7ea13ffa26bf3/sessions/D%3A%5Cdevlop%5CNestCraft_portable%5Cdata%5Cdemo-projects%5Cv1%5Cbooking/01a23484-57bd-7272-8e78-0efab49d49a1/` 中的 `tool_definitions.json`、`chat_history.jsonl` 第 7～9 行、`events.jsonl` 第 67／71 行；`permission_cancelled` 是 CLI 记录，不足以证明用户在 NestCraft 主界面主动点了取消 |
| 主代理已收到结果 | `wait_subagent`、`list_subagents` 的工具结果包含上述输出；还通过 `read_context` 分页读回结果 | 不是仅在子代理内部有结果，也不是完全没有回传；修复不能只增加一次通知 |
| 产物核查 | 主代理执行的 `fs_glob **/*doraemon*` 和 `**/images/**` 均返回 count=0 | 证明本次项目目标位置未交付图片；不扩张成扫描全盘后断言任何地方均无图片 |
| 状态误导风险 | 三个子代理的快照均为 `completed`；步骤统计 8 项为 completed，`complete=true` | CLI 结束、请求结束及统计写入结束，都不能证明生图任务交付成功；统计 complete 不能直接改读成任务验收结果 |

上述原生日志保留在部署目录，本文不复制完整私有会话或提示正文进仓库。

## 3. 根因与尚未证实部分

### 3.1 子代理绕过了平台能力注入：已确认

相关位置：

- [subagent.rs](../../src-tauri/src/commands/subagent.rs)：`prepare_model`（检查时约 283／318 行）、`run_agent_with_dispatch`（1019／1033 行）。
- [dispatch.rs](../../src-tauri/src/commands/dispatch.rs)：`resolve_subagent_provider_config`（336 行）、`resolve_provider_config_inner`（346 行）、普通 CLI `resolve`（516 行起）、`apply_capabilities` 调用（561 行）。

普通 CLI 路径是：`resolve → enabled_mcp_servers / built_in_workbench_config / merge_built_in_workbench → resolve_provider_config → apply_capabilities → spawn_cli`。

平台子代理路径是：`prepare_model → resolve_subagent_provider_config → resolve_provider_config_inner → spawn_cli`。供应商函数只完成模型、端点、凭证与隔离 profile 配置，直接返回；子代理没有走 MCP 合并与 `apply_capabilities`。

因此，主代理拥有 `generate_image`，不代表由它派发的 CLI 自动拥有平台生图工具。不是补一段「平台提供了生图能力」提示就能修复；模型提到工具名不能替代真实 schema 与 MCP 连接。

影响可能覆盖其它依赖 workbench MCP 的工具，不能声称只漏了生图。具体每项工具仍须核对项目、权限、能力启停及会话身份。

### 3.2 主代理拿到结果但缺少可靠终态交付：缺口已确认，现场末次原因未知

- [platform_agent.rs](../../src-tauri/src/commands/platform_agent.rs) 已有通知注入及父轮等待逻辑（约 1252／1300 行），现场 `wait_subagent`／`list_subagents` 也证明结果已回传。
- 现场回放只保存到最后一次 `read_context` 的工具结果，没有随后最终 Assistant 正文。不能据此断言「用户已得到失败回复」。
- `send_platform` 先 `prepared.persist`，随后把运行错误通过 Channel 发给前端（约 921／932 行）；错误本身没有作为持久终态传入 `persist`。
- [platform_context_runtime.rs](../../src-tauri/src/commands/platform_context_runtime.rs) 的 `Prepared::persist`（152 行）保存输出、统计与回放，不接收本轮 `Result` 的失败原因。
- [ChatPanel.tsx](../../src/modules/chat/ChatPanel.tsx) 的 `finalize`（约 823～845 行）只在内存中追加 `role=error` 卡。该路径无法保证切换、重新加载或重启后的失败说明仍可恢复。

**未知项**：缺少最后一次请求失败原因的持久记录与现场 Channel 捕获，不能确认是空响应、上下文预检、供应商／网络错误、取消还是其它异常；也不能证明当时前端是否曾短暂显示过错误卡。源码对空正文已有报错（1072 行），不能虚构为「空正文直接成功结束」。

### 3.3 运行结束与任务成功混用：已确认

[subagent.rs](../../src-tauri/src/commands/subagent.rs) 依据退出码、完成帧及解析器错误确定终态（约 1180～1200 行）。自然语言「无生图工具」不会自动成为 CLI 协议错误；Grok 的取消需要检查专门事件的归一化覆盖。`format_task_notification`（1942 行）根据 completed 输出 finished。

不能用匹配「无生图工具」几个字作为通用业务失败判定。需要区分执行生命周期与任务交付结果；图片是否生成须有实际工具结果与产物证据。

## 4. 选项、风险与推荐方案

| 选项 | 结果与风险 | 选择 |
| --- | --- | --- |
| 只补系统提示，告诉子代理用 generate_image | 工具 schema 仍缺失，继续失败；容易误导模型 | 不采用 |
| 让主代理代为生图 | 绕过本次用户要求「三个 CLI 各生成一张」；掩盖子代理通道缺陷 | 不作为本缺陷修复 |
| 在子代理派发入口复用普通 CLI 的能力配置阶段，同时建立明确的子运行身份 | 修正真正漏注入路径；必须防止复制父会话历史、绕过权限、能力跨项目泄漏或把 agentId 冒充持久 sessionId | 推荐 |
| 只依赖模型最终总结 | 模型请求失败后，页面仍可能没有结果说明 | 不足以独立解决 |
| 宿主持久化终态摘要，并让模型在正常路径给最终答复 | 用户在主会话即可知道每个子任务的结果；摘要必须标明宿主来源和证据，不伪装为模型原话或任务成功 | 推荐 |

推荐按下列责任范围拆包；正式实现前须有本次明确编码授权，各 Feature 独立执行上下文。

1. **FEAT-025／派发能力配置**：抽取共用能力配置阶段，让子代理首发／续接均得到实际启用的 workbench MCP 与允许的配置能力；保持模型选择、独立 profile、路由 lease、取消和临时配置清理。工作目录仍固定本项目。宿主传递受校验的项目、父会话、agentId、generation，明确区分这些身份；不能直接复制父会话历史、引用或知识授权，不自动扩大权限。不把完整普通 `resolve` 生硬用于子代理，以免丢失其路由与取消身份。
2. **FEAT-025／收尾与结果契约**：保留 CLI 运行终态，同时提供可追溯的交付状态（已交付／未交付／待确认及原因）。识别协议提供的取消、失败与无完成帧；一般自然语言拒绝不靠关键词武断改成异常退出。主代理正常路径必须汇总各子任务；模型总结失败时保留宿主有依据的结果摘要和真实终止原因，不静默结束，不擅自增加付费重试。
3. **FEAT-011／持久化契约**：终态原因、结果摘要、来源及身份与本轮输出一起持久化，刷新重开仍可恢复；按 sessionId／turnId／agentId／generation 去重，防止旧代次迟到覆盖。复用既有 message／metaJson 是否足够须在编码前定稿；若新增结构则补 DB 设计与兼容说明。历史没有的末次原因保持未知，不回填伪造成功或错误。
4. **FEAT-012／主会话可见性**：主会话直接呈现三子任务结果、阻塞原因和真实产物入口，原只读详情继续保留；核心结论不能只藏在折叠过程或子代理详情。先更新可操作 UI 设计、场景覆盖、版本与总览，再开发。失败卡视觉须与当前尚待选择的 [CR-127](../PRD/CR-127-会话最终失败提示样式.md) 协调，不在本诊断擅自选定样式。

## 5. 验证建议与准入缺口

以下为待进入对应 Story 的验收建议，**不是已执行或已通过的现行 AC**。

- 三种真实 CLI 首发与续接：请求工具目录含实际 `generate_image`，调用经正确 data root／项目／子运行身份抵达工作台宿主；先用隔离假生图上游验证契约，再按明确授权验证真实图片，检查非空文件与路径。
- 能力关闭、MCP 初始化失败、项目不匹配、父会话停止、子代理超时、重连及多个子代理同时完成：错误原因可见，不绕过权限、不串会话或重复执行。
- 三子任务全成功、部分未交付、全部未交付、取消、只有过程文本：主会话有明确结论；不能仅显示 completed 或「已完成」。
- 主模型最后一步发生空正文、网络／供应商错误、上下文预检失败或取消：原始结果及有依据的宿主终态仍可读，刷新／切换／重启后不丢失，不自动宣布任务成功。
- 本次现场另有 Codex exec helper 失败、Grok permission_cancelled；其根因尚未诊断完成。即使 MCP 注入修正，也不能承诺这两条路径的完整文件校验立即恢复，须独立回归。
- UI 尚无本次可操作新稿及版本，**不得进入 UI 编码**；受影响消息区、结果详情、错误长文及嵌套滚动必须读取并继承 [UI-SCROLL-001](../UI/文档/UI-CR049-滚动条按需显示.md)，提供初始隐藏、滚动显示、连续滚动、停止隐藏、嵌套隔离、草稿／焦点／选区保持的动态证据。
- 未进行真实软件复现、供应商请求重放、图片生成、构建或视觉验证；本次只有只读现场证据与源码因果核对。

## 6. 本轮检查点

| 步骤 | 结果 |
| --- | --- |
| 确认仓库规则、工作区与部署版本 | 已完成；其它未提交工作保留 |
| 核对指定会话、三子代理及工具／回传链路 | 已完成只读核查；注入路径根因已定位；最后请求具体错误未知 |
| 形成根因、风险与最小修复方案 | 已形成；本文与导航登记，待本次编码授权及必要设计准入 |

当前交付为诊断和方案，不替换便携 EXE、不修写历史数据、不改变已有 Story 的历史验收结论。

## 7. 正式修复工作包 WP-BUG031-F025（2026-12-02）

- 授权：本会话用户原话「授权修复」，覆盖上文根因修复、设计细化、软件测试与构建；没有本次替换部署、历史数据修写、推送或真实付费生图授权。
- 执行身份：projectId=`AI_Delelovelop`（仓库标识，不伪造平台数据库编号），featureId=`FEAT-025`，STORY-129及STORY-089。前文跨Feature建议收敛：本包由平台运行时产生和原子保存宿主回报／平台终态，共享前端只增加该契约的消费者，不开发FEAT-011／012新业务。已有并行错误显示修复原样保留。
- 本轮文件：dispatch.rs、subagent.rs、platform_agent.rs、platform_context_runtime.rs、platform_context_agent_tests.rs；chat.rs仅增加HostSummary段及元信息；api/index.ts、ChatPanel.tsx、MessageList.tsx仅接收并直接展示宿主回报。对应需求、Story、设计与验证文档同步。
- UI：采用UI-BUG031-v2（UI-CR122文档新增节），普通助手正文显式“平台记录”；模型总结失败仍放在过程折叠之外。v1专用卡片草案已替代，正式代码没有增加卡片／控件样式。设计通过唯一入口`?design=subagent-delivery`查看。
- DB：复用message及metaJson；宿主段kind=subagentSummary、source=host；错误为system/kind=turnFailure、isError=true、turnId，稳定ID与共享错误缓存契约一致。原子事务保存输出、失败、统计与回放，不新增表或迁移。旧现场未知错误不回填。
- 工具注入：保留独立agentId profile／路由lease；首发与续接复用同一新增配置函数。项目及Feature由持久父会话校验。workbench MCP只携带项目及Feature，不携带父sessionId，从而不继承父会话额外目录、权限档位与浏览器桥；原项目知识授权仍由工具校验。工具停用仍读取原注册表。编排专用的供应商函数保持原语义。
- 回报：只汇总本轮成功派发／续接的agentId及有效代次；每项原始回报上限2000字，标截断；生命周期与交付核验分离，不以关键词判断任务成功，不自动重试付费操作。

| 义务／AC | 对应实现／验证 |
| --- | --- |
| AC-BUG031-01：三CLI首发和续接能力配置不漏平台工具 | dispatch／subagent；三CLI生成配置及实际启动链验证 |
| AC-BUG031-02：能力停用、项目／Feature不匹配、取消不绕过原权限 | 持久父身份校验、tool_enabled、cancel；隔离回归 |
| AC-BUG031-03：本轮宿主回报在主消息可见且不串旧轮 | platform_agent、HostSummary段、共享事件适配；运行身份及真实组件测试 |
| AC-BUG031-04：模型末次失败保留原因、回报和工具输出，重开可恢复 | persist_terminal原子事务；SQLite重载及回放完整性测试 |
| AC-BUG031-05：Grok取消不报告为执行成功 | end.stopReason解析；取消／正常结束双向回归 |
| AC-BUG031-06／UI-SCROLL-001 | UI-CR049-v1，700ms；主消息／长文初始、滚动、连续、停止、嵌套及输入保持，成对视觉与真实原生未验项如实记录 |

计划进度：配置与回报代码完成。Rust定向4/4、子代理回归24/24、平台上下文回归29/29，Chrome局部24/24，TypeScript/Vite、Rust检查和候选包构建通过。候选包的 MCP 目录、参数校验及停用前后行为已验。原生IPC超时，三真实CLI生图及完整视觉尚未验收。实际证据见[验证报告](../Test/REPORT-BUG031-子智能体工具与主会话回报验证.md)。无可用update_plan工具，以本工作包维护三步进度。
