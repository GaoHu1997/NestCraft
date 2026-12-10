# WP-CR139-v3：移除 ZCode，新增 Kimi，统一 npm 与平台配置

2026-12-09，当前正式开发工作包。用户先明确「同意，授权编码」，再要求撤下 ZCode、增加 Kimi，统一 npm 安装与平台模型／工具，最后明确「那就不考虑 Antigravity」。Antigravity 为取消项，没有设置、候选或不可用占位。历史文件名保留链接兼容，不代表继续实现该目标。

## 当前范围与执行身份

- 活跃目录：Claude Code、Codex、Grok CLI、MiMo Code、DSH、Kimi Code。前三项保留原 npm 行为；新增／修正的三个目标也由官方 npm 包完成版本查询、安装、更新和卸载。
- npm 包：`@mimo-ai/cli`、`@deepseek-ai/dsh`、`@moonshot-ai/kimi-code`。Kimi 锁定初次受检版 2.9.1，DSH 初次受检预发布版 0.2.2-rc.5。npm 包自身的合法安装脚本及原生载体属于 npm 生命周期，不另设直接 exe 下载入口。
- ZCode 与 Antigravity 新安装／创建／切换／发送均明确拒绝。保留旧配置、历史消息和绑定，不迁移为其他 CLI；独立 message-zcode 样式与版权不属于移除对象。
- 模型、端点、密钥引用、思考、路由与权限取平台。MCP、工具和 Skills 只经平台启用项、作用域与既有审批桥提供，不能加载 CLI 自带或本地项目的另一套配置。
- 主代理只协调、设计与集成验证。各 Feature 由既有独立执行上下文实现，保护大量未提交工作，不恢复全文件、不暂存、不提交、不发布、不替换便携版。

| 执行包／代理 | 身份与验收标准 | 允许正式写入 | 验证义务 |
| --- | --- | --- | --- |
| v3-15／wp139_sdk | com.agentworkbench.app＋FEAT-015；STORY-174 AC-01～09 | sdk.rs、sdk/、安装 DTO、SettingsSdk SDK／目录窄段 | 真实 npm 生命周期、入口版本、取消／失败／所有权、lease、旧记录回读、无退役目录 |
| v3-14／wp139_caps_resume | com.agentworkbench.app＋FEAT-014；STORY-175 AC-01～10 | executor_capabilities、dispatch/external_config、模型接口、SettingsSdk CLI 窄段 | 平台模型三 API／思考／权限、配置隔离、平台 MCP／Skills／审批、不回落原生工具 |
| v3-11／wp139_chat_resume | com.agentworkbench.app＋FEAT-011；STORY-176 AC-01～12 | external_chat、chat/binding、必要候选窄段 | Kimi ACP、精确配置回执、真实 npm 模型与 MCP 闭环、退役保护、恢复／取消／审批 |

## 方案与冻结接口

SDK 在应用拥有的 npm prefix 中创建独立代次，真实 npm 安装精确版本，核对包、bin、lock 与运行入口。入口版本实际可执行、记录及所有权校验通过后才发布成功。失败／取消不切换旧实例；正在使用的代次由 lease 保护。旧 MiMo native 和 DSH 记录继续回读，新安装不调用旧直接下载模块。Node 不足明确失败，允许复用已经存在且校验合格的运行时；不改系统 PATH、不另装系统 Git。

配置由 `prepare_platform_tools(app, session_id, project_id, permission, channel, abort)` 提供 `mcp_servers`、`allowed_patterns`、`fingerprint` 和整轮 `CliApprovalBridge` guard。不能持 DB guard 调用。`prepare_provider_with_tools(selection, root, session_id, permission, app, allowed_patterns)` 提供受管配置、进程环境和 `expected_model/effort/mode`。`DriverSpec.mcp_servers` 在 new/load/resume 中传实际平台服务器；工具指纹参与 binding；prompt 前 activate，进程结束后 finish。配置、工具或回执无法符合平台约束时不发送，保留草稿与历史。

