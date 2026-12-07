# LLD-CR122：子智能体路由与会话展示修正方案

> **2026-12-01 已授权正式开发**：用户原话「授权开发」，覆盖本方案十项；本方案已按工作包实现并验证，实际API与结果见文末及[正式报告](../Test/REPORT-CR122-正式开发与集成验证.md)。协调上下文只管理方案、接口、文档及集成验证，F014／F025／F012／F010／F021分别进入独立上下文；共享文件顺序由[执行记录](../Test/WORK-CR122-正式开发与集成.md)控制。未授权配置迁移或部署替换。

- 版本：CR122-LLD-v2，2026-12-01（密钥空值通用纠正，其它十项沿v1）。关联：[CR-122](../PRD/CR-122-便携版子智能体与会话展示反馈.md)。状态：**v1已采用，十项正式代码已实现；核心验证通过，保留视觉差异与未验项**。
- 执行身份：本会话为跨 Feature 诊断／设计协调；仓库身份 `AI_Delelovelop`。正式实现须使用下表各自的唯一 Feature 身份，不借共享文件跨包编码。
- 现有技术：Tauri 2、Rust、React 18、TypeScript、Vite、SQLite。已有检查命令 `npm run build`（含 tsc）、`cargo check --manifest-path src-tauri/Cargo.toml --all-targets`、`cargo test --manifest-path src-tauri/Cargo.toml --lib`；已执行的具体过滤项、结果与最终构建见正式报告，不表示全库测试均已运行。

## 1. 根因链与代码位置

| 现象 | 证据路径 | 结论 |
| --- | --- | --- |
| Codex 路由组 499 | `subagent.rs::prepare_model` 把 agent_id 交给 `dispatch.rs::resolve_provider_config`；后者调用 `model_routing_gateway.rs::endpoint_for_session`。GatewayTarget 固定 managed_session=true；serve_with 的取消条件查 `!chat::is_running(session)` | 子代理注册在 subagent 自己的表中，未进入 chat::RUNNING；网关却按主会话模型检查 agent_id。因此首个上游尝试前就能误判停止。 |
| Claude 路由协议 | `platform_selections` 原样继承父 modelId；`model_routing.rs::parse_model_id` 检查 `::协议` 与 CLI 协议一致 | 父组候选 `::openai` 不是 Claude 应使用的候选；需把稳定 groupId 与当前协议选择区分。 |
| Grok unknown model | `run_cli_once` 把 run.model 原样传给 `chat::spawn_cli`；Grok 参数 `--model route-…::openai`；网关 serve_with 仅接受 POST，未提供模型目录接口 | 实际 CLI 返回 unknown model；目前只有设置上游地址，没有完整适配模型资格。需核实 Grok 模型目录／自定义模型契约后实现。不能把未查证的 GET 失败当唯一已确认机制。 |
| 已配 Anthropic 却不可用 | `model_route.rs::key_protocol`：空值继承 provider.protocol；`resolve_for_cli` 分别查端点与密钥 | 指定库组成员已有双协议端点与空协议密钥。旧 resolver 把空值误限 OpenAI，违反用户明确的通用规则；端点并未漏读，应修正共同资格而非要求重复配置密钥。 |
| 名称无意义 | `subagent.rs::task_summary` 找第一非空行后截 60 字，`sessionRuntime.ts::upsertSubagent` 直接作为 title | 缺少任务短名称字段，不能只改前端截断长度。 |
| 子对话风格不一致 | `SubagentPanel.tsx` 单独渲染 `chat-agent-ev` 时间线；主会话用 MessageList | 应统一呈现组件；事件适配也缺 toolCallId、messageId 和 thinking 等结构，不能只换 CSS。 |
| 双重调用记录 | platform_agent 同时写 tool_use/tool_result；ChatPanel 另造 role=subagent 卡片；MessageList::buildBlocks 只按 toolId 配对工具消息 | 是同一派发的两种投影，没有证据表明重复执行。应按身份合并投影，保留模型回放与原始工具审计。 |
| 其他 UI | ChatPanel 无条件输出 newButton；Workbench 输出“浏览器”文字按钮；App 默认 372；composer tools flex-wrap；StatsBar 三 foot；ExecutionProcess hasError；user 分支只有带文字 edit | 与用户第 5～9 项直接对应，都是需先照新稿实现的局部变更。 |

## 2. 路由与子进程方案

### 2.1 显式运行所有者，修复取消误判

