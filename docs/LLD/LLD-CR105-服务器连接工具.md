# LLD-CR105：AI 服务器连接工具实现方案

- 关联：[CR-105](../PRD/CR-105-AI服务器连接工具.md)
- 本次设计范围：为内置 AI 工具补齐连接生命周期（connect/disconnect），并让 `list_servers` 可见连接状态。
- 2026-12-02 BUG-042 已修复：下文最初的临时运行时方案为历史记录；连接运行时与凭据读取以本页 BUG-042 小节和[实际验证报告](../Test/REPORT-BUG042-SSH工具运行时修复验证.md)为准。

## 当前实现与受影响模块

- 连接状态由 `src-tauri/src/ssh/mod.rs` 的进程内连接表（`CONNECTIONS`／`CONNECTED_HOSTS`）持有，键为 `user@host:port`；`ssh::connect`／`disconnect`／`is_connected`／`get_connection` 为既有 API。
- GUI 路径 `servers.rs::server_connect` 需要用户手动触发；AI 工具路径 `ai_tools.rs::tool_ssh_exec` → `servers.rs::exec_ai_command_blocking` 只复用本进程连接表，主机未连接即报错。
- 工具注册表：`ai_tools.rs::workbench_tools`（`TOOL_COUNT`）；能力目录：`capabilities.rs::BUILTIN_TOOLS`；默认暴露集：`tool_groups.rs` server 组；前端侧栏步骤标签：`src/modules/chat/sessionRuntime.ts`。

## 选定方案

1. `servers.rs` 抽出 `host_auth_from(secrets, host)`，`host_auth`（AppHandle 版）与新增 `host_auth_at_dir`（数据目录版，`storage_layout::root()` 下的同一受管密钥文件）共用，避免两份认证分支漂移。
2. 新增 `connect_ai_command_blocking(host_id)`：共享 SQLite 读主机行 → 已连接幂等返回 → `host_auth_at_dir` 取凭据 → current-thread tokio runtime `block_on(ssh::connect(...))`。与 `exec_ai_command_blocking` 同一模式（stdio 工具进程无 AppHandle、无异步上下文）。
3. 新增 `disconnect_ai_command_blocking(host_id)`：读主机行后 `block_on(ssh::disconnect(...))`，未连接时 `ssh::disconnect` 自身幂等。
4. `ai_tools.rs` 注册两个 ToolDef（risk=medium，registry_id `workbench.ssh_connect`／`workbench.ssh_disconnect`），`run_tool` 增加分支，`TOOL_LABELS` 增加中文名，`TOOL_COUNT` 34→36；`tool_list_servers` 逐台附 `connected = ssh::is_connected(id)`。
5. `capabilities.rs::BUILTIN_TOOLS` 36 项同步登记（设置·工具页可见、可停用；`tool_enabled` 缺行默认启用，存量库无需迁移）。
6. `tool_groups.rs` server 组加入两个新工具名；`code` 类型项目默认含 server 组，平台 runtime 与 CLI 通道经同一目录注入。
7. 前端 `sessionRuntime.ts` 步骤标签映射增加两条中文名。

## 错误处理与安全边界

- 主机不存在：返回 `主机不存在：<id>`；凭据缺失沿用既有文案（`未配置私钥路径` 等）。
- 密钥零暴露：AI 参数中不存在凭据字段；返回值仅含 hostId/name/host/connected；连接失败文案不回显密码（`ssh::connect` 既有约定）。
- 审批模型不变：`ssh_exec` 高风险命令仍写 `tool_approval` 等用户批准；connect/disconnect 为常规 medium 风险操作，与 GUI `server_connect` 权限对齐，不扩大权限。

## 复用机制与取舍

- 连接建立完全复用 `ssh::connect`（含 russh 配置、认证、连接表登记）；不在 AI 侧另建第二套连接实现。
- 备选「在 ssh_exec 内自动补连」被否决：显式连接工具可让 AI 感知连接失败原因（认证失败/网络不通）并让断开成为可控动作，避免隐式副作用。

## 验证

- `cargo check --lib` exit 0；`cargo test --lib` 629 通过 / 0 失败（含 `registry_and_tool_catalog_stay_in_sync`、`server_tools_roundtrip`、平台工具注入 88 项）；`npx tsc --noEmit` exit 0。详见 [REPORT-CR105](../Test/REPORT-CR105-服务器连接工具验证.md)。

## 未决项与假设

- 真实远程主机的连接成功路径未在本环境实测（无可用服务器凭据），依赖 `ssh::connect` 既有已验证实现；用户可在服务器工作台观察 AI 建立的连接（平台 runtime 与 GUI 同进程，连接状态互通；CLI stdio 通道内 AI 连接仅该工具进程可见，属既有进程隔离语义）。

## BUG-042：平台会话 SSH 工具执行异常

2026-12-02，归属服务器工作台 FEAT-016 的 CR-105 增量，P1，由主代理负责。用户明确「修复这个问题，授权编码」。此前的 CR-105 目录和单测结果保留为历史记录。