Kimi：`kimi acp`；`KIMI_CODE_HOME/config.toml` 包含平台 provider，`api_key_env` 引用进程密钥；模型别名与实际上游 ID 分离。ACP 配置项为 model／thinking／mode，manual 模式的 wire id 为 default。原生工具只允许平台 MCP 非空白名单；无工具使用不匹配哨兵，避免空列表开启所有工具。必须阻止本地项目同名 MCP、plugin、Skills 覆盖。Windows 缺 Git Bash 明确报错，不擅自安装。

数据库复用 cli_sdk、setting_default 的 executor-sdk 记录、cli.preferences.* 和现有 binding；无 SQL schema 变更。旧记录新增可选字段采用 serde default。配置不落明文密钥。发布与回退仅记录说明，本轮不执行发布。

## 计划与当前进度

1. 范围／授权及 UI-v3 已登记；设计首轮 52 项通过、31 图。Node 前置说明正在按 npm 方案更新并复验。
2. 三独立包正实现 SDK、配置与会话链路，平台 tools 接口已冻结。退役保护和 Kimi driver 已落地；发行门禁须等真实 npm 平台闭环证据后开放。
3. 主代理的生产组件49项通过、27图（合成IPC）；首次快照任务锁根因已修复，软件安装／失败／所有权／动态滚动通过，目录顺序与工具来源视觉差异仍收口。
4. 之后运行同源后端合同、TypeScript、Vite、cargo check 与最终审查，同步正式报告与 Story。未验证项保持未验证，不把旧 PE 探针算当前 npm 通过。

环境未提供 update_plan 工具，使用本节维护多步计划。基线 HEAD 2cea63e877a9407a0317f4d313b1d8e1c0c96fb2。文件通信以 docs/tmp/cr139-v3-*-go.md 与 status.md 为准。

## UI-SCROLL-001

读取 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md) `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`、[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md) `16c9f4297ff0332051f4f754001c73e2fd90ae86aed98701725cc484e7c60c66`。设计与软件分别覆盖设置正文、长卡诊断、实际溢出的日志／模型菜单和路径输入；初始透明、真实滚动、连续、700ms 后隐藏、嵌套隔离、焦点与草稿／光标／选区保持。对照宽／窄、浅／深和缺认证／失败。无溢出不制造滚动，原生弹出菜单由系统绘制单独记验。只改候选身份的聊天区域继续沿用当前消息／菜单滚动实现，不能据同名容器代替成对动态验证。

## 官方标识增量（2026-12-09）

用户要求 SDK／CLI 显示官方标识，延续本轮正式编码授权。工作按官方来源核对、可操作设计与图审、正式资源接入、设置及会话检查推进。环境没有 update_plan 接口，进度登记于此。继承 UI-ICON-001 与 UI-SCROLL-001，范围是原图标槽资源和既有渲染调用，滚动区域没有新容器，复跑设置正文及检测区动态验证。正式接入文件为 public/ui/brand-icons、src/components/icons.tsx 和 SettingsSdk 既有图标渲染窄段。会话切换及运行时按钮消费既有 CliLogo。资源为本地静态文件，无数据库变更。

## 执行恢复记录

旧配置／会话上下文遇宿主HTTP400 invalid_encrypted_content失去继续能力，已停止旧writer，新独立Feature上下文wp139_caps_resume／wp139_chat_resume从文件检查点恢复。SDK原上下文继续，未复制或回退文件。新status文件分别cr139-v3-{caps,chat}-resume-status.md。

## MiMo 与 DSH 平台工具会话验证

2026-12-09，用户要求完成两款 CLI 的平台工具会话验证，沿用 STORY-175 AC-10 与 STORY-176 AC-03／04／05／12。使用已核验的官方 npm 入口、当前配置生成器和会话驱动连接本机合成模型与 MCP，验证指定模型、平台工具调用与结果回传、拒绝、停止、同一会话恢复，以及外部来源隔离。复用既有测试界面和数据结构。