网关生命周期用显式所有者表达，建议 `RouteOwner::ChatTurn{sessionId,turnId}` 与 `RouteOwner::CliSubagent{parentSessionId,agentId,generation}`。每个入口有独立取消信号与代次；真实 TCP 断开检查保持。

- 普通 CLI 会话仍随对应主轮生灭；子代理入口随自己的执行代次生灭，不能依赖它不存在的主会话 RUNNING 行。
- 子进程启动前取得该代次的运行许可；准备失败、进程结束、超时、单独停止或父停止时回收。不要在 prepare_model 阶段先查“已注册为 running”，造成新的启动竞态。
- send_message 续接产生新的运行代次，原生 CLI 线程及路由组的安全 pin 保持；旧代次的取消不能终止新代次，旧请求不能在续接后复活。
- 不采用 `managed_session=false` 的生产绕过方案；不把所有兄弟共用父网关当修复。两者会失去独立停止、pin 或代次保护。
- 验证须覆盖父在运行时子请求到上游、单子停止不伤兄弟、父停止回收、真实断开零后续尝试、首输出后不重放与超时回收。

### 2.2 稳定组身份与协议

继承父组且未显式指定子模型时：从已校验虚拟候选取得稳定 groupId，按 `cli_protocol` 重新选择同组协议候选，保留顺序／轮流／速度策略，再验证成员端点、密钥、模型、思考档位及上下文。不能只把字符串 `openai` 替换成 `anthropic` 就跳过资格校验。

优先级继续为：显式模型 → CLI 任务槽 → CLI 兜底 → 兜底为跟随时继承父模型。显式指定不兼容协议时准确拒绝，不默默换模型。组内没有合格成员时报告“组存在，但没有 Claude 可用的 Anthropic 成员”，列非秘密缺项；不回落组外。

### 2.3 Grok 模型适配

实施前只在隔离 profile／本地假上游核实 1.0.77 的模型目录与自定义模型要求。推荐让 CLI 可识别的模型条目绑定稳定路由组，再在网关内以绑定的组解析上游；如原生目录支持虚拟 ID，提供受认证的有界模型目录。若必须声明自定义模型，在该子代理 profile 内声明，并保证请求时恢复到路由绑定，不能固定第一个成员后绕过策略。

禁止直接将模型改成 Grok 内置名称并请求官方端点；禁止通过只测平台 OpenAI 客户端代替真实 Grok 启动。验证应证明实际 CLI 到本地网关、成员失败切换、流式结果回填、无额外外部请求、同实例续接或明确不支持。

### 2.4 配置诊断

内部诊断区分 endpoint_missing／endpoint_disabled／key_protocol_mismatch／key_disabled／model_out_of_scope／secret_unavailable，界面与返回给主代理的文本都说清 CLI、所需协议和缺项，不能返回秘密值或完整含凭证 URL。

2026-12-01 用户纠正：空密钥协议是通用，不继承供应商默认协议作为限制。将单值映射改为 key_supports_protocol(key, requested) 谓词，普通模型候选、CLI与路由组共用；Chat/Responses→openai，Anthropic→anthropic，未知显式值拒绝。供应商默认只影响选择偏好，Chat/Responses API 模式保持。空值不迁移、不重复插入密钥，不发送额外探测请求。负向提示只在显式限制、停用或范围不符时出现。设置密钥行与菜单显示“通用（不限制协议）”，供应商默认协议控件保留。探测空值可枚举已配置的两类端点，显式限制不跨协议。

执行范围、先设计后编码与验证矩阵见[通用密钥工作包](../Test/WORK-CR122-通用密钥纠正.md)。复用[DB-CR059](../DB/DB-CR059-模型配置与生图数据设计.md)，protocol 字段和存量空值不改；只修正其语义，不新增表或SQL迁移。

## 3. 任务名称、对话与合并事件契约

### 3.1 任务短名称

新参数 `taskName` 为可选兼容字段，主代理工具说明要求新调用提供“动词＋对象”的短名称（建议 2–40 字）；task 仍保留原完整自包含任务。不得追加隐藏模型调用产生名称。

旧参数缺字段时优先使用明确任务标签行中的目标；不能可靠识别则用“任务名称未提供”，展示完整 task。CLI 类型独立展示，三代理执行相同目标时允许同名，以 CLI／身份区分，不伪造不同任务。`taskName` 在下拉、卡片、面包屑同源，流式内容不得改名。

### 3.2 结构化事件适配

