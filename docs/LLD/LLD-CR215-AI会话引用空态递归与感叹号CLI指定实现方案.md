# LLD-CR215：AI 输入框 @／/ 检索空态与递归、! 为任务指定 CLI 由平台主代理派发子智能体实现方案

> **撤销注记（2026-12-29，CR-219）**：第 3 项（`!` 任务 CLI 指定、两步浮层、chip、任务 dock 标记、`[任务执行 CLI 指定]` 指令块、旧系统提示第 9 条）已由 [CR-219](../PRD/CR-219-会话输入内联CLI子智能体标识.md)／[LLD-CR219](LLD-CR219-会话输入内联CLI子智能体标识实现方案.md) 撤销并替代，不得再按本文第 2.3 节实现；本文第 1、2 项（`@`／`/` 空态与递归）继续有效，第 3 项内容仅作历史记录。

- 状态：**第 3 项已由 CR-219 撤销并替代（2026-12-29），第 1、2 项继续有效；以下为原记录：已实现 · 隔离验证通过 · 待验收（2026-12-29 获「授权编码」后按两个 Feature 执行上下文顺序落地：第 1、2 项 FEAT-010／STORY-020 由主代理实施，第 3 项 FEAT-025／STORY-129 由独立子代理 `general-2` 实施、主代理复核并重跑；软件隔离验证 20/20、52/52 均 0 页面异常；`npx tsc --noEmit` exit 0、`npx vite build` exit 0、`cargo check --lib --offline` exit 0；真实 Tauri/WebView2、真实模型派发、逐场景视觉对照与用户验收未执行，未提交／未打包／未发布）**。
- 日期：2026-12-29（第 3 项按用户澄清「如果列出了任务123，每个都可以指定cli，然后再不同的子智能体中去处理」与问答确认重写；第 1、2 项沿用初版）。
- 关联需求：[CR-215](../PRD/CR-215-AI会话引用空态递归与感叹号CLI指定.md) · [UI-CR215-v2](../UI/文档/UI-CR215-AI会话引用空态递归与感叹号CLI指定设计.md) · 唯一原型 [仿真原型UI.html?design=chat-composer-cr215](../UI/仿真原型UI.html?design=chat-composer-cr215)。
- 单源验收标准：[STORY-020 AC-STORY-020-CR215-01～05](../Plan/Story/STORY-020-引用与能力检索浮层.md#cr-215检索空态与递归目录2026-12-29仅需求与设计)（第 1、2 项，FEAT-010）；[STORY-129 AC-STORY-129-CR215-01～06](../Plan/Story/STORY-129-平台主代理派发CLI子智能体.md#cr-215输入框为任务指定-cli-并由平台主代理派发子智能体2026-12-29仅需求与设计)（第 3 项，FEAT-025；任务 dock 联动 [STORY-048](../Plan/Story/STORY-048-会话任务折叠与目标管理.md#cr-215任务-dock-显示任务指定-cli-标记联动2026-12-29仅需求与设计)）。
- 执行边界（`AGENTS.md §7.2.1`）：第 1、2 项（引用检索浮层）与第 3 项（任务级 CLI 指定与平台主代理派发）分属 FEAT-010 与 FEAT-025，虽都改 `Composer.tsx`，获授权后须在两个独立执行上下文中分别编码与验证；本文件仅为方案，不构成编码授权。

## 1. 本次要解决的问题（只读核查事实）

| 问题 | 位置 | 根因 |
| --- | --- | --- |
| `@`／`/` 空结果仍显示一堆标题 | `src/modules/chat/Composer.tsx:354-382` `ReferencePopover` | 标题无条件渲染：`@` 固定输出「项目文件」「当前项目会话」「已授权知识」（`:358/:366/:369`），`/` 固定输出「Skill」「MCP」「Tool」（`:373/:375/:377`）；每组空时各自输出「暂无匹配…」「暂无启用…」hint（`:365/:368/:370/:374/:376/:378`），末尾再追加「没有匹配，换个关键词。」（`:379`）。`loading` 期间标题也会先渲染。 |
| `@` 不能穿透子目录 | `src/modules/chat/Composer.tsx:316-325`、`:351`、`:360-363` | `@` 文件候选仅调用 `api.fsListDir(rootUri, dirRel)` 列当前一层（`dirRel` 初始 `""`），`fileEntries = dirEntries.filter(f => match(f.name))` 只按当前层文件名匹配；子目录需点击目录行 `setDirRel(...)` 逐层进入。后端已有 `fs_list_tree`（`api.fsListTree(rootUri, maxDepth?, relPath?)`，`src-tauri/src/commands/fs_tree.rs`）：返回**扁平** `FileNode[]`（`name`、`path` 绝对路径、`isDir`、`size`），默认深度 6、上限 64、最多 50000 节点／100000 访问／8 MiB 响应，跳过 `node_modules/.git/target/dist` 与符号链接，以 `rootUri` 为授权根，超出预算返回 `TREE_NODE_LIMIT`／`TREE_VISIT_LIMIT` 等错误字符串。 |
| 无 `!` 任务级 CLI 指定与按任务派发 | `src/modules/chat/ChatDock.tsx:44-68`；`sessionPlan.ts`；`ChatPanel.tsx:3148`、`:2488`；`Composer.tsx:15-22`、`:140-147`；`overlay.tsx:6-8`；`src-tauri/src/commands/platform_agent.rs:235`、`:1160-1177` | 任务 dock `TodoPanel` 只渲染状态图标 + 文本（`li[data-status]`），**没有任何操作**；任务来自 `curRt.plan.tasks`（`TaskCreate`/`TaskUpdate` 工具结果，id `task:<id>`）与 `curRt.plan.todos`（`TodoWrite`/`planUpdate`，id `todo:<index>`），`PlanItem = { id, text, state }`，仅存在于会话运行时（打开历史会话时从消息记录重放），不单独落库。`Composer` 的 `detectTrigger` 只识别 `@`／`/`；`ChatOverlay` 联合类型与 `isConfig` 无 `!`。子智能体只能由平台主代理在工具循环中调用 `subagent` 工具派发（参数 `cli` 枚举本次已启用内置 CLI、`task` 自包含说明、`taskName`、可选 `model`／`permission`；异步返回 `agentId`，完成后 `<task-notification>` 回流主会话；系统提示要求仅在用户本轮明确要求委派、并行或指定 CLI，或任务确实必须使用该 CLI 环境时派发）；前端 `SubagentRow`（`sessionRuntime.ts:74`，含 `requestedCli`／`actualCli`／`status`）与既有 `AgentStatsMenu`／`SubagentPanel`／过程行展示。已配置 CLI 候选为 `ChatPanel.tsx:1576` 的 `cliCands`（`sdk_cli_candidates` 过滤 `enabled && installState === "installed"`）。发送入口为 `ChatPanel.tsx:2488` `startSend` → `performSend`（普通项目草稿首发另走首发提交事务）。 |

## 2. 选定方案

### 2.1 第 1 项：`@`／`/` 空态只提示、不显示标题（FEAT-010／STORY-020）

改动集中在 `ReferencePopover` 的渲染（`Composer.tsx:345-382`），不改数据加载与选择逻辑：

1. 在 `return` 之前统一计算各分组候选（现有 `mcpRows`、`officeRows`、`fileEntries`、`sessionRows`、`notes` 过滤结果、`skills`/`tools`/`onGoal` 过滤结果），并得到布尔量：`loading`、`error`、`total`（所有分组候选合计）。
2. 主体 `.chat-refpop-body` 按四态互斥渲染：
   - `loading`：仅 `<div className="chat-menu-hint">加载中…</div>`；
   - `error`：仅 `<div className="chat-menu-hint" role="alert">加载失败：{error}</div>`；
   - `!loading && !error && total === 0`：仅 `<div className="chat-ref-empty" role="status" aria-live="polite">没有匹配项</div>`，**不渲染任何 `.chat-ref-group-title`**，也不渲染任何「暂无…」hint；
   - 有候选：只渲染**有候选**的分组（标题 + 行）：
     - `@`：`files.length > 0` 才输出「项目文件」标题与文件/目录行（目录收窄见 §2.2）；`sessionRows.length > 0` 才输出「当前项目会话」；`knowledgeRows.length > 0` 才输出「已授权知识」。删除原 `!loading && !libs.length` 的「当前项目无已授权知识库／未绑定项目身份…」hint。
     - `/`：`onGoal && 匹配` 输出 `/goal` 行（不计标题）；`skillRows.length > 0` 才输出「Skill」；`mcpRows.length > 0` 才输出「MCP」（每个匹配的 MCP 仍是 `<details open>`，无工具的服务器不出现在 `mcpRows`）；`toolRows.length > 0` 才输出「Tool」。删除「暂无启用 Skill／MCP／Tool」与「没有匹配，换个关键词。」。
3. `@` 的会话搜索 `sessionBusy` 期间不显示「搜索会话中…」独立 hint，避免空态闪烁；`aria-busy={loading || sessionBusy}` 表达忙碌。
4. 样式：`chat.css` 新增 `.chat-ref-empty { padding: 24px 10px; text-align: center; color: var(--muted); font-size: 12px; }`。
5. 保留：`.chat-ref-group-title`、`.chat-ref-row`、`visibleReferenceRows` 键盘导航、IME 组合处理、Escape／外点关闭回焦、`aria-label`、`data-chat-overlay`。

### 2.2 第 2 项：`@` 递归检索项目目录树（FEAT-010／STORY-020）

1. **数据加载**：`ReferencePopover` 在 `trigger === "@" && !office && rootUri` 时调用既有 `api.fsListTree(rootUri, 12)`（`maxDepth = 12`，后端上限 64；深度 12 覆盖常见源码/文档层级，超出由预算错误如实提示），在浮层生命周期内缓存结果（`useRef`/state，rootUri 变化重取）。不再调用 `api.fsListDir` 作为主路径；不新增后端命令。
2. **相对路径派生**：把 `rootUri` 与节点 `path` 归一化为 POSIX 分隔符（`\\ → /`，去掉末尾 `/`），以 `rootUri` 前缀裁剪得到 `rel`；`rel` 为空的根节点忽略；仅保留 `!isDir` 的文件节点。`objectId` 继续使用后端返回的绝对 `path`（与现有 `fsListDir` 返回的 `f.path` 语义一致，避免改变引用解析）；`display` 与副路径使用 `rel`（chip 显示相对路径）。若 `path` 不在 `rootUri` 下则丢弃（防御性，后端已保证授权根）。
3. **匹配与排序**（客户端，`q = query.trim().toLowerCase()`）：
   - `q === ""`：列出全部文件（`files`），按 `rel` 升序；同时计算当前范围（`scope`）一级子目录集合 `dirs` 作为可选收窄行。
   - `q !== ""`：`files = allFiles.filter(f => f.rel.toLowerCase().includes(q))`；排序权重：文件名（`basename`）完全相等 0 → 文件名前缀命中 1 → 文件名包含 2 → 目录部分包含 3；同级按 `rel.length` 升序、再按 `rel` 字典序。
   - 展示上限 `MAX_ROWS = 80`：超过时截断展示并在列表末尾追加说明行（`.chat-menu-hint`，`还有 N 项匹配，请输入更具体的关键词`）；说明行不计入候选行、不参与键盘导航。
4. **渲染**：每个文件行为 `<button className="chat-ref-row" data-pick="file">`，`.name` 显示 `basename`，`.sub` 显示所在目录 `rel` 去掉文件名部分（如 `src/modules/chat/`），`onPick({ kind: "file", objectId: node.path, display: rel })`；点击后沿用 `pick()` 写入引用 chip 并插入 token（`@rel `）。
5. **可选目录收窄**：`scope`（默认 `""`）只影响文件候选集合（`allFiles` 先按 `rel.startsWith(scope + "/")` 过滤，再按 `q` 匹配）；空查询且 `dirs.length > 0` 时在「项目文件」标题下先列目录行（`.chat-ref-row.dir`，点击 `setScope(dir)`）；`scope` 非空时标题为 `项目文件 · {scope}`，并显示 `.chat-refpop-scope` 面包屑与「‹ 返回全部目录」按钮（`setScope("")`）。输入关键词时仍只在当前范围内递归检索（点击「返回全部目录」恢复整棵树）；不强制逐层进入。
6. **状态**：`dirBusy` → 加载中（只显示「加载中…」）；`fsListTree` 抛错（含 `TREE_NODE_LIMIT` 等）→ 错误态（只显示 `role="alert"`「加载失败：{error}」），不静默截断、不回退为逐层目录；`office` 项目仍走 `officeFiles` 过滤。
7. **性能**：`fsListTree` 为有界后台任务（`tree::background`），前端只请求一次并缓存；过滤在内存进行；`maxDepth=12` 与 8 MiB 响应上限由后端强制。

### 2.3 第 3 项：`!` 在输入框为任务指定 CLI，消息发送后由平台主代理派发子智能体（FEAT-025／STORY-129）

#### 2.3.1 状态与数据流（不新增 DB／后端派发命令）

- **任务清单**：直接复用当前会话已有的任务投影 `[...curRt.plan.tasks.values(), ...curRt.plan.todos]`（与 `TodoPanel` 同源同序）；`任务N` 的编号由数组顺序实时派生（`index + 1`）。不改 `sessionPlan.ts` 的解析规则、不改 `PlanItem` 结构。
- **任务→CLI 指定**：会话运行时内存状态（例如 `ChatPanel` 内 `taskCliAssignments` state/ref，键为 `PlanItem.id`，值为 CLI id）；不写入数据库、不改会话 `runner`／`cliId`、不改草稿配置、不改模型/权限；任务从当前任务清单消失时清理其条目（effect 对比任务 id 集合）；会话切换/卸载时随会话运行时状态丢弃（不跨重启恢复，D1 默认仅在本次会话内沿用）。
- **可用 CLI 列表**：复用既有 `cliCands`（`enabled && installState === "installed"`，含 `id`、`version` 等）；不新增 CLI 配置项。

#### 2.3.2 输入框 `!` 触发与两步浮层（`Composer.tsx`／`overlay.tsx`）

1. `overlay.tsx`：`ChatOverlay` 联合类型增加 `"!"`（非 config overlay，不加入 `isConfig`，与 `@`／`/` 同锚定 textarea 的浮层）。
2. `Composer.tsx` `detectTrigger` 增加 `!` 分支（放在 `@`／`/` 之后）：`const excl = /(?:^|[\s(\[{:：，、])!([^\s!]*)$/u.exec(before); if (excl) return { kind: "!" as const, query: excl[1], from: excl.index + excl[0].indexOf("!") };`（行首或空白后触发；「完成了!」前为「了」不触发）。
3. `updateTrigger`：`found.kind === "!"` 时打开 `overlay.open("!", ta)`；`overlay.activeOverlay === "!"` 且触发词失效时 `overlay.close(false)`。`!` 触发文本范围由既有 `range.current = { from, to }` 记录。
4. **新增 `TaskCliPopover` 组件**（`Composer.tsx` 内或同目录新文件，渲染在 `.chat-composer-input` 内、`.chat-composer` 卡片上方，使用 `.chat-refpop chat-taskclipop` 类，`data-chat-overlay="!"`、`role="dialog"`、`aria-label="为任务指定 CLI"`，与输入卡片同宽同左右边缘，沿用 CR-212 锚定）：
   - 头部：`!` 标识 + 标题（第一步「为任务指定 CLI」；第二步「任务N · 选择 CLI」）+ 副标题 + 关闭按钮。
   - **第一步（tasks）**：按任务清单顺序渲染 `.task-row`（`data-task-choose={task.id}`）：`.task-num` 任务N、`.task-main`（任务文本 + 状态 + 已完成/已取消时注「不再派发」）、已指定时 `.task-assigned` `! <cli>`、右侧 `›`；`aria-label` 含「任务N：文本，状态，已指定/未指定 CLI」。会话无任务：只显示 `.chat-ref-empty`「当前会话还没有任务；先让 AI 列出任务后再用 ! 指定」。
   - **第二步（clis）**：返回任务列表按钮；`cliCands` 每项 `.excl-row`（`data-cli-choose={id}`，`aria-pressed` 当前指定）：Logo、名称、版本/说明、当前 ✓；末尾「不指定（由平台主代理决定）」项（`data-cli-clear`，`aria-pressed` 当前未指定）；无可用 CLI：只显示 `.chat-ref-empty`「未配置可用 CLI」+「前往 CLI 配置管理（设置 → SDK 与 CLI）」入口（`onOpenCliSettings`，沿用现有设置入口回调；缺省不显示入口）。
   - **CLI 主会话**（`sessionRunner === "cli"`）：只显示 `.excl-lock`「当前会话由 CLI 直接执行，不支持按任务指定其他 CLI 子智能体；请新建栖造 NestCraft 会话」，不列任务/CLI、不记录指定。
5. 键盘与关闭：`ArrowUp/Down/Enter` 沿用浮层行按钮导航（`visibleReferenceRows` 选择器可覆盖 `.chat-refpop-body button.chat-ref-row`），`Escape`／外点关闭并回焦输入框（既有 overlay 逻辑），`aria-expanded` 由 `btn-excl`／`overlay.open` 状态驱动；`!` 浮层打开时不修改输入正文，选择完成后从输入删除 `!` 触发片段（`range.current` 的 `from..to`）并回焦 textarea。
6. `ChatPanel` 向 `Composer` 新增 props（只读）：`taskCli?: { tasks: PlanItem[]; assignments: Record<string, string>; cliCandidates: SdkState[]; sessionRunner: "cli" | "platform"; onAssignTaskCli: (taskId: string, cliId: string | null) => void; onOpenCliSettings?: () => void }`（命名以实现为准）。

#### 2.3.3 输入区 chip 与任务 dock 标记（`Composer.tsx`／`ChatDock.tsx`）

1. 输入卡片 `.chat-composer` 内、`textarea` 上方新增 `.chat-task-chips` 行（无指定时 `hidden`）：每个已指定任务一个 `.chat-task-chip`（`data-chip-task`、`data-chip-cli`、`title`/`aria-label`「任务已指定由 <cli> 执行」）：`! 任务N · 任务文本 → <cli> ×`，`×` 按钮（`data-chip-remove`，`aria-label="清除任务N的 CLI 指定"`）调用 `onAssignTaskCli(taskId, null)`。chip 只反映任务级指定，不替代引用 chip（`.chat-chips`），两者可并存。
2. `TodoPanel`（`ChatDock.tsx:44-68`）新增可选 props：`assignments?: Record<string, string>`、`cliLabels?: Record<string, string>`（或 `cliName(id)` 解析）；每行 `li[data-status]` 在文本后、状态前渲染只读 `.chat-todo-cli`（仅当该任务已指定）：`! <cli>`，`title`/`aria-label`「任务已指定由 <cli> 执行」，无点击行为、不可聚焦（`span`）；无指定不渲染。`ChatPanel.tsx:3148` 传入 `assignments` 与 CLI 名称解析；任务 dock 折叠/展开、进度汇总、状态图标与 `data-testid` 保持不变。
3. 已完成／已取消任务：`! <cli>` 标记保留展示直到任务消失；但不再进入发送指令块（见 2.3.4）。

#### 2.3.4 发送时附加 `[任务执行 CLI 指定]` 指令块（`ChatPanel.tsx`）

1. 新增纯函数（例如 `buildTaskCliDirective(tasks, assignments, cliName)`，放 `sessionPlan.ts` 或 `ChatPanel.tsx`）：对 `tasks` 中 `state === "pending"` 且 `assignments[task.id]` 存在且该 CLI 仍在 `cliCands` 中的任务，按任务顺序生成：
   ```text
   [任务执行 CLI 指定]
   - 任务1「检查预约创建幂等键校验」：由 codex 执行
   - 任务2「补充退款回调幂等测试」：由 claude 执行
   ```
   任务文本截断到 200 字符（超出加 `…`），防止指令块过长；无有效条目返回空字符串。
2. 在**所有发送入口**把指令块附加到用户消息正文末尾：`startSend`（续聊/非项目草稿）与普通项目草稿首发提交路径（两者在调用 `performSend`／首发提交前统一调用同一封装，例如 `withTaskCliDirective(text)`），格式为 `text + "\n\n" + directive`；已有 `refs`／附件不变；发送前复检（`enrichSendRefs` 等）对正文无额外影响；`retryTurn` 重试使用已保存的消息内容（含指令块）不重复追加。
3. 发送成功后：保留 `taskCliAssignments`（D1：后续消息继续沿用，直到用户清除或任务消失）；不清空任务 dock 标记；用户消息气泡按原样显示文本块（可见、可复制、模型可读）；不新增消息 meta 字段、不改 `message` 表结构。
4. 仅当存在有效指定时才附加；无任何指定不附加、不改变既有发送行为；仅有指定而无正文/附件时沿用既有发送校验（不可发送，不新增仅指定发送入口）。
5. 不新增「派发」按钮、不立即派发、不做宿主直派；发送后由平台主代理按实际情况处理（见 2.3.5）。

#### 2.3.5 平台主代理识别指令块并按任务派发（`src-tauri/src/commands/platform_agent.rs`，仅提示文本）

1. 在平台主代理系统提示（`platform_agent.rs:235` 所在指令段）补充一段说明（中文，仅提示文本，不改工具定义、参数、枚举、权限继承、结果协议）：当用户消息包含 `[任务执行 CLI 指定]` 块时，它表示用户已明确要求按任务委派给指定 CLI：对块中每个任务，若该任务在当前任务清单中仍待处理且该 CLI 在本次 `subagent` 可选枚举内，则分别调用 `subagent` 工具派发独立子智能体（`cli` = 该任务指定的 CLI，`task` = 含任务原文、相关上下文、验收与输出要求的自包含任务说明，`taskName` = 任务短名），不同任务用不同子智能体、可并行；权限按既有规则省略继承、不得升级；已完成/已取消/清单中不存在的任务不派发；指定 CLI 不可用或派发失败时如实说明原因，不得改用其它 CLI 冒充或伪造子智能体；未出现在块中的任务按实际情况自行处理或说明。
2. 该说明只扩展「何时可以派发」的意图识别（用户已明确逐任务指定 CLI），不改变 `subagent` 的既有校验与 `STORY-129`／CR-141／CR-144 的权限、父轮上限、取消、停止、续接、`requestedCli`/`actualCli` 如实呈现等合同。
3. 子智能体运行与结果沿用既有链路：`subagent` 异步返回 `agentId` → 前端既有 `SubagentRow`／过程行／`AgentStatsMenu`／`SubagentPanel` 展示（`requestedCli` = 指定 CLI，`actualCli` 以启动证据为准，不一致时既有文案提示）→ `<task-notification>` 回流主会话 → 主代理按既有任务工具（`TaskUpdate`／`TodoWrite`）更新任务状态 → 任务 dock 行状态与进度同步。失败/阻塞/未派发不记完成。
4. 不新增 Tauri 命令、不改 `subagent`／`wait_subagent`／`list_subagents`／`stop_subagent`／`send_message` 工具定义与 Rust 执行逻辑；Rust 侧仅系统提示字符串变化，不需要新增单测夹具（以提示文本与既有 `subagent` 工具单测回归为准）。

### 2.4 影响范围、权限、兼容性与 DB

- 影响文件（授权后）：`src/modules/chat/Composer.tsx`、`src/modules/chat/overlay.tsx`、`src/modules/chat/ChatDock.tsx`、`src/modules/chat/ChatPanel.tsx`（仅新增任务指定状态、向 `Composer`/`TodoPanel` 传参与发送前附加指令块，不改会话/草稿/运行器业务逻辑）、`src/modules/chat/chat.css`（或 `composer-reference.css`／`chat-dock.css`）新增 `.chat-ref-empty`、`.chat-refpop-scope`、`.chat-task-chips`／`.chat-task-chip`、`.chat-taskclipop`／`.task-row`／`.excl-row`、`.chat-todo-cli` 等必要样式；`src-tauri/src/commands/platform_agent.rs` 仅系统提示文本。可选 `sessionPlan.ts` 仅导出纯函数（不改投影解析）。不改 `ModelPicker.tsx`、`switchRuntime`、底部运行时芯片、`composer-hat.css`、CR-114 相关代码。
- 权限与安全：`@` 仍只读 `rootUri` 授权根内（`fs_list_tree` 既有边界），知识与会话候选沿用既有项目作用域与授权过滤（AC-STORY-020-03/06 保持）；`!` 不新增权限、不绕过运行中锁定与父轮权限上限；子智能体权限沿用 `STORY-129` CR-141/144 既有继承与上限；指令块只含任务文本与 CLI 标识，不含凭证或会话正文。
- 兼容性：不改变引用数据结构（`ContextRef.kind/objectId/display` 语义不变，`display` 改为相对路径文案）、不改变运行器持久化格式、不新增消息字段与 DB 表／迁移；**DB 不适用**。
- 性能：`fs_list_tree` 有界后台任务且前端缓存一次；任务→CLI 指定为内存映射；指令块为发送时一次字符串拼接；无新增轮询或监听器。
- 风险与回退：递归树在超大仓库可能触发 `TREE_NODE_LIMIT`（呈现错误态，不静默）；相对路径派生需兼容 Windows 分隔符与 `rootUri` 尾斜杠；平台主代理对指令块的遵循度依赖模型（系统提示补充识别说明 + 指令块格式固定；未派发/失败由既有如实说明兜底，不伪造）；`!` 与 `@`／`/` 同用 `ChatOverlay` 互斥，不影响既有 `+`／模型／权限浮层。每项改动可独立回滚（单文件还原），无数据迁移。

## 3. 实施步骤与验证计划（获授权后）

| 步骤 | Feature／Story | 内容 | 验证 |
| --- | --- | --- | --- |
| S1 | FEAT-010／STORY-020 | `ReferencePopover` 空态四态互斥与分组标题条件、`.chat-ref-empty` | 隔离真实 `Composer`：`@`／`/` 空结果 0 个 `.chat-ref-group-title`、仅 1 行「没有匹配项」`role=status`；部分候选只显示有候选分组；loading／error 不显示标题与空态 |
| S2 | FEAT-010／STORY-020 | `@` 改用 `api.fsListTree` 递归检索、排序、上限与说明行、可选目录收窄 | 真实 `Composer` + 合成 `fs_list_tree` 夹具（多层嵌套）：关键词命中深层文件（文件名/相对路径）；排序符合设计；空关键词全部文件可滚动；目录收窄与返回全部；错误态 `role=alert`；选中 chip `display` 为相对路径、`objectId` 保持既有路径 |
| S3 | FEAT-025／STORY-129（独立执行上下文） | `overlay.tsx` `ChatOverlay` 加 `"!"`；`Composer.tsx` `detectTrigger`／`updateTrigger`／`TaskCliPopover` 两步浮层／任务 chip／移除 `!` 片段与回焦；`ChatDock.tsx` 任务 dock 只读 `! <cli>` 标记；`ChatPanel.tsx` 任务→CLI 状态、`TodoPanel`/`Composer` 传参、发送入口附加指令块、任务消失清理；`platform_agent.rs` 仅系统提示补充识别指令块 | 隔离真实 `Composer` + `ChatPanel` + `TodoPanel`：键入 `!` 打开第一步任务列表（与任务 dock 同序同文）；选任务→CLI 列表（仅 enabled+installed + 不指定）；选 codex 后 chip 与 dock 标记出现、回焦、不自动发送、`!` 不进入正文；不同任务不同 CLI；清除/更改；无任务、无 CLI、CLI 主会话边界；发送后消息末尾含 `[任务执行 CLI 指定]`（仅 pending 且已指定任务）；已完成不写入；无指定不附加；平台提示文本断言含识别说明；既有 `subagent` 工具与 `STORY-129` 回归；子智能体入口/任务状态沿用既有展示 |
| S4 | 两 Feature | 设计／软件同条件成对截图与差异结论；静态检查与构建 | `npx tsc --noEmit`、`npm run build`、隔离验证脚本与既有 `verify-cr212-software-*`／CR-210 等回归；视觉逐场景对照由具备读图能力的验证者完成 |

- 设计验证已完成：`node scripts/verify-cr215-design.mjs` **40/40、0 页面异常、22 张截图**（[REPORT-CR215-设计验证](../Test/REPORT-CR215-设计验证.md)）。正式软件验证尚未执行。

## 4. 未决项、假设与变更记录

| 日期 | 说明 |
| --- | --- |
| 2026-12-29 | 初版方案（v1）：确认三项根因；第 3 项误设计为会话级运行器切换（`switchRuntime`／指定标签），已废弃。 |
| 2026-12-29 | 第 3 项纠正（v2）：按用户澄清「如果列出了任务123，每个都可以指定cli，然后再不同的子智能体中去处理」与问答确认（`!` 在消息输入框使用、任务来自会话任务清单、每条任务各自指定已配置 CLI、消息发送后平台主代理用既有 `subagent` 工具按实际情况派发到不同子智能体）重写：新增 `!` 两步任务→CLI 浮层、输入区任务 chip、任务 dock 只读标记、发送时 `[任务执行 CLI 指定]` 指令块、平台主代理系统提示补充识别说明；不新增后端派发命令与 DB；参考 T3 Code／Orca 的任务级/委派级执行者选择与「输入中显式点名即明确委派」机制（见本地参考索引）。DB 不适用；仅需求与设计，未授权编码。 |

未决／假设：

- 用户已确认 Q1～Q4（`!` 在输入框、任务来自会话任务清单、平台主代理用 `subagent` 工具派发、消息发送后按实际情况派发）；剩余默认取舍 D1～D6 见 [CR-215 §4](../PRD/CR-215-AI会话引用空态递归与感叹号CLI指定.md#4-已确认口径与剩余默认取舍)（指定发送后保留沿用、已完成不写入、仅指定不可空发、无任务提示、CLI 主会话禁用、指令块格式），用户无异议按此实现。
- 假设 `fs_list_tree` 返回的 `path` 与 `fs_list_dir` 一致为可用路径字符串（`fs_tree.rs:249-254` `path: path.to_string_lossy()`，`root` 为 `root_uri` 的规范化路径）；实现时需在 Windows 下核对 `rootUri` 与 `path` 前缀归一化（盘符大小写、分隔符）。
- 假设 `fsListTree` 显式传 `maxDepth = 12`；真实仓库深度超过 12 的节点不被检索，是否提高至 64 或按预算自适应需在实现阶段评估（当前设计取 12 并在此记录）。
- 平台主代理对 `[任务执行 CLI 指定]` 的识别依赖模型遵循；若实测遵循度不足，实现阶段可再评估是否改为结构化消息字段（需另评估 DB/协议变更，不在本版范围）。

## 5. 实现结果（2026-12-29 获「授权编码」后）

- **第 1、2 项（FEAT-010／STORY-020，主代理）**：`src/modules/chat/Composer.tsx` `ReferencePopover`：`@` 改用 `api.fsListTree(props.rootUri, 12)` 一次加载目录树并在客户端归一化相对路径、递归匹配文件名与相对路径、排序、展示上限 80 条与剩余提示、可选目录收窄 `scope` 与面包屑；`objectId` 保持后端返回的 `node.path`、`display` 用相对路径；空态四态互斥（`busy`→加载中、`errText`→`role=alert`、零候选→`.chat-ref-empty`「没有匹配项」`role=status`、有候选→仅含有候选的分组标题）；`chat.css` 新增 `.chat-ref-empty`、`.chat-refpop-scope`，`.chat-ref-row.dir` 改为可点击。隔离验证 `node scripts/verify-cr215-software-a.mjs` **20/20、0 页面异常、13 图**（结果 `docs/Test/cr215-software-a-results.json`、截图 `docs/Test/screenshots/cr215-software-a/`）。
- **第 3 项（FEAT-025／STORY-129，独立子代理 `general-2` 执行，主代理复核并重跑）**：`overlay.tsx`（`ChatOverlay` 加 `"!"`；外点关闭 `!` 浮层后延后一帧归还输入框焦点）；`Composer.tsx`（`detectTrigger`／`updateTrigger` 增加 `!`；`TaskCliConfig` 与 `TaskCliPopover` 两步浮层；`assignTaskCli` 移除 `!` 触发片段、关闭并回焦；`.chat-task-chips` chip；`ReferencePopover` 未改）；`ChatDock.tsx`／`chat-dock.css`（`TodoPanel` 可选 `assignments`／`cliLabel`，只读 `.chat-todo-cli` 标记）；`ChatPanel.tsx`（`buildTaskCliDirective`、会话内存 `taskCliStore`、任务消失清理 effect、`withTaskCliDirective` 在 `startSend` 与 `submitFirst` 两处发送入口统一附加、向 `Composer`／`TodoPanel` 传参、`onOpenCliSettings` 通过既有 `app:open-settings` 事件）；`chat.css`（`.chat-task-chips`／`.chat-task-chip`／`.chat-taskclipop`／`.task-row`／`.excl-*` 等，行高收紧 1.25～1.4 以在 320px 内完整显示 5 行）；`platform_agent.rs`（仅 `PLATFORM_SYSTEM_PROMPT` 第 9 条，`subagent` 工具定义与执行逻辑未改）。隔离验证 `node scripts/verify-cr215-software-b.mjs` **52/52、0 页面异常、14 图**（结果 `docs/Test/cr215-software-b-results.json`、截图 `docs/Test/screenshots/cr215-software-b/`）。实测发送正文：`请按任务执行\n\n[任务执行 CLI 指定]\n- 任务1「检查预约创建幂等键校验」：由 codex 执行\n- 任务2「补充退款回调幂等测试」：由 claude 执行`；`runner`／`cliId` 保持 `platform`／`null`；浮层与卡片 1440／390／372 偏差 `0/0/0`。
- **静态检查与构建**：`npx tsc --noEmit` exit 0；`npx vite build` exit 0（23.96s）；`cargo check --lib --offline` exit 0（3.09s 增量，285 条既有 warning）。
- **设计与软件差异**：原型工具栏 `!` 按钮仅演示、软件仅输入框 `!` 触发；CLI 行副标题显示「版本 X · 已启用并已安装」（真实 `SdkState` 无描述字段）；CLI 主会话提示无句末「。」；`.chat-taskclipop` 行高收紧。已登记于 [REPORT-CR215-软件实现验证](../Test/REPORT-CR215-软件实现验证.md) §5 与 UI-CR215 §7.1。
- **未验证**：逐场景设计／软件视觉对照未由代理判读；真实 Tauri／WebView2、真实平台模型对 `[任务执行 CLI 指定]` 的遵循度与真实 `subagent` 派发、真实 `fs_list_tree`／任务投影／CLI 配置、Rust 单测、既有回归脚本、`UI-SCROLL-001` 对 `/`／`!` 列表的动态断言、深色软件截图与用户验收未执行。详见 [REPORT-CR215-软件实现验证](../Test/REPORT-CR215-软件实现验证.md) §6。
- **状态**：已实现 · 隔离验证通过 · 待验收；未提交、未打包、未发布。
