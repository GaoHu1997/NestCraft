# LLD-CR141：AI 会话审批与子智能体反馈诊断方案

> **正式授权更新：** 2026-12-07用户在本方案交付后回复「授权修复」。以下诊断阶段事实与原计划保留；现行实施、允许文件、设计准入和结果以[WP-CR141](WP-CR141-正式修复与集成.md)及各域报告为准，不重复等待编码授权。

> **当前实现更新：** 五项正式修复及最后任务标签反例已落盘并冻结；后台逐模型默认／记忆、来源会话审批等待与真实结果、平台CLI目录／工具与权限、摘要标题、创建Logo和父轮收尾均有修后证据。完整新Rust130/130、最后嵌入前端桌面6/6及取消回执四条件148/148通过，候选指纹与各AC未验边界以[集成报告](../Test/REPORT-CR141-集成验证.md)为准。本页后续“当前代码／建议／未执行”均指最初只读诊断阶段，不能视为最新软件状态；真实安装、会话和供应商未操作，用户未验收。


- 日期：2026-12-07（Asia/Shanghai）；负责人：主代理；类型：既有能力缺陷诊断与需求细化。
- 工作层级：只读排查、需求和方案。本轮用户列出五项问题，未明确要求正式编码；不修改正式源码、运行配置、依赖、安装程序或会话记录，不重放付费模型请求。
- 关联需求：[CR-141](../PRD/CR-141-AI会话审批与子智能体结果反馈.md)。既有 CR-122／130／131、BUG-031／037 的历史授权及验证不自动代表本轮修复完成。
- 源码检查起点：`2cea63e877a9407a0317f4d313b1d8e1c0c96fb2`。开始时工作区干净；排查期间出现其他任务的 CR-140 文档与设计改动，原样保留。

## 1. 执行计划与检查点

宿主未提供 `update_plan` 工具（检索无匹配），以本节保存三步计划，区分计划与实际结果。

| 步骤 | 状态 | 实际结果及后续 |
| --- | --- | --- |
| 1. 核对仓库规则、安装目录、版本与指定会话来源 | 已完成 | 四个指定会话均命中 NestCraft 实例，NavKit 为另一软件。 |
| 2. 并行核查审批等待、派发工具、标题与界面状态的根因 | 已完成 | 三个只读子任务核查审批、路由与工具、模型与 Logo；主代理核查标题、版本及指定跨 CLI 会话。未运行正式软件或模型。 |
| 3. 固定修复方案、唯一 Story 归属及可执行验收条件 | 已完成 | 19份文档回读、90个本轮链接／锚点通过、21条唯一AC登记；独立评审3项已修正文档。正式修复、可视设计更新及软件验证尚未执行，详见[实际核查](../Test/REPORT-CR141-AI会话反馈只读核查.md)。 |

## 2. 安装目录与证据边界