供给侧添加或保留：`parentToolCallId`、`agentId`、`generation`、`eventId/sequence`、`taskName`、`kind`、`messageId`、`toolCallId`、`toolName`、有界输入/输出、`isError/exitCode`、增量/完整标记。现有字符串字段兼容读取；既有数量和长度上限继续生效。

- 子对话将正文和思考投影为共享消息模型，工具调用/结果按子级 toolCallId 配对；异步乱序或缺侧记录不能用相邻位置硬配。
- 增量拼入同一消息，最终完整文本按身份替换/确认，不再输出重复“产出”全文。事件缺 ID 的旧记录显示有限能力的只读原文，不能编造已丢掉的思考、工具输入或配对关系。
- 原来“最近20条有相同文本就去重”不适合流式字符去重；同样的字符串可能是合法的两段内容。改用事件身份/序号；无法判断时不删除有意义的原文。
- MessageList 或抽取的共享消息组件增加只读呈现模式，保留 Markdown、表格、代码、思考和工具样式；无编辑/发送/重试执行动作，复制可用。主会话实例保持挂载。

### 3.3 单一“子智能体调用”卡片

`(parentSessionId,parentToolCallId)` 是一次派发的展示入口；成功返回后关联 `(agentId,generation)`，状态从“派发中”转为运行／完成／失败／停止。卡片展开包含 CLI、具体任务、结果摘要、查看对话、原始参数及结果。

- 派发启动前失败也保留卡片，不捏造运行记录；该失败不应增加真实已启动代理数量。
- 同名不同调用不得去重；wait/list/stop/send_message 是不同动作，不按工具名一刀隐藏，可以留在过程详情并指向相关代理。
- 原 tool_use/tool_result 仍用于持久化和模型回放；只合并 UI 投影，不删除协议消息、不重复计算 token。
- 刷新后无临时事件时用工具历史重建可知的派发信息；`async_launched` 只说明曾经发起，不能显示“当前运行中”或“已完成”。有 wait 结果只能作为历史时点快照，不承诺恢复实时详情。子代理完整持久化仍不在本次范围。

## 4. UI 工作包与文件责任

| 包／唯一 Feature | Story/AC | 正式实现责任文件 | 交付与依赖 |
| --- | --- | --- | --- |
| WP122-F014／FEAT-014 | STORY-128 CR122-01～04；STORY-024 CR122-01 | model_routing.rs、model_routing_gateway.rs、model_route.rs、dispatch.rs 中路由适配；对应隔离测试 | 运行所有者 API、协议重选、Grok 资格、诊断；先交契约再由 F025 接入 |
| WP122-F025／FEAT-025 | STORY-129 CR122-01～03 | subagent.rs、platform_agent.rs、API 子事件契约 | 运行代次、taskName、结构化子事件及 parentToolCallId；共享 dispatch 改动由 F014 负责 |
| WP122-F012／FEAT-012 | STORY-022 CR122-01～03；STORY-080 CR122-01～03 | SubagentPanel.tsx、sessionRuntime.ts 子事件部分、StatsBar.tsx、ChatPanel.tsx 子代理头部、MessageList 合并投影与只读适配、相关 CSS | 消费已固定事件；主/子共享组件与 F010 顺序集成，不同时写 MessageList |
| WP122-F010／FEAT-010 | STORY-047 CR122-01；STORY-062 CR122-01～02 | App.tsx 宽度默认、现有 pane 偏好读取、Composer/相关 CSS、MessageList 用户操作与过程摘要 | 默认520，长名称收缩，纯图标复制/编辑，去“有错误”；在 F012 后修改共享消息文件 |
| WP122-F021／FEAT-021 | STORY-071 CR122-01～02 | Workbench.tsx 头部操作、ChatPanel.tsx workbench newButton 条件及局部 CSS | 无新浏览器能力，仅头部入口；保护正在进行的 CR119 工作 |

执行记录：五Feature分别进入独立上下文实现，共享文件按释放标记串行接管；主协调没有跨Feature编写正式源码。实际writer与回交见WORK-CR122。

UI 采用 [UI-CR122-v1](../UI/文档/UI-CR122-子智能体与会话展示调整.md)，范围见 SC-122-01～10；每包实现前再次检查覆盖和有效 hash。缺源、可视稿未覆盖或与并行新稿冲突的部分不得直接编码。

## 5. 强制义务清单

