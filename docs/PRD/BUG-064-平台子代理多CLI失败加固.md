# BUG-064：平台子代理四 CLI 失败的多因定位与加固

- 类型：缺陷；归属 [EPIC-006 → FEAT-025 → STORY-129](../Plan/Story/STORY-129-平台主代理派发CLI子智能体.md)。
- 来源与授权：用户反馈便携会话 `user-64d23e060e6b4ef1b3e0a400209d8b33`（“调用四个CLI各生成一种玫瑰图片”，2026-12-24 10:03 轮）仍然“调子代理失败，这个问题修复过很多次了，每次都没有修复成功”。用户先要求“认真调研，把问题摸清楚再来谈修复”，随后明确授权“上述问题全部授权处理修复”。
- 现场事实（只读，不改原会话/凭据/便携版）：
  - 四个 `subagent` 调用均被受理（`async_launched`），失败在子进程内部；
  - grok：`events.jsonl` 显示 `workbench` MCP 10:05:56 启动、10:06:10 `handshake_failed: connection closed: initialize response`（14.007s）；其自身 `logs/mcp/workbench.stderr.log` 写入 `ai-tools stdio server failed: IMAGE_ARTIFACT_SCOPE_DENIED: 图片引用不属于当前有效运行`；5 个 MCP 中只有 1 个成功，`ProcesOn MCP`、`mcp-obsidian`（均为 npx）各超时 30s，`server-1778738074804` 连不上（64342 端口已死）；这些额外 MCP 来自 grok 默认兼容扫描用户 `~/.claude.json` 的全局 `mcpServers`，不是平台注入的；
  - claude：`mcp-logs-workbench` 显示 02:05:17 刚开始拨号就“Claude Code is shutting down”并放弃 MCP，96.8s 后 exit 1；隔离实验（上游 400/500）复现该行为，说明是上游 API 错误导致 CLI 自退，非 MCP 拖垮；
  - mimo：45s `CONFIG_WAIT` 超时（10:04:14 派发→10:05:13 撤销）；实测隔离环境 `session/new` 在 7.9s–26.0s 间波动；
  - codex：0 个 thread 建立，文件活动停在 10:05:07，之后 3.5 小时无输出直到用户中断；其 MCP 配置把 workbench 写成 `required=true`，workbench 初始化失败会卡住建线程（12-09 CR-148 调试日志同款 `required MCP servers failed to initialize: workbench`）；
  - 系统事件日志：`EDR Antivirus Service`（`savsvc`）在 10:01–10:02 连续崩溃（累计第 502–504 次），10:05 有组策略/Kerberos/DNS 校验异常。
- 隔离复现结论：用同一份便携数据副本、同一版本调试构建、本地确定性上游和真实上游分别跑隔离桌面，四个 CLI 在环境稳定时均成功（grok 的 workbench 1.89–2.38s 连上），说明运行期环境（安全软件重启窗口/慢 MCP/超时预算）是主要触发源，代码侧存在若干可加固点。

## 修复内容（代码）

1. **workbench 子作用域校验抗瞬断且诊断可见**（`src-tauri/src/commands/image_artifacts.rs`）：
   - 宿主活性探测在可重试的传输/IO 瞬断（超时、连接拒绝/重置/中止、IO 错误）上最多重试 3 次（间隔 300ms），每次重试前复核宿主进程身份与创建时间；确定性拒绝（403/非 204、身份不匹配、进程不存在、租约撤销/到期）仍立即拒绝，不重试；
   - 所有阶段拒绝文本固定带 `[stage=…]`（含 `kind=…`、`io_kind=…`、`os_error=…` 等枚举/数值码，不含令牌、路径、端点或上游正文），发行构建同样可见，不再只在 debug 隐藏。
