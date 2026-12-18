# LLD-CR167：AI 会话三层记忆架构与界面治理实现方案

- 关联需求与 Story：[CR-167](../PRD/CR-167-AI会话三层记忆架构与知识库去污优化.md) ／ [FEAT-026](../Plan/Feature/FEAT-026-个人记忆层.md) ／ [STORY-105](../Plan/Story/STORY-105-记忆抽取与合并服务.md)、[STORY-106](../Plan/Story/STORY-106-记忆工具.md)、[STORY-108](../Plan/Story/STORY-108-会话结束后台抽取任务.md)、[STORY-109](../Plan/Story/STORY-109-记忆管理界面.md)
- 日期与状态：2026-12-18 · 已实现并通过编译/单测/构建验证（待用户验收）
- 关联 UI 与数据设计：[UI-FEAT-026-v3](../UI/文档/UI-FEAT-026-记忆管理界面.md#cr-167--ui-feat-026-v3三层记忆治理中心与会话记忆浮层2026-12-18) ／ 复用 [DB-FEAT-026](../DB/DB-FEAT-026-个人记忆数据设计.md)（零破坏扩展 `scope = 'session:<id>'`）

## 1. 当前实现诊断与架构选型

### 1.1 原实现痛点
1. **无会话临时层**：`memory.rs` 的 `valid_scope` 与 `merge_routed` 仅区分 `global` 与 `project:<id>`；未绑定项目的会话在 `merge_routed` 中因 `project_id` 为 `None` 直接回退至 `"global"`，导致单次会话中的琐碎问答全部落入个人记忆知识库。
2. **全局个人记忆零门槛**：自动抽取结果只要带 `personal`，哪怕是 `importance = 1` 的顺手测试或 `trust = "external"` 的外部网页摘录，也会直接写入 `global` 并触发 `memory_sync::sync` 生成 Markdown 文件。
3. **缺少跨层晋升/降级与会话联动清理**：既无后端 `move_item_scope` / `delete_by_scope` 接口，界面也仅有一个平铺的 `<select>`，无法体现三层记忆的职责边界，也无法在 AI 会话面板内就近查看或提炼当前会话便签。

### 1.2 借鉴机制与取舍（以本项目术语沉淀）
1. **工作便签与长期归档解耦机制**：将高频易变的「当前对话工作上下文（`session:<id>`）」与「项目长期规范（`project:<id>`）」、「跨项目个人归档（`global`）」物理分层；默认优先向低层收敛，按需显式提炼晋升。
2. **宿主可信作用域绑定（剥离调用方伪造身份）**：所有 AI 工具调用仅信任宿主 `ToolContext { project_id, session_id }`，模型传入的 `scope` 只允许语义枚举 `session | project | personal`（或与当前上下文完全一致的 `session:<sid>` / `project:<pid>`），杜绝跨会话、跨项目读写与污染。
3. **热路径工具与后台分流管理器双通道协同**：对话过程中 AI 可通过 `memory_save(scope=session|project|personal)` 主动记录，轮次结束后后台抽取器按三层提示词 + 代码硬门禁自动分流。

## 2. 数据与存储设计（复用 DB-FEAT-026）

- **零 DDL 破坏性变更**：复用既有 `memory_item` 与 `memory_profile` 表结构及 `idx_mem_scope(scope, kind, status)`、`idx_mem_key(scope, memKey)` 索引。
- **`scope` 三层编码规范**：
  - 会话临时记忆：`session:<sessionId>`
  - 项目长期记忆：`project:<projectId>`
  - 全局个人记忆：`global`
- **知识库镜像严格单源**：`memory_sync.rs` 继续严格执行 `WHERE scope='global' AND status='active'`，确保 `session:*` 与 `project:*` 永远只驻留本地 SQLite 隔离表，绝不导出到 `data/knowledge/memory/`。
- **会话删除联动回收**：在 `chat::chat_session_delete` 事务内调用 `memory_store::delete_by_scope(&tx, &format!("session:{id}"), true)`，物理清理该会话的 `memory_item` 与 `memory_profile`，不留孤儿记录。

## 3. 后端核心流程与接口契约

### 3.1 三层抽取与防污门禁（`src-tauri/src/commands/memory.rs`）
- `parse_extraction`：解析 `memoryScope` / `scope` 为 `"personal" | "project" | "session" | "unspecified"`（兼容 `temporary` / `ephemeral` / `scratch` 别名）。
- `merge_routed_with_session(conn, project_id, session_id, items, source_ref)`：
  - `personal`：当 `trust == "external" || importance < 3` 时强制降级（有 `session_id` 落 `session:<sid>`，否则有 `project_id` 落 `project:<pid>`）；仅 `trust == "own" && importance >= 3` 进入 `global`。
  - `project`：有 `project_id` 落 `project:<pid>`；无 `project_id` 但有 `session_id` 时落 `session:<sid>`（修复无项目会话污染 `global` 的缺陷）。
  - `session`：优先落 `session:<sid>`。
  - `unspecified`（旧格式兼容）：有 `project_id` 保守留 `project:<pid>`（保持历史单测契约一致），否则有 `session_id` 留 `session:<sid>`。
- `move_item_scope(conn, id, target_scope)`：
  - 校验目标 `valid_scope`；构造 `Extracted`（迁入 `global` 时 `importance` 至少保底为 `3`）在 `target_scope` 执行 `merge` 去重合并，将原条目 `soft_delete` 保留溯源，重建新旧两侧 `memory_profile`。

### 3.2 AI 工具层（`src-tauri/src/commands/memory_tools.rs` & `ai_tools.rs`）
- 5 个既有工具（`TOOL_COUNT` 保持不变，完全兼容 `cr111_catalog_budget` 128K 上下文预算门禁）：
  - `memory_search` / `memory_list`：`scope` 支持 `session | project | personal`，省略时联合查询 `global` + 当前 `project:<pid>` + 当前 `session:<sid>`。
  - `memory_save`：`scope` 支持 `session | project | personal`；当有 `session_id` 且模型省略 `scope` 时，默认落 `session:<sid>`。
  - `memory_forget`：`validate_item_access` 同时校验 `project_id` 与 `session_id`，猜到其他会话或其他项目的条目 ID 亦拒绝删除。
  - `profile_get`：支持按 `personal | project | session` 读取对应层级画像/摘要。

### 3.3 Owner UI Tauri IPC 命令扩展（`src-tauri/src/commands/memory_tools.rs` & `lib.rs`）
新增并注册 4 个仅限桌面端 Owner UI 调用的命令（AI 工具层不可调用）：
1. `memory_create_item(scope, kind, content, importance, mem_key)`：手动在指定层级新增记忆，若 `scope == "global"` 同步更新个人知识库。
2. `memory_move_item_scope(id, target_scope)`：跨层晋升/降级记忆；若源或目标涉及 `"global"`，自动执行 `memory::sync_personal` 增删知识库 Markdown 与索引。
3. `memory_clear_session(session_id, hard)`：一键清空指定会话的临时记忆并重建会话摘要。
4. `memory_tier_overview(project_id, session_id)`：返回 `{ globalActive, allProjectActive, allSessionActive, currentProjectActive, currentSessionActive }` 供三层看板与会话角标实时展示。

## 4. 前端与界面职责划分

1. `src/api/memory.ts`：补齐 `MemoryTier`、`MemoryTierOverview`、`scopeTier`、`scopeTierLabel` 及 4 个新增 IPC 封装。
2. `src/modules/memory/MemoryPane.tsx`：三层记忆治理中心——顶栏、三列三层架构切换卡、二级项目/会话目标栏（含分流抽取本会话、清空临时记忆）、三视图页签（记忆条目 / 层级画像 / 统计分布）与新增记忆弹窗。
3. `src/modules/memory/MemoryList.tsx`：三层主题左边框卡片、层级徽标、「知识库同步」徽标、行内「提炼到项目 / 升为个人 / 降级归属 / 编辑 / 删除」及跨层迁移弹窗。
4. `src/modules/memory/MemoryProfile.tsx`：支持三层差异化标题提示与画像摘要直接编辑保存。
5. `src/modules/chat/SessionMemoryMenu.tsx` + `ChatPanel.tsx` + `overlay.tsx`：在 AI 会话顶栏挂载三层记忆快捷浮层，复用 `ChatOverlayProvider` 互斥管理外点与 `Escape` 关闭。

## 5. 工作包义务清单（含 UI-SCROLL-001）

| 义务编号 | 类别 | 具体要求与采用基准 | 责任文件 | 验证方式 |
| --- | --- | --- | --- | --- |
| `OB-CR167-01` | 后端隔离 | 三层 `scope` 解析、可信 `ToolContext.session_id` 校验、防跨会话/跨项目越权 | `memory_tools.rs`、`ai_tools.rs` | Rust 单测 `memory_tools::tests` |
| `OB-CR167-02` | 防污门禁 | 自动抽取三层提示词、`personal` 重要度与信任度门禁、知识库仅同步 `global` | `memory.rs`、`memory_sync.rs` | Rust 单测 `three_tier_extraction_gates_personal_and_promotes_session_cleanly` |
| `OB-CR167-03` | 跨层流转 | `move_item_scope`、`delete_by_scope`、会话删除联动清理 | `memory.rs`、`memory_store.rs`、`chat.rs` | Rust 单测 + `cargo check --lib` |
| `OB-CR167-04` | 预算门禁 | 工具 schema 与平台 system 指引更新后仍满足 128K 全目录上下文预算 | `ai_tools.rs`、`platform_context_runtime.rs` | Rust 单测 `cr111_catalog_budget` 5/5 |
| `UI-SCROLL-001` | 滚动条硬约束 | 采用 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)：`.memory-scroll`、`.memory-loading`、编辑 `textarea` 与 `.chat-mem-list` 仅保留 `overflow-y:auto` + `scrollbar-gutter:stable`，由全局 `scrollbar.ts` 驱动滚动显隐、700ms 停止隐藏，原型 `.scroll-area` 同步 700ms 规则 | `src/theme/memory.css`、`src/modules/chat/chat-actions.css`、`docs/UI/memory-manager/index.html` | 代码审查 + 原型脚本核验（真实桌面动态三帧截图待桌面端联调补齐） |