用户提供 `D:\devlop\NavKit-portable\`。该目录的 `README-portable.txt` 第 1 行为「NavKit — 数据库管理工具 绿色版」，`data/build-info.txt` 记录 1.0.7；目录内为 `NavKit.exe` 与连接配置，并非本仓库的 AI 工作台。未读取数据库连接秘密。

本仓库 `package.json` 与 `src-tauri/Cargo.toml` 为 `agent-workbench` 0.0.10，技术栈为 React／TypeScript／Vite 与 Tauri／Rust。四个指定 ID 均在 `D:\devlop\NestCraft_portable\data\db\workbench.db` 命中 `session`；两个 `user-*` 也是会话 ID，而不是 `message.id`。当前 `NestCraft.exe` 为74,861,056字节，SHA-256 `EB4CA2226EA1866759F0C99EE28C4A2C73B02D1DF662D8F8D23C53287D6995E8`，与导航12月7日替换记录一致。不能把当前源码、当前安装程序与历史会话发生时的版本合并为同一事实。

只读 SQLite 检查要求 URI `mode=ro` 及 `PRAGMA query_only=ON`，仅按指定 ID 或从其结构化关联得到的子运行定位；不重写历史、不启动应用，不导出凭证或无关正文。

## 3. 已定位的标题问题

`src/modules/chat/ChatPanel.tsx:981`～`984`：当标题仍为「新会话」时，直接执行 `turn.request.text.trim().slice(0, 32)` 并保存。当前代码没有任务目标摘要阶段，能够解释用户反馈的「直接使用原文」。

建议由宿主的标题生成流程根据用户任务概括「动作＋对象／目标」，保留用户手动重命名、分叉标题和执行会话命名规则。生成失败不复制正文充当摘要；异步生成不得阻塞答复、覆盖后续手动名称或写到另一会话。是否补生成既有历史标题属于独立数据变更，本轮不自动改写。

## 4. 审批、结算与主会话结果

### 4.1 服务器审批没有回到原调用

`sess-ecb0b18f04834158b5070a6b446afdb8` 为 `platform:full`。记录显示10:50:50创建 `ssh_exec` 审批，返回 `needsApproval:true,status:pending,isError:false`；10:50:56用户批准，10:50:57命令完成且 `exitCode=0`，真实输出在审批 `note`。平台轮在10:50:54已记为 `interrupted/run-aborted`。以上是数据库记录，不是本轮重新运行的结果。

[ai_tools.rs](../../src-tauri/src/commands/ai_tools.rs#L2516) 只提交服务器审批提案并立即返回 pending；[platform_agent.rs](../../src-tauri/src/commands/platform_agent.rs#L2179) 把该结果交回模型，没有同一审批结算后的等待／回注流程。提交提案成功不是 SSH 命令成功。平台轮中断还叠加下述结算缺陷，不能仅把所有现象归因于用户批准太晚。

选用保留现行服务器人工审批、补齐身份关联和等待的方法：`sessionId+turnId+toolCallId+requestId` 绑定一次调用；批准后原提案执行一次并回注真实输出；拒绝、过期、撤权、停止分别收束，不重复提命令。平台 full 不自动豁免服务器人工审批。

### 4.2 子权限降档与审批事件缺身份

`user-4adbf341529045059bc6d3fd4b624872` 的三条子派发均省略 `permission`。[subagent.rs](../../src-tauri/src/commands/subagent.rs#L132) 对省略值固定使用 `agent`，未读取 `cli.preferences.<cli>`。当前偏好中 Grok 为 full，Codex／Claude 为 auto；不能倒推历史三者都是 full。[chat.rs](../../src-tauri/src/commands/chat.rs#L2287) 只有收到 full 才给 Grok 传入 `--always-approve`。

子原生日志显示 Codex 真正执行后返回 `RESULT=12`；Claude 原生 Bash 受限，最终返回 `RESULT=47`；Grok 请求 `run_terminal_command` 审批，300108ms后被拒绝。日志能证明拒绝终态，不能证明用户点过拒绝。

[grok.rs](../../src-tauri/src/commands/grok.rs#L95) 的 `approvalRequest` 缺 `sessionId`，[platform_permission.rs](../../src-tauri/src/commands/platform_permission.rs#L188) 的受限审批亦如此。[ChatPanel.tsx](../../src/modules/chat/ChatPanel.tsx#L1151) 对缺会话身份的事件只显示“非交互适配器未提供可用人工审批流程”并跳出，不绘可操作审批；Grok 300秒后走 reject。因此用户没有收到可审批通知，却可看到原生拒绝终态。

建议统一可信 `ApprovalBinding`：父会话、轮次、toolCall、request、子agent／generation、参数、有效期及状态；响应只可消费同一身份。先按已保存CLI偏好、当前父授权及有效上限冻结权限，模型字段不能扩大授权；缺省不固定降为agent，也不把平台full字符串直接当各CLI的同义参数。用户拒绝、超时、通道不可用、策略拒绝分别记录。

### 4.3 BUG-050：主机计时污染原输入指纹

当前源码的确定链路：

1. [platform_context_runtime.rs](../../src-tauri/src/commands/platform_context_runtime.rs#L464) 在同一事务先保存助手消息，再结算平台轮。
2. [chat.rs](../../src-tauri/src/commands/chat.rs#L3219) 保存助手时先写整轮计时；[chat_work_timing.rs](../../src-tauri/src/commands/chat_work_timing.rs#L14) 往用户消息 `metaJson` 增加 `turnId/workDurationMs/workDurationSource`。
3. [platform_turn_lifecycle.rs](../../src-tauri/src/commands/platform_turn_lifecycle.rs#L52) 冻结输入hash仅排除 `sessionStats`，未排除上述宿主字段；完成校验报告“平台轮次原输入已变化”，整个终态事务回滚。
4. [chat.rs](../../src-tauri/src/commands/chat.rs#L64) 的 `RunningTurn::Drop` 把尚未完成的accepted记为 `run-aborted`，具体保存失败可能丢失。

指定记录的原输入hash与数据库值一致，在纯内存追加三个宿主字段后hash立即变化。平台现场保留interrupted；`user-4adb…` 只有用户消息，统计／checkpoint却有模型及子派发回执。既有[浏览器提速验证](../Test/REPORT-CR119-会话浏览器提速验证.md#结果)也记录相同错误。

限度：本轮为代码因果及内存指纹对照，没有重跑桌面捕获现场完整错误Channel。具体末次错误未持久化，不能断言每次中断都只由此触发，更不能写成用户主动停止。

选择稳定用户输入投影及宿主元信息分离，保留冻结校验。正文、引用、附件及确属用户输入的元信息进入投影，耗时／统计／宿主状态不进入。旧active轮次hash须版本化兼容，不删除校验或忽略失败；事务失败耐久保留操作回执与准确终止原因。此项P0优先，修复后才可可信验证其他链路收尾。

### 4.4 “交付待核验”是宿主固定追加

[platform_agent.rs](../../src-tauri/src/commands/platform_agent.rs#L1453) 在子任务后无条件追加摘要，completed／done 在[同文件](../../src-tauri/src/commands/platform_agent.rs#L1730)固定写为「执行已结束 · 交付待核验」；[MessageList.tsx](../../src/modules/chat/MessageList.tsx#L870)将其显示在最终答案后。这不代表模型已经核验产物。

正常流程由父轮收集子结果、核验所请求产物、形成最终答复；保留内部账本，只有真实未解决缺口或主模型收尾失败时显示有具体原因和下一步的兜底。不能仅删文字、隐藏真实失败或要求用户逐子会话自行收尾。

## 5. 平台 CLI 路由与生图产物

### 5.1 “调用”没有开启平台派发桥

`sess-89ba6d9945a1494f83f7d78aa954bbf7` 是普通Codex会话。原输入要求「调用codex/grok/claude三个子智能体，每个生成一张玄武湖的图片，返回给我」。持久记录有3次 `codex_spawn_agent`，输入均为 `source=codex_collab,cli=codex`，随后 `codex_wait_agent`，确实没有派发三种平台CLI；等待结果另含上游 `input.reasoning` 无效错误，属于独立兼容问题。

[codex_child_dispatch.rs](../../src-tauri/src/commands/codex_child_dispatch.rs#L21) 仅从首句行动词白名单解析授权，包含派发／启动／创建／开／运行，没有调用；[chat_codex_dispatch.rs](../../src-tauri/src/commands/chat_codex_dispatch.rs#L12) 遇空集不建桥。桥建立后才禁用原生multi_agent。当前源码可解释并仍可触发现场的原生线程现象；会话发生时二进制尚未映射，不能仅凭当前程序指纹认定历史每次都走了相同分支。入口也只适配Codex，并非通用平台CLI子任务目录。

不能只补一个关键词：以可信本轮派发意图／结构化选择、可用执行器目录、父轮授权及实际启动事实建立一致契约，合格主CLI通过受管工具派发平台CLI；覆盖“调用／让／请…分别”和自动选择。外部资料不授予新派发权限，子代理不递归。明确指定者不可用就说明，不退回原生代理冒充；旧关键词解析只作兼容。

### 5.2 平台工具已经部分生效，产物交接仍失败

`user-6800d89ac2f5496bab651aef50793ca7` 是平台会话。Claude关联日志已有 `mcp__workbench__generate_image` 成功，产生两张PNG，解码尺寸1254×1254、1672×941；Grok记录连接了73项workbench工具，却选择原生 `image_gen`；Codex读取自身imagegen技能后遭上游MaaS请求拒绝。此次不能沿用旧BUG-031“所有子代理未注入MCP”的根因。

[image_gen.rs](../../src-tauri/src/commands/image_gen.rs#L366) 默认产物在 `data/generated-images`，超出子CLI项目cwd；Claude随后读取／复制／检查图片发生原生权限拒绝，平台[fs_read路径](../../src-tauri/src/commands/ai_tools.rs#L2576)返回 `PATH_ESCAPE`。两个文件仍存在，项目预期 `research/images` 为空。`paramsUsed`只是请求参数，不是产物实际尺寸证据。

可复核定位如下，均在该NestCraft实例的 `data/` 下，不复制完整会话或凭证进仓库：

| 证据 | 定位与结果 |
| --- | --- |
| 父子关联 | `platform_turn_checkpoint`，sessionId=`user-6800…`，turnId=`msg-ce32a6282bd24d1d9c0fa568d6985494`；receiptJson中Claude为 `agent-e2d140592ad54969abe149ff36fed329`，parentToolCallId=`call_3fe684c3b3e34e70b478338f`。 |
| Claude原生日志 | `chat/claude-profiles/agent-e2d140592ad54969abe149ff36fed329/projects/D--devlop-NestCraft-portable-data-demo-projects-v1-research/7428735d-8c4d-4e8e-a28c-cc9d2cac851a.jsonl`；第40～41行调用／回执 `call_00_si4xkp0vl4cj4t4k8qfe4sqh`，第126／129行为第二次成功回执 `call_00_pylsd7v6xjey9t1vyuvjgxpv`，第148／150行 `fs_read` 返回PATH_ESCAPE。 |
| 图片1 | `generated-images/Photorealisticwideanglelandscapephotogra-1796613535358-1.png`；2,302,581字节，PNG头1254×1254，SHA-256 `7204bc519f3788c2376e6d28f0b72f23ea37b5dc3133f3476e1958cc3c5b422c`。 |
| 图片2 | `generated-images/Photorealisticwidelandscapephotograph169-1796613905056-1.png`；2,423,897字节，PNG头1672×941，SHA-256 `060e4675efb1b068b623129232f75722bd5e0c745b4d67a98d20f66dafab050f`。 |
| Grok工具选择 | `chat/grok-profiles/agent-449120ccf4134c1193cb206198944737/sessions/D%3A%5Cdevlop%5CNestCraft_portable%5Cdata%5Cdemo-projects%5Cv1%5Cresearch/01a24e80-b160-7031-9c61-3ec692e3263d/events.jsonl` 第13行workbench连接，第44／46行为原生image_gen启动／审批。 |

保留真实注入，固定平台生图入口的优先规则和每次工具来源；服务端返回受管产物引用，有权本轮父／子运行可预览、核验实际字节属性并限定导出到项目目标。不开放整个data root、不取消PATH_ESCAPE、不复制凭证、不自动重试付费请求。供应商错误独立报告。

## 6. 模型菜单、思考记忆与 Logo

- **BUG-048外点**：[overlay.tsx](../../src/modules/chat/overlay.tsx#L47) 遇任意 `dialog[open]` 或 `aria-modal=true` 即放弃外点／Escape；[OperationApproval.tsx](../../src/modules/servers/OperationApproval.tsx#L58) 在队列／回执非空时保留节点，关闭仅dialog.close，aria-modal仍在。改为识别真正可见的模态层，保留真实审批优先级，不清记录、不删可访问语义、不吞外部点击。源码可达链已定位，安装版桌面未复现。
- **BUG-049记忆**：[ModelPicker.tsx](../../src/modules/chat/ModelPicker.tsx#L184) 每次选模型均传 `defaultEffort(m)`，重复点亦然；[chat_cr130.rs](../../src-tauri/src/commands/chat_cr130.rs#L5) 只存单条 `chat.lastModel`，随后覆盖。选用逐模型档位记忆＋全局最近指针，键为providerId＋稳定模型／路由组身份，不按显示名或临时协议后缀分裂。重复点不重置，无记忆用有效默认，失效不提交无效档位。
- **Logo新规则**：[MessageList.tsx](../../src/modules/chat/MessageList.tsx#L479) 已保存requestedCli，但[渲染处](../../src/modules/chat/MessageList.tsx#L1058)只在actualCli存在时用CliLogo，符合旧CR-131设计。本轮建议 `actualCli ?? requestedCli` 只决定图形身份，启动状态独立；未知历史通用，实际不符明确说明，不提前伪造processStarted。

## 7. 工作包、数据与验收建议

本轮未创建正式编码执行上下文。建议按下表顺序，每个Feature独立实现，跨域接口先固定。

| 顺序／Feature | 唯一Story | 责任及预计文件 | 关键验证 |
| --- | --- | --- | --- |
| P0 FEAT-025 | STORY-089、129 | 输入投影／结算、父轮收尾、派发身份／权限／工具；platform_turn_lifecycle、platform_context_runtime、platform_agent、subagent、codex_child_dispatch及grok责任片段 | hash合法变化／真实输入变化；三CLI权限省略／显式、并行审批、真实工具及最终结果；保存失败不丢回执 |
| P0 FEAT-017 | STORY-007 | 审批绑定及执行回执，服务器服务与OperationApproval生命周期 | pending不等成功，允许／拒绝／失败／撤权／停止回原轮，一次执行；关闭对话框不占模态 |
| P1 FEAT-011 | STORY-032、084 | 普通会话审批消费、模型记忆接线、自动任务标题；ChatPanel及后端命名／条件更新 | 主会话可操作审批、重开保留结果；异步标题不盖手动标题，切会话不串写 |
| P1 FEAT-014 | STORY-024、076 | 模型菜单档位及持久记忆、产物引用／属性；ModelPicker、chat_cr130、image_gen责任片段 | A→B→A／重启／失效／同名／路由组；图片实测尺寸与受限导出 |
| P1 FEAT-023 | STORY-079 | 可信产物读取及导出工具；ai_tools责任片段 | 正向引用成功，跨项目／代次／撤权／过期／越界均拒绝，原PATH_ESCAPE保持 |
| P1 FEAT-012 | STORY-080 | 创建态Logo及已知目标／实际身份展示；MessageList、sessionRuntime责任片段 | 创建即目标Logo，失败／停止不换错身份，未知历史通用；同一调用不重复 |

数据优先复用 `setting_default`、`message.metaJson`、既有审批和平台checkpoint。逐模型记忆用版本化值并从旧chat.lastModel兼容读取；模型选择记忆只由显式成功提交更新。标题生成需记录自动／手动来源或用条件更新保证异步候选不能盖新名称；默认仅为新普通会话生成，失败不以原文截断冒充摘要。审批绑定若需跨进程恢复或产物引用需要持久授权，编码前补现行DB文档和迁移／回退，不在本轮迁移真实库。

标题推荐在正常模型响应时附带独立结构化短标题，由宿主校验后条件保存；已有标题、分叉和执行会话不覆盖。首轮模型失败／没有合格候选时，优先用可可靠提取的明确任务目标；无法提取则保持「待生成任务标题」状态，在该会话下次正常答复时补齐，不把错误正文或原文截断当摘要。手动改名立即终止自动补齐资格。不要为切换／打开历史或标题失败额外调用付费模型，不重放任务；若未来选择独立请求策略，需另行说明费用和失败边界。

最低集成验收为同一父会话贯穿：可信派发三CLI→各自有效权限和平台工具→必要审批可等待→子产物可取回→父轮核验→最终任务答复→刷新重开仍可读。覆盖全部成功／部分失败／无产物／主模型末次失败／保存失败／用户停止，不能用步骤completed或模型自评替代产物证据。审批参数、模型双列、原始输出和消息长文按下节动态视觉验证。

## 8. 设计与验证准入

本轮仅诊断和方案，没有修改可视原型，也没有完成本轮 UI 准入。后续正式开发前，必须更新唯一原型入口下对应的可操作设计、场景覆盖、采用版本与总览，实际检查后再修改软件。模型菜单、审批呈现、主会话结果与 Logo 均须逐项登记。

已读取 [UI-CR049-v1／UI-SCROLL-001](../UI/文档/UI-CR049-滚动条按需显示.md) 和 [CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)。后续覆盖主／子消息、历史列表、模型双列、审批参数与嵌套输出：初始隐藏、实际滚动显示、连续滚动、停止 700ms 隐藏、嵌套隔离及输入草稿／焦点／光标／选区保持。禁止以静态无滚动条截图、样式字段或构建成功代替动态验收。

## 9. BUG-047 后续方案：首条消息发出即生成标题（2026-12-09）

属于 FEAT-011／STORY-084。用户反馈 AI 历史会话均显示待生成，并要求第一条消息发出后生成标题。用户于 2026-12-09 对下述方案回复「授权修改」，范围包含首发标题、旧占位补齐及隔离验证。[STORY-084-会话历史状态标识与行操作.md](../Plan/Story/STORY-084-会话历史状态标识与行操作.md#bug-047首条消息发出即生成标题2026-12-09)

| 步骤 | 状态 | 产物或后续动作 |
| --- | --- | --- |
| 核查发送、标题生成和持久化路径 | 完成 | 以下根因及范围 |
| 整理新旧会话处理、取舍与验收条件 | 完成 | 以下修复提案 |
| 更新可操作设计、实现及隔离验证 | 已执行 | UI-CR141-v4.2-title 先补充首发和历史状态。各项结果见 [REPORT-BUG047-首发标题与历史补齐.md](../Test/REPORT-BUG047-首发标题与历史补齐.md) |

宿主实际在共用 `turnAccepted` 通道核对已保存的用户消息，写入标题并随事件回传。保存异常时保留资格，当前回复可继续，收尾流程可重试。启动后按标记分批选取，每批至多 20 条，逐条写入并通知界面读取已持久化标题。旧的读取快照和迟到事件受会话标识与标题修订保护。旧标题备份和资格移除在同一个事务中完成。人工改名或删除时移除备份。 [chat.rs](../../src-tauri/src/commands/chat.rs#L780) · [chat_title.rs](../../src-tauri/src/commands/chat_title.rs#L38)

**源码根因。** CLI、平台与外部执行器均在宿主接受并保存用户输入后发送 `turnAccepted`。前端在该事件只刷新统计，直到轮次收尾、读取会话快照后才调用标题生成，因此流式回复、等待审批、长任务或未走到收尾的会话不能在首发时完成命名。生成器只识别固定前缀与行动词开头的短从句，例如本次反馈以「现在」开头的完整首句无法命中，结果仍落为占位标题。收尾调用也随轮次发生，单独打开旧历史不会补齐。已有结果针对隔离候选，本次用户安装版本及实际受影响数量没有取证。
[ChatPanel.tsx](../../src/modules/chat/ChatPanel.tsx#L1211)（前端接收事件） · [ChatPanel.tsx](../../src/modules/chat/ChatPanel.tsx#L1136)（轮次收尾） · [chat_title.rs](../../src-tauri/src/commands/chat_title.rs#L64) · [chat.rs](../../src-tauri/src/commands/chat.rs#L1392) · [platform_agent.rs](../../src-tauri/src/commands/platform_agent.rs#L1546) · [bridge.rs](../../src-tauri/src/commands/external_chat/bridge.rs#L212)

**新会话。** 建议由宿主在确认首条用户消息入库之后安排本地标题生成，同步刷新当前会话和历史行。生成工作独立于回复，等待审批、回复失败、停止、切页时依然可以读到已保存的标题。发送未被接受时保留新会话状态。标题概括任务或问题的主题，覆盖问句、说明式请求和多语言输入。有明确主题的会话应给出可区分的摘要，只有问候、纯附件等缺少主题的输入使用相应会话类型。引用、代码、路径、长标识与正文截断继续排除。单独调用模型能帮助提炼复杂意图，但会增加等待和费用，供应商不可用时仍需要兜底。本次建议优先用本地生成完成首发命名。

**已有会话。** 建议升级后在历史列表之外分批补齐仍有 `chat.autoTitle.v1=pending`、仍是自动占位标题、已经保存用户消息的普通会话。复用原自动命名资格，在事务中重新检查条件并清除成功记录的资格。保留历史更新时间、排序和分页游标，分页和标题搜索读取已提交的新名称。人工改名优先，分叉、绑定特性的会话与执行会话继续遵循各自命名规则。没有资格记录的同名旧数据无法与人工同名区分，提议保留并单独核对。该操作复用 `session.title`、`message` 与 `setting_default`。按会话记录旧值和新值供受控回退，回退也须检查是否有后续的手动改名。沿用现有表结构。代码回退可停用后续补齐，已更新标题的恢复须使用条件回退。 [chat_title.rs](../../src-tauri/src/commands/chat_title.rs#L23) · [chat.rs](../../src-tauri/src/commands/chat.rs#L426)

**验收。** 用隔离库覆盖平台、本地 CLI 和外部执行器。首条消息接收后暂停回复，当前会话及历史行应已显示非占位标题，重启保持。用陈述式诉求、问句、纯问候和纯附件检查标题内容，覆盖发送被拒、回复失败、停止和会话切换。构造包含候选和受保护记录的两页旧历史，验证补齐可重跑、人工改名竞争保护、分页顺序、标题搜索及失败后重试。方案阶段仅做静态核查，软件及数据验证待执行。

**设计准入。** 继承历史标题场景 `SC-141-06`，将「首条已接收、回复未开始」「发送被拒」「历史补齐」「手动名称保护」补入可操作设计及总览。按相同主题、视口、样例操作对照 AI 侧栏和工作台历史区域。`UI-SCROLL-001` 继承 `UI-CR049-v1`，覆盖历史列表溢出、连续滚动、停止 700ms 隐藏、消息区隔离及输入状态保持。预计关联实现为现行历史行、宿主标题生成与历史查询。开发前冻结采用的设计与实现基线并登记动态验证。 [ChatPanel.tsx](../../src/modules/chat/ChatPanel.tsx#L1211) · [HistoryBody.tsx](../../src/modules/chat/HistoryBody.tsx) · [UI-CR141-AI会话审批与子智能体反馈.md](../UI/文档/UI-CR141-AI会话审批与子智能体反馈.md#2-可操作场景与完整义务) · [UI-CR049-滚动条按需显示.md](../UI/文档/UI-CR049-滚动条按需显示.md) · [cr049-design-baseline.json](../Test/cr049-design-baseline.json)

### 9.1 CR-149：后台模型标题侧车（2026-12-09，用户授权编码）

普通会话首条消息接受后保留 `task_title::summarize_first` 的本地回退，再异步使用会话已绑定的 provider/model 请求一次无工具短文本。标题请求复用现有供应商密钥与 Anthropic/OpenAI 协议解析，不启动 CLI、不注入 MCP、不继承主轮权限；响应统一抽取文本并校验 JSON 标题、控制符、Markdown 外壳和长度。

条件写回使用首条消息 ID 与 SHA-256，并检查 ordinary、无 feature、自动侧车 marker 仍存在。人工改名删除 marker；分叉／执行会话不创建 marker。失败只记录日志并保留回退。前端监听 `chat-session-title-generated` 后只更新同一行，不刷新分页、不改变草稿或滚动位置。`UI-SCROLL-001` 采用 UI-CR141-v4.3-title-sidecar／UI-CR049-v1，动态验证覆盖成功、失败、竞争、首条编辑、重启和四组视口。

工作层级为正式开发，依据用户原话「同意，授权编码」（2026-12-09）。范围仅标题模块、供应商资格解析的只读复用、共用接受事件、前端单行投影及相应测试／文档；不改审批、主回复、执行器准入、布局或发布版本。CR-148 已被工具派发需求占用，本项使用 CR-149。

持久化契约见 [DB-CR141／CR-149](../DB/DB-CR141-FEAT011-会话审批历史.md#cr-149-后台语义标题状态2026-12-09)，实际验证与未验边界见 [REPORT-CR149](../Test/REPORT-CR149-后台语义会话标题.md)。

数据复用 `session.title`、`message` 和 `setting_default`，不新增表／列。`chat.title.source.v1` 保存 initial／fallback／generated／manual；`chat.autoTitle.sidecar.v1` 保存 pending／running／failed／generated、首条消息 ID／完整内容 SHA-256、预期回退标题和任务代次。删除 marker 表示取消资格，迟到任务须条件写回，来源不能仅依靠标题字符串猜测。已有可读标题不批量升级，旧占位仅保留原本地补齐机制。重启保留已保存的回退／语义标题，不自动重复模型请求。

标题请求输入最多 4 KiB，输出至多 256 tokens，HTTP 响应最多 64 KiB，30 秒超时，全局最多 2 个并发任务；拥塞／无模型／资格失效保留回退。复用供应商资格解析、密钥和自定义安全头，精确区分 Chat／Responses／Anthropic。路由组按既有成员排序选择可用成员，冻结一次直连请求，不借用主轮网关、不探速、不做模型失败重试。结果仅接受单个 `{ "title": "..." }` 对象，规范空白，拒绝控制符、Markdown、空值和占位，最多 36 个 Unicode 字符。

UI 准入：沿用历史行／当前会话文本，新增可操作 `title-sidecar` 场景；原型不连接模型。继承 UI-CR049-v1 与其登记 hash，适用历史／消息／输入滚动。验证计划：Rust 隔离数据库与 HTTP 夹具、前端事件／人工改名竞争、构建检查、浅深宽窄同条件设计／软件动态图；未执行部分不得标通过。回退停用侧车调用即可，来源／marker 可保留，已经生成的标题不强行恢复。
