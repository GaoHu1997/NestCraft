# LLD-CR201：工作区默认项目与模型交互调整实现方案

- **状态**：**已授权编码并实现（2026-12-25 用户「授权编码」）· 两个独立执行会话完成 · 隔离软件验证 FEAT-021 29/29、FEAT-014 86/86 · 待验收**；未发布、未打包、未提交。本文保留设计期方案与契约，实际实现结果见 §8。
- **关联**：[CR-201 需求](../PRD/CR-201-工作区默认项目与模型交互调整.md)／[STORY-251 CR-201](../Plan/Story/STORY-251-工作区多项目会话树.md#cr-201默认项目2026-12-25仅需求设计)／[STORY-247 CR-201](../Plan/Story/STORY-247-模型检测三题整数指纹重设计.md#cr-201提示行移除与单题重试2026-12-25仅需求设计)／[STORY-128 CR-201](../Plan/Story/STORY-128-模型路由组与上下文保持.md#cr-201模型路由默认折叠与默认路由进入选择器2026-12-25仅需求设计)
- **设计**：[UI-CR196-v1.5 §16](../UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)／[UI-CR193-v5](../UI/文档/UI-CR193-模型检测三题指纹重设计.md)／[UI-CR174-v4](../UI/文档/UI-CR174-模型路由精简与Auto默认组设计.md)／[UI-CR201-v1](../UI/文档/UI-CR201-模型选择器默认路由设计.md)
- **数据**：[DB-CR201](../DB/DB-CR201-工作区默认项目数据设计.md)；模型检测与路由无表结构/迁移变更。
- **验证**：[REPORT-CR201-设计验证](../Test/REPORT-CR201-设计验证.md)（`node scripts/verify-cr201-design.mjs` 70/70，设计层）。

## 0. 工作边界与拆分

- 本 CR 跨 3 个交付面，但只涉及 2 个 Feature：
  - **FEAT-021／STORY-251**：部分 A（工作区默认项目 + 新存储目录 + 项目列表隔离）。
  - **FEAT-014**：部分 B（STORY-247 模型检测提示行与单题重试）与部分 C（STORY-128 模型路由折叠 + 模型选择器默认路由）。
- 依 §7.2.1，未来正式实现须按 Feature 拆分为独立执行会话/工作包（FEAT-021 一包；FEAT-014 一包，内含 STORY-247 与 STORY-128 两个可独立验证的 Story，但同一执行包只能在同一 FEAT 内；STORY-247 与 STORY-128 的写入文件无交集，可在同一 FEAT 执行会话内按顺序验证）。本设计阶段未修改任何源码。

## 1. 部分 A：工作区默认项目（FEAT-021／STORY-251）

### 1.1 数据与启动初始化

- 复用既有 `project` 表（不新增字段/表），新增**系统默认项目**记录：
  - `id = 'default'`（稳定保留标识，禁止被普通项目占用；`create_project` 校验保留 ID，`update_project`/`delete_project` 拒绝操作系统项目）。
  - `name = '默认项目'`、`kind = 'work'`、`icon = 'sparkles'`、`iconColor = 'blue'`、`owner = ''`、`description = '系统默认项目，用于临时任务；文件保存在数据目录 default-project/'`、`tags = []`。
  - `rootUri = storage_layout::category("default-project")` 返回的绝对路径（默认 `<安装目录>/data/default-project`；自定义数据根时 `<数据根>/default-project`）。
- 存储分类：`src-tauri/src/storage_layout.rs` 的 `CATEGORIES` 追加 `"default-project"`；`migrate_on_startup` 把该分类按既有“逐文件合并、缺失补齐、已有不覆盖”迁移（切换数据根时随迁），目录创建失败按既有存储错误处理，不阻塞其它类别；详见 [DB-CR201 §2](../DB/DB-CR201-工作区默认项目数据设计.md) 与 LLD-CR081 增量。
- 启动初始化：`db::init` 完成后调用 `projects::ensure_default_project(&conn, root)`：
  - 若 `project` 无 `id='default'` 记录 → 用固定字段插入（`createdAt=updatedAt=now`）；
  - 若已存在 → 仅把 `rootUri` 与 `name='默认项目'` 同步为当前数据根/固定值（数据根变更后自动指向新目录），不触碰其它字段与关联会话；
  - 幂等，可重复执行；失败时启动继续并按既有日志记录，不阻断其它项目（下次启动重试）。
- 会话归属：默认项目下的会话仍写既有 `session` 表（`projectId='default'`）；创建/重命名/置顶/分叉/归档/删除/查询复用既有命令，不新增第二套存储；既有 `list_sessions` 等按项目过滤逻辑不变。归档会话表 `session_archive` 同样按 `projectId` 记录；存在归档时 `chat_archived_projects` 返回 `default`，前端以「默认项目」名称显示分组（见 §1.4）。

### 1.2 后端接口

| 接口 | 变更 | 说明 |
| --- | --- | --- |
| `list_projects`（既有） | 语义保持：仅返回普通项目（`WHERE id <> 'default'`） | 项目管理页、主菜单计数、知识库等项目选择器、添加项目候选等既有调用方天然不含默认项目 |
| `workspace_default_project`（**新增**） | 返回 `Project` | 调用 `ensure_default_project`（幂等）并返回默认项目记录；仅工作区/归档页按需使用；无需参数 |
| `create_project`（既有） | 校验 `id != 'default'`、`name` 不强制保留（仅 ID 保留） | 避免与系统记录冲突；原项目创建流程不改 |
| `update_project` / `delete_project`（既有） | 对 `id='default'` 返回明确错误「默认项目为系统内置，不能修改/删除」 | 界面不提供入口，服务端仍守卫 |
| 工作区成员 `setting_default` `workspace.projects.v1`（既有） | 不写入 `default`；无需迁移 | 默认项目不依赖成员列表，始终显示；旧成员数组原样保留 |

- `Project` 结构的 `kind/icon/iconColor/owner/description/tags/storyTotal/storyDone/runningCount` 字段沿用既有；默认项目列表不参与项目统计（`storyTotal=0` 等由普通项目查询保持）。
- 测试（编译通过需在可运行环境执行）：Rust 单测覆盖 `ensure_default_project` 幂等/插入/rootUri 同步、`list_projects` 排除 default、`update/delete/create` 拒绝保留 ID；存储布局单测覆盖 `default-project` 分类建立与切换数据根合并（不覆盖既有文件）。

### 1.3 前端工作区（`src/modules/workspace/WorkspaceHome.tsx` + `workspace.css`）

- 数据加载：现有 `Promise.all([api.listProjects(), ...])` 之外并行获取 `api.workspaceDefaultProject()`；`projects` 数组保存普通项目；新增 `defaultProject` 状态（失败降级为常量对象 `{ id:'default', name:'默认项目', kind:'work', icon:'sparkles', iconColor:'blue', rootUri:'data/default-project' }`，但正常应来自后端）。
- 左树渲染：
  - 无搜索：`<div class="ws-default-group">{projectGroup(defaultProject)}</div>` 后接普通项目列表容器（`.ws-proj-list`）；`.ws-default-group { margin: 0 0 12px; }`，`.ws-proj--default .ws-proj-ico { background: var(--primary-soft); color: var(--primary-strong); }`，`.ws-proj-badge` 16px 高「默认」徽标。
  - 搜索：搜索集合 = `[defaultProject, ...普通项目]`，默认项目命中（名称或会话标题）时置顶展示，否则隐藏；搜索提示「找到 N 个会话」计入默认项目命中；空结果文案沿用。
  - 默认项目组复用 `projectGroup` 渲染折叠/会话列表/最近 5 条/查看更多等逻辑；头部 `ws-proj-head` 仅渲染「+ 新建会话」按钮（`data-act="new-session"`，toast 文案按设计），不渲染 `project-menu` 按钮与项目菜单；`data-project="default"`、`data-default-project="true"`、`aria-controls="ws-sess-default"`。
  - 头部计数 `totalProjects = state.workspace.length + 1`；`totalActiveSessions` = 默认项目有效会话数 + 普通项目合计；标题属性同步。
  - 空普通项目时：不渲染原「工作区还没有项目」整页空态；默认项目组下方增加 `.ws-empty--inline`（「尚未添加常用项目」+ 说明 + `open-add-project` 按钮）；`renderConvEmpty` 改为未选择会话的引导文案。
  - 移除逻辑：`removeProjectFromWorkspace` 前置守卫 `projectId === 'default'` 直接返回（toast「默认项目固定在工作区，不能移除」），正常 UI 不出现该入口。
  - 项目列表/会话事件：默认项目会话变更继续复用既有 `app:chat-sessions-changed` 等事件；`app:projects-changed` 刷新普通项目列表，不影响默认项目。
- CSS（`src/modules/workspace/workspace.css`）：新增 `.ws-default-group`、`.ws-proj--default`、`.ws-proj-badge`、`.ws-empty--inline`；深色主题沿用既有语义变量，不新增硬编码颜色；普通项目行/间距/滚动条规则不变。

### 1.4 归档页与项目管理页联动

- 项目管理页 `ProjectHome.tsx`、`Workspace.tsx` 及 `App.tsx` 的项目列表继续使用 `list_projects`（不含默认项目），因此无需改 UI；主菜单「项目管理」计数自然保持普通项目数。
- 「添加项目 → 已有项目」候选来自 `projects`（不含默认项目），天然排除；「新增项目」沿用 `ProjectFormModal`（不新增默认相关选项）。
- `SettingsArchive.tsx`：若 `chatArchivedProjects()` 返回 `projectId='default'` 分组，前端将显示名映射为「默认项目」（可调用 `workspaceDefaultProject` 获取或直接常量映射；项目下拉新增该项仅在存在归档记录时出现）；其归档/恢复/删除流程不变。
- 知识库授权、办公种子等既有项目选择器继续只看到普通项目（默认项目不适合作为项目级知识授权对象，本稿不新增该能力）。

### 1.5 验证计划（正式编码后）

- `npx tsc --noEmit`、`npm run build`、`cargo check --lib --offline`、Rust 定向单测（在可运行环境）。
- 扩展隔离组件验证（`verify-cr196-software.mjs` 或独立 `verify-cr201-software.mjs`）：mock IPC 新增 `workspace_default_project` 返回默认项目；断言默认项目置顶/徽标/无菜单/新建会话/12px 间距/计数/搜索/空态/项目管理排除；`UI-SCROLL-001` 左树三态动态；浅深 1440/1100/390 截图与设计同条件对照。
- 真实 Tauri/WebView2 整窗、真实 SQLite 与 `data/default-project` 目录、真实会话写入、用户验收另记；未验证不得宣称通过。

## 2. 部分 C1：模型路由默认折叠（FEAT-014／STORY-128）

- 文件：`src/modules/settings/SettingsModelRouting.tsx`、`src/modules/settings/cr118-routing.css`（如需统一类名可增补 class，不改其它设置页）。
- 状态：新增页面视图状态 `expanded = useState<Set<string>>(new Set())`（初始空集 → 全部折叠，不写数据库/本地存储，不调接口）；切换设置分页/重新进入重置为空（组件卸载或进入页 effect 重置）。搜索 `query` 保持既有过滤，不影响 `expanded`。
- 卡片渲染：
  - `Auto` 与每个自定义组卡片头改为 `<div class="card-head">` 内 `<button type="button" class="card-head-main card-fold-btn" data-act="toggle-expand" aria-expanded={expanded} aria-controls=...>`，两行内容（名称+策略/系统默认徽标+`已启用/已停用` 状态徽标+失效告警；摘要行），右侧保留 `.route-expand` 箭头按钮（`aria-expanded`、`aria-label`「展开/折叠 <名称> 路由详情」）与 `.switch`。
  - 点击主区或箭头：仅切换该组在 `expanded` 中的存在状态；开关 onClick 保持原有启停 API，不改变 `expanded`。
  - 详情容器 `.route-details` 仅在展开时渲染/显示原有内容（Auto 三档槽位、档位顺延说明、配置按钮；自定义组回退链、说明、编辑、删除）；折叠态不渲染交互按钮或使用 `hidden`。
  - CSS：`.auto-card`/`.route-card` 内边距 12px 14px、折叠上下 12px；`.custom-list` gap 12px；`.card-name` 13px/650；`.card-desc` 11px/1.5；`.badge.state.on/.off` 颜色；`button.card-fold-btn` reset；保持现有抽屉/搜索/em 样式；`UI-SCROLL-001` 规则不变。
- 风险：现有 CR-174 正式组件实现可能把展开状态用于其他行为（如 CSS `.is-collapsed`），需确保仅表现层变化；数据/接口零变化。既有 v2 视觉验收不被追认为 v4；v4 完成后需补齐成对截图与用户验收。

## 3. 部分 C2：模型选择器默认路由（FEAT-014／STORY-128）

### 3.1 候选数据与默认路由可用性

- 现状：`src-tauri/src/commands/model_routing.rs::candidates` 只输出启用且有有效成员的组；`ModelPicker.tsx` 在 `compatibleModels` 中再按当前运行器/CLI 协议过滤，因此 `Auto` 在未配置/停用/协议不兼容时完全不出现（用户反馈的“默认的路由没有在模型选择列表中出现”）。
- 方案（只读、无 DB 变更）：
  - 新增只读 Tauri 命令 `model_routing_auto_status() -> AutoRouteStatus`，由 `model_routing` 模块计算：
    ```json
    {
      "enabled": true,              // AutoRouteGroup.enabled
      "hasValidMembers": true,      // 至少一个 tier 成员能解析到有效（非停用、模型存在）真实候选
      "protocols": ["openai", "anthropic"] // 有效成员覆盖的上游协议（去重）
    }
    ```
    无路由配置/解析失败时返回安全默认（`enabled=true, hasValidMembers=false, protocols=[]`）并保持其它接口行为；不新增表。
  - 既有 `model_candidates` 保持向后兼容：当 Auto 可用时仍输出既有候选（继续用于可选行与实际选择）；若实现中发现 `Auto` 在有有效成员时仍未输出（需用测试覆盖 `candidates` 含 `route-auto::*`），先修复该既有缺陷并补 Rust 单测，不改候选字段结构。
  - 前端 `src/api/index.ts` 增加 `modelRoutingAutoStatus()` 与 `AutoRouteStatus` 类型；`ModelPicker` 在其 overlay 打开/刷新模型时读取（与模型列表并行；失败时前端按 `hasValidMembers=false` 降级，不阻塞其它供应商模型）。
- 前端状态判定（`ModelPicker.tsx`）：
  - `autoEnabled && autoStatus.hasValidMembers` 且（平台运行器 或 `protocols` 包含当前 `cliId` 所需协议）→ **ready**；否则依次：`!autoStatus.enabled` → `disabled`；`!hasValidMembers` → `unconfigured`；否则 → `incompatible`。
  - 在模型分组逻辑中：真实供应商分组照旧；「路由组」分组合成：第一条为 `Auto`（可用时取候选对象 `route-auto`，不可用时构造只读展示行：`{ providerId:'__route_groups__', providerName:'路由组', modelId:'route-auto', displayName:'Auto', routeState }`，不进入 `onChange` 保存路径）；随后附加既有可用自定义路由候选行（保持 CR-118/122 原组名一行）。`groups` 末尾始终包含路由组（即使只有不可用 Auto）。
  - 计数：路由组模型数 = Auto(1) + 可用自定义路由组数（与渲染行数一致）。
  - 行渲染：Auto 行前加 `.mr-tag.default`「默认」；不可用行加 `aria-disabled="true"`、`.is-unavailable`、标签（`待配置模型`/`已停用`/`不适用当前 CLI`，`warn` 或灰底）、能力位替换为「—」；点击事件对不可用行直接 return；在模型列表顶部插入 `.picker-hint[role=status]` 对应文案（见 UI-CR201-v1 §2.2）。
  - 选中态：选中 Auto（可用）时沿用 `providerId='__route_groups__'`、`modelId='route-auto::<protocol>'` 既有协议选择规则；触发条 `providerLabel`/`modelLabel` 显示「路由组 · Auto」；底部思考等级区：`curModel` 为 Auto 时渲染禁用滑块与「跟随分发档位模型」文案与反馈句（`ModelPicker.tsx` 中新增 `isAutoRoute` 分支，不改变 `onChange` 保存逻辑）。
  - 既有失效保护不变：`modelStale`/失效 `unavailableModel` 行为保留，不静默切换。
- 测试计划（正式编码后）：Rust 单测覆盖 `model_routing_auto_status` 四态数据（无配置/有成员/停用/协议集合）与 `candidates` 含 Auto；前端隔离组件（`verify-cr201-software.mjs` 或现有 chat 组件 harness，mock IPC）断言 4 种 Auto 态、标签/提示/不可点击/计数/搜索/选中切回/触发条/思考等级区；`UI-SCROLL-001` 真实滚轮三态与嵌套隔离；浅深 1440/1100/390 设计与软件成对截图及差异结论。

## 4. 部分 B：模型检测（FEAT-014／STORY-247）

### 4.1 前端（`src/modules/settings/SettingsModelProbe.tsx` + `cr193-probe.css`）

- **移除状态行**：删除 `metaText`、`metaLine` 计算与 `.cr193-cfg-meta` 常规渲染；`providerNotice`（原选择模型被删除/停用后的清理提示）改为既有 `toast` 提示一次；配置读取失败保留单独错误分支，class 改/沿用 `.cr193-cfg-alert`（`role="alert"` + 重试按钮）。保留 `runDisabled` 逻辑与按钮状态（开始/重新检测禁用规则不变）。
- **固定尺寸**：`.cr193-cfg { height: 100px; }`、错误态 `.cr193-cfg.has-alert { height: 122px; }`；页面容器高度正常 522px、错误 544px（按现有 CSS 实际选择器调整），其余卡片高度不变；≤720px 自适应保持 `height:auto`。
- **单题重试**：
  - 现有失败/无效挑战卡按钮 `onRetry` 从 `rerollQuestionAndRetry(index)`（会换整组题并整组 `run`）改为 `retrySingleChallenge(index)`：
    - 置 `retryingIndex = index`，仅把该题运行时样本置为 running；保持其他三题 `runtimeSamples`/`report.samples` 不动；
    - 调新 API `api.modelDetectRetry(providerId, modelId, runId, index, { prompt: challenge.prompt, count: challenge.count }, onDetectEvent)`（契约见 §4.2）；后端只请求该题并返回完整新报告（其中另外两题样本与旧值一致）；期间结果区渲染 pending「正在重试第 N 题…」；
    - 完成后 `setReport(nextReport)`，清除 `retryingIndex`；自动按返回结果展示完整排名/置信度或部分排名。
    - 停止检测复用 `modelDetectCancel(runId)`。
  - 分布异常提醒条的动作继续 `rerollQuestionAndRetry(index)`，但改为「只替换该题题面 + 只重试该题」：新增 `rerollSingleAndRetry(index)`：调用 `modelDetectChallenges()` 取一组新题，仅取 `res.challenges[index]` 替换本地 `challenges[index]`（其它两道保持），随后调用 `retrySingleChallenge(index)`（用新题面）；不重置其它题结果。
  - 「换一组提示词」`refreshPrompts` 保持整组换题、清空所有样本与结果、回到待检测。
- **结果/挑战卡**：保留「x / 3 有效」与「有效样本 x / 3」；pending 态根据 `retryingIndex` 显示重试文案；挑战卡状态只有被重试题变为取样中。
- 无数据库/表变更。

### 4.2 后端（`src-tauri/src/commands/model_probe/detect.rs` + `fingerprint/mod.rs` + `lib.rs` 注册）

- 提取 `fingerprint::detect` 内两道关键逻辑（纯重构，不改行为）：
  1. 单题取样：把循环体抽出为 `sample_challenge(target, model, reasoning, cancelled, index, (prompt,count)) -> (Option<Output>, Value /*sample detail*/)`，复用同一请求/解析/校验/序列形态检查；
  2. 排名计算：把「根据三题 Output 计算 candidates/state/note/validSamples」抽出为 `rank_outputs(...)`（现有 `detect` 全量流程调用它，保证全量检测报告与现状逐字段一致，用回归测试锁定）。
- 服务端单题重试缓存：在 `fingerprint` 模块新增有界内存表（如 `Mutex<HashMap<String, DetectCarry>>`、最多保留最近 8 个 `run_id`，不落库）：
  - `model_detect_run` 完成后将 `run_id`、三道 challenges、`outputs: Vec<Option<Output>>`（或可重建的样本结构）与模型/provider 上下文存为 `DetectCarry`；
  - 新命令 `model_detect_retry(app, provider_id, model_id, run_id, index, challenge, channel) -> Result<Value, String>`：
    - 校验 `index` 0..=2、challenge 数量 80..=1000/prompt 非空且 ≤4096 字节；从缓存读取对应 `DetectCarry` 并校验 provider/model 匹配（不匹配或缺失时返回明确错误提示「检测会话已过期，请重新开始检测」）；
    - 注册新的 cancel ticket（复用同一 `run_id` 取消语义，新一轮取消旧重试）；只发送 `challenge` 对应这一道题；发送事件仍为 `sample-start/sample-done`（index 为指定下标），`progress` 可发当前有效数；
    - 用新 `Output` 替换 `outputs[index]`，调用 `rank_outputs` 生成新报告（另外两题样本保持旧内容，`durationMs` 可累加/按本轮耗时，`samples` 中另外两题保持原字段不变）；更新缓存后调用 `finish_report` 返回完整报告（schema 与 `model_detect_run` 相同）。
  - `model_detect_cancel(run_id)` 仍有效；`model_detect_run` 全量重测会覆盖同一 `run_id` 的缓存。
- 测试（编译通过、需在可运行环境执行）：`validate_challenges` 不变；新增单测断言重试只调用一次单题取样事件、其他两题样本不变、全量 `detect` 报告回归；内存缓存上限淘汰；不新增数据库表/迁移。
- 未验证边界：真实供应商单题重试、Rust 单测运行（本机 0xC0000139 历史限制）、真实 Tauri/WebView2 与用户验收留给编码后验证。

## 5. 工作包与义务账（正式编码准入时逐项核对；当前仅设计）

| 工作包 | Feature/Story | AC（单源 PRD） | 设计版本与资源（SHA-256 见各 UI 文档） | 预计允许文件（授权后） | 验证方式 |
| --- | --- | --- | --- | --- | --- |
| WP-201-A 默认项目 | FEAT-021／STORY-251（关联 CR-081 存储） | AC-CR201-01～07 | UI-CR196-v1.5（`workspace-cr196`，`611FCB4C…29B1`/`2DC77C0C…68DC`/`4A948CC7…42A8`）；唯一入口 `?design=workspace-cr196` | `src-tauri/src/storage_layout.rs`、`commands/projects.rs`、`db.rs`（仅启动调用/注册）、`lib.rs`；`src/api/index.ts`、`src/modules/workspace/WorkspaceHome.tsx`、`workspace.css`、`src/modules/settings/SettingsArchive.tsx`（仅 default 分组名）、验证脚本/夹具/文档 | Rust 单测（幂等/排除/拒绝/存储分类）+ `tsc --noEmit` + `npm run build` + 隔离组件验证（置顶/12px/无菜单/计数/搜索/空态/排除/新建/移除守卫/`UI-SCROLL-001`）+ 1440/1100/390 浅深成对视觉 |
| WP-201-B1 检测 | FEAT-014／STORY-247 | AC-CR201-08～12 | UI-CR193-v5（`probe-cr193/index.html`，`753CC85D…22AB`） | `src/modules/settings/SettingsModelProbe.tsx`、`cr193-probe.css`、`src/api/index.ts`、`src-tauri/src/commands/model_probe/detect.rs`、`fingerprint/mod.rs`、`lib.rs`、测试/夹具 | 隔离真实组件验证（提示行移除/告警保留/100-522 几何/单题重试/异常单题换题/换一组）+ 既有 v4 回归（浮层/滚动）+ Rust 单测（编译/可运行环境）+ `UI-SCROLL-001` 证据 |
| WP-201-B2 路由页折叠 | FEAT-014／STORY-128 | AC-CR201-13～14、18（路由部分） | UI-CR174-v4（`model-routing-cr174`，`4C4E371F…5683`/`ED0CD562…091B`/`BCF72738…EB9`） | `src/modules/settings/SettingsModelRouting.tsx`、`cr118-routing.css`、测试/夹具 | 隔离真实组件验证（默认折叠/头部结构/单卡切换/开关不展开/搜索/展开详情）+ `UI-SCROLL-001` 与 1440/390 浅深成对视觉 |
| WP-201-B3 选择器默认路由 | FEAT-014／STORY-128 | AC-CR201-15～18（选择器部分） | UI-CR201-v1（`model-picker-cr201`，`4E2388F3…A6B`/`534A4CD0…71CE`/`8492AF78…BFC8E`） | `src-tauri/src/commands/model_routing.rs`、`providers.rs`（若 candidates 缺陷在此）、`lib.rs`；`src/api/index.ts`、`src/modules/chat/ModelPicker.tsx`、`model-picker.css`、`workspace-cr196` 等测试夹具 | Rust 单测（auto status 四态、candidates 含 Auto）+ 隔离真实组件验证（Auto 行/标签/提示/禁用不可选/计数/搜索/选中/触发条/思考区/失效不切换）+ `UI-SCROLL-001` 真实滚轮三态与隔离 |

- **UI-SCROLL-001 义务**：两页/两组件均适用 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)（700ms、悬停不唤醒、嵌套隔离、宽度/正文/焦点不变）；正式编码每个工作包须带动态三态证据与同条件成对视觉，不得以静态截图/构建通过替代。
- **设计—软件对照计划**：每个工作包在相同视口（1440×900、1100×700、390×844）、浅/深主题与夹具下，分别对设计原型与正式组件截图并登记预期/实际/差异结论；设计侧证据本轮已有 29 张（`docs/Test/screenshots/cr201-design/`），软件侧待编码后生成。