2. **ACP 配置等待预算**（`src-tauri/src/commands/external_chat/driver.rs`）：`CONFIG_WAIT` 从 45s 调整为 120s，覆盖冷启动及 `session/new` 内同步拉起 MCP 的耗时；每个 RPC 的错误带方法名与已等待时长，便于定位卡点。
3. **子代理 MCP 注入过滤**（`src-tauri/src/commands/dispatch.rs`、`dispatch/external_config.rs`）：恢复并实现子代理专用的用户 MCP 可用性过滤（不改动被用户回退的 CR-166 能力快照/技能注入）：`cmd`/shell 包装与 `npx`/`npm`/`pnpm`/`yarn` 入口不注入子代理；stdio 命令不可解析到存在文件则跳过；HTTP/SSE 需已授权且有令牌，grok 不支持 HTTP MCP 跳过；内置 workbench 不受影响。普通会话的 MCP 行为不变。
4. **Grok 子代理兼容导入隔离**（`src-tauri/src/commands/dispatch.rs`）：仅对子代理设置 `GROK_CLAUDE/CURSOR/CODEX_{AGENTS,MCPS}_ENABLED=false` 并清理同族环境前缀，使子代理只看到平台本轮注入的 MCP（现场隔离后 grok 只剩 workbench 1 个 MCP）。
5. **Codex 子代理不把 workbench 当必需 MCP**（`src-tauri/src/commands/dispatch.rs`）：新增 `DispatchConfig.builtin_mcp_required`（普通会话为 true），子代理路径设为 false，`codex_mcp_overrides_with_required` 仅在 required 时输出 `required=true`；workbench 初始化失败时子代理可如实报告缺工具，不再无限卡住建线程。
6. **子代理失败分类与文案**（`src-tauri/src/commands/subagent.rs`）：`StderrCapture.category` 新增 `child_scope_denied`（优先匹配）与 `upstream_api_error`（保留 `authentication` 优先），失败时的兜底原因按分类给出可读中文；不落 stderr 原文。
7. **子代理提示词工具名按执行器区分**（`src-tauri/src/commands/subagent.rs`）：旧 CLI 提示 `mcp__workbench__generate_image`；受管 ACP 执行器（mimo/kimi/dsh）提示 `mcp__nc-workbench__generate_image`（也可能是 `nc-workbench_generate_image`）。
8. **运行中空闲观察字段**（`src-tauri/src/commands/subagent.rs`）：`AgentSnapshot` 新增 `idleMs`（仅运行中输出，内存统计，不改变“长时间运行不终止进程”的既有约定），任何真实事件刷新最近活动时间；新代次开始时重置计时基线。

## 验收标准

- AC-BUG064-01：可重试瞬断后活性探测重试成功并放行；确定性拒绝（身份不符、450 端口关闭经 3 次后、租约撤销/到期）仍拒绝且带 `[stage=…]`；诊断不含令牌/端点/正文。
- AC-BUG064-02：ACP RPC 错误文本包含方法名和已等待时长；分页/大帧/权限/取消合同不变（既有 driver 13 项通过）。
- AC-BUG064-03：子代理 MCP 过滤排除 shell 包装与 npx/npm 入口、未授权 HTTP、grok 的 HTTP MCP；保留直接可执行 stdio 与已授权 HTTP；内置 workbench 不受影响。
- AC-BUG064-04：grok 子代理环境禁用兼容 MCP/AGENTS 导入，普通会话不受影响。
- AC-BUG064-05：codex 子代理的 workbench 配置无 `required=true` 但保留 `startup_timeout_sec=30`；普通会话仍为 required。
- AC-BUG064-06：子代理 stderr 分类新增 `child_scope_denied`、`upstream_api_error`，与既有分类回归通过。
- AC-BUG064-07：提示词按执行器给出正确的 generate_image 工具名。
- AC-BUG064-08：运行中快照带 `idleMs`；终态快照不带；事件刷新活动时间；新代次重置。
- AC-BUG064-09：隔离端到端（调试构建、拷贝数据、本地上游）：4 个 CLI 子代理全部 `done`，grok 只得到 1 个 MCP（workbench，约 2.4s 连上），`wait_subagent` 回执出现 `idleMs`。

## 未包含与未验证

- 未构建 release 安装包、未替换 `D:\devlop\NestCraft_portable` 的 exe 与数据；真实便携版复测、真实安全软件窗口复现未做；原会话历史失败卡片不会改写。
- EDR `savsvc` 反复崩溃是运行环境问题，不在本仓库代码可修复范围，建议由 IT/安全侧处理。
- 真实上游（tierflow）在隔离环境跑通全部 4 个 CLI 的验证见前一轮调研记录（run10/run11），本轮修复后的重建仅跑了本地确定性上游的隔离端到端（run12）；真实上游+修复构建待部署后复测。
- Claude 的 251 字节 stderr 原文仍不落盘（隐私设计），现由分类直出可读原因。
