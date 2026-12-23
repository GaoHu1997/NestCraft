# STORY-241：会话记忆注入开关

- 类型：用户故事
- 所属 Feature／PRD：[FEAT-026 个人记忆层](../Feature/FEAT-026-个人记忆层.md)／[CR-180](../../PRD/CR-180-会话记忆注入开关.md)
- 来源与确认依据：2026-12-21 用户要求「在设置，会话中加一个记忆开关，默认开启，关闭后不再有项目/全局记忆」，并明确授权编码；2026-12-22 用户补充「左侧标题只要记忆，右侧状态已足够；关闭后不要积累记忆」，确认将关闭范围扩展到所有 scope 的 AI 读取、写入、注入与自动抽取。
- 负责人／优先级／状态／依赖：主代理／P0／开发中／依赖既有 `memory.inject.enabled` 设置键、`memory::injection_enabled*` 判定与三层记忆工具。
- 目标：作为用户，我希望一键停用所有 AI 记忆的读取、写入与积累，以便当前会话完全不使用历史记忆且不新增记忆。

## 本次包含／不包含

- 包含：设置开关（默认开）、所有 scope 的 AI 记忆工具和注入门禁、自动抽取开关门禁及提交前复核、关闭态说明和快捷浮层禁用。
- 不包含：记忆抽取算法变化、DB 迁移、删除既有记忆、Owner 记忆管理页改版；Owner 显式手动维护既有记忆继续允许。

## 验收标准

- AC-STORY-241-01：设置 → 通用 → 会话与行为出现左侧仅为「记忆」的行，开关默认开启；右侧开关旁只显示一次「开启／关闭」状态并随说明切换，不出现重复徽章。
- AC-STORY-241-02：保存写入 `memory.inject.enabled=true|false`；重新打开设置显示与保存值一致；键缺失时按开启处理。
- AC-STORY-241-03：关闭后新旧会话的 system 不含画像或任何 scope 记忆；所有 scope 的 `memory_search`／`memory_list`／`profile_get` 返回 disabled/reference-only 空结果、不泄露内容或数量。
- AC-STORY-241-04：关闭后 `memory_save`／`memory_forget` 对 session/project/global 均拒绝；`memory.inject.enabled` 缺省仍开启，重新开启恢复 AI 读写与注入。
- AC-STORY-241-05：关闭后自动抽取在启动前被阻止；若进行中的模型抽取尚未提交，则落库前复核开关并舍弃结果。`memory.extract.enabled` 仍是独立条件，两个开关均开启才允许抽取。
- AC-STORY-241-06：关闭态在会话记忆浮层不加载内容/计数，所有层级页签及快捷新增、迁移、删除、清空、手动提炼均不可用，并明确说明既有记录保留且可由 Owner 手动维护。
- AC-STORY-241-07：设置行不破坏页面布局、脏检查与保存流程；浅/深主题视觉一致。

## 方案

- [LLD-CR180](../LLD/LLD-CR180-会话记忆注入开关实现方案.md)
- 工作包：[WP-CR180-FEAT026](../LLD/WP-CR180-FEAT026-会话记忆注入开关工作包.md)
- UI：[UI-CR180-v2](../../UI/文档/UI-CR180-会话记忆注入开关.md)

## UI 准入

- 场景/状态：设置通用页会话与行为分组；开关开／关；唯一状态与说明同步；深色；关闭态会话提示和禁用浮层。
- 可视设计：`docs/UI/memory-inject-cr180/index.html`（UI-CR180-v2），入口 `docs/UI/仿真原型UI.html?design=memory-inject-cr180&scene=settings`。
- 覆盖：开关开／关、关闭态会话提示、无内容/计数且所有页签和快捷操作禁用；图片卡不属于本 Story。
- 授权：用户 2026-12-21 明确要求；设计稿先行。
- UI-SCROLL-001：遵循 UI-CR049-v1；设置正文 `.set-scroll` 与记忆浮层内容按需滚动，700ms 停止隐藏；本次没有新增滚动区域。验证设计脚本的原型设置正文行为，并在软件侧记录真实可执行范围。
- 对照计划：真实 `SettingsGeneral` 与 `SessionMemoryMenu` harness 和原型同视口浅/深成对截图；状态禁用另做功能验证。

## 实现位置

- `src/modules/settings/SettingsGeneral.tsx`、`src/modules/settings/general.css`、`src/modules/chat/SessionMemoryMenu.tsx`
- `src-tauri/src/commands/memory.rs`（后台抽取）
- `src-tauri/src/commands/memory_tools.rs`
- `src-tauri/src/commands/platform_context_runtime.rs`（复核既有总注入门禁）
- 定向单测：`memory_tools`／设置组件

## 验证结果

2026-12-22：UI 原型 `verify-cr180-design.mjs` 26/26、0 页面错误；真实前端组件 harness `verify-cr180-software.mjs` 15/15、0 页面错误（含 `SettingsGeneral`、关闭态 `SessionMemoryMenu` 无内容/计数/快捷操作、开启态恢复）。子代理此前同工作区 `cargo check --lib` exit 0；本代理新复跑在线模式遇 crates.io index 超时，离线模式在工作区既有 `database.rs`（`OptionalExtension`／ODBC `ResultSetMetadata` trait）报错，未能复现通过。`cargo test --lib memory` 先前测试二进制已编译，但启动报 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`，行为单测未执行。`npx tsc --noEmit` 与 `npm run build` 被工作区既有 `src/App.tsx` 类型错误阻断；`npx vite build` 被其引用缺失 `src/modules/database` 阻断。真实 Tauri/WebView2、同条件成对正式 UI 视觉核验、用户验收未执行。详情见 [REPORT-CR180](../../Test/REPORT-CR180-记忆总开关语义修正验证.md)。

## 验收结论及依据

待验收。UI-SCROLL-001 设计原型状态验证通过；真实软件滚动行为、正式桌面视觉与后端运行行为仍待验证，不将构建阻断或未运行测试记为通过。
