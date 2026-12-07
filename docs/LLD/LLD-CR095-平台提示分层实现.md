# LLD-CR095：平台提示分层实现（P0）

- 归属 [CR-095](../PRD/CR-095-平台提示分层与工具按需.md)／[FEAT-025](../Plan/Feature/FEAT-025-平台主代理运行时.md)。状态：历史 P0 已实现；BUG-017 授权后源码修复、81项隔离回归通过，待用户验收、未部署；现行方案以下节为准。

## BUG-017 执行包（2026-11-30）

- 关联：[STORY-090 本轮 AC/授权/文件白名单](../Plan/Story/STORY-090-平台工具调用循环与自干边界.md#bug-017所有项目统一供给平台内置工具2026-11-30)。用户明确要求所有项目均可使用平台内置工具，不再实施项目类型默认集裁剪。
- 方案：主请求准备和每轮工具循环统一调用已有 `platform_tool_defs(conn)`，删除 `platform_tool_defs_scoped` 及未再使用的默认组/允许名函数。保留 `TOOL_GROUPS` 仅作目录展示，遍历全部组并与实际下发名求交集，剩余 MCP/上下文等工具仍列扩展。项目类型只决定角色，不影响可调用目录。
- 技能适配：在实际目录系统提示中说明技能不能创造工具；外部技能工具名与平台不一致时，按当前目录的描述/schema 选择实际存在且参数能力等价的工具。只有当本轮 `generate_image` 可见时提供对应名称指引，禁用后不得仍以可用名提示。无需新增别名、依赖或修改导入技能，不为不支持的编辑操作伪造能力。
- DB：复用 `setting_default` 的 `aiTools.enabled` 与 `capability(kind=tool)`，无数据迁移，不接触安装数据或密钥；MCP 仍按已启用且已发现缓存供给。工具可见不授权访问项目外文件、未授权库、Feature 外写入或越过服务器审批，执行层保持原样。
- UI：无页面/控件/用户可见文案/滚动容器变更，设计及 UI-SCROLL-001 不适用。仅模型系统提示与 schema 改变，不做 GUI 视觉一致性声明。
- 验证顺序：先在现有 `platform_context_agent_tests.rs` 增加使用真实 `run_tool_loop_database` 发送到本地假模型服务的矩阵，逐项比较目录和参数 schema（OpenAI、Anthropic × code/work/未绑定/未知类型），在旧 scoped 实现上应失败；然后修复生产两调用点/提示分组，验证单工具/总开关关闭、重新开启、执行前停用、MCP缓存、上下文工具及既有权限/去重回归。测试不执行真实生图，竞态用请求后禁用生图使调用被拒，避免真实配置和费用。
- 不包含：业务工具实现/协议、生图配置开关生命周期、UI、CLI、用户技能资源、安装版发布。工作区其他 Feature 正在改动，相关源码不覆盖；若全量检查因外部改动失败，记录真实错误与边界，不通过修改其他 Feature 规避。
- 代价/恢复：所有工具完整 schema 增加 token 用量，但避免没有恢复入口的硬裁剪；不添加动态工具发现新机制。回退仅本轮四个源码文件的受检 diff，不重置工作区或数据；发布前备份与替换需另获授权。
- 结果：原实现红测捕获编码项目缺生图/预览；最终平台66项、内置工具15项相关回归通过，全目标编译exit 0。矩阵含完整目录准备预算、8组合×3请求及真实预览请求业务分支；单项/全局启停和两协议执行前停用生图均通过，独立只读审查无阻断。[逐项证据、失败尝试与未验证项](../Test/REPORT-CR095-平台提示分层验证.md#bug-017所有项目统一工具供给修复2026-11-30)。未部署安装版、未实际生图，状态待验收。

下文为 2026-11-26 原实现与验证历史，默认组限制被本节取代。

## 1. 改动点

| 文件 | 改动 |
| --- | --- |
| `commands/tool_groups.rs`（新） | `TOOL_GROUPS`（core/knowledge/files/project/memory/search/server/media/panel）、`default_group_ids(kind)`、`groups_for(kind)`、`allowed_tool_names(kind)` |
| `commands/mod.rs` | `pub mod tool_groups;` |
| `commands/platform_agent.rs` | 新增 `platform_tool_defs_scoped(conn, project_id)`：按 `project.type` 过滤默认组 + MCP 仍全给；生产两处调用点（主请求、tool loop 重算）改用 scoped；旧 `platform_tool_defs` 保留全量。`is_side_effect_tool` 增 `memory_save` |
| `commands/platform_context_runtime.rs` | `Prepared` 删 `memory_context`、增 `project_kind`/`profile_line`；`load` 查 `project.type` 与 `build_profile_line`；`system()` 重写（角色+一行画像+默认组目录+技能+指引，去 TopK 注入） |
| `commands/memory.rs` | 新增 `build_profile_line(conn, scope)`（≤120 字）；`build_memory_context*` 保留但不再用于注入 |
| `commands/platform_context_agent_tests.rs`、`platform_agent.rs`(tests) | 两处测试改用默认组内工具（`get_context`/`memory_save`），保持原验证意图 |

## 2. 默认工具组

- code：core, knowledge, files, project, memory, search, server
- work：core, knowledge, files, project, memory, search, panel, media
- 未绑定：core, knowledge, memory, search

## 3. 系统提示结构

```
PLATFORM_SYSTEM_PROMPT + CONTEXT_PROMPT
当前项目 / 执行特性
你正在协助{编码/办公/未绑定助理}。
用户画像（简）：<≤120 字>（详细用 profile_get）
本次可用工具组（组内工具可直接调用；未列出不可用）：
- 组label：工具名, 工具名…
可用技能（正文按需 read_skill）：名称：描述…
使用指引：memory_search / profile_get / 知识库工具 / 不猜编号、不写未确认事实
```

## 4. 边界与回退

- 未改工具实现、授权、memory 表结构、CLI 通道。
- 回退：把两处 `platform_tool_defs_scoped` 调用换回 `platform_tool_defs`（全量）即可恢复旧行为；`platform_tool_defs` 仍在。
- 未做 P1：`enable_tool_group` 动态加载（需会话态与工具装配扩展），列为后续。

## 5. 验证

见 [REPORT-CR095](../Test/REPORT-CR095-平台提示分层验证.md)：`cargo test --lib` 607/0/11、`cargo check --all-targets` exit 0。