1. 已核对官方 npm 实例、实际模型请求、审批参数和工具回执。MiMo 0.1.18 的允许、拒绝、停止、项目同名 MCP 隔离和平台无工具用例通过，当前只开放这个 MiMo 版本。
2. 已复现 DSH 0.2.2-rc.5 暴露附带的三个资源工具。通用 MCP 未触发平台审批，拒绝用例仍实际执行。禁用资源插件的隔离试验在握手阶段超时，原因待查。无平台工具时两轮请求无工具。已测项目配置在注入 MCP 前后均未覆盖平台模型或启动同名项目服务。
3. 已核对普通会话版本门槛并更新报告。DSH 保持只可安装与配置。重新评估开放须同时验证模型工具清单、通用和内置 MCP 逐次审批、拒绝零调用、审批时停止零调用、原生会话恢复和配置隔离。环境无 update_plan 工具，以本节跟踪进度。

## 证据与验收边界

现行设计见 [UI-CR139](../UI/文档/UI-CR139-新增执行器与会话设计.md)，软件与真实 CLI 结果须记录到 [REPORT-CR139-v3](../Test/REPORT-CR139-v3-npm与平台配置验证.md)。当前未获用户验收；不据设计／构建／假进程宣称真实 CLI 全部可用。

<details><summary>此前方案（已被本版本替代，仅历史追溯）</summary>

# WP-CR139-v3：移除 ZCode，新增 Kimi，统一 npm 与平台配置

> **最新范围**：用户明确「那就不考虑 Antigravity」，本目标取消，无安装、配置或不可用占位卡。ZCode撤下；仅新增官方npm Kimi，MiMo/DSH原任务继续，以平台模型和工具为唯一配置。下文此前Antigravity研究与PE方案仅供历史追溯，不再执行。


> **现行纠正（2026-12-09）**：用户明确「怎么是 exe codex 等现在应该是通过 npm 安装的把，所有的模型/工具都需要使用 平台的」。统一npm安装／版本／更新／卸载，CLI模型、凭据引用、路由与工具授权只使用平台；不保留直接下载PE作为新安装渠道，不引入Google账号或独立模型工具源。Kimi官方npm已实查存在；Antigravity官方npm尚未找到，CLI平台通用模型／工具未核实，相关接入保持未就绪，不用第三方wrapper或SDK冒充CLI。此前v3直接PE和Google登录方案已被本纠正替代，保留为历史分析。移除ZCode及Kimi的已明确部分继续正式开发。


2026-12-09。用户在本次任务中明确要求「把 zcode 移除，增加 kimi 还有 antigravity 都需要是安装 cli 的，与 codex/cladue 操作一样」。继承上轮「同意，授权编码」。本次替换 CR-139 的执行器清单；MiMo Code、DSH 和原三 CLI 保留。现行 SDK／CLI 只涉及真实命令行发行，不安装桌面版，也不替用户卸载系统 ZCode 或删除历史。主代理负责协调、可操作设计和集成，按 AGENTS §7.2.1 由独立执行上下文实施各包。不发布、不替换便携版。

## 计划

1. 核实官方 npm 包、平台模型和工具协议，锁定受检发行并执行隔离探针。
2. 更新 UI-CR139-v3 与总览，撤下ZCode和Antigravity，验证npm安装、失败、平台配置、候选与滚动。界面修改须等正式准入；独立后端安装源和协议探针可先做。
3. FEAT-015 安装与可靠入口 → FEAT-014 配置与能力 → FEAT-011 会话接入；依赖接口先冻结，前端同一文件按责任段串行写入。
4. 跑实际安装任务、CLI 启动／认证诊断、定向合同与集成编译；做同条件设计／软件视觉对照和记录未验证项。

环境无 `update_plan` 工具，计划以本节更新。基线 HEAD `2cea63e877a9407a0317f4d313b1d8e1c0c96fb2`，工作区含开工前大量改动与 v2 三包修改，不回退、覆盖或暂存。以 `docs/tmp/cr139-v3-*-go.md` 和各执行检查点作沟通桥，避免上轮的空消息。

## 范围与合同

