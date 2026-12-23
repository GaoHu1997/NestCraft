# LLD-CR139：执行器目录与会话适配方案

> **2026-12-23 01:50 当前证据**：最新 gated OAuth refresh/CAS、schema 保守拒绝及宿主 core 已完成稳定源码定向回归；真实 rc1 → 正式 workbench broker binary → 宿主 core/gated transport → loopback MCP 的 allow/deny/stop 计数为 1/0/0，300 秒过期零上游通过。其 AppHandle/config resolver 是测试替代，不能证明生产配置投影、凭据隔离、桌面 UI 或完整 close 后代/原生绑定恢复。下文此前“待回归／真实 broker 未执行”保留检查点含义，当前结果以[最终复验](../Test/REPORT-CR139-v3-npm与平台配置验证.md#最终稳定源码复验2026-12-23-01300150当前结论)为准；普通 DSH 门禁不开放。

## 当前实现方案（v5，2026-12-09）

当前详细方案与身份／责任见 [WP-CR139-v3](WP-CR139-v3-Kimi与Antigravity-CLI.md)。新安装只执行官方 npm 生命周期，独立 prefix／代次和实际 bin／lock／版本核验，失败不切旧实例，lease 保护运行中的代次；旧 native 安装记录兼容回读。Node不足提示更新，既有合格运行时可复用，不新增直接下载渠道。

平台模型由 prepare_provider_with_tools 输出受管配置及精确回执预期；平台工具由 prepare_platform_tools 输出真实 ACP mcpServers、非空工具白名单、指纹及整轮审批桥。driver 在 new／load／resume 注入该服务器，prompt 前 activate，退出 finish。Kimi 三 API、model／thinking／default 以当前真实 npm 发行核验；MiMo／DSH 各按真实能力限制。项目 MCP、plugin、Skills 不能覆盖平台来源，未通过版本保留不可用原因。

数据库复用现有 cli_sdk、executor-sdk setting、cli.preferences.* 及会话绑定，无 SQL schema 迁移；旧记录新增可选字段默认兼容。ZCode／Antigravity退役 guard 在创建／切换／分叉／发送前明确拒绝，读历史不改。视觉只依据 UI-CR139-v3／UI-CR049-v1；验证必须注明真实 npm、合成模型／工具、假进程和组件 IPC 的各自边界。

## 2026-12-22 增量：MiMo 候选刷新与 DSH MCP 执行前门禁

### MiMo 候选刷新（已实现，定向验证）

成功的 `sdk_detect_one` 与 SDK 操作完成后，通过 `src/api/index.ts` 的统一 invoke 成功路径发送 `app:settings-changed`，已挂载的 `ChatPanel` 因而重新读取 `sdk_cli_candidates`。只读 SDK 查询不触发该通知；IPC 失败也不会通知。候选加载请求沿用 generation 防旧响应覆盖；SDK 或模型候选读取失败时保留各自上次成功快照，不用空数组误清除。该修复解决已确认的刷新缺口，但不能单独证明它是用户现场 MiMo 报错的唯一原因。

### DSH MCP broker（实现中；未通过完整验收）

现有 DSH 配置把平台 MCP 的真实 stdio command/env 或 HTTP URL/token 直接传给 CLI；`allowed_patterns` 不是实际 MCP `tools/call` 的执行拦截器。因此不能通过 UI 通知、ACP 工具事件后的拒绝、删除版本白名单或关闭/隐藏 MCP 来代替安全修复。DSH 普通会话候选继续保持关闭，直到执行前 broker 及真实发行验证通过。

目标路径（实现中，待端到端核验）：复用现有受管 workbench MCP stdio 进程作为 broker，而不是额外创建未受管 upstream 子进程。DSH 仅接收这个当前会话专属 workbench MCP 端点；DSH 的 `mcp_servers` 不再含用户 MCP 的原始 stdio command/env 或 HTTP URL/header。workbench 进程从平台受检工具目录生成 `mcp__nc-<server>__<tool>` 名称/schema，不把凭据复制给 DSH。`tools/list` 只返回会话启动时冻结、经平台策略过滤的工具清单。每个 `tools/call` 经已存在的受令牌保护 `CliApprovalBridge` 回宿主，父进程重新核对 session/turn/attempt/generation、服务器启用状态、配置指纹、工具名/schema 和当前权限；再使用普通会话的可审阅工具审批，只有精确匹配的单次 allow 才调用 `capabilities::mcp_call_tool_checked`。拒绝、未知工具、参数无法完整审阅、等待超时、取消、断线、审批宿主失效一律在 upstream 调用之前返回拒绝。审计至少区分请求/决策/上游结果阶段，按既有脱敏约束不保存 secret。

2026-12-23 实现与验证状态：宿主 Authority 与子进程消费同一份启动冻结目录；新增同名服务器、命令/URL/env/schema/认证状态或修订变化拒绝。单请求取消/EOF/心跳租约 watch 贯穿审批与 upstream；复用 `platform_operation`，异常标 unknown 并拦截重放。`McpDispatchGate` 覆盖 stdio 启动/初始化/最终 claim、HTTP 凭据前/初始化/最终 claim 以及 OAuth refresh token POST 前；凭据预发送 gate 拒绝不把共享授权标 expired，refresh 状态提交按 authStatus+credentialRef CAS。宿主/transport/审批/journal 早期定向快照曾实际通过；后来又增加 gated refresh/CAS 与真实发行 broker 集成测试，最终源码回归尚未重跑。锁定 DSH `0.2.0-rc.1` 无 MCP 两轮合同已隔离实跑 1/1，但不验证 MCP。真实 DSH broker allow/deny/stop 仍待执行；普通会话继续关闭。首期仅 stdio / HTTP；SSE、不可解释 schema fail-closed。UI 资源/布局/滚动未改；原审批 UI 与 UI-SCROLL-001 正式桌面证据仍未验证。

首期不透明转发 MCP resources、resource templates 或 prompts；未实现的 MCP 方法明确拒绝/不声明。会话 close、取消、权限撤销和 DSH 崩溃必须取消 pending 审批，排空正在处理的 broker 请求后才结算状态；不确定是否已执行时维持原绑定阻断，不自动重发。原始 upstream 配置与凭据由宿主独占，broker 仅暴露本机、会话限定且不可跨会话复用的通道/能力。宿主与 transport 负向合同已在 2026-12-23 定向执行（见上文），但真实锁定 DSH 发行协议行为仍未执行。2026-12-22 真实 DSH 0.2.0-rc.1 隔离测试编译通过，测试 exe 在测试函数开始前因 Windows `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND` 退出；2026-12-23 已用 `NESTCRAFT_TEST_MANIFEST=1` 解除 Rust 测试宿主阻断，但未重跑真实 DSH，因此不把编译成功或宿主合成测试计入发行验收。

公开参考实现中的可复用共性为：代理位于 MCP client 与 upstream 之间、调用前审批、超时关闭、审计和独立验证；其透明 resources/prompts、同用户进程可访问性及上游配置模式不作为本项目默认。来源及许可仅在本地参考索引记录。

<details><summary>历史方案及验证记录（与现行冲突的清单、PE、登录条款已失效）</summary>


> 2026-12-09最新：用户「那就不考虑 Antigravity」，取消该目标，移除其界面与候选占位；ZCode退役执行、历史保留，新增Kimi官方npm。现行安装操作统一npm，模型及工具全部采用平台配置。

> **现行纠正（2026-12-09）**：用户明确「怎么是 exe codex 等现在应该是通过 npm 安装的把，所有的模型/工具都需要使用 平台的」。统一npm安装／版本／更新／卸载，CLI模型、凭据引用、路由与工具授权只使用平台；不保留直接下载PE作为新安装渠道，不引入Google账号或独立模型工具源。Kimi官方npm已实查存在；Antigravity官方npm尚未找到，CLI平台通用模型／工具未核实，相关接入保持未就绪，不用第三方wrapper或SDK冒充CLI。此前v3直接PE和Google登录方案已被本纠正替代，保留为历史分析。移除ZCode及Kimi的已明确部分继续正式开发。


> 2026-12-09 现行增量 v4：按用户「同意，授权编码」统一 SDK 安装→CLI 配置→普通会话，安装／配置旧限制由 [WP-CR139-v2](WP-CR139-v2-统一安装配置与运行.md) 替代，协议、安全与历史证据继续保留。

- 版本 v3，2026-12-04。承接 v2 独立评审结论，补充固定源协议核查、数据设计与原型准入。用户已授权正式开发。独立后端按分包准入推进，受影响的软件界面等待原型视觉验证。
- 范围：[CR-139](../PRD/CR-139-新增CLI执行器与会话适配方案.md)；验收单源：[STORY-174](../Plan/Story/STORY-174-新增执行器目录与实例就绪.md)、[STORY-175](../Plan/Story/STORY-175-新增执行器能力与配置适配.md)、[STORY-176](../Plan/Story/STORY-176-新增执行器普通会话适配.md)。
- 目标：在现有设置与普通会话链路引入 MiMo Code、ZCode、DSH，统一平台事件与能力合同，保留各原生协议差异。
- 静态证据、固定版本与比较详见 [RESEARCH-032](../调研/RESEARCH-032-新增执行器集成机制与项目差距.md)。本方案描述本项目机制，不复制参考实现。

## 1. 方案选择

| 执行器 | 首期控制通道 | 启动建议／版本证据 | 恢复 | 认证与关键限制 |
| --- | --- | --- | --- | --- |
| MiMo Code | ACP stdio | `mimo acp --cwd <workspace>`。固定源码 0.1.18，安装二进制另测 | 按已核验版本选 load，重播归历史 | 官方终端登录。used/size 为上下文占用，cost 为累计值，result tokens 覆盖待核。abort 后可能仍返回 end_turn |
| ZCode | 专属 app-server stdio | 固定源码与旧宿主已证实 `app-server` 经 stdin/stdout 通信，后者启动 `node <entry.cjs> app-server`。发行包是否要求或接受 `--stdio` 由隔离探针确认 | 显式 create/resume/subscribe，按入口版本核验后选用单一协议合同 | 独立于 ACP 与 Codex。反向审批和提问须核验，不能默认以 yolo 启动或把 send ACK 视作轮次完成 |
| DSH | ACP stdio | `dsh --profile acp`，核心固定版 `@deepseek-ai/dsh@0.2.2-rc.5` 为候选测试基线 | resume，不调用不支持的 load；保留平台投影 | Node≥24.9.0；transport auth 不证明模型 auth；一次 allow/reject；SDK 通道缺单会话 cancel，首期不采用 |

备选通道只有在首选不能满足确认范围且完成新设计／验证时才启用。不在一次发送失败后悄悄切到不同认证、权限或恢复语义的通道。协议版本不兼容返回 `unsupportedProtocol`，保留历史与草稿。

## 2. 现状、复用与变更边界

可信目录与 SDK 状态主入口在 [sdk.rs](../../src-tauri/src/commands/sdk.rs#L15)，设置为 [SettingsSdk.tsx](../../src/modules/settings/SettingsSdk.tsx#L27)。统一资格在 [model_route.rs](../../src-tauri/src/commands/model_route.rs#L23)，配置由 [dispatch.rs](../../src-tauri/src/commands/dispatch.rs#L427) 生成，发送与审批由 [chat.rs](../../src-tauri/src/commands/chat.rs#L898) 管理。复用 [grok.rs](../../src-tauri/src/commands/grok.rs#L234) 的 ACP 经验、[chat_binding.rs](../../src-tauri/src/commands/chat_binding.rs#L40) 的兼容键与 CAS、现有消息及统计投影。

待改的根因是执行器事实分散在目录、模型筛选、权限、启动和其他执行入口的硬编码中，而非少了三个卡片。方案把支持事实集中于后端可信 descriptor＋adapter capabilities，前端只渲染投影；资格、启动和发送前复核消费同一修订。

首期不会修改任务调度、编排与评审执行策略。它们必须消费显式 `supportedSurfaces`；新 ID 在这些入口保持不可选、直接调用也拒绝，不通过未知分支误落旧适配器。

## 3. 目录、实例与就绪合同

以下为计划合同，非现有接口：

```ts
type ExecutorDescriptor = {
  id: 'claude'|'codex'|'grok'|'mimo'|'zcode'|'dsh';
  displayName: string;
  installChannels: InstallChannel[]; // managedNpm / manualOfficial
  binaryCandidates: string[];       // bin 与 id 不再假定相等
  adapterKey: string;
  supportedSurfaces: ('ordinaryChat'|'subagent'|'task'|'review')[];
  testedVersionRanges: VersionEvidence[];
};
type ExecutorReadiness = {
  instanceId: string; executorId: string; revision: number;
  install: 'missing'|'detected'|'invalid';
  adapter: 'unsupported'|'unverified'|'verified';
  auth: 'unknown'|'required'|'ready';
  provider: 'unknown'|'unconfigured'|'ready';
  reasonCodes: string[]; checkedAt?: string;
};
```

目录由代码内可信常量及适配器生成 IPC 投影，不接受远端任意安装命令或前端拼接 argv。每个实例绑定规范化绝对入口、入口 hash、版本、OS/arch、profile、配置 scope。Windows `.cmd`／exe／Node entry 分开生成进程参数，不串接 shell 命令；含空格路径覆盖，后台进程隐藏窗口。只接受用户指定可执行文件／受管包，不加载任意 JS 插件作为适配器。

`可用于会话` 必须满足 enabled＋入口可启动＋版本受支持＋ordinaryChat adapter 合同通过＋原生权限可兑现＋当前所选模型认证和资格有效。诊断把本机事实与能力证据分开。`--version` 不创建 session，连接检查分为 initialize-only 和显式沙箱 session probe；后者记录可能写入历史的副作用。

MiMo／ZCode 首期官方手动安装，平台只检测／选择路径／开官方说明，不执行远程 shell 一键脚本，不显示不可兑现的更新卸载按钮。DSH 用固定核心包安装，版本清单分稳定／预发布，不将 rc 自动混进现有十稳定版本列表；核心负责同版子包，不分别 @latest。只有平台拥有的安装能卸载，卸载不删除用户 home、登录和历史。

沿用缓存先上屏、逐项刷新、安装单实例互斥、任务取消／重试、最后五条操作记录和失败保留最后成功值。更新前阻止覆盖运行中的受管实例；如采用并存版本，已运行进程继续绑定旧入口，完成后再切新默认。

## 4. 能力、模型、权限与配置

### 4.1 三层能力交集

`effectiveCapabilities = 受支持版本静态上限 ∩ 握手声明 ∩ 本项目已实现并验证的宿主能力`。

字段至少有：model selection、effort/config options、permissions、questions、attachments、MCP transports、skills、native resume（含 replay 语义）、cancel、subagents、usage coverage、fs/terminal reverse RPC、ordinaryChat/task/review 适用面。每字段记录 supported／unsupported／unverified、来源和版本。未验证项不成为可选功能；不得使用“未知默认双协议”或“所有非 Claude 都是 OpenAI”回退。

控制协议（ACP／ZCode RPC）与模型 API 协议（Anthropic Messages／Chat Completions／Responses）分开。模型资格仍由现有路由服务权威判定，再交目标适配器确认支持；不支持 Responses 的目标不能因存在 `/v1` 就通过。保留原路由组稳定身份、端点、通用密钥范围与模型模态，不复制模型库。

MiMo 与 DSH 模型／effort 优先使用原生返回选项；ZCode 使用 exact model rule 与已保存 providerRules。下发后等待目标确认，失败或静默回退时阻断 prompt，禁止重复 BUG-044。服务端原生目录与平台供应商引用无法一一绑定时，记录 `unmappedNativeModel`，让用户明确配置对应关系；不能按展示名猜测。

### 4.2 权限与认证

首期只提供逐目标验证过的模式及真实审批响应，不预设三目标拥有五档。平台统一中文名称只作呈现，须附对应语义；`plan` 仅有工具策略时不得称 OS 只读隔离，DSH 无 modes 时不制造 mode 下拉。没有 fail-closed 审批链路的组合不能发送。

审批 key 由 instanceId＋platformSessionId＋turnId＋attemptId＋generation＋nativeRequestId 组成。允许一次／拒绝映射到原生 optionId；空 options、参数过大／不可完整审阅、身份不匹配、未知 method、超时或已停止一律失败关闭。原生用户问题必须真实 UI 往返或返回明确 unsupported；不得自动替用户选择。当前非平台审批固定路由 Grok 的行为改为按 adapter 路由，原三 CLI 保持合同回归。

MiMo 首期由用户自行执行官方 `mimo auth login` 后重试；不通过 ACP authenticate 假装登录，不导入其他 CLI token。DSH 本地 ACP auth 与 provider auth 分开。ZCode providerRules 写入受管配置路径，明确 `ZCODE_BASE_URL` 不是模型 baseURL，apiKey 不写未承诺的 `${ENV}` 占位替换。

运行快照只含 secretRef／受保护配置引用，日志脱敏。原生 home/profile 不能随意整体替换而导致登录失效；配置叠层与数据目录对各目标做合同测试，只有平台创建的临时文件可回收。兼容键包含认证主体／profile 的非敏感指纹，认证或 scope 改变使绑定待核验。

### 4.3 MCP、Skills 与其他工具

MCP stdio／HTTP／SSE、Skill、浏览器、附件分别验，不由“支持 ACP”一项推断。DSH ACP 明确无 client fs/terminal/elicitation，宿主不能宣告这些能力；ZCode 未实现的反向方法返回 unsupported，避免挂起。MCP 注入若用户选了目标不支持的 transport，预检阻断并说明，不静默遗漏。工作台内置工具通过现有受管 MCP 暴露，依旧做平台 session scope 校验。

## 5. 协议适配与会话状态机

### 5.1 最小协议公共层

计划在 FEAT-011 抽取 ACP JSON-RPC framing、请求关联、帧大小、stderr drain、超时／取消和 pending 生命周期；保留 Grok、MiMo、DSH 各品牌初始化、auth、配置和事件 adapter。ZCode 有独立 envelope（包括该版本不带 jsonrpc 字段）、反向方法表与版本握手，禁止通过给 ACP 换 method 名接入。

最小 adapter 合同：`probe`、`prepare`、`startOrResume`、`configure`、`prompt`、`respond`、`cancel`、`close`、`normalizeEvent`。运行实例独占连接，首期每个普通平台 session 一个原生进程／连接，不共享多个平台会话；每 session 限一轮 in-flight。无需为三个目标引入全局插件框架或独立服务。

**ZCode 首期合同候选**按固定源码及已有兼容调用分两级。优先固定发行版上的兼容链，保留独立的 V4 验证项。发行包若只支持 V4，则齐套验证 create/resume/subscribe/send/stop 及审批投影后才开放。

| 环节 | 静态可确认的兼容形状 | 实施要求 |
| --- | --- | --- |
| 传输 | UTF-8 NDJSON。已有宿主用省略 `jsonrpc` 的请求 envelope，正向请求 ID 为数字，反向 ID 为字符串，通知无 ID。 | 保持原 ID 类型独立关联，持续 drain stderr。`initialize` 与 `--stdio` 参数按实际发行包确认，不借用 ACP 握手。 |
| 新建／恢复 | `session/create {workspace:{workspacePath,workspaceKey},mode}`，`session/resume {sessionId,workspace}`，返回会话快照。 | 延续相同工作区和数据范围。恢复告警出现时先核对模型及工作区，保留草稿，不探测式重发。 |
| 订阅／提交 | `session/subscribe {sessionId,deliveryKind:'desktop-continuous',includeSnapshot:false,afterSeq?}` 返回 `sessionId/eventSeq/events/snapshot?`。`session/send {sessionId,content}` 返回 `accepted/sessionId/stateRevision`。 | 发请求前登记并订阅。允许实时事件先于 ACK，按同一 deliveryKind 维护游标。 |
| 流与终态 | `session/event` 中按 `sessionId/turnId/seq` 关联，`model.streaming` 区分正文／思考／工具参数，`tool.updated` 按 `toolCallId` 更新。 | 核实发行包 `turn.completed/failed/cancelled` 形状、用量范围、迟到帧。`session/stop` 的 `{}` 只确认收到停止调用，后续轮次与静止另证。 |
| 反向请求 | 工具可核对 `options[].response`。`session/requestRuntimePreferences` 有 `runtime-materialization` 和 `user-execution` 两种 scope。兼容错误 `-32601/-32020` 默认开启自动答问。 | 两种 scope 都按已证字段答复，明确关闭 `askUserQuestionAutoResolutionEnabled`。不能证明该设置生效时不开放运行。提问的显式回答、拒绝、过期、退出分别补证。 |

V4 已有 `v4/command` 停止调用的证据，完整方法和事件投影仍待锁版。兼容订阅、V4 投影和 V4 停止栅栏不混用。固定安装载体验证版本、入口指纹、参数、反向请求、订阅顺序和终态后，才由包 11 选择单一合同开通聊天。见 [RESEARCH-032 §10](../调研/RESEARCH-032-新增执行器集成机制与项目差距.md#10-目标自身接口zcode)。

```text
预检 → 启动/握手 → 新建或恢复 → 模型/权限确认 → 发送 → 运行
                                     运行 ↔ 待审批/待用户输入
                                     运行 → 成功 / 失败
                                     运行 → 请求停止 → 已确认取消 / 已退出 / 状态未知
```

输入 ACK 只标 admitted。成功需有效目标终态与 pending 工具／审批收敛。进程崩溃、断线和不支持 method 走相应错误。stop intent 优先于 MiMo 固定 end_turn。DSH 正常结算等待仍在运行的管理后代和更新排空，停止操作按 §5.3 的会话静止条件判定。

### 5.2 统一事件

计划保留现有事件类型，增加或规范共有 envelope：`schemaVersion, instanceId, sessionId, turnId, attemptId, generation, nativeEventId?, nativeMessageId?, toolCallId?, phase(replay|live), sequence?, emittedAt, payload`。适配器分清 message delta／snapshot、tool pending／running／terminal、approval、question、usage、done/error，未知原生字段只入脱敏诊断，不直接渲染为完成。

同一 native message/tool 稳定 ID 做 upsert，避免工具参数帧与生命周期两张卡；replay 与 live 合流以原生身份／恢复映射去重，缺少稳定 ID 时采用适配器可验证的恢复边界，不能只按文本 hash 合并两条内容相同的真实消息。重复和乱序不得重复累计 token、创建通知或覆盖已封闭轮次。

### 5.3 恢复与停止

原生引用复用现有 `nativeThreadRef`、compatibilityKey、grantRevision、bindingRevision 和 CAS。兼容键至少包括 executor、adapter 兼容代次、入口版本、transport、配置／认证主体指纹、cwd/workspace 和 scope。首轮收到稳定原生身份即在当前轮约束下登记；不能等正常 done 才登记而再次触发首轮停止丢绑定。

- MiMo load：进入 replay，保留平台消息并按身份合并；完成后重新配置用户当前确认的模型／权限，才接受新 prompt。
- DSH resume：不期待 replay，不清平台投影；不调用 load；失败明确拒绝，不静默 fresh。
- ZCode resume：用当前锁定 wire schema、原数据目录与 cwd，订阅先建立再发 prompt；恢复的历史会话不能恢复外部 shell／浏览器副作用。
- 不支持或不兼容恢复：保持原历史与草稿，沿用现行会话连续性设计说明影响；需要新线程时必须明确标记 fresh，不伪造 nativeResumed。
- cancel：标记停止意图，失效 pending 审批，先调用原生 cancel／stop。有限等待超时后按所有权回收独占连接／进程树。缺少目标确认时记 `terminationUnconfirmed` 并阻止同绑定续发，直到完成隔离与重新核验。
- DSH 停止分为“当前活动已取消”和“会话已静止”。先发送 `session/cancel` 通知。有活动轮次时，限时观察原 `session/prompt` 的终态。随后对同一会话请求 `session/close`。如果只能断开独占连接，需要固定版本的证据确认断开触发了等效清理。迟到的子任务消息可能在关闭前唤醒工作，因此只有后代清理、更新排空和持久化收敛都有证据，才显示已停止。保留原生 ID，用户下一次发送时显式 resume。证据不足时保持 `terminationUnconfirmed`。[ACP 取消协议](https://agentclientprotocol.com/protocol/prompt-turn#cancellation)
- 提交结果不确定：若 DSH 的 prompt 已写出，随后收到 RPC 错误、断线或结果持久化错误，且缺少输入未入队的证据，将 `submissionUnknown`／`possiblyQueued` 与原生绑定持久登记并阻止自动重发、手动重试或在同一绑定发送下一条消息。先使会话静止，再通过经过验证的原生回执或日志核对是否入队、是否执行。close 完成只证明此时会话静止，不能据此假定队列已清。无法核对或清除时隔离绑定，保留历史与草稿，用户明确选择新线程和是否重发前展示旧输入可能已执行、可能产生重复操作或费用。禁止对旧绑定自动 resume。进程重启后仍执行此限制。
- 正常退出应用时关闭已拥有的会话。Windows 进程树用 Job Object 或等效机制验证回收，持久化受管启动代次、入口指纹、启动时间和应用所有权证据。宿主崩溃／重启时核对所有权及目标结果，单凭 PID 或本地进程消失不能确认原轮已停止，也不能强杀外部进程。证据不足的轮次继续隔离，等待后续核验。
- close：DSH 按声明关闭 session 并 drain，MiMo／ZCode 按各版本支持执行；关闭视图不等于 close。停止与关闭不能删除历史或已确认 native ref。
- 任何迟到回调核对 turn／attempt／generation／授权修订，旧代只归档不改变新轮、审批或绑定。

### 5.4 用量与呈现

token 记录 scope、kind（增量／快照）、原生消息身份、覆盖范围和来源。MiMo used/size 映射上下文，result usage 初始按“结果上报的助手消息”记录，覆盖标为部分／未知。只有多模型步骤的合同证明完整聚合，或能按稳定消息身份覆盖并去重全部步骤，才标完整单轮。session cost 取最后累计快照。DSH 语义输出的逐 token TTFT/TPS 保持未知，ZCode 只显示实际报告范围。缺失保持 null/unknown，未接价格时费用未知。

复用现有闭合步骤统计和 liveStats，不把消息、工具、ACK、done 数当模型步骤，不把同一原生子任务在 replay／live 计两次。首期无新执行器平台子代理入口；若目标自身产生子代理事件，只在确有身份与关系时展示，未知保持未知，不因此开放平台 spawn。

## 6. 数据、兼容与回退

现有 [DB-FEAT-001](../DB/DB-FEAT-001-知识授权与工作台数据设计.md) 的 CLI／session／绑定机制可复用；实际表见 [db.rs](../../src-tauri/src/db.rs#L230)。现有 id 自由 TEXT，可 INSERT OR IGNORE 新行，不能重建表、重置 enabled 或改旧会话 cliId。

计划只新增版本化设置记录：`executor.instance.<id>.v1`（入口、平台、版本、profile、安装所有权）、`executor.capability.<id>.v1`（adapter／protocol／证据版本、checkedAt、声明能力与 reasonCodes）。认证状态只存可失效提示，不存 token；能力缓存不能作为发送时认证有效的权威。写入经现有设置仓库，读取先校验 schema，未知版本忽略缓存并重新检测。

普通消息在现有 `message.metaJson` 增加 `executorEventV1`，保持原有搜索与回读。仅持久化规范化的消息、工具、用量和终态投影。现有 upsert 有整值覆盖路径，实施时按字段保存既有键与未知键。详情见 [DB-CR139 §1](../DB/DB-CR139-外部执行器轮次与提交保护.md#1-消息投影与轮次身份)。

DSH 发送保护采用窄表 `dsh_turn_delivery_v1`，使用同一 SQLite 库和已有消息／轮次账本。既有轮次表用于终态且直接影响会话视图，保留其结算含义。先将 `pending` 和本轮用户消息同事务持久化，再写出 prompt。已提交、已静止分别入账。任何遗留未解决状态在重启后拦截恢复与发送，解除需证据与事务成功。数据约束与回退见 [DB-CR139](../DB/DB-CR139-外部执行器轮次与提交保护.md)。

新记录仅追加，旧版本读取仍可展示既有历史；回退先禁用新执行器的新发送、等待／明确停止本平台进程、保留历史与受保护 native refs，关闭新目录行而不删用户数据。数据库备份遵循 SQLite backup／停写及 WAL 规则，不运行中只复制主库。受管配置采用临时文件＋原子替换，不覆盖用户原配置；临时目录保留 manifest 后按所有权清理。

## 7. UI 场景、设计继承与工作包义务

UI-CR139-v1 已接入唯一公开原型入口，覆盖下列设计场景。**新设计待浏览器实查，暂未达到软件界面开发准入。** 适用页面、资源指纹与实际检查分别见 [UI-CR139-v1](../UI/文档/UI-CR139-新增执行器与会话设计.md)、[设计资源索引](../UI/文档/设计资源索引.html#cr138) 与 [REPORT-CR139](../Test/REPORT-CR139-新增执行器设计验证.md)。

| 场景 ID | 受影响组件与状态 | 继承／准入 |
| --- | --- | --- |
| SC-139-01 | SDK tab 三新卡：未安装／手动安装／检测中／版本未知／错误路径／可更新／预发布／禁用 | UI-CR085-v1 折叠卡、合并动作、版本选择；手动渠道不出现虚假卸载 |
| SC-139-02 | CLI tab 配置：模型／effort／权限／路径与 profile、未保存／保存／取消／认证缺失／版本不支持 | UI-CR099-v2；字段按能力，不加旧难度／任务类型；诊断放展开区，普通卡片不堆协议术语 |
| SC-139-03 | SDK 任务日志：空／运行／成功／失败／取消／并发拒绝／关闭重开 | UI-CR085-v1 最近五条与脱敏日志，缓存先展示、失败保留 |
| SC-139-04 | AI runtime 菜单与模型／思考／权限：有效／失效／空模型／未认证／运行锁定 | UI-CR130-v1；新会话仍默认平台，现有会话保留快照；不新增顶层开关 |
| SC-139-05 | 消息／工具／审批／提问：等待、允许一次／拒绝、过期、目标退出、未知反向方法 | 现有阅读列、思考折叠、工具详情和原生审批卡；不得自动允许 |
| SC-139-06 | 首轮停止、停止结果不确定、输入可能入队、新线程重发确认、恢复 replay／无 replay、恢复失败、终态错误与旧历史 | 使用 [UI-BUG024-v1](../UI/文档/UI-BUG024-会话连续性.md) 的连续性规则与 [UI-CR127-v2](../UI/文档/UI-CR127-失败提示样式评审.md) 的中性终态。原线程被阻断时显示对应原因和可用操作 |
| SC-139-07 | token、上下文、累计费、缺失/部分、子任务身份未知 | 现有统计菜单；未知不写零，不新增虚假性能排名 |
| SC-139-08 | 浅深、1440×900／1280×720／390×844，超高与嵌套、输入焦点／光标／选区 | 全部适用状态成对设计／软件验证；保留用户栏宽与快照 |

**UI-SCROLL-001**：已读取 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md) 与 [CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)。本次读取规范 SHA-256 `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`；正式实施重读并核 hash，不能沿用未知旧指纹。设置正文、长卡、版本／日志、runtime／模型／权限菜单、消息／工具详情分别验证：静止隐藏、实际滚动仅目标显示、连续重置、700ms 停止隐藏、hover/focus 不唤醒、嵌套隔离、不变宽、不失输入草稿／选区。禁止 hide-scrollbars、测试专用隐藏样式或静态截图代验。跨文档／原生编辑器限制单独登记，不自动豁免。

总览当前登记为评审候选。完成浏览器实查后更新各 Story 的采用版本、适用授权与具体验证证据。软件对照使用同主题、视口、缩放、数据与状态并保留成对证据。

## 8. 分 Feature 工作包与依赖

| 包 | 责任边界／拟修改位置 | 先后与完成门槛 |
| --- | --- | --- |
| WP-139-15／FEAT-015 | sdk.rs、models.rs 的目录/状态 DTO、SettingsSdk、sdkTaskTracker；目录 projection 的单一维护人 | 先冻结 descriptor/IPC v1；只交付目录、安装就绪 UI 与离线检测，默认不开放未经验证 adapter |
| WP-139-14／FEAT-014 | model_route、dispatch、modelCapacity、cliCapabilities、模型/权限选择与受管配置；不改聊天运行权威 | 依赖目录 v1；生成 capability/config/launch snapshot 合同，原三 CLI 同源回归；UI 设计先行 |
| WP-139-11／FEAT-011 | chat、grok/ACP transport、新品牌 adapters、chat_binding/recovery、sessionRuntime、MessageList/ModelPicker 运行消费 | 依赖前两包受检产物；先假进程合同，再 MiMo、ZCode、DSH 逐个真实隔离验证；共享 ModelPicker 接口由包14冻结，包11只消费 |

一个正式执行会话只实现一个 Feature。共享文件由责任包提交接口，依赖包重新读取受检版本。三 Story 的优先级 P1，按“目录合同 → 能力配置 → 普通会话”推进。27 条验收标准、修改范围、输入产物和检查点见 [工作包清单](WP-CR139-单特性执行与验收清单.md)。

## 9. 验证矩阵与发布门槛

| 层级 | 必做内容 | 通过判据 |
| --- | --- | --- |
| 文档与方案 | 编号、父子双向、链接、版本、证据与未知边界；多代理审查 | 无未解决的方案阻断项；不替代软件验收 |
| 无模型协议夹具 | stdout/stderr、超长/坏帧、ID类型、握手、模型拒绝、反向未知请求、重复乱序、退出、取消。ZCode 加测 send ACK 前的事件、stop ACK 后缺终态，以及偏好请求触发兼容错误 | 三目标分别合同通过。ZCode 不将 ACK 当成功或静止，且无法验证关闭自动答问时阻断运行 |
| 安装与配置 | 真实 Windows 入口、空格路径、Node requirement、hash、固定版、认证缺失、坏 profile、MCP transport | 每目标真实版本与渠道可追溯；失败不损坏原配置/历史 |
| 普通会话 | 新建／多轮、思考／工具、允许／拒绝／过期、模型不回退、恢复、首轮停止后续发、切会话后台回写 | 每个开放功能均有真实进程与隔离工作区证据。声明且宿主实现的提问真实往返，DSH 无 elicitation 时禁用入口且意外请求返回 unsupported |
| 生命周期与副作用 | DSH cancel 后迟到子任务／停放输入、close 后 resume、已入队但 RPC 失败、后续 wake、重启后发送阻断。另测退出、崩溃、进程树、撤权、升级 | 关闭时真实工作和后代收敛。已入队但未确认的原绑定在重启后仍拦截发送，无法核对时需要用户显式新线程决策。无跨会话审批或未管理后台执行 |
| 数据与统计 | replay 去重、DSH 无 replay、MiMo 至少两步工具循环与逐消息账本对比、累计费用、部分／缺失、schema 回读与回退 | 历史无丢失。MiMo 覆盖证据不足时显示部分／未知，账本不重复累计 |
| 旧能力回归 | Claude/Codex/Grok、平台默认、模型路由、原生恢复和权限同源；其他入口白名单 | 新目标未自动开放子代理/任务/评审，三旧 CLI 合同保持 |
| UI | SC-139-01～08、UI-SCROLL-001、成对动态证据、输入保持 | 有效设计版本与软件版本一致，无未关闭视觉差异 |

真实模型验证前使用演示仓库、受管测试账号和明确费用边界，不读取生产／个人数据。真实凭据不足时保持对应能力未验证／不可开放，可继续离线合同与其他目标，不用模型自评替代证据。

现有软件构建命令为 `npm run build`（tsc＋vite）与 `cargo check --manifest-path src-tauri/Cargo.toml`。Cargo 定向测试过滤器按正式实现确定。UI-CR139-v1 已执行设计静态与夹具检查。正式实现和验证以各 Story 的实际记录为准。

## 10. 未决事项与后续准入

1. 2026-12-04 用户回复「授权开发」，覆盖 SDK／CLI 和普通会话三包。MiMo／ZCode 官方手动安装，DSH 以显式预发布渠道验证。
2. UI-CR139-v1 已制作，登记为新设计待检查。须补齐浏览器交互、主题／宽窄和滚动证据，才可进入软件界面开发。
3. 实际发行二进制、Windows wire schema、模型身份映射和受管配置隔离须合同与沙箱 probe 核验。ZCode 已有兼容静态合同候选，发行版参数、完整 V4 对照及显式提问回包仍待验证。
4. 数据增量已形成设计。临时 SQLite 迁移、消息回读、跨进程争用、重启及 DSH 队列实测纳入包 11 的验证门槛。
5. DSH 预发布版本是否进入首期验证按推荐“显式预发布通道”处理，未验证不进可用候选。

以上是开发准入前待完成工作，允许方案评审判断路线合理，不允许把它们标成已实现、真实兼容或已验收。

</details>
