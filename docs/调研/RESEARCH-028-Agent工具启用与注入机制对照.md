# RESEARCH-028：Agent 工具启用与注入机制对照（Orca / T3 Code）

- 日期：2026-12-03
- 性质：只读调研。未运行上游项目，未复制实现，未修改正式源码、依赖或运行配置。
- 关联：CR-095／CR-107（工具组与按需加载）、CR-115（子代理派发）、本轮 CLI 会话工具不可用问题。
- 结论正文只描述本项目采用的机制；上游源码仅保存在本地 `docs/参考/`，不进入正式文档链接。

## 1. 结论摘要

1. Orca 和 T3 Code 都没有把“加载工具组”做成模型可见的动作。服务器／工具的启用状态由宿主在会话装配阶段解析，模型拿到的是解析后的工具清单。
2. 配置变更的生效方式只有两种：T3 Code 明确在“下一次会话启动”时生效；Orca 对运行中的 Codex app-server 写配置并请求重载，不需要用户再操作。
3. T3 Code 的按需加载依靠 MCP 协议能力：支持 `notifications/tools/list_changed` 的客户端在 `tool_search` 后自动重取清单；冻结每轮工具表的客户端改用 `tool_call` 代理。两种模式都不要求模型“先启用、再调用”。
4. 两家都把“是否展示 schema”和“是否允许调用”分开。NestCraft 当前把“工具组未加载”直接变成调用拒绝，放大了同一轮内的时序问题。
5. NestCraft 的平台通道已经每轮下发全部已启用工具；CLI／stdio 通道仍按工具组二次过滤。同一条“平台工具已开启”的设置在两个通道表现不同，这是用户感知矛盾的直接来源。

## 2. 调研版本与范围

| 参考项目 | 固定提交 | 许可 | 本轮实读 |
| --- | --- | --- | --- |
| stablyai/orca | `f016984b4805d948330fb20ae9fb436a7e774c90` | MIT | `codex-mcp-enabled-write.ts`、`codex-mcp-server-status.ts`、`codex-session-mcp.ts`、`structured-agent-session-mcp.ts`、`use-agent-session-mcp-panel.ts`、`agent-session-mcp.ts` |
| pingdotgg/t3code | `cdfb3c434c756c6f8173a4056677febd83012849` | MIT | `resolveAgentTools.ts`、`provider-core/src/server/mcpSession.ts`、`McpToolExposure.ts`、`McpHttpServer.ts`、`docs/user/tools.md` |

## 3. Orca：服务器级开关 + 运行时重载

### 3.1 没有模型可见的“加载工具”层

- Orca 的 MCP 面板以服务器为单位展示 `connected / pending / needs-auth / failed / disabled`，操作是 `toggle / signIn / reconnect`，见 `src/shared/agent-session/options/protocol/agent-session-mcp.ts`。
- 面板的 `run()` 只是把操作交给宿主，然后重新读取服务器列表；模型不参与启用流程，见 `src/shared/agent-session/view/use-agent-session-mcp-panel.ts`。

### 3.2 开关直接写 Codex 配置并请求重载

- `writeCodexMcpEnabled()` 通过 Codex app-server 的 `config/batchWrite` 写入 `mcp_servers.<server>.enabled`，并带 `reloadUserConfig: true`，见 `src/main/codex/structured/session-lifecycle/codex-mcp-enabled-write.ts:9`。
- 会话存活时，`toggle` 直接对 live app-server 写入，然后重新查询 `mcpServerStatus/list`；失败服务器可由 `config/mcpServer/reload` 重连，见 `src/main/codex/structured/session-lifecycle/codex-session-mcp.ts:96`、`:152`、`:157`。
- 配置读取区分“用户声明的服务器”和插件服务器；只有用户声明且名称合法的服务器可切换，避免把内部服务器暴露成可操作项，见 `codex-mcp-server-status.ts` 的 `codexMcpServerRow()`。

### 3.3 效果

用户点开关后，宿主完成“写配置 → 重载 → 重读状态”。模型不需要知道“启用”这件事，也不存在“本轮先加载、下一轮才可用”的中间态。若服务器启动失败，面板显示 `failed` 和可读错误，而不是静默消失。

## 4. T3 Code：会话装配时解析 + 协议级动态加载

### 4.1 启用状态在会话准备阶段一次解析

- `resolveAgentTools()` 先合并项目覆盖和线程覆盖，再过滤 `server.enabled`，生成 `McpProviderSessionTools`，见 `apps/server/src/mcp/resolveAgentTools.ts:33`。
- `McpProviderSessionTools` 的注释明确：这是“为一个线程准备的用户工具”，在会话准备时解析；`fingerprint` 用于适配器判断 live 进程是否已过期，见 `packages/provider-core/src/server/mcpSession.ts:31`、`:40`。
- 用户文档写明：配置文件保存后立即读取，但“Agent sessions get the change when they next start”，见 `docs/user/tools.md:7`。

### 4.2 工具太多时的两种动态暴露模式

