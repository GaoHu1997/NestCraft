# RESEARCH-032：新增执行器集成机制与项目差距

- 日期：2026-12-04，Asia/Shanghai；负责人：主代理，三个只读调研子智能体。
- 项目基线：`d18da4bb522b3d2055150b88818f5f785e15b482`；独立分支 `codex/provider-integration-research`。
- 工作层级：调研与方案。未安装目标执行器、运行参考软件、读取个人凭证或调用付费 API；没有真实端到端兼容性、速度或成本结论。
- 关联：[CR-139](../PRD/CR-139-新增CLI执行器与会话适配方案.md)、[实现方案](../LLD/LLD-CR139-执行器目录与会话适配方案.md)。证据等级：源码存在、文档声明、静态推论、待实测分别标注。

## 1. 结论与身份边界

不能把用户提到的三个宿主理解为“都已通过统一 SDK 集成三个目标”。生产源码显示它们采用不同路线：TUI 与 hooks、ACP、专属 app-server、本地 HTTP/WebSocket 宿主，以及模型 API 预设。

本方案将 `XiaomiMiMo 模型供应商` 与 `MiMo Code 执行器` 分开；`ZCode` 指 CLI runtime，而非沿用其外观的消息 CSS；`DSH` 指 DeepSeek Harness 引擎而非桌面壳、插件或统计 schema 名称。这些是按现存仓库定位的调研对象，后续安装版本必须再次核验，不按名字推断协议兼容。

| 参考宿主／目标 | XiaomiMiMo／MiMo Code | ZCode | DSH |
| --- | --- | --- | --- |
| T3 Code | 本次固定版生产适配源码未发现专属 MiMo Code 驱动；测试中的模型名字不证明驱动存在 | 本次固定版生产适配源码未发现专属 ZCode 驱动 | 官方文档明确举例 `dsh --profile acp`，通过通用本地 ACP agent 接入；另有探测历史隔离 |
| Orca | `mimo` TUI＋OpenCode 家族状态插件；MiMo 启动就绪没有单独验证 | `zcode`／`zcode-cli` TUI、生命周期 hooks、历史只读投影 | `dsh-tui`＋`dsh`，TUI 生命周期 hooks；恢复需固定 backend 和 cwd |
| CC GUI | 供应商预设，通过 Claude／Codex 兼容 API 使用 XiaomiMiMo；未发现独立 MiMo Code 驱动 | 长寿命 `zcode app-server` stdio 专属 RPC | `dsh web` 的 HTTP／WebSocket 双向 mux 宿主，带协议及认证协商 |

“未发现”仅针对下表本地固定版本及已查生产代码范围，不代表全历史或未来版本绝对不存在。通用 ACP 支持也不能推导任意目标已经兼容。

## 2. 版本、来源与核验边界