| 编号 | 义务与来源 | 验证 |
| --- | --- | --- |
| O122-01 | 已获正式开发授权；按Feature分别登记文件、授权及源hash | diff 与工作包核对 |
| O122-02 | UI-SCROLL-001／[UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)；SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C` | 主/子消息、子列表、思考/命令输出、模型与 runtime 菜单、统计浮层、超高输入；初始、悬停、滚动、连续、停止700ms、嵌套隔离、草稿/选区动态成对证据 |
| O122-03 | [CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md) SHA-256 `16C9F4297FF0332051F4F754001C73E2FD90AE86AED98701725CC484E7C60C66` | 不切换宽度、禁滚或重绘输入；不使用隐藏滚动条测试参数 |
| O122-04 | 路由原 AC-04～07：保留历史、首输出后不重放、停止/断开、失效引用 | 实际 CLI＋本地合成上游；普通 CLI 与子代理都覆盖 |
| O122-05 | 端点/模型范围/权限保持；密钥空值按用户纠正为通用，显式协议才限制 | 非秘密元数据单元与负向检查；不用真实凭证作夹具 |
| O122-06 | 主子同样式、双布局同实例、事件正确配对、原始审计保持 | 同数据/视口/主题成对截图与流式乱序、重试/续接/历史降级检查 |
| O122-07 | 用户已有草稿、偏好、历史与其它代理未提交改动保护 | 修改前后指纹、局部 diff、偏好无覆盖；无法区分的旧宽度保留 |

## 6. 数据、验证与交付

本稿无数据库变更。复用 [DB-CR118](../DB/DB-CR118-模型路由组配置.md) 的稳定组引用及 [DB-CR069](../DB/DB-CR069-会话运行通道与派发记录.md) 的会话/工具消息；新增身份字段进入既有事件/消息 metadata，保持缺字段兼容。临时网关所有者与子事件不新增存储表；若实现发现需要新持久字段必须另登记 DB 变更。

正式验证分两层：先隔离真实 CLI 到本地假上游验证路由与停止语义；再取得对应授权后验证真实供应商。不会以空任务、绕过模型目录或平台自身回复代替三个 CLI 各自返回结果。

UI 验证沿同条件 1440×900、390×844，侧栏 320／372／520／620，浅／深及状态矩阵。构建与功能检查不能替代成对视觉。已有原型检查只代表设计资源，设计阶段结果见 [诊断/设计报告](../Test/REPORT-CR122-便携会话诊断与设计验证.md)，实际软件结果及未验范围见[正式报告](../Test/REPORT-CR122-正式开发与集成验证.md)。

当前不发布。后续部署时需另外记录新 exe hash、备份、数据保持检查和回退步骤；不得覆盖当前运行程序或借本稿授权真实配置变更。


## 7. 实现事实与交付状态（2026-12-01）

- F014最终接口以[路由契约](../Test/CR122-F014-接口契约.md)为准：子运行独立lease/cancel与代次，不依赖主chat::RUNNING；同稳定groupId按CLI协议重选；Grok受认证模型目录及受管profile绑定虚拟ID，MCP重写保留声明。
- F025事件以[最终v1契约](../Test/CR122-F025-contract.md)为准：生产终态status为done，内部AgentSnapshot可为completed；新增字段缺省兼容，taskName/fullTask分离。每代正文/思考沿既有20000字符总上限、800字符分块；不宣称无限保留。
- F012运行态与历史按调用ID/agentId/generation合并，V01列表布局与V02实时卡状态回填已修复；原始协议历史不改。F010默认520只变默认，不清内存手调宽度；F021开关保留原生网页及预览节点。
- 前端35/35、真实桌面三CLI20/20、原生保活/宽度4/4与嵌套滚动18/18通过；具体19AC、构建和风险见[正式开发报告](../Test/REPORT-CR122-正式开发与集成验证.md)。V03～05与T01～04尚未关闭，UI与整个CR保留验证中。
- 未修改UI-CR122-v1可视资源迎合软件；没有部署替换、真实密钥迁移、提交或推送。后续发布需核对工作区其他任务边界，不能直接把调试EXE当批准发布包。

## 8. v2纠正实际结果

空协议通用、显式限制和设置文案已实现，DB结构/存量值不变。7文件增量已冻结，单通用密钥真实三CLI/普通模型/负向29项、路由33项、供应商23项、设置11项及错误2项通过；设计10项及8组同条件成对证据已登记。全壳UK-V01和原CR122未验范围保留，详见[纠正验证报告](../Test/REPORT-CR122-通用密钥纠正验证.md)。未替换部署程序。