T3 Code 没有把“加载组”交给模型，而是让 MCP 服务端按客户端能力选择暴露方式，见 `McpHttpServer.ts:1825`：

- `deferred`：先只列出核心工具和 `tool_search`；搜索命中后把工具加入该会话清单，并发送 `notifications/tools/list_changed`，客户端重新拉取。见 `McpToolExposure.ts:148`、`McpHttpServer.ts:1690`。
- `deferred-proxy`：客户端每轮冻结工具表时，固定提供 `tool_search` 和 `tool_call`；`tool_call` 按精确名称执行任意已注册工具，见 `McpToolExposure.ts:99`、`McpHttpServer.ts:1698`。
- 关键注释：“Calls are never gated”，即列表可见性不等于调用授权；授权由各工具自己的访问检查完成，见 `McpHttpServer.ts:1827`。

### 4.3 效果

- 普通客户端：服务器启用即注入，工具多时按需搜索并动态刷新，不需要重启会话。
- 冻结工具表的客户端：通过 `tool_call` 代理绕过“本轮工具表不可变”，不需要模型先“启用组”。
- 配置变更：下一次会话启动生效，宿主可提示用户重启会话；没有模型可见的启用动作。

## 5. NestCraft 现状与根因

### 5.1 两层“启用”共用同一个词

设置页的“启用”实际有两层：

1. 平台工具总闸 `aiTools.enabled` 与单项 `tool_enabled(conn, registry_id)`，决定业务能力是否存在。
2. 工具组默认集与按会话持久加载集，决定本轮给模型看多少 schema，见 `src-tauri/src/commands/tool_groups.rs:55`、`:89`、`:101`。

第二层由 CR-095／CR-107 引入，目的是减少 token 和注意力噪声；它不改变业务授权，但被实现成了模型必须主动调用的 `enable_tool_group`，见 `src-tauri/src/commands/ai_tools.rs:333`、`:1202`。

### 5.2 同一轮内必然失效

CLI 每轮用户消息新起一个 `codex exec` 进程，工具目录在进程启动时固定，见 `src-tauri/src/commands/chat.rs:1088`。`enable_group()` 只写数据库，见 `tool_groups.rs:112`；当前进程不会重建工具表。因此：

1. 模型调用 `enable_tool_group(server)`，数据库登记成功。
2. 模型在同一轮继续调用 `list_servers`，但该进程的 `tools/list` 仍是旧集合。
3. 调用被拒绝：`工具组未加载或会话范围不允许使用工具`，见 `ai_tools.rs:1074`。
4. 只有下一条用户消息重新 spawn 进程后，工具才真正出现。

这不是设置没生效，而是“按会话持久加载”和“单轮进程工具表固定”两个设计叠加后的必然结果。

### 5.3 平台通道与 CLI 通道已经分叉

- 平台通道 `platform_tool_defs()` 每轮直接下发全部已启用工作台工具和 MCP 缓存工具，不再按项目类型或工具组截断，见 `src-tauri/src/commands/platform_agent.rs:726`。
- CLI／stdio 通道仍通过 `visible_names()` → `allowed_tool_names_for_session()` 按默认组和已加载组过滤，见 `ai_tools.rs:1034`、`tool_groups.rs:101`。
- 同一会话里，平台调用可以看见全部已启用工具，CLI 调用却要先加载组；用户看到的“设置都开了，为什么还说没启用”就是这条双轨造成的。

### 5.4 子代理派发失败是同源问题

Codex CLI 会话的子代理能力不是常驻工具，而是按用户首句临时租用：

- 只有 `cli == "codex"` 且 `authorized_clis(user_text)` 非空时，才启动 `nestcraft_dispatch` MCP，见 `src-tauri/src/commands/chat_codex_dispatch.rs:9`。
- `authorized_clis()` 只解析首条行动句，要求“派发／启动／创建 + codex/claude/grok + 子代理”这类固定结构，见 `src-tauri/src/commands/codex_child_dispatch.rs:22`。
- 该服务只发布 `dispatch_cli` 和 `wait_cli`，见 `:332`；平台侧的 `subagent` 工具不在 CLI 的 workbench 目录中。

因此，当用户表述是“看看为什么派发失败，怎么修复”而不是“派发 Codex 子代理执行……”时，`nestcraft_dispatch` 不会注入；模型再尝试 `dispatch_cli` 或 `subagent` 都不可用，最终只留下 `not_dispatched` 或 `unknown tool`。这与工具设置无关，是“按话术决定工具是否存在”的隐式授权层。

### 5.5 MCP 启动失败会表现成“已启用但没有工具”

Codex 的 MCP 启动有独立超时。NestCraft 的 `codex_mcp_overrides()` 只写 `command/args/env/default_tools_approval_mode`，没有设置 `startup_timeout_sec`，见 `src-tauri/src/commands/dispatch.rs:747`。`npx` 冷启动、Vault 路径不存在或本地端口未监听时，服务器可能在超时前没有完成握手，工具就不会进入当轮定义；设置页仍显示“已启用”。Orca 对冷启动使用 60 秒窗口，T3 Code 会把缺少环境变量的服务器排除并写日志，都是把“启动失败”显式化而不是静默消失。