## 6. 风险与回退

- 默认项目采用固定 ID 且被 `list_projects` 全局排除，风险在需在其它模块访问默认项目（归档分组）时必须显式处理；回退：删除默认项目目录与 `project` 记录、撤回启动 ensure 调用与前端合并即可，普通项目/会话不受影响（默认项目下已产生的会话留在库中但不再显示，需迁移或保留备份，编码时写入回退说明）。
- 存储根切换迁移新增 `default-project` 分类：复用既有逐文件合并不覆盖逻辑，无新机制；若临时任务文件较大，启动同步迁移可能增加耗时，编码时按 CR-081 的启动顺序评估是否纳入后台低优先级迁移（默认项目文件本属临时数据，可考虑不阻塞，待实现时定并记录）。
- 模型路由折叠为纯前端呈现，回退容易（移除 `expanded` 逻辑恢复原展开）；模型选择器新增只读状态接口，回退移除前端合成行即可，不变更数据库。
- 模型检测单题重试涉及 `fingerprint::detect` 重构与内存缓存；风险是多轮重试缓存泄漏或重试时其他两题样本被误更新。缓解：有界缓存（≤8 条）+ 单测断言未点击题样本逐字段不变 + 全量检测报告回归。

## 7. 未决项与确认

- 见 [CR-201 §6 待确认问题与默认决定](../PRD/CR-201-工作区默认项目与模型交互调整.md#6-待确认问题与默认决定)（Q1 名称/目录名，Q2 默认项目行操作与可折叠，Q3 12px 间距，Q4 提示行移除范围，Q5 定高，Q6 单题重试不换题，Q7 Auto 始终显示含禁用态，Q8 计数/位置）。以上按设计默认值推进；用户确认或修订后更新本文与 UI/PRD。
- 2026-12-25 用户回复「授权编码」；收口阶段用户指示「不要编译测试」。

## 8. 实际实现结果（2026-12-25，待验收）

- **执行结构**：两个独立执行上下文，未跨 Feature 混写——FEAT-021／STORY-251（WP-201-A，AC-CR201-01～07）与 FEAT-014／STORY-247＋STORY-128（WP-201-B1/B2/B3，AC-CR201-08～18）；主代理只做集成核对与文档收口。详细验证、差异与未验边界见 [REPORT-CR201-工作区软件实现验证](../Test/REPORT-CR201-工作区软件实现验证.md)、[REPORT-CR201-模型软件实现验证](../Test/REPORT-CR201-模型软件实现验证.md) 与 [REPORT-CR201-软件实现集成记录](../Test/REPORT-CR201-软件实现集成记录.md)。
- **§1 默认项目实际落地**：`src-tauri/src/storage_layout.rs` 新增 `default-project` 分类与 2 项单测；`commands/projects.rs` 落地 `DEFAULT_PROJECT_ID`/`ensure_default_project`/`workspace_default_project`、`list_projects_inner` 排除 default、`create/update/delete` 拒绝保留 ID 与 5 项单测；`lib.rs` 在 `db::init` 后调用 ensure 并注册命令。前端 `src/api/index.ts` 加 `workspaceDefaultProject`，`WorkspaceHome.tsx`/`workspace.css` 实现默认项目置顶、12px 间距、徽标、仅「+ 新建会话」、计数/搜索/空态/会话操作/移除守卫；`SettingsArchive.tsx` 映射 `default` 显示名与在工作区状态。**无 schema/迁移变更**。隔离软件验证 `scripts/verify-cr201-workspace-software.mjs` **29/29、0 页面异常、11 图**（真实组件＋真实 CSS＋mock `__ipc`）。
- **§2 路由折叠实际落地**：`SettingsModelRouting.tsx` 用页面内 `expanded: Set<string>` 默认全折叠，主区改 `<button class="card-head-main card-fold-btn" aria-expanded aria-controls>`，Auto/自定义组状态徽标与摘要、右侧箭头与开关；`cr118-routing.css` 12px 14px/圆角 10px/组距 12px/折叠 66px/`badge.state.on/off`；开关不改折叠、搜索不清折叠、重新进入重置；展开后保留原 v2 全部详情与操作；无数据/接口/DB 变化。
- **§3 选择器默认路由实际落地**：`model_routing.rs` 新增只读 `model_routing_auto_status -> AutoRouteStatus{enabled, hasValidMembers, protocols}`（容错安全默认）与 2 项单测，`candidates` 输出 `route-auto::<protocol>` 已补回归测试；`lib.rs` 注册；`src/api/index.ts` 加 `modelRoutingAutoStatus`；`ModelPicker.tsx`/`model-picker.css` 始终包含「路由组」且首行 Auto（「默认」标签），按 `disabled → unconfigured → incompatible → ready` 呈现禁用行（能力「—」、顶部 `.picker-hint[role=status]`）或可用行，选中 Auto 触发条「路由组 · Auto」与「跟随分发档位模型」禁用滑块/说明；搜索/切组/失效不静默切换/自定义组与其它供应商标识保持。
- **§4 检测实际落地**：`SettingsModelProbe.tsx` 移除 `metaText`/`metaLine`/`blockReason` 与 `.cr193-cfg-meta` 常规输出，错误态仅 `.cr193-cfg-alert[role=alert]`+重试（`providerNotice` 改 toast）；`cr193-probe.css` 正常 100/180·130/226/522、错误 122/544；`retrySingleChallenge` 只发单题（原题面/数量），`rerollSingleAndRetry` 仅换并重试该题，换一组提示词仍整组清空；`fingerprint/mod.rs` 抽出 `sample_challenge`/`rank_outputs`/`detect_capture`，新增有界内存 `DetectCarry`（≤8，不落库）与 `retry_detect`，`detect.rs` 新增 `model_detect_retry` 与校验、`model_detect_run` 写入缓存，新增 6 项 Rust 单测；无 DB 变更。
- **实际验证**：设计 70/70；FEAT-021 软件隔离 29/29、11 图；FEAT-014 软件隔离 **86/86、0 页面异常、41 图**；`npx tsc --noEmit` 最终通过；`cargo check --lib --offline` 通过；`cargo test --lib --offline --no-run` 编译通过（含新增单测）。**Rust 单测实际运行未执行；最终 `npm run build` 未执行**（用户收口指示「不要编译测试」）。真实 Tauri/WebView2、真实 SQLite/目录迁移/数据根切换、真实供应商与路由网关、逐像素视觉与用户验收未执行；状态**已实现 · 隔离验证通过 · 待验收**。
- **与设计差异**：单题重试卡片沿用既有「正在发送题目并等待作答…」+停止（无逐字已接收事件）；Auto 选中头部文案例外沿用 `Auto · 跟随分发档位模型`、能力上下文小写 `128k`、不可用行用 `aria-disabled`+点击守卫；路由页 Auto 折叠态未配置徽标文案例外沿用「待配置模型（暂不在选择器显示）」，与新口径存在文案滞后，记为遗留。未改依赖/版本/发布配置，未发布、未打包、未替换便携版、未提交。