便携版 0.0.9（磁盘上的 EXE SHA-256 以 `046D34EB` 开头）中，会话 `sess-6039254325f949f4b1224b14ded35424` 请求查看 Docker 安装情况。只读查询会话数据库，确认该会话使用平台运行方式。北京时间 16:54:51，`list_servers` 成功返回目标主机及 `connected=false`。随后两次 `ssh_connect` 都使用同一个有效的已保存主机 ID，结果都是「工具执行异常终止」。第三次被同参数失败保护拦下，本轮没有调用 `ssh_exec`，因此没有得到 Docker 检查结果。用户报告服务台可以连接同一服务器。

- **平台会话。** 工具循环运行在 Tokio 异步任务里，但内置 SSH 工具仍从同步入口另建运行时并调用 `block_on`。Tokio 在进入连接 future 前抛出嵌套运行时 panic。工具执行器将该 panic 转为会话中看到的通用错误。已连接时 `ssh_connect` 可以提前返回，但普通 `ssh_exec` 和 `ssh_disconnect` 仍有同类嵌套调用。见 [platform_agent.rs](../../src-tauri/src/commands/platform_agent.rs#L907)、[servers.rs](../../src-tauri/src/commands/servers.rs#L605) 和 [platform_agent.rs](../../src-tauri/src/commands/platform_agent.rs#L761)。
- **服务器工作台。** `server_connect` 直接异步等待同一个 `ssh::connect`，使用应用持续运行的 Tokio 执行环境，故不会触发这个 panic。平台工具和工作台原本就处于同一进程，可共用进程内连接表。见 [servers.rs](../../src-tauri/src/commands/servers.rs#L212) 和 [mod.rs](../../src-tauri/src/ssh/mod.rs#L42)。
- **CLI 的独立 stdio 进程。** `russh` 将连接后台任务启动在调用方的运行时。当前连接工具返回时即销毁临时运行时，后台任务也随之取消，连接表可能仍保留条目。这是同一批 SSH 同步入口的另一项生命周期风险。本次记录属于平台会话，未观测到该 CLI 故障的现场结果。

建议让连接、普通命令和断开工具共用现有 SSH 异步实现。平台路径直接 `await`，CLI 的同步协议循环用覆盖该工具进程生命周期的常驻 Tokio 运行时驱动，确保两次请求之间连接后台任务仍能运行。`list_servers` 和连接幂等判断应以实际存活的连接为准。继续使用原来的主机授权、受管凭据、能力开关、高风险命令审批和结果回读。可见界面与数据库结构不在此方案范围内。

验收建议使用隔离的本地 SSH 测试主机，通过平台与 CLI 各自的正常入口验证「列出主机 → 连接 → 跨调用执行只读命令 → 断开」。补查平台复用服务台连接、连接失败能返回实际原因、CLI 闲置及远端关闭后的连接状态、高风险命令仍需审批。只在另获授权时复验用户的实际服务器。

首轮诊断实际验证包括会话数据库只读查询、便携文件哈希、源码链路核对，以及同版本 Tokio 1.54.1 的无网络隔离实验。实验复现了嵌套调用在 future 被轮询前 panic、直接 `await` 正常、释放短命运行时使后台任务取消、常驻运行时能在调用间推进后台任务。现场会话没有保存原始 panic 栈。

### BUG-042 执行工作包

- 执行身份 `projectId=AI_Delelovelop`，`featureId=FEAT-016`，CR-105 后端缺陷增量，基线 `7d338fb` 加现有工作区。2026-12-02 用户当前指令授权编码。实现范围为 `servers.rs`、`ai_tools.rs`、`platform_agent.rs` 的 SSH 分派接线、`ssh/mod.rs` 的连接状态和隔离回归。使用本小节方案作为实现基线。
- [STORY-035](../Plan/Story/STORY-035-服务器管理正式实现.md#bug-042-平台会话-ssh-工具异常) 记录 AC-BUG042-01～03。分别通过平台工具循环、stdio 协议请求、隔离本地 SSH、工具停用和审批回归验证。
- UI、滚动条、数据库结构及数据迁移不适用。本工作包修改现有工具执行机制和返回事实，沿用现有工具卡片、审批呈现、字段与连接交互，不引入显示层调整。继续使用原有连接共享范围与数据权限。不访问用户实际服务器，不执行部署。
- 凭据读取使用当前操作上下文的受管数据根。工作台与 AI 同用服务器保存路径的凭据读取辅助函数。旧的嵌套目录条目如存在，仅在规范目录缺少对应键时作为读取回退，各自采用原先的密码或私钥认证规则。
- 执行结果：源码已修复，22 项不同测试通过、Rust 全目标检查通过，待用户验收。[完整结果、失败记录及未验证项](../Test/REPORT-BUG042-SSH工具运行时修复验证.md)。无数据库变更、无发布或实际服务器操作。