## 6. 方案收敛

目标只有一个：**平台里已启用的工具，CLI 当轮就能直接调用，不再出现“先加载、后调用”。**

### 6.1 推荐方案（立即实施）：方案 1，CLI 与平台同源

**做法**

1. CLI／stdio 的 `visible_names()` 不再按“默认组 + 已加载组”过滤；统一按平台总闸 `aiTools.enabled` 和单项 `tool_enabled()` 下发全部已启用工作台工具。外部 MCP 服务器仍按各自的 `enabled` 和启动状态注入。
2. 工具组只保留两个用途：系统提示里的能力分组、`discover_tools` 的目录展示；**不再参与 schema 过滤和调用门禁**。
3. `enable_tool_group` 保留为兼容入口，调用后返回“当前已全部可用”，不再改变可见性；`discover_tools` 继续可用。
4. 业务授权、项目绑定、知识库授权、服务器审批、权限档位全部不变；这次只改“工具是否可见”，不改“工具是否被允许执行”。

**改哪里**

- `src-tauri/src/commands/tool_groups.rs:101` 的 `allowed_tool_names_for_session()` 不再合并组过滤。
- `src-tauri/src/commands/ai_tools.rs:1034` 的 `list_tools()` 直接使用总闸和单项开关。
- `src-tauri/src/commands/ai_tools.rs:1074` 的“工具组未加载”拒绝分支移除，保留会话范围和业务授权检查。

**代价与风险**

- 工具 schema 变多，token 和首字延迟会上升；这是唯一需要实测的代价。
- 模型可能面对更多工具，选择准确率需要抽样验证。
- 不增加新的架构、进程或协议依赖。

**验收标准**

- 新建 CLI 会话，不提 `enable_tool_group`，直接调用 `list_servers`、`ssh_connect` 等非默认组工具成功。
- 在设置里关闭某个单项工具后，同一会话下一次调用被拒绝，错误指向“设置中停用”，不再指向“分组未加载”。
- 未绑定的项目、未授权的知识库、未审批的服务器操作仍然失败，证明只放开了 schema，没有放开业务权限。

### 6.2 备选方案（只在方案 1 实测不合格时启用）：方案 2，按名调用代理

**触发条件**：方案 1 实测后，工具 schema 占用上下文超过约定预算，或首字延迟明显增加，且无法通过精简工具描述解决。阈值先测基线再定，不在实施前拍脑袋。

**做法**：常驻 `tool_search` 和 `tool_call` 两个工具；`tool_search` 返回工具说明，`tool_call` 按精确名称转发到已启用工具。工具组只影响搜索列表，不影响调用。

**代价**：多一次工具调用跳转；参数校验仍必须在服务端完成；需要额外的错误回传和审计。

**结论**：这是 T3 Code `deferred-proxy` 的思路，作为方案 1 的降级备选，不先做。

### 6.3 暂不实施

- **常驻 Codex app-server + `tools/list_changed`**：方向正确，但要替换每轮 spawn 架构，影响会话恢复、进程生命周期和权限，另立架构任务。
- **自动续轮**：`enable_tool_group` 后自动再跑一轮，会产生重复消息、额外费用和中断语义问题，不作为方案。
- **按意图预加载**：继续让话术决定工具是否存在，正是当前问题的来源，明确不采用。

### 6.4 与方案选择无关、应独立修复的两项

1. **MCP 启动失败显式化**：给 `codex_mcp_overrides()` 补 `startup_timeout_sec`（建议 20～30 秒），并在 UI 展示每个服务器的启动状态和错误。当前 `dispatch.rs:747` 没有这个字段，`npx` 冷启动或路径错误会表现成“已启用但没有工具”。
2. **子代理入口稳定化**：CLI 会话不要靠首句正则决定 `nestcraft_dispatch` 是否存在；要么提供稳定的 `subagent` 入口，要么在不可用时明确返回“当前通道不支持／未授权派发”。当前 `chat_codex_dispatch.rs:11` 和 `codex_child_dispatch.rs:22` 的隐式租约会让模型面对不存在的工具。

## 7. 决策顺序

1. 先实施方案 1，不同时做方案 2。
2. 用固定会话样本测量：`tools/list` 的字节数、首字延迟、工具选择准确率、同轮调用成功率。
3. 只有超过 6.2 的触发条件，才评估方案 2；否则保持方案 1。
4. 常驻 app-server 作为独立架构任务，不与本次修复捆绑。

## 8. 未决项

- 方案 1 的实际 token 增量、首字延迟和模型选择准确率尚未实测。
- 方案 2 的触发阈值需要在方案 1 基线数据出来后确定。
- 本轮只读调研，未修改正式源码；以上方案需用户明确编码授权后再实施。
