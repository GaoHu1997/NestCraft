# LLD-CR166：子智能体能力传递与 AI 思考过程／侧栏优化技术方案


> **2026-12-21 已回退**：用户评价 CR-166 为负优化并要求回退代码；CR-166 源码、样式、定向测试与专用验证脚本已按用户要求恢复到 a3e0734 对应语义（其他 CR 的改动保留），见[代码回退记录](../Test/REPORT-RELEASE-20261221-CR166代码回退.md)。本方案与下述实现状态为回退前历史记录。
- **关联需求**：[CR-166](../PRD/CR-166-子智能体能力传递与AI思考过程界面优化.md)
- **归属与单特性拆分（遵循 AGENTS.md §7.2.1）**：
  - **工作包 WP-CR166-F025（后端能力传递与事件契约）**：`FEAT-025` → [STORY-129](../Plan/Story/STORY-129-平台主代理派发CLI子智能体.md#cr-166增量能力传递效率与准确性2026-12-18待确认)
  - **工作包 WP-CR166-F010（前端思考过程 UI、子智能体跳转卡与 AI 侧栏）**：`FEAT-010` → [STORY-124](../Plan/Story/STORY-124-AI会话布局与过程呈现优化.md#cr-166增量思考过程与子智能体跳转卡2026-12-18待确认)（跨域联动 `STORY-080`）
- **视觉基准**：[UI-CR166-v1.1](../UI/文档/UI-CR166-AI思考过程与子智能体侧栏优化.md) · [可操作原型](../UI/仿真原型UI.html?design=chat-thinking-cr166)
- **数据设计结论**：**无需新增数据库表或迁移脚本**。全部能力配置复用现有 `capability`、`mcp_server`、`setting_default`、`session` 表；子智能体实时活动摘要 `activity` 与传递能力快照 `capabilitiesSnapshot` 随内存运行态与既有 `nativeSubagent` `metaJson` 载体扩展，完全向下兼容旧记录。
- **状态**：2026-12-18 用户「授权编码开发，都按照推荐的执行」；已授权正式实现，开发中。[独立执行上下文、文件边界与验证义务](WP-CR166-正式实现与集成.md)。

---

## 1. 轨道 A：子智能体 CLI 能力传递方案（`FEAT-025 / STORY-129`）

### 1.1 受影响后端模块与边界

| 模块 | 规划变更点 | 明确不改边界 |
| --- | --- | --- |
| `src-tauri/src/commands/platform_agent.rs` | `subagent_tool_def()` 新增可选参数 `skills?: string[]`、`mcpServers?: string[]`、`toolGroups?: string[]`；系统提示补齐能力传递指引。 | 不改变主代理不代干、不递归、省略 `permission` 继承策略。 |
| `src-tauri/src/commands/subagent.rs` | `parse_params()` 校验新可选参数；新增 `SubagentCapabilitiesSnapshot` 与 `activity` 实时提取；更新 `platform_task_prompt()` 注入紧凑 `<nestcraft_capabilities>`；事件与快照统一使用 wire 字段 `capabilitiesSnapshot`。 | 不传递父会话对话历史、不创建受管执行账本、不改变进程生命周期与 Windows Job 回收。 |
| `src-tauri/src/commands/dispatch.rs` | `resolve_cli_subagent_provider_config()` 升级为：按 DB 启用态生成仅启用 Skill 的资源视图、逐服务 MCP 资格过滤与按需裁剪、把搜索根绑定到 ChildScope lease、按权限/域裁剪 workbench 工具参数。 | 不传递父会话 `session_id` 到浏览器桥或模型可见参数；不向外部 MCP 泄露宿主审批/图片短令牌。 |
| `src-tauri/src/commands/ai_tools.rs` & `search_tools.rs` | 工具组与搜索范围均从宿主 ChildScope 读取；`tools/list` 与每次 `tools/call` 使用相同的有效授权判断；调用时复核 lease、工具启用态和当前目录授权。临时文件只作传输，不作为授权来源。 | 不允许 CLI 参数或模型工具参数自行授予权限；本地搜索仍逐路径 canonicalize 并受 `AccessPolicy` 约束。 |
| `src-tauri/src/commands/chat_codex_dispatch.rs` & `codex_child_dispatch.rs` | CLI 主会话通过 `nestcraft_dispatch` 派发子智能体时，复用同一套能力传递与 `activity` / `capabilitiesSnapshot` 投影，确保平台主会话与 CLI 主会话同源。 | 保持 `nestcraft_dispatch` 私有桥协议及原取消/去重护栏。 |

### 1.2 Skill 传递机制（解决「仅 Claude 目录且泄露停用项」）

```text
DB capability(kind='skill', enabled != 0) + storage_layout::category("skills")
        │
        ▼  filter(enabled != 0)
  EnabledSkills[] (name, summary, canonical source, bytes)
        ├── Claude: 在 cfg.temp_dir 下创建 skills-enabled/ 完整资源视图（仅已启用技能）→ --add-dir
        ├── Claude / Codex / Grok：受控资源统一由 workbench.read_skill(name, path) 读取
        ├── 全 CLI (Claude / Codex / Grok): 在 <nestcraft_capabilities> 写入精简索引（最多 24 条，每条 name + ≤60 字用途）
        └── 若调用传入 skills: ["ui-craft", ...]:
              校验均已启用且正文单篇 ≤ 16 KiB / 总计 ≤ 32 KiB → 在 <nestcraft_subtask> 内联 <skill name="..."> 正文
              同时提供该 Skill 的受控只读相对资源访问，不把正文内联误作附件已传递
              未启用或不存在时启动前明确报错（不静默忽略显式需求）
```

- **启用态唯一来源**：仅 `capability(kind='skill').enabled != 0` 的记录可进入注入视图；目录存在、旧目录枚举或 `skill_list` 的展示回退值不能授予注入权。
- **资源载体固定**：Claude 的完整受控目录视图由 `--add-dir` 消费；Codex/Grok 不宣称原生目录挂载已受检，正文与附件一律通过内置 `workbench.read_skill` 访问。三 CLI 均可使用同一个宿主工具，Claude 额外拥有本轮临时目录视图。`resourcesAvailable` 只列本轮实际可用载体支持的 Skill，不能仅因生成了一个磁盘目录就报告可读。
- **工具合同**：规范组 `core` 的 `read_skill` 保持既有名称，增加可选 `path`：`{ name?: string, path?: string }`。无 name 列出启用技能；只有 name 读取 `SKILL.md`；name+path 读取该 Skill 根内的相对附件。path 不得为空、绝对路径或包含穿越，最大512字符；单资源最大256KiB，文本返回UTF-8 `content`，二进制返回 `encoding:"base64"`。不得把宿主原始路径或令牌放入能力快照。
- **资源安全**：受控视图只包含DB启用的完整目录；逐文件 canonicalize，拒绝符号链接或 junction 逃逸；资源工具每次调用复核 DB 启用态、根目录、相对路径、文件大小与链接目标并使用已钉住的路径读取，完成前再次复核。内联 `SKILL.md` 不代替附件的受控读取。
- **组裁剪组合**：显式 `skills` 非空要求本轮内置 workbench 与 `read_skill` 启用，且 `toolGroups` 为省略或显式包含 `core`。例如 `skills:["s"], toolGroups:["search"], mcpServers:[]` 在启动前返回 `SKILL_RESOURCES_NOT_AVAILABLE`，不暗中扩组，不借 CLI shell 绕过。`mcpServers:[]` 保留内置 workbench，不会独自使资源不可读。skills 省略时索引只声明受本轮载体支持的资源能力，缺少资源工具不伪装附件可用。
- **效率收益**：显式指定技能直接内联省去读取 `SKILL.md` 的往返；相对附件由同一受控资源根/工具提供；停用技能不进入平台注入路径。

### 1.3 MCP 传递机制（解决「单点未授权崩溃 + 全量膨胀」）

1. **逐服务资格评估**：
   - `stdio`：要求 `command` 非空且可解析为可执行命令。
   - `http` / `sse`：
      - 目标 CLI 为 `grok` 时，标注 `skipped(reasonCode: "unsupported_transport")`；
      - 缺少凭据或已明确失效的授权可在默认继承时分类跳过；显式指定则启动前返回可理解的授权错误。
      - 数据库读取、凭据解密、token 刷新基础设施失败或端点不匹配不是“未授权”：不注入该 MCP，并以脱敏、可区分的宿主错误中止派发。
2. **显式 vs 默认语义**：
    - 省略 `mcpServers`：注入 `workbench` + 全部**合格**的已启用外部 MCP；可预期的资格不符项记入 `skipped` 并在能力清单提示，不让无关、未授权服务阻断派发。
    - 传入 `mcpServers: [...]`：校验每个指定名存在、已启用且合格；任意显式指定项不合格时在启动前返回清晰错误原因；传入 `[]` 仅保留 `workbench`（最小启动开销模式）。
- **快照状态语义**：分别记录 `selected`、`injected`、`pending` 与 `confirmedConnected`。配置写入只证明已注入；只有 CLI 本轮真实发现/初始化遥测可证明连接。无可用遥测时保留 `pending/unknown`，不得由子模型自述、配置存在或历史状态推断连接成功。
- **多服务聚合**：`selected` 表示请求评估集合，`injected` 表示实际写入 CLI 配置的集合，`confirmedConnected` 必须是 injected 的子集。逐项待确认集合由 `injected − confirmedConnected` 派生（包括 workbench）；存在任一待确认项时整体 `confirmation="pending"`，全部注入项都被本轮结构化信号确认且集合非空时才为 `confirmed`。`unavailable` 只表示该 CLI 没有可用的结构化遥测能力，不等于服务连接失败；历史缺字段为 `unknown`。当前没有连接遥测时 `confirmedConnected=[]`，不凭内置服务存在或模型文字自动提升。跳过项不属于 injected；不猜测未观察到的运行期失败。

### 1.4 Workbench Tools 裁剪与权限感知

- 在 `built_in_workbench_row` 扩展只读受控启动参数；其值只用于构造宿主已签发的 ChildScope，不得单独成为授权来源：
  - `permission-ceiling`：只读时 `tools/list` 跳过 `is_write_tool(name)`，且每次 `tools/call` 保留已有运行时权限二次校验。
  - `toolGroups` 只接收仓库 `tool_groups.rs` 的规范 ID：`core | knowledge | files | project | memory | search | browser | server | artifacts | media | panel`，不再另造 `basic`、`image` 等别名。
  - 所选组集写入 ChildScope；目录构造与每次调用共用同一宿主判定，调用端直接猜测未展示工具名也必须拒绝；工具被全局停用或现有授权撤回时立即不可见、不可调用。
- **收益**：只读探索类子智能体工具 schema 数量可从 ~73 降至 15～25 个，显著降低提示词 token 占用与误调用率。

### 1.5 Search 能力与 Worktree / 会话授权目录传递（不破 BUG-031）

- **现状缺陷**：`dispatch.rs:633` 传入 `session_id = None` 给 `merge_built_in_workbench`，导致 `search_tools.rs:163` 跳过 `chat_worktree::active()`（搜错主仓而非 Worktree），且跳过 `session_extra_dirs()`。
- **修复设计**：
  - 宿主将父会话身份、父 turn、子 agent/generation、project/feature、子有效权限、活跃 Worktree 身份、搜索授权 extraDirs 与授权版本绑定到现有 ChildScope lease。会话身份只在宿主内部用于授权计算，不传入模型上下文、浏览器桥或可由 CLI 参数伪造的普通 `session_id`。
  - 搜索根快照和所选工具组是 lease 的受限能力声明。临时文件/参数仅作传输载体，不构成授权；使用防替换的 lease 引用/完整性校验并绑定当前 generation，过期、撤权、取消或代次变化立即失效。
  - 每次 `fs_grep` / `fs_glob` 调用都复核 ChildScope lease、父会话仍有效、子权限上限、Worktree 当前绑定、`search.extraDirs` 当前授权与 canonical 根；不以派发时快照取代撤权复核。`AccessPolicy` 消费可信父会话 scope，以识别 Worktree 与主仓映射及既有私密目录限制。无法验证 lease 或授权变化时 fail closed。
  - Worktree 根按当前活动 Worktree 解析；子有效权限为只读 `plan` 时不注入额外搜索目录。联网搜索只记录配置 enabled/engine 选择；不做隐式网络探测，快照字段不得把配置启用写成实际网络可达。
  - 子智能体 `workbench` **仍不接收模型可见的 `--session-id` 与 `browser::bridge_env`**，严格保持 BUG-031 隔离边界。内部传递 lease 引用也不能替代服务端逐次重新校验授权。

### 1.6 结构化实时活动摘要（`activity`）与能力快照（`capabilitiesSnapshot`）

子智能体运行事件新增两个轻量字段（向下兼容，旧记录缺省按未知/既有文案渲染）：

```ts
type ToolGroupId = "core" | "knowledge" | "files" | "project" | "memory" | "search" | "browser" | "server" | "artifacts" | "media" | "panel";

interface SubagentCapabilitiesSnapshot {
  schemaVersion: 1;
  skills: { injected: string[]; inlined: string[]; resourcesAvailable: string[]; totalEnabled: number };
  mcps: {
    selected: string[];
    injected: string[];
    confirmedConnected: string[];
    confirmation: "pending" | "confirmed" | "unavailable" | "unknown";
    skipped: Array<{ name: string; reasonCode: string; reason: string }>;
  };
  tools: { enabledCount: number; groups: ToolGroupId[] | "all"; readonlyPruned: boolean };
  search: { worktree: boolean; rootCount: number; extraDirCount: number; webSearchEnabled: boolean; webEngines: string[] };
}

interface SubagentActivity {
  phase: "launching" | "thinking" | "tool" | "waiting_approval" | "responding" | "done" | "failed" | "stopped";
  text: string;          // 单行可读“他在干嘛”，如 "正在调用 fs_grep 检索 dispatch.rs"
  toolCount: number;     // 本代次已执行工具次数
  updatedAt: number;
}
```

- **唯一 wire 字段名**为 `capabilitiesSnapshot`；展示模型可以映射成内部属性，但事件 JSON 和持久 metadata 不另用 `capabilities` 别名。快照不得包含父会话 ID、lease token、密钥或原始目录路径。
- MCP 的 `confirmedConnected` 只接受 CLI 本轮的结构化发现/初始化信号；没有信号时不把注入态转成连接态。`search.webSearchEnabled` 表示配置启用，不表示网络已实测可达。
- 后端在 `subagent.rs` 解析每条流式事件时实时刷新 `activity`：
  - 进程刚起 → `"正在初始化 CLI 与注入能力…"`
  - 收到 `thinking` → 取首句压缩为 `"正在思考：…"`（≤48 字）
  - 收到 `tool_use` → 格式化为 `"正在调用 <工具可读名> <简短目标>"`（如 `"正在检索 dispatch.rs"`、`"正在读取 search_tools.rs"`）
  - 收到审批等待 → `"等待主会话审批：<工具名>"`
  - 终态 `done` → `"已完成 · 共调用 N 次工具，点击查看完整过程"`
  - 终态 `failed` / `launch_failed` → `"启动失败：<首行原因>"` 或 `"执行失败：<首行原因>"`
- **持久化与恢复**：`project_subagent` 白名单把 `activity` 与 `capabilitiesSnapshot` 投影到 `nativeSubagent.metaJson` 顶层；事件序列继续保留实际时间顺序，快照随启动和已观察状态变化写入关联事件。会话恢复以顶层最新快照为准，并用最后一个可信同代次事件恢复最新 activity；缺少字段时按未知处理，不从当前设置或子代理输出反推。
- **旧记录兼容**：旧 `nativeSubagent`、`nestcraft_dispatch` receipt 与 Codex native 历史若没有真实子会话详情，不伪造跳转目标/activity；前端不再内联显示历史 `fullTask`、`output` 或原始调用 JSON，改为“记录不可用”或脱敏的终态摘要。存在真实只读子会话 ID 时才允许跳转。

---

## 2. 轨道 B：AI 思考过程 UI、子智能体跳转卡与侧栏优化方案（`FEAT-010 / STORY-124` + `STORY-080`）

### 2.1 受影响前端模块与文件边界

| 文件 | 规划变更点 |
| --- | --- |
| `src/modules/chat/MessageList.tsx` | ① `m.role === "subagent"` 由 `<details class="chat-agent-event">` 重构为紧凑跳转卡 `<button class="chat-subagent-link-card">`（无运行时详情的启动失败/历史项降级为紧凑状态卡 + 轻量失败原因小披露）；② `ExecutionProcess` 摘要行显示步骤构成计数（思考/工具/子智能体）并接入统一时间线容器。 |
| `src/modules/chat/SubagentPanel.tsx` | 新增「已传递能力」可折叠摘要条（消费 `row.capabilitiesSnapshot`）与同轮多子智能体兄弟切换下拉；保持 `UI-CR062` 只读底栏与 Esc 返回焦点恢复。 |
| `src/modules/chat/ChatPanel.tsx` & `AgentStatsMenu.tsx` | 头部去绝对定位防窄栏碰撞；输入框区域接入「当前能力」轻量状态胶囊及浮层；`AgentStatsMenu` 同步展示 `activity.text`。 |
| `src/modules/chat/chat-reading-column.css` / `message-zcode.css` / `chat-narrow.css` / `chat.css` | 统一过程区 CSS 变量（`--proc-indent`、`--proc-gap`、`--proc-radius`、`--proc-pad`），清理跨文件冲突的 `27px/24px` 缩进与双重 `margin/gap`；精调 `≤480px` 侧栏左右留白 `28px/12px` 与紧凑回合节奏。 |
| `src/modules/chat/sessionRuntime.ts` | `SubagentRow` 增加 `activity?: SubagentActivity`、`capabilitiesSnapshot?: SubagentCapabilitiesSnapshot` 并在 `upsertSubagent` / `hydrateSubagent` 保留更新；旧记录缺字段按 unknown/unavailable 降级。 |

### 2.2 思考过程与间距几何规范（与 UI-CR166-v1.1 严格同源）

| 元素 | 宽屏工作台（≥900px） | AI 侧栏（380–619px） | 超窄侧栏（320–379px） |
| --- | --- | --- | --- |
| 阅读列左右留白 | 居中 780px + 8px 拖拽线间距 | 左 `28px` / 右 `12px`（保留左小条） | 左 `26px` / 右 `10px` |
| 回合间距（`.chat-msgs` gap） | `22px` | `16px` | `14px` |
| 回合内间距（`.chat-turn` gap） | `14px` | `10px` | `10px` |
| 过程体节奏（`.chat-turn-process-body` gap） | `6px` | `6px` | `6px` |
| 过程详情左缩进（`--proc-indent`） | `28px`（与 20px 图标＋8px gap 对齐） | `28px` | `26px`（与已确认可视稿一致） |
| 思考/工具/子卡统一圆角 | `8px` | `8px` | `8px` |
| 思考/工具展开体内边距 | `10px 12px` | `9px 11px` | `8px 10px` |
| 思考正文最大高度 | `220px` | `220px` | `220px` |
| 子智能体跳转卡结构 | 三行：任务与状态 / activity / 能力与耗时 | 同左，元信息按可用宽度折行 | 三行且允许元信息自然折行，零横向溢出 |
| 过程区到最终答复间距 | `14px` | `12px` | `12px` |

上述尺寸只转述 [UI 几何单源](../UI/文档/UI-CR166-AI思考过程与子智能体侧栏优化.md#11-统一几何基准)。基本头部为历史、会话简题、子智能体、+；已授权存量条件入口保留，按真实可见项参与 flex，不以设计夹具未展示作为删除依据。

### 2.3 UI-SCROLL-001 滚动条义务

- 采用 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)（停止滚动 700ms 后隐藏，悬停/聚焦不唤醒，保留原生轨道宽度不抖动）。
- 适用容器：主消息流（`.chat-msgs`）、展开的思考正文（`.chat-thinking-content`）、工具输入/输出（`.chat-tool-pre`）、当前能力浮层列表（`.cap-pop-body`）、子智能体详情消息流（`.agent-msgs`）、超高输入框（`.chat-ta`）。

---

## 3. 正式编码拆分与验证策略（已授权）

用户于2026-12-18明确授权，按 `AGENTS.md §7.2.1` 在两个独立单特性子上下文实施，主上下文负责文档协调与受检产物集成：

1. **执行包 1（`FEAT-025 / STORY-129`）**：落地后端 Skill 过滤与内联、MCP 韧性过滤与按需裁剪、Workbench 权限/域裁剪、Worktree + 会话搜索授权只读快照、`<nestcraft_capabilities>` 清单与 `activity`/`capabilitiesSnapshot` 事件字段；验证：`cargo check --all-targets` + 新增子智能体能力传递定向单元测试（覆盖禁用 Skill 隔离、未授权 HTTP MCP 跳过、显式指名报错、只读工具裁剪、Worktree 与额外目录搜索快照）。
2. **执行包 2（`FEAT-010 / STORY-124` + `STORY-080`）**：按当前 `UI-CR166-v1.1` 落地前端思考过程统一样式、子智能体实时活动跳转卡、侧栏头部防碰撞、能力状态胶囊、`SubagentPanel` 已传能力条与兄弟切换；验证：`npx tsc --noEmit` + `npm run build` + 软件组件自动化断言 + 与 `UI-CR166-v1.1` 成对浅/深/宽/窄截图对照 + `UI-SCROLL-001` 动态三帧实测。

### 3.1 当前实现与验证收敛记录（2026-12-18）

- **后端（FEAT-025）**：已完成 `subagent.rs`、`dispatch.rs`、`ai_tools.rs`、`ai_file_scope.rs`、`image_artifacts.rs` 及 `dispatch_cr166_tests.rs` 中的 S166-01～07 安全加固与定向单测（**22/22 通过**，`cargo check --lib` exit 0；当前共享工作区 `lib test` 待并行编排未跟踪测试文件 `E0603` 收敛后复跑）。
- **前端（FEAT-010）**：已完成 `Composer.tsx`（含 `scopeKey` 能力重读）、`MessageList.tsx`（实时活动跳转卡、工作轮最后一条 thinking 流式摘要、单轴过程容器）、`SubagentPanel.tsx`（可折叠 `capabilitiesSnapshot`、`1/N` 兄弟切换胶囊、仅基于同代相邻可信事件时间戳推导 `thinkingMs`）、`chat.css`（`.chat-scroll-bottom` 静止透明不遮挡、hover/focus-within 显示）及相关样式；`tsc`、`vite build`、聊天回归 **48/48**、`cr101-stats-view` **27/27** 与第八轮组件/动态滚动 **316/316** 通过。
- **未决项**：底部 `StatsBar` 遵循 FEAT-012 / CR-101 权威分组省略规则（不伪造累计 Token 与工具耗时），与 UI-CR166-v1.1 静态 `.stats-bar` 示例存在跨特性显示差异（`V166-R1`），连同真实 Tauri/CLI/供应商未验证项见[集成验证报告](../Test/REPORT-CR166-能力传递与思考界面集成验证.md)。