- `kimi`＝MoonshotAI 当前 Kimi Code CLI（官方 `@moonshot-ai/kimi-code` 有同版独立 Windows 二进制）；旧 PyPI `kimi-cli` 已归档。版本、Windows 架构及 SHA-256 从 [官方清单](https://cdn.kimi.com/kimi-code/binaries/2.9.1/manifest.json) 取得；受管原生 `kimi.exe`，不执行会修改 PATH 或旧安装的官网脚本。首版 `2.9.1`，ACP 命令 `kimi acp`。Kimi 的 `KIMI_CODE_HOME`、TOML 模型别名与 `api_key_env` 是独立合同；支持接口和思考须以真实发行与回执确认。
- `antigravity`＝Google 官方独立 Antigravity CLI（`agy.exe`），[官方 Windows 安装器](https://antigravity.google/cli/install.ps1) 指向 [x64 发行清单](https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_amd64.json) 和相应 ARM64 清单；核对 Google Storage 官方载体与 SHA-512，不安装 IDE/桌面包。初始版 `1.5.27`，ACP 命令 `agy acp`。认证用官方支持的 Google 登录、Gemini API Key 等，按实际认证合同；不将普通 OpenAI/Anthropic 配置冒充 Gemini，不自动读取别的工具账号或用户凭据。
- SDK 沿用受管代次、校验、入口版本、lease、任务历史、外部安装所有权；`sdk_versions`、安装和检测使用同一后端目录。安装与版本检测不登录、不发送模型请求，不以安装成功作为普通会话已验证。版本未知／来源不可用不虚构，卸载只清理应用拥有的程序代次。
- CLI 管理沿用模型／思考／权限、保存／放弃、检测入口；按各目标真实能力呈现。配置与运行能力分开。Antigravity 的原生认证和模型限制如实展示，不能要求一个无效的供应商模型作为占位。未达到发送条件时保留草稿和历史。
- ZCode 从 SDK、CLI、候选及新的执行路径撤下；后端显式拒绝已退役 id，不能落入其他适配器。保留已有会话/配置记录，不迁移、不删除，也不动 message-zcode 等独立界面样式和许可证。
- 复用 `cli_sdk`、`executor-sdk`、`cli.preferences.*` 与既有会话绑定；本轮不变更 SQL schema。适用 DB-FEAT-001、DB-CR139；新程序路径锁在受管根下，不读生产历史或账号，不引入额外框架。

| 工作包 | Story／AC | 允许正式写入 | 验证 |
| --- | --- | --- | --- |
| v3-15 / `com.agentworkbench.app` / `FEAT-015` / `wp139_sdk` | STORY-174 AC-01～08、09 | sdk.rs、sdk/、安装相关 DTO、SettingsSdk 的目录和 SDK 页窄段、SDK 同源试验 | 真实下载校验、版本、安装可用／失败／取消、受管卸载／外部所有权、无 ZCode；旧安装与 DSH 回归。 |
| v3-14 / `com.agentworkbench.app` / `FEAT-014` / `wp139_caps` | STORY-175 AC-01～09、10 | executor_capabilities、dispatch/external_config、必要模型接口、SettingsSdk CLI 表单窄段、CLI 用能力 DTO | 保存／回读、协议与模型、原生配置、未验证显示、权限与认证原因。 |
| v3-11 / `com.agentworkbench.app` / `FEAT-011` / `wp139_chat` | STORY-176 AC-01～11、12 | external_chat、chat/binding/模型候选和必要选择器窄段 | 真实 ACP 握手、精确配置与角色限制；ZCode 旧读新禁；认证不足、停止、审批、历史按证据。 |

## UI-SCROLL-001

读取 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md) `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`、[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md) `16c9f4297ff0332051f4f754001c73e2fd90ae86aed98701725cc484e7c60c66`。设计与软件分别覆盖设置正文、长卡诊断、实际溢出的日志／模型菜单和路径输入；初始透明、真实滚动、连续、700ms 后隐藏、嵌套隔离、焦点与草稿／光标／选区保持。对照宽／窄、浅／深和缺认证／失败。无溢出不制造滚动，原生弹出菜单由系统绘制单独记验。只改候选身份的聊天区域继续沿用当前消息／菜单滚动实现，不能据同名容器代替成对动态验证。

## 实际结果

官方安装清单和二进制路径已核实；隔离下载与验证进行中。设置和会话设计在正式软件改动前完成。

</details>
