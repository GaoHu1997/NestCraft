# WP-CR176 / FEAT-025：平台子代理开放所有已启用 CLI

- 执行身份：`projectId=D:\github\AI_Delelovelop`，唯一 `featureId=FEAT-025`，STORY-129；授权原话「授权修复，启用了就都能使用，不要限制」（2026-12-21）。
- 设计基线与授权：[CR-176](../PRD/CR-176-平台子代理开放所有已启用CLI.md)。保留工作区全部既有未提交改动（含 CR-166 回退），仅局部编辑以下文件。
- 允许文件：`src-tauri/src/commands/subagent.rs`、`platform_agent.rs`、`sdk.rs`、`chat.rs`（仅模块可见性）、`external_chat/bridge.rs`（仅审批函数可见性）、`dispatch/external_config.rs`、`sdk/catalog.rs`（仅 Subagent surface 声明）、`executor_capabilities_tests.rs`（同步 surface 断言）、本 CR/LLD/Story/Feature/导航与验证记录。无 UI 变更，UI-SCROLL-001 不适用（不改页面、样式、滚动容器或可见文案；系统提示词不是界面）。无数据库结构变更。

## 方案

1. **候选与 schema 同源**：`sdk::built_in_executor_ids()` 提供内置目录；`subagent::enabled_cli_ids(conn)` 只按 `executor_readiness` 的 `enabled && install=="detected"` 过滤。`platform_tool_defs_inner/scoped` 每轮调用 `subagent_tool_def_for(&ids)`；系统提示改为“以本次 cli 枚举为准”。`subagent_tool_def()` 保留为全内置兼容入口。
   `sdk/catalog.rs` 的 `mimo/kimi/dsh` `supported_surfaces` 增加 `Subagent`（`CHAT_AND_SUBAGENT`），Task/Orchestration/Review 仍不开放；这与平台子代理运行入口一致。
2. **校验与权限**：`parse_params` 改为按 `sdk::executor_descriptor` 接受全部内置 id。`ensure_cli_installed` 对外部执行器使用 `executor_readiness`（enabled + detected + 有实例），旧三款仍读 `cli_sdk`。平台 `Permission::Limited` 对新执行器映射到最保守的 `default`，只读档拒绝；不新增提权或跳过保存策略。`available_cli_targets` 遍历内置目录并复用外部 `resolve_provider_selection`；父路由组继承时按新执行器自己支持的成员/协议选择（不调用旧三 CLI 的 `cli_protocol`）。
3. **新执行器运行**：`run_external_agent` 分支使用 `PreparedDriver::prepare/prompt`，不复用普通会话持久化。派发前按平台模型槽选中的 `providerId/model/effort` 调 `resolve_provider_selection`，按就绪度取得实例租约；`external_config::prepare_provider_with_tools_for_subagent` 生成端点/密钥/路由租约，`prepare_subagent_platform_tools` 生成与旧子代理同源的 workbench MCP、child scope 与父轮审批桥（复用 `CliApprovalBridge::start_with_parent`）。工具配置在运行任务生命周期内持有，`activate`/`finish` 与旧路径一致。
4. **事件与终态**：`map_acp_update` 将 `agent_message_chunk`/`agent_thought_chunk` 映射为既有 `text`/`thinking` 增量，`tool_call(_update)` 合并后映射为 `tool_use` 与一次 `tool_result`；`usage_update` 只是上下文，不伪造 token。终态取 `DriverResult.completed/cancelled/quiescent` 并尊重 abort；原生会话 id 作为 resume_ref。ACP 权限风格本身没有 read-only 档，因此不拿 default 冒充已获只读授权。
5. **兼容**：`mimo/kimi/dsh` 在 `subagent` 分支绕过仅面向普通会话的 `ensure_external_chat_release` 版本签发门禁（用户要求启用即用）；`PreparedDriver::prepare` 仍检查 ACP v1、模型、权限与配置确认。普通会话/编排门禁不变。旧 claude/codex/grok 路径保持原样。

## 义务账与验证

| 义务 | 实施 | 验证 |
| --- | --- | --- |
| AC-CR176-01／02 候选动态、解析放开 | `sdk.rs`、`subagent.rs`、`platform_agent.rs` | 定向单测断言 schema 按给定候选生成、含全部内置 id、未知值拒绝 |
| AC-CR176-03／05 ACP 执行、事件、续接 | `run_external_agent`、`map_acp_update`、external_config 两辅助函数 | 单元映射测试；`cargo check --lib`；真实外部 CLI 未执行（保留未验证） |
| AC-CR176-04 权限不扩大 | `parent_permission_ceiling`、`resolve_permission_inner`、`validate_permission` | 单测断言 limited→default、full→full、readonly 拒绝；既有 CR-144 回归 |
| AC-CR176-06 回归 | 旧三 CLI 路径未改；新增测试 | `cargo test --lib subagent::tests`、相关平台/外部配置测试；真实桌面未执行 |

## 检查点

- HEAD：`a34348d`；工作区在动手前已有大量并行未提交改动（CR-166 回退、CR-175、BUG-053 等），本增量以限定文件 diff 核验。
- 已实现：上述文件；最终 `cargo test --lib subagent::tests --no-run` exit 0；定向回归 **subagent 42/42、catalog 4/4、executor_capabilities 6/6、catalog budget 5/5、platform-only 1/1、tool catalog 1/1**。首次无清单启动 `0xc0000139` 与最小库枚举为空的 3 项失败及修正见 [REPORT-CR176](../Test/REPORT-CR176-平台子代理开放所有已启用CLI验证.md)。
- 未验：真实 mimo/kimi/dsh CLI 端到端、真实 Tauri 桌面、用户验收与便携版替换。不因编译/单测通过写成用户验收。
- 下一步：由用户验收；如需在部署版生效，另行授权构建与替换 `D:\devlop\NestCraft_portable\NestCraft.exe` 并按发布记录验证。