| 来源 | 本地实读固定提交 | 日期／许可 | 远端 2026-12-04 核对 |
| --- | --- | --- | --- |
| [T3 Code](https://github.com/pingdotgg/t3code) | `cdfb3c434c756c6f8173a4056677febd83012849` | 2026-12-02；MIT，T3 Tools Inc. | `6035509917319d443e958be66074feea052dc727`；只读取该 SHA 的 `docs/user/providers-acp.md`，HTTP 200 |
| [Orca](https://github.com/stablyai/orca) | `f016984b4805d948330fb20ae9fb436a7e774c90` | 2026-11-19；MIT，Lovecast Inc. | `a19649df212fea90b5dbc4080b908b9ca66daf07`；只读取该 SHA 的 `src/shared/agent-launch/catalog/tui-agent-config.ts`，HTTP 200 |
| [CC GUI](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui) | `f41b63a56974ea01c2d78cd69adc4d26660434b2` | 2026-11-16；MIT，zhukunpenglinyutong | `9f5029dc65605f53e76039692c49345947affc8b`；只读取该 SHA 的 `ai-bridge/services/zcode/persistent-zcode-service.js`，HTTP 200 |

远端 SHA 来自调研子智能体实际 `git ls-remote`；关键文件抽查不代表最新全仓审阅。源码只保存在本地忽略的参考资源目录，索引与许可证随该目录管理；正式方案不引用该本地目录。本次不复制参考源码、品牌图形或字体，未来复制前重新核对许可与归属。

## 3. T3 Code：ACP 宿主能力与探测副作用

固定版本证据：

- [providers-acp.md:3](https://github.com/pingdotgg/t3code/blob/cdfb3c434c756c6f8173a4056677febd83012849/docs/user/providers-acp.md#L3)：官方 Registry 或本地 ACP 命令，优先协商 v2 preview，否则 v1。
- [providers-acp.md:10](https://github.com/pingdotgg/t3code/blob/cdfb3c434c756c6f8173a4056677febd83012849/docs/user/providers-acp.md#L10)：DSH 示例 `dsh --profile acp`，命令与参数数组不经过 shell expansion。
- 同文件 14–32 行：宿主管理安装目录、提供时校验 SHA-256；认证由 agent 声明，凭证留在原生 store；模型／配置选项／slash commands 实时报告；原生历史导入取决于能力。账号变化停止相应运行线程并保留历史。
- [probe.ts:486](https://github.com/pingdotgg/t3code/blob/cdfb3c434c756c6f8173a4056677febd83012849/packages/provider-acp-registry/src/server/probe.ts#L486)：DSH 的 `session/new` 即持久化会话且不声明 `session/delete`，探测以临时 profile patch 改写 `session-persistence-jsonl` root、禁用 projection cache。
- [adapter.ts:969](https://github.com/pingdotgg/t3code/blob/cdfb3c434c756c6f8173a4056677febd83012849/packages/provider-acp/src/server/adapter.ts#L969)：interrupt、resume、steering、审批、问题、子代理、模型切换分项建模，须由具体 agent 握手进一步收窄。

项目采用：可执行文件与字面参数分离、能力由版本及握手确定；版本检测与创建原生会话的探测分离；ACP 不支持原生 rewind 时，不把注入历史的新线程标成原线程恢复。

## 4. Orca：TUI 管理不等于完整结构化会话接口

| 机制 | 固定源码证据 | 适用判断 |
| --- | --- | --- |
| MiMo TUI | [tui-agent-config.ts:118](https://github.com/stablyai/orca/blob/f016984b4805d948330fb20ae9fb436a7e774c90/src/shared/agent-launch/catalog/tui-agent-config.ts#L118) | `mimo`、flag-prompt；注释说明就绪信号按同家族对齐但 MiMo 未独立验证 |
| MiMo 状态插件 | [hook-service.ts:94](https://github.com/stablyai/orca/blob/f016984b4805d948330fb20ae9fb436a7e774c90/src/main/mimo/hook-service.ts#L94) | `MIMOCODE_CONFIG_DIR` 叠层；`MIMOCODE_HOME` 会改变认证与历史位置；mirroring／manifest 保留用户原配置 |
| DSH TUI | [tui-agent-config.ts:303](https://github.com/stablyai/orca/blob/f016984b4805d948330fb20ae9fb436a7e774c90/src/shared/agent-launch/catalog/tui-agent-config.ts#L303) | 检测 `dsh-tui`（别名 dst）且要求 dsh；启动 `dsh-tui .`，composer 就绪后注入；Enter 重试最多 30 秒 |
| ZCode TUI | [tui-agent-config.ts:317](https://github.com/stablyai/orca/blob/f016984b4805d948330fb20ae9fb436a7e774c90/src/shared/agent-launch/catalog/tui-agent-config.ts#L317) | 检测 zcode，前台可能 zcode-cli；位置参数是子命令，`-p` 是 headless，TUI 要等真实输入框 |
| 模式分层检测 | [zcode-missing-tui.ts:1](https://github.com/stablyai/orca/blob/f016984b4805d948330fb20ae9fb436a7e774c90/src/shared/agent-launch/installation/zcode-missing-tui.ts#L1) | version／doctor／headless 成功仍可能缺 `@zcode/tui`，不能把“已装”当“当前模式可用” |
| 原生恢复 argv | [agent-resume-argv.ts:54](https://github.com/stablyai/orca/blob/f016984b4805d948330fb20ae9fb436a7e774c90/src/shared/agent-launch/startup/agent-resume-argv.ts#L54) | MiMo `--session`；ZCode `--resume`；DSH `dsh-tui --backend=dsh --resume`，保持 cwd；这些是 TUI 恢复，不能直接当本项目 RPC 恢复契约 |
| hooks | [zcode/hook-settings.ts:19](https://github.com/stablyai/orca/blob/f016984b4805d948330fb20ae9fb436a7e774c90/src/main/zcode/hook-settings.ts#L19)、[dsh/hook-settings.ts:15](https://github.com/stablyai/orca/blob/f016984b4805d948330fb20ae9fb436a7e774c90/src/main/dsh/hook-settings.ts#L15) | 逐目标限定事件集合；不能复制全部 Claude hook 名称 |

Orca 从 `.zcode/cli/db/db.sqlite` 读取 transcript 是历史投影，其证据在 `src/main/native-chat/transcript-history/opencode/transcript-opencode-database.ts:19`。本项目优先原生接口，不写入第三方数据库，不为状态监控引入 TUI 字符识别、自动敲 Enter 和 hooks 三套权威。

## 5. CC GUI：三个目标对应三种路线

### 5.1 XiaomiMiMo 模型 API

[provider.ts:470](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/blob/f41b63a56974ea01c2d78cd69adc4d26660434b2/webview/src/types/provider.ts#L470) 的 Codex 预设为 `https://api.xiaomimimo.com/v1`，token plan 为 `https://token-plan-cn.xiaomimimo.com/v1`；[同文件:613](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/blob/f41b63a56974ea01c2d78cd69adc4d26660434b2/webview/src/types/provider.ts#L613) 的 Claude 预设使用 `/anthropic`。

这是兼容接口预设，不证明所有 Responses／Chat Completions／Anthropic 特性均可互换。本地默认 `mimo-v2.5-pro` 只代表该版本的预设；本项目不写死最新模型、上下文、价格或思考等级，不恢复已取消的内置供应商自动播种。

### 5.2 ZCode app-server

- [zcode-appserver-client.js:1](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/blob/f41b63a56974ea01c2d78cd69adc4d26660434b2/ai-bridge/services/zcode/zcode-appserver-client.js#L1)：`node <zcode.cjs> app-server`，UTF-8 JSON lines；该版本 envelope **不带 `jsonrpc` 字段**。请求 ID 为数字，反向请求可能是 `server-N`；必须持续 drain stderr，且所有反向请求都应回包。
- [zcode-config.js:53](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/blob/f41b63a56974ea01c2d78cd69adc4d26660434b2/ai-bridge/services/zcode/zcode-config.js#L53)：显式 CLI 路径优先，再检测平台安装资源 `resources/glm/zcode.cjs`。实际适配必须校验路径与版本，不能硬编码个人机器目录。
- [persistent-zcode-service.js:332](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/blob/f41b63a56974ea01c2d78cd69adc4d26660434b2/ai-bridge/services/zcode/persistent-zcode-service.js#L332)：create／resume／subscribe／send，以及模型与 thought level 配置。
- [zcode-event-normalizer.js:1](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/blob/f41b63a56974ea01c2d78cd69adc4d26660434b2/ai-bridge/services/zcode/zcode-event-normalizer.js#L1)：按 toolCallId 合并 `model.streaming` 参数与 `tool.updated` 执行状态，区分正文、思考、工具、用量及轮终态。
- [persistent-zcode-service.js:413](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/blob/f41b63a56974ea01c2d78cd69adc4d26660434b2/ai-bridge/services/zcode/persistent-zcode-service.js#L413)：先 v4 stop 再回退 session/stop，2 秒无终态时合成 UI 结算。本项目不将本地合成终态当作目标已停止的证据。

必须避开的行为：同服务 155 行自动 decline `interaction/requestUserInput`，191 行在 build/edit/yolo 自动 allow，甚至 options 为空也 allow。新远端抽查仍有这些行为。项目必须桥接真实审批／提问，未知方法返回 unsupported，options 无法映射时拒绝，不能把自动允许抄进适配器。

### 5.3 DSH 本地宿主

- [supervisor.js:50](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/blob/f41b63a56974ea01c2d78cd69adc4d26660434b2/ai-bridge/services/dsh/supervisor.js#L50)：loopback、默认端口 3080，自启／接管所有权分开。
- [negotiate.js:1](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/blob/f41b63a56974ea01c2d78cd69adc4d26660434b2/ai-bridge/services/dsh/negotiate.js#L1)：通过 host.describe 的 200/401/404 区分旧 endpoint、新 endpoint 和认证；新协议使用 browser cookie／双向 mux。
- 自启可兑换一次性 launch URL；接管可能读 signing secret 生成 cookie。本项目首期不采用接管现有宿主／读取 signing secret 路线，选独占 ACP 子进程。
- [message-service.js:84](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/blob/f41b63a56974ea01c2d78cd69adc4d26660434b2/ai-bridge/services/dsh/message-service.js#L84)：创建 workspace 并绑定 session，恢复也复检 workspace；446 行按 session 所属过滤主机级审批与问题，回复带实时 clientId。
- [cancel-service.js:1](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/blob/f41b63a56974ea01c2d78cd69adc4d26660434b2/ai-bridge/services/dsh/cancel-service.js#L1)：先向现有宿主 session.cancel，再结束发送桥。Windows 强杀桥不代表宿主已停。
- [events.js:158](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/blob/f41b63a56974ea01c2d78cd69adc4d26660434b2/ai-bridge/services/dsh/events.js#L158)：uncached input／output／cached 分开；字段缺失不能换成实测零费用。

## 6. 本项目真实差距

以下路径为项目基线源码，不是计划已实现：

| 触点 | 现状证据 | 必要调整 |
| --- | --- | --- |
| 目录、安装与版本 | [sdk.rs:15](../../src-tauri/src/commands/sdk.rs#L15)、[SettingsSdk.tsx:27](../../src/modules/settings/SettingsSdk.tsx#L27) | 双端三项硬编码；统一 npm 安装不适用于所有新目标。改为可信目录、渠道、bin／入口显式映射 |
| 候选 | [sdk.rs:541](../../src-tauri/src/commands/sdk.rs#L541) | 只判已安装且 enabled；需再判适配器、模式、认证、版本和能力就绪 |
| 资格冲突 | [model_route.rs:23](../../src-tauri/src/commands/model_route.rs#L23)、[modelCapacity.ts:63](../../src/modules/settings/modelCapacity.ts#L63)、[SettingsSdk.tsx:257](../../src/modules/settings/SettingsSdk.tsx#L257) | 后端未知拒绝，部分前端未知放双协议／非 Claude 按 OpenAI；需服务端事实同源 |
| 配置与 MCP | [dispatch.rs:427](../../src-tauri/src/commands/dispatch.rs#L427)、[dispatch.rs:866](../../src-tauri/src/commands/dispatch.rs#L866) | 各 CLI 独立 env/home/配置；未知分支不能静默跳过 MCP/Skill 后仍声称完整支持 |
| 权限、启动、审批 | [chat.rs:1591](../../src-tauri/src/commands/chat.rs#L1591)、[chat.rs:2130](../../src-tauri/src/commands/chat.rs#L2130)、[cliCapabilities.ts:8](../../src/modules/settings/cliCapabilities.ts#L8) | 三 CLI 白名单；非平台审批目前转 Grok answer；需按 adapter＋运行身份路由 |
| ACP 复用点 | [grok.rs:234](../../src-tauri/src/commands/grok.rs#L234) | 有 initialize/new/prompt、模型确认、审批和 update。只抽 framing/request map/cancel；认证、模型扩展、恢复、fs/terminal 由目标分别处理 |
| 恢复绑定 | [chat_binding.rs:40](../../src-tauri/src/commands/chat_binding.rs#L40)、[chat_binding.rs:89](../../src-tauri/src/commands/chat_binding.rs#L89) | 仅 Claude/Codex 原生恢复；复用兼容键与 CAS，不能以 sessionId 存在推断持久恢复 |
| 停止与历史 | [chat.rs:898](../../src-tauri/src/commands/chat.rs#L898)、[chat.rs:2399](../../src-tauri/src/commands/chat.rs#L2399) | 需区分协议确认、直接子进程退出、后台执行状态未知；迟到事件只归档 |
| 统计 | [chat_stats.rs:7](../../src-tauri/src/commands/chat_stats.rs#L7)、[sessionStats.ts:2](../../src/modules/chat/sessionStats.ts#L2) | dsh.* 是统计 schema 名，不是已接入 DSH；稳定闭合步骤去重，缺项保持未知 |
| 其他执行入口 | [subagent.rs:98](../../src-tauri/src/commands/subagent.rs#L98)、[platform_agent.rs:773](../../src-tauri/src/commands/platform_agent.rs#L773)、[execution.rs:3604](../../src-tauri/src/commands/execution.rs#L3604) | 子代理、受管执行、编排和无工具评审另有白名单；首期明确不开放，不能目录一加就自动透出 |
| 数据 | [db.rs:230](../../src-tauri/src/db.rs#L230)、[db.rs:271](../../src-tauri/src/db.rs#L271)、[db.rs:755](../../src-tauri/src/db.rs#L755) | id 是自由 TEXT，无三值 CHECK；可追加目录行。握手快照另存版本化设置，不能混入 installState；原会话不重写 |

## 7. 接入选择与风险

| 目标 | 方案候选 | 选择依据与风险 |
| --- | --- | --- |
| MiMo Code | 首期采用 ACP，源码证据见 §9。HTTP／SDK 为备选 | 精确发行版本、Windows、权限和恢复待实测。源码包为 private，首期按官方手动安装渠道检测 |
| ZCode | 专属 app-server；TUI 只作对照 | 结构化身份、审批和历史更适合现有消息 UI；协议版本及反向方法需白名单、模型确认和拒绝语义实测 |
| DSH | 独占 `dsh --profile acp`；web 作为后续备选 | 减少宿主 cookie/secret/接管/端口所有权面；ACP 对当前安装的 profile、模型、权限、恢复、工具能力仍须握手验证 |
| XiaomiMiMo API | 复用现有供应商配置及真实协议资格 | 不自动创建预置供应商、不写死模型；不能用 `/v1` 字样推断 Responses 完整兼容 |

## 8. 尚未验证的事实

目标 CLI 的本机安装渠道、Windows 可运行性、当前版本协议协商、真实认证、原生恢复、MCP/Skills/浏览器、权限执行边界、真实 token/缓存/价格和取消进程树均未实测。方案评审只判断研究与设计是否足以推进后续设计／验证；不解除正式开发前 UI 设计和授权门槛。

## 9. 目标自身接口：MiMo Code

固定提交 [a2ad358ac6612a567240e143124b32978f31ebd6](https://github.com/XiaomiMiMo/MiMo-Code/tree/a2ad358ac6612a567240e143124b32978f31ebd6)，日期 2026-11-30。2026-12-04 远端 HEAD `08a2313edb71171d2a3c2aba4ecd3286b1ebb372`，只抽查关键 ACP raw 文件与本地接口一致。MIT，Xiaomi Corporation 与 opencode 归属同时保留。

以下路径相对于上述固定提交，可由该 tree 导航复核：

| 证据 | 源码事实 | 方案影响 |
| --- | --- | --- |
| `README.md:45`、`:47`；`packages/cli/package.json:3`、`:21` | 官方 macOS/Linux shell、Windows PowerShell 安装器；bin 为 mimo；源码包 @mimo-ai/cli 0.1.18 标记 private:true | 不推荐凭包名执行 npm 全局安装；首期手动官方安装＋路径检测，托管下载另行核 hash／平台渠道 |
| `packages/cli/src/cli/cmd/acp.ts:13`、`:16`、`:57` | `mimo acp --cwd <cwd>`，内部 HTTP shim，ACP SDK ndJsonStream | 首选 ACP stdio，不把内部 shim 公开成平台共享服务 |
| `packages/cli/src/acp/agent.ts:494`、`:518`、`:527` | initialize，声明 load、fork/list/resume 等 | 必须按目标声明及实测进一步收窄，不默认把 fork 开进项目子代理 |
| 同文件 `:580` | load 重播原生消息，并恢复最后用户消息的模型／agent | replay 阶段不能再计 live 用量、发通知或重复工具执行；恢复后必须重新确认当前模型配置 |
| 同文件 `:146`、`:199` | once／always／reject；permission 请求异常或非 selected 均拒绝 | 首期桥接允许一次／拒绝，持久 always 尚无平台规则归属时不透出 |
| 同文件 `:456`、`:475`、`:1048` | assistant chunk、thought chunk、tool_call | 能映射现有消息组件，不必增加独立终端模拟聊天 |
| 同文件 `:1214`、`:1236`、`:1246` | 模型 variant、mode、config option | 按模型与服务端选项声明映射，不通用猜 effort |
| 同文件 `:541` | ACP authenticate 抛出 Authentication not implemented；可终端执行 mimo auth login | 不能把 authenticate RPC 成功当登录；首期引导用户自行官方终端登录后重试，受管交互登录另做设计 |
| 同文件 `:78`、`:1384`、`:1411` | usage_update.used 为末次 assistant input＋cache.read，size 为 context limit，cost 为 session 累计 USD。prompt result 的 buildUsage 读取 `response.data.info` 中一个 AssistantMessage 的 tokens | 分别记录上下文、结果上报范围与累计费用。跨步骤覆盖未经核验时将结果 token 标为部分／未知，累计费用按快照更新 |
| 同文件 `:1466`、`:1415`、`:1438`、`:1461` | cancel 调 session.abort，多个返回分支 stopReason 固定 end_turn | 保存平台 cancel intent，不能看到 end_turn 就把停止轮改成正常完成；须真实停止续发验证 |

**文档冲突**：同提交 `src/acp/README.md:112` 仍声称无流式、工具进度、mode 和历史恢复，与实读 agent.ts 冲突。采用源码能力作为静态观察，最终以精确版本握手和合同测试为准，不能用旧 README 下结论。

可选 SDK 是 `@mimo-ai/sdk` 0.1.18（`packages/sdk/package.json:3`）。`packages/sdk/src/v2/server.ts:24` 的 createOpencodeServer 启动 `mimo serve`，默认 loopback:4096，使用 MIMOCODE_CONFIG_CONTENT；生成接口提供 abort/messages/prompt/promptAsync/event subscribe。首期选择 ACP，避免额外 Node bridge 或 HTTP 端口；不否认 SDK 存在，也不把 SDK 等同另一个可执行器。

供应商边界：`packages/cli/src/provider/xiaomi-family.ts:6–34` 将 token-plan-cn/ams/sgp 与 api.xiaomimimo.com 分开 credential provider id；legacy API alias 特意不匹配 OAuth refresh token。MiMo Code 登录态不等于本平台已有 Xiaomi API Key，禁止自动搬运凭据。

## 10. 目标自身接口：ZCode

固定提交 [a4b4445141eb7d3b3e99eada9292775383bfc44e](https://github.com/zai-org/ZCode/tree/a4b4445141eb7d3b3e99eada9292775383bfc44e)，2026-11-23；2026-12-04 远端 HEAD 与其一致。Apache-2.0；未来移植须保留适用 LICENSE／NOTICE。

| 证据（相对固定 tree） | 事实与约束 |
| --- | --- |
| `README.md:91`、`:116`、`:179`、`:198`；`apps/zcode-cli/packages/cli/package.json:2` | 统一命令 zcode；Windows 命令定位、发行包与 SHA-256；workspace 包 @zcode/cli private:true。根应用版本不等实际 CLI 版本；须记录 --version、doctor --json 与入口 hash |
| `apps/zcode-cli/packages/cli/src/run.ts:261`、`:291`、`:682`；`packages/bootstrap/src/zcode-protocol/ai-sdk-warning-logger.ts:17`（后一路径以 apps/zcode-cli 为前缀） | app-server／agent-server 通过 stdin/stdout 传输 ZCode Protocol，stdout 只承载协议 NDJSON。已核验的旧宿主以 `app-server` 子命令启动，未带 `--stdio`。新版 Windows 发行包是否支持或要求该参数仍待实测 |
| `apps/zcode-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts:1348`、`:1504`、`:2279`、`:2310`、`:2369`、`:3027`、`:3915` | create/resume；已有 active prompt 拒绝；send accepted 是输入 ACK，非模型完成；stop 与 permission broker |
| `packages/services/src/zcode-agent/zcodeTaskServiceAdapter.ts:2254` | 宿主将 session/stop 映射到 v4 stop，保持 goal-pause barrier。客户端需锁 wire schema，不混用版本方法 |
| `apps/zcode-cli/docs/usage/02-cli-reference.md:7`、`:22`、`:27`、`:37` | headless 为 --prompt／--cwd／--mode／--json 或 stream-json，result 是最后帧；不支持杜撰 --print、--model、--settings、--max-turns、--allowed-tools、--permission-mode |
| `apps/zcode-cli/docs/usage/05-permissions.md:3`、`:30` | --prompt 默认 yolo；无审批客户端时 ask 工具失败。plan 是工具策略，非 OS 只读沙箱 |
| `apps/zcode-cli/docs/usage/03-config.md:7`、`:14`、`:21`、`:57`、`:72` | personal providerRules 与运行配置分开；ZCODE_DATA_BASE_DIR／ZCODE_PERSONAL_PROVIDER_CONFIG_FILE；api.type 分 chat-completions/responses/anthropic；不承诺 apiKey env 替换；ZCODE_BASE_URL 不是模型 API 地址 |
| `apps/zcode-cli/docs/usage/06-sessions.md:3`、`:25`、`:31` | 持久 sessionId＋相同目录/cwd；不直接读写原 SQLite；usage 缺失非零、范围不等整账号；外部 shell/browser 不随历史恢复 |

首选独立 ZCodeDriver，使用其原生 app-server，**不是 Codex app-server，也不是 ACP**。headless 仅受限备选，不能为“先跑通”启用默认 yolo。exact model rule 决定思考档位。Browser Use 有独立插件／Chrome 依赖；Computer Use 开源占位不代表完整桌面控制可用。

兼容方法复核见 [server-operations.ts](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/apps/zcode-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts#L2239) 与 [zcode-appserver-client.js](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/blob/f41b63a56974ea01c2d78cd69adc4d26660434b2/ai-bridge/services/zcode/zcode-appserver-client.js#L4)。`accepted` 是输入回执，事件可能先到。`session/stop` 返回空对象后仍需观察轮次终态。新版的 [运行偏好处理](https://github.com/zai-org/ZCode/blob/a4b4445141eb7d3b3e99eada9292775383bfc44e/apps/zcode-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts#L3677) 对两种 scope 兼容旧宿主，收到 `-32601/-32020` 时会开启自动答问。宿主必须验证显式关闭能够兑现。公开 V4 方法全套、手工提问回包和 Windows 可执行入口还未锁版。

## 11. 目标自身接口：DSH

官方固定提交 [841f76d3c51966375ebed9b25512ebce4ac02079](https://github.com/deepseek-ai/deepseek-harness/tree/841f76d3c51966375ebed9b25512ebce4ac02079)。npm 核心公开版本 `@deepseek-ai/dsh@0.2.2-rc.5`，bin dsh→lib/bin.js，Node≥24.9.0；属于预发布通道。单独 `@deepseek-ai/dsh-acp-app@latest` 仍是旧 alpha，不允许逐子包安装 latest 拼装。采用核心固定版本的同版依赖解析。

调研子智能体核验 npm 同版 tarball integrity 为 `sha512-cNbp12tLYLUTXaVli7zwwMjzmmEVCD1PRldg4oKtXM4+lFYckcaliMS2PU/FoThB4iAN/fKOSID0nrtRZU4Gjw==`。官方 GitHub 树 API 匿名限流后改用固定 SHA raw 和公开 tarball 内存读取。主代理从固定提交读取并保存了[引擎 LICENSE](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/LICENSE#L1)，MIT，Copyright 2026 DeepSeek。以上为静态验证。

- [ACP contract](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/acp/acp/README.md#L64) 与 [profile](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/bundle/acp-app/README.md#L27)：`dsh --profile acp`，ACP v1，new/list/resume/close，模型与 reasoning_effort config，prompt/cancel。
- 每 session 一次 in-flight prompt。正常结算等待活动中的 root、managed descendants 和更新排空，闲置后代的停放输入不阻塞。官方 ACP 合同第 78 行说明，cancel 只停止当时的根活动，迟到后代消息仍可唤醒工作。平台终态须等待 `session/close` 完成后代清理与持久化收敛，并保留原生 ID。
- 同合同第 82 行说明，prompt 返回失败时，输入可能仍在持久队列，后续发送可把它唤醒。错误后的继续发送须先核对是否入队。无法确定时持久隔离绑定，并由用户决定是否用新线程重发。
- **resume 恢复上下文但不 replay；session/load 不支持**。平台保留自己的消息投影，不能复用 MiMo load 流程。
- 只发布 committed semantic message/thought/tool/context usage，无 raw provider deltas／retry attempts，不承诺逐 token TTFT/TPS。
- 审批为一次 allow/reject；无 fork、delete、additional directories、modes、commands、plans、terminal、client filesystem、elicitation；不能在 UI 套五档权限或原生用户问题入口。
- authenticate 成功仅表明本地 transport 无需认证，模型凭据仍由 profile/base 管理。image 按 attachment store＋exact model 动态声明；支持 stdio/HTTP MCP，不支持 SSE MCP。

SDK 是真实 `@deepseek-ai/dsh-sdk-client`，`DeepSeekHarness`／`HarnessClient`，通过 `dsh --profile sdk` 的 NDJSON RPC；[SDK protocol](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/sdk/protocol/README.md#L30)、[server](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/sdk/server/README.md)、[client](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/sdk/client/README.md) 说明：

1. resumeSession 失败拒绝，不自动新建替代；外部 shell/browser 不恢复。
2. approvalRequests＋onRequest 负责真实审批，无 responder fail closed；onUserQuestion 无 handler 返回 NO_PROVIDER。
3. 同版本 SDK server **没有 per-session close 或 prompt-cancel**，RPC timeout 不取消真实工作，杀进程会影响同进程所有 session。
4. prompt receipt 仅是 inbox admission，不等未来 answer/turn end；高层 run 收集 activity interval，最后 root assistant 不保证严格 prompt 因果对应。
5. sdk-minimal 默认 danger-full-access 且移除约束，不作为项目默认 profile。

因此首期选 ACP。SDK 的用户问题等额外能力要单独工作包设计，不能静默从 ACP 降级成语义不同的 SDK 通道。Windows 包声明不代替真实安装、UTF-8、空格路径、审批与停止恢复实测。
