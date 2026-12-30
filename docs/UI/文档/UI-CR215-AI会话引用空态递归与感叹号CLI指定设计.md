# UI-CR215-v2：AI 输入框 @／/ 检索空态与递归、! 为任务指定 CLI 由子智能体执行设计

- 状态：**第 3 项（`!` 任务 CLI 指定）已于 2026-12-29 由 `UI-CR219-v1` 撤销并替代，不得再按本稿第 3 项实现；第 1、2 项（`@`／`/` 空态与递归检索）仍为现行有效设计。原状态：已授权编码并实现（`UI-CR215-v2`；设计验证 40/40、0 页面异常、22 图；软件隔离验证 第 1、2 项 20/20、第 3 项 52/52，均 0 页面异常；`npx tsc --noEmit` exit 0、`npx vite build` exit 0、`cargo check --lib --offline` exit 0；待验收：逐场景设计／软件视觉对照未由代理判读、真实 Tauri／WebView2／真实平台模型派发与用户验收未执行，未提交／未打包／未发布）**。
- 日期／版本：2026-12-29，`UI-CR215-v2`（v1 的第 3 项曾误设计为「切换会话运行器」，已按用户澄清纠正；`@`／`/` 两项沿用 v1 设计）。
- 关联需求：[CR-215](../../PRD/CR-215-AI会话引用空态递归与感叹号CLI指定.md)
- 唯一归属：
  - 第 1、2 项（`@`／`/` 空态、`@` 递归检索）：[EPIC-006](../../Plan/Epic/EPIC-006-AI会话与任务协作.md) → [FEAT-010](../../Plan/Feature/FEAT-010-AI上下文与能力引用.md) → [STORY-020 AC-STORY-020-CR215-01～05](../../Plan/Story/STORY-020-引用与能力检索浮层.md#cr-215检索空态与递归目录2026-12-29仅需求与设计)。
  - 第 3 项（`!` 在输入框为任务清单中的每条任务指定 CLI → 消息发送后平台主代理用 `subagent` 工具派发独立子智能体）：[EPIC-006](../../Plan/Epic/EPIC-006-AI会话与任务协作.md) → [FEAT-025 平台主代理运行时](../../Plan/Feature/FEAT-025-平台主代理运行时.md) → [STORY-129 AC-STORY-129-CR215-01～06](../../Plan/Story/STORY-129-平台主代理派发CLI子智能体.md#cr-215输入框为任务指定-cli-并由平台主代理派发子智能体2026-12-29仅需求与设计)；输入区交互联动 [FEAT-010](../../Plan/Feature/FEAT-010-AI上下文与能力引用.md)，任务 dock 标记联动 [FEAT-011](../../Plan/Feature/FEAT-011-会话历史与后台任务.md)／[STORY-048](../../Plan/Story/STORY-048-会话任务折叠与目标管理.md#cr-215任务-dock-显示任务指定-cli-标记联动2026-12-29仅需求与设计)。
- 方案链接：[LLD-CR215](../../LLD/LLD-CR215-AI会话引用空态递归与感叹号CLI指定实现方案.md)
- 唯一公开原型入口：[仿真原型UI.html?design=chat-composer-cr215](../仿真原型UI.html?design=chat-composer-cr215)
  - 场景参数 `scene`：`at-empty`（默认）、`at-all`、`at-deep`、`at-some`、`at-loading`、`at-error`、`slash-empty`、`slash-some`、`slash-loading`、`slash-error`、`task-excl-tasks`、`task-excl-clis`、`task-excl-assigned`、`task-excl-empty`、`task-excl-none`、`task-excl-cli-main`、`task-excl-sent`、`closed`；`theme=dark` 可叠加。
  - 也可在原型输入框直接键入 `@`、`/`、`!` 触发浮层，或点击工具栏 `@`／`/` 按钮（原型为便于演示另放了工具栏 `!` 按钮；正式软件按 PRD §2.3／AC 仅由输入框键入 `!` 触发，不新增工具栏按钮，见 §7.1 差异登记）。
- 滚动条义务：**UI-SCROLL-001**，采用 [UI-CR049-v1](UI-CR049-滚动条按需显示.md)（700ms）；适用容器为三个浮层列表 `.chat-refpop-body`（`#body-at`／`#body-slash`／`#body-excl`，`data-scrollbar`）与消息区 `#chat-body`；共享 `docs/UI/workbench-v4/scrollbar.js`，不改变滚动条宽度、不重绘正文。

## 1. 视觉与交互规格

### 1.1 三项设计采用值（对照现状只读核查）

| 项 | 现状（源码只读核查） | 设计采用值 | 说明 |
| --- | --- | --- | --- |
| ① `@`／`/` 空结果 | `Composer.tsx:354-382` `ReferencePopover` 固定渲染所有分组标题（项目文件／当前项目会话／已授权知识／Skill／MCP／Tool），空结果时标题之间夹多条「暂无匹配…」并在末尾追加「没有匹配，换个关键词。」 | **零候选且加载完成、无错误**：主体只显示一行「没有匹配项」（`.chat-ref-empty`，`role="status"`，`aria-live="polite"`），**不渲染任何 `.chat-ref-group-title`**，不叠加任何「暂无…」hint | 有候选时**只显示含候选的分组标题**与候选行；无候选分组的标题与占位 hint 一律不渲染；加载中只显示「加载中…」，失败只显示 `role="alert"`「加载失败：…」，两者均不显示标题或空态提示 |
| ② `@` 文件候选 | `Composer.tsx:317-325` 每次只调用 `fsListDir(rootUri, dirRel)` 列当前一层，`fileEntries` 仅按当前层 `f.name` 过滤；子目录需点击「进入目录」逐层进入 | 打开 `@` 时一次性加载项目目录树（既有 `api.fsListTree(rootUri, maxDepth)`，设计取 `maxDepth = 12`，后端上限 64），**在客户端按关键词递归过滤**：匹配**文件名与相对路径**（不区分大小写）；候选行主名称＝文件名，副路径＝相对目录（如 `src/modules/chat/`）；`objectId` 保持既有绝对路径形式不变，chip 展示相对路径 | 关键词为空时列出全部文件（有界、可滚动）；排序：文件名完全相等 → 文件名前缀命中 → 文件名包含 → 目录路径命中，同级按路径长度与字典序；「进入目录」仅作为**可选收窄**（空关键词时列出当前范围一级子目录，点击后把范围缩到该目录并显示 `项目文件 · <目录>` 面包屑与「‹ 返回全部目录」），不强制逐层进入；输入关键词时穿透当前范围继续检索整棵树；办公项目（`office`）沿用 `officeFiles` 规则 |
| ③ `!` 为任务指定 CLI，发送后由平台主代理派发子智能体（**已作废，由 UI-CR219-v1 替代，仅历史**） | 任务 dock（`ChatDock.tsx:44-68` `TodoPanel`）仅展示状态图标 + 文本，无操作；任务来自 `sessionPlan.ts` 的 `plan.tasks`（`TaskCreate`/`TaskUpdate`）与 `plan.todos`（`TodoWrite`/`planUpdate`），`ChatPanel.tsx:3148` 传入；`Composer.tsx` `detectTrigger` 只识别 `@`／`/`；子智能体由平台主代理调用 `subagent` 工具派发（`platform_agent.rs:1160-1177`，参数 `cli`／`task`／`taskName`），前端 `SubagentRow` 已有 `requestedCli`／`actualCli` 与既有展示入口 | **输入框 `!` 触发任务 CLI 指定浮层**（`.chat-refpop.chat-taskclipop`，`data-chat-overlay="!"`，`role="dialog"`，`aria-label="为任务指定 CLI"`，与输入卡片同宽）：**第一步**按任务 dock 同序列出当前会话任务（`任务1`、`任务2`、`任务3`…，显示文本、状态、已指定 CLI 标记 `! codex`），选择任务后**第二步**列出已启用且已安装的 CLI（`cliCands`：Logo、标识/名称、版本）与「不指定（由平台主代理决定）」 | 选中后该任务**独立绑定**该 CLI：输入区出现可移除 chip（`! 任务1 · 检查预约创建幂等键校验 → codex ×`），任务 dock 对应行显示只读 `! codex` 标记；不同任务可指定不同 CLI；再次 `!` 可更改，「不指定」或 chip × 清除；**不改会话 `runner`／`cliId`、底部运行时芯片、模型与权限**；**发送时**把仍待处理（pending）且已指定的任务整理为 `[任务执行 CLI 指定]` 文本指令块（每条 `- 任务N「任务文本」：由 <cli> 执行`）附加在用户消息末尾（用户可见）；**消息发送后**由平台主代理按实际情况对每个仍待处理且指定 CLI 的任务调用既有 `subagent` 工具（`cli` = 指定 CLI、`task` 自包含、`taskName` 任务短名）分别派发独立子智能体，不同任务由不同子智能体（可并行、可使用不同 CLI）；子智能体在既有入口（过程/结果行、顶部「N 个子智能体」下拉、只读详情）可见并如实区分 `requestedCli`／`actualCli`；任务状态由既有任务工具更新并同步到任务 dock；失败/阻塞/CLI 不可用/未派发如实说明，不伪造子智能体或完成状态 |

### 1.2 设计要点（供后续编码照稿实现）

- **空态单一出口**：`@`／`/` 主体先算「有候选的分组集合」，`loading`／`error`／`total === 0`／有候选四态互斥渲染；`total === 0` 时整个主体只输出 `.chat-ref-empty` 一行。不要保留按组拼接的「暂无匹配…」hint，也不要保留底部「没有匹配，换个关键词。」。
- **标题跟随候选**：`.chat-ref-group-title` 只在对应分组有至少一条候选时输出；`/` 的 `MCP` 折叠 `<details>` 同样只在有匹配服务器/工具时输出；`/goal` 行不计标题。
- **递归检索数据源**：使用既有 `fsListTree`（有界、跳过 `node_modules/.git/target/dist` 与符号链接、以 `rootUri` 为授权根），前端将返回的绝对 `path` 归一化为 POSIX 相对路径用于匹配与展示；不要新增后端接口、不要读取项目外路径；`TREE_NODE_LIMIT`／`TREE_VISIT_LIMIT` 等错误按「加载失败」呈现（`role="alert"`），不静默截断。候选展示设上限（如 80 条）并在超出时显示「还有 N 项匹配，请输入更具体关键词」的说明行（不计入候选行）。
- **`!` 是任务级指定，不是会话级运行器切换**：`ChatOverlay` 增加 `"!"`；`detectTrigger` 增加 `!`（`(?:^|[\s(\[{:：，、])!([^\s!]*)$`，行首或空白后触发，句末感叹号如「完成了!」不触发）；浮层沿用 `.chat-refpop` 的锚定与宽度（与输入卡片同宽同左右边缘，CR-212 保持）；`!` 触发文本不进入消息正文；不修改 `switchRuntime`、底部运行时芯片、模型与权限。
- **任务来源与编号**：任务来自当前会话 `plan.tasks` 后接 `plan.todos`（与 `TodoPanel` 同源同序），编号按显示顺序 `任务1..N`；任务 dock 行只新增只读 `! <cli>` 标记，不新增操作按钮；已完成／已取消任务可查看指定但不再写入指令块、不再派发；任务从清单消失时其指定清理。会话无任务时只提示「当前会话还没有任务；先让 AI 列出任务后再用 `!` 指定」，不伪造任务。
- **发送指令块**：发送入口统一附加（`startSend` 与普通项目草稿首发提交两处），格式固定为：
  ```text
  [任务执行 CLI 指定]
  - 任务1「检查预约创建幂等键校验」：由 codex 执行
  - 任务2「补充退款回调幂等测试」：由 claude 执行
  ```
  仅当存在有效指定时附加；用户消息气泡显示该文本块（用户可见、模型可读）；无指定不附加；指定后不立即派发、不设独立「派发」按钮；仅指定而无正文/附件时不单独发送。
- **平台主代理识别与派发**：`platform_agent.rs` 系统提示补充一段识别说明（仅提示文本，不改 `subagent` 工具参数、枚举、权限继承与结果协议）：收到含 `[任务执行 CLI 指定]` 的用户消息时，对其中每个仍待处理且指定 CLI 的任务分别调用 `subagent`（`cli` 用指定值、`task` 写自包含任务说明含任务原文与必要上下文、`taskName` 用任务短名），不同任务用不同子智能体；权限省略时沿用既有继承与父轮上限；已完成／已取消任务、CLI 不可用或派发失败如实说明，不伪造子智能体或完成状态。复用既有 `wait_subagent`／`list_subagents`／`stop_subagent` 与 `<task-notification>` 回流，不新增后端派发命令、不做宿主直派。
- **边界**：CLI 主会话（`runner === "cli"`）下 `!` 浮层只显示「当前会话由 CLI 直接执行，不支持按任务指定其他 CLI 子智能体；请新建栖造 NestCraft 会话」，不记录指定、不派发；执行中（流式／审批锁定）输入框锁定，无法输入 `!`；无可用 CLI 时第二步只显示「未配置可用 CLI」+「前往 CLI 配置管理（设置 → SDK 与 CLI）」，不伪造可选项。
- **待确认的默认取舍**：CR-215 §4 的 D1～D6（指定发送后保留沿用直到清除／任务消失；已完成任务不写入指令块；仅指定不可空发；无任务提示；CLI 主会话禁用；指令块格式）已在原型与 LLD 采用，如用户无异议按此实现。

## 2. 场景与状态覆盖矩阵

| 场景编号 | 场景／状态 | 主题与视口 | 验证方式 |
| --- | --- | --- | --- |
| SC-215-01 | `@` 空结果：只显示一行「没有匹配项」（`role="status"`），0 个分组标题、0 候选行、无其它 hint | 浅色 1440×900、深色 | `scripts/verify-cr215-design.mjs` |
| SC-215-02 | `/` 空结果：只显示一行「没有匹配项」，不显示 Skill／MCP／Tool 标题或「暂无启用…」 | 浅色 1440×900 | `scripts/verify-cr215-design.mjs` |
| SC-215-03 | 加载中／读取失败：`@` 与 `/` 只显示「加载中…」或 `role="alert"`「加载失败：…」，无标题无空态；`aria-busy` 正确 | 浅色 1440×900 | `scripts/verify-cr215-design.mjs` |
| SC-215-04 | 部分分组有候选：`@`（`booking`）只显示「项目文件」「已授权知识」；`/`（`play`）只显示「MCP」；空分组标题与占位不出现 | 浅色 1440×900 | `scripts/verify-cr215-design.mjs` |
| SC-215-05 | `@` 递归穿透：`Composer` 命中 `src/modules/chat/Composer.tsx`；`fs_tree` 命中 `src-tauri/src/commands/fs_tree.rs`；文件名命中排序在前；空关键词列出全部文件；可选目录收窄与返回全部；选中写入 `@相对路径` 并关闭回焦 | 浅色 1440×900、1100×700、390×844 | `scripts/verify-cr215-design.mjs` |
| SC-215-06 | `!` 第一步（`task-excl-tasks`）：浮层列出当前会话任务 任务1／任务2／任务3（同序同文、状态、已指定标记），无分组标题；`role`／名称完整；输入框行首键入 `!` 触发，句末「完成了!」不触发，Escape 关闭回焦 | 浅色 1440×900 | `scripts/verify-cr215-design.mjs` |
| SC-215-07 | `!` 第二步（`task-excl-clis`）：标题「任务1 · 选择 CLI」，列出已配置 CLI codex／claude／grok／mimo（含版本）与「不指定（由平台主代理决定）」、返回任务列表；不出现未配置/未安装/已禁用 CLI | 浅色 1440×900、1100×700 | `scripts/verify-cr215-design.mjs` |
| SC-215-08 | 任务级指定（`task-excl-assigned`）：任务1→codex、任务2→claude 后输入区出现可移除 chip、任务 dock 对应行出现 `! codex`／`! claude` 标记，任务3 未指定无标记；会话运行器保持平台主代理；再次 `!` 第一步显示已指定标记、第二步当前项打勾；「不指定」与 chip × 可清除；未自动发送、0 提示 | 浅色 1440×900、深色 | `scripts/verify-cr215-design.mjs` |
| SC-215-09 | `!` 边界：无任务（`task-excl-empty`）只提示不伪造任务；未配置 CLI（`task-excl-none`）只提示并给出配置入口；CLI 主会话（`task-excl-cli-main`）只显示说明、不记录不派发 | 浅色 1440×900 | `scripts/verify-cr215-design.mjs` |
| SC-215-10 | 发送与派发（`task-excl-sent`）：用户消息末尾附加 `[任务执行 CLI 指定]` 指令块（仅仍待处理且已指定任务）；演示平台主代理按任务派发 2 个独立子智能体（任务1 codex、任务2 claude，均运行中），任务3 未指定不派发；任务 dock 状态同步（任务1/任务2 进行中、任务3 待处理）；已完成任务不写入指令块且不派发；无任何指定时不附加指令块、不派发 | 浅色 1440×900、390×844 | `scripts/verify-cr215-design.mjs` |
| SC-215-11 | 几何与滚动：`@`／`/`／`!` 浮层与输入卡片同宽同左右边缘（偏差 `≤1px`，1440／1100／390）；无横向溢出、无浮层内部横向溢出；`UI-SCROLL-001` 列表初始与悬停隐藏、实滚显示、停止 700ms 隐藏；0 页面异常 | 浅／深；1440×900、1100×700、390×844 | `scripts/verify-cr215-design.mjs` |

不适用状态说明：`!` 浮层不提供任务/CLI 关键词筛选（任务数量与已配置 CLI 数量有限，按序选择即可）；指定不立即派发、无独立派发按钮、无宿主直派；`@`／`/` 的加载中与失败态沿用既有提示样式，不新增骨架屏；本版不改变 `+` 添加菜单。

## 3. 设计资源与 SHA-256 指纹

| 资源路径 | SHA-256 | 职责 |
| --- | --- | --- |
| `docs/UI/chat-composer-cr215/index.html` | `E2898832339658B137935CE8A687B6D130CF813A94499572B0F4D2702E8EFC12` | 会话面板壳 + 任务 dock（`TodoPanel` 结构） + 输入区 chip 容器 + `@`／`/`／`!` 三个 `.chat-refpop` 浮层 + 发送后演示区 + 场景选择器与读数条 |
| `docs/UI/chat-composer-cr215/cr215.css` | `825A9810DB15CFD04408F2CE3DC8E275F10A6C1909FE0A812A931EF2946C60B5` | 浮层与卡片同宽锚定、空态 `.chat-ref-empty`、分组标题、任务 dock `! <cli>` 标记、输入区任务 chip、`!` 两步浮层、发送后指令块与子智能体卡、CR-212 底部预留保持 |
| `docs/UI/chat-composer-cr215/cr215.js` | `E6D572CCC23F021C2BC963CB9A5675860AE6F8A50E574140423949C5044CABD0` | 项目文件树夹具与递归匹配排序、空态四态渲染、任务清单与任务→CLI 指定状态、两步浮层、chip 与 dock 标记、发送指令块与派发演示、`window.__cr215` 验证接口 |
| `docs/UI/仿真原型UI.html` | `A4B47C7A2548A1DF266327CFE45D157CC0C3B7E596B0F16F6CB65296C1DFC9B3` | 唯一公开入口：登记 `chat-composer-cr215` 并透传 `scene/theme` |

依赖复用（未修改）：`docs/UI/workbench-v4/tokens.css`、`base.css`（含 `.scrollbar-active`）、`scrollbar.js`（700ms 共享显隐）。设计原型夹具为合成数据（27 个文件路径、3 条会话、3 条知识、3 个 Skill、2 个 MCP、4 个 Tool、4 个已配置 CLI、3 条任务），不代表真实用户数据。

## 4. 替代范围与旧基线处理

- 旧设计/原型不修改：`chat-composer-cr212`（UI-CR212-v1，hash 保留）、`chat-composer-cr182`、`chat-new-cr210`、`workspace-cr196`、`UI-CR215-v1` 设计文档历史记录（已由本 v2 修订第 3 项）。
- **2026-12-29 撤销注记**：第 3 项（`!` 任务 CLI 指定：两步浮层、任务 chip、任务 dock 标记、`[任务执行 CLI 指定]` 指令块、`task-excl-*` 场景）由 [UI-CR219-v1](UI-CR219-会话输入内联CLI子智能体标识设计.md) 替代；本稿仅第 1、2 项继续有效。
- 受影响部分由 `UI-CR215-v2` 替代/补充：
  1. `ReferencePopover` 的空结果呈现（原：固定标题 + 多条「暂无匹配…」+「没有匹配，换个关键词。」→ 新：单一「没有匹配项」、0 标题）与分组标题渲染条件（原：始终全部渲染 → 新：仅有候选的分组）。
  2. `@` 文件候选的单层 `fsListDir` + 逐层「进入目录」→ 递归 `fsListTree` 检索（目录进入改为可选收窄）。
  3. 输入框浮层体系新增 `!` 任务 CLI 指定浮层（两步：任务 → CLI）；[UI-CR212-v1](UI-CR212-AI会话框四项体验调整设计.md) §2 中「输入框浮层不增删菜单项」的说明在本 CR 局部替代为「新增 `!` 浮层，`+`／`@`／`/` 的菜单项与结构不变」；`!` 浮层沿用 CR-212 的锚定与同宽几何。
  4. 任务 dock（`TodoPanel`／[CR-076](../../PRD/CR-076-会话任务与目标置顶.md)／[STORY-048](../../Plan/Story/STORY-048-会话任务折叠与目标管理.md)）行内新增只读 `! <cli>` 指定标记，任务投影与折叠/展开/状态语义不变。
  5. 与 [CR-114](../../PRD/CR-114-会话统一runtime入口与平台默认.md)／[STORY-098 AC-CR114-02](../../Plan/Story/STORY-098-会话框顶部运行栏.md)「底部运行时芯片为唯一 runtime 入口」的关系：**不替代、不修改**——`!` 不改当前会话运行器，会话运行器仍只由底部运行时芯片管理；`!` 是任务级 CLI 指定，与运行器无关。

## 5. UI-SCROLL-001 义务账

| 容器 | 是否适用 | 设计值 | 设计验证 |
| --- | --- | --- | --- |
| `@` 浮层列表 `#body-at`（`data-scrollbar`） | 适用 | 初始与悬停透明、实滚显示、停止 700ms 隐藏 | 已测三态与 `scrollbar-color` 变化（`at-all` 全部文件时列表可滚动） |
| `/` 浮层列表 `#body-slash`、`!` 浮层列表 `#body-excl`（`data-scrollbar`） | 适用 | 同上 | 同机制；夹具下不溢出，未单独断言（记为未覆盖项） |
| 消息区 `#chat-body`（`data-scrollbar`） | 适用（演示壳） | 同上 | 共用 `scrollbar.js`，未单独断言（非本次改动范围） |
| 输入卡片 `textarea` | 不适用本次改动 | 沿用原生滚动 | 输入 `!` 触发后浮层关闭不丢草稿；选择任务/CLI 只移除 `!` 触发片段，不自动发送 |

禁止事项：不得用 `--hide-scrollbars`、测试专用隐藏样式、`overflow:hidden`、切换滚动条宽度或布局跳动替代；本次未采用上述任何手段。

## 6. 验证与未验证

- 执行：`node scripts/verify-cr215-design.mjs` → **40/40 通过、0 失败、0 页面异常**（`2026-12-29T09:01:35.945Z`），结果 [cr215-design-results.json](../../Test/cr215-design-results.json)，截图 22 张于 `docs/Test/screenshots/cr215-design/`，详见 [REPORT-CR215-设计验证](../../Test/REPORT-CR215-设计验证.md)。
- 客观证据包含：浮层与卡片几何（`deltaLeft/deltaRight/deltaWidth ≤ 1px`）、分组标题计数与候选行、空态文本与 `role`、加载/失败态文本与 `aria-busy`、递归命中路径与排序、任务清单行（编号/文本/状态/指定标记）、输入区 chip 与 dock 标记、`aria-pressed` 选中项、发送指令块文本、演示的子智能体卡（CLI／任务／状态）与任务状态、边界提示、滚动三态（类名 + `scrollbar-color`）。
- **未验证项（如实登记）**：本代理当前无可靠视觉读图能力，22 张同条件截图仅作为**待合格验证者／用户目视核对**的证据，逐场景设计视觉对照未由本代理判读，不记「视觉验收通过」；真实 Tauri／WebView2、真实 `Composer`／`TodoPanel`／平台主代理 `subagent` 工具与正式软件对照、用户验收均未执行（未授权编码）。

## 7. 正式软件实现位置（2026-12-29 获「授权编码」后已落地；第 3 项软件实现已由 CR-219 撤销，并于 2026-12-29 授权后移除）

按 `AGENTS.md §7.2.1` 复用既有 Feature 边界，分两个执行上下文：

- **FEAT-010／STORY-020（第 1、2 项）**：`src/modules/chat/Composer.tsx`（`ReferencePopover` 空态与分组标题条件、`@` 改用 `api.fsListTree` 递归检索与排序、可选目录收窄、移除逐层进入强制路径）、`src/modules/chat/chat.css`（`.chat-ref-empty` 等必要样式）；不改后端 `fs_*` 协议，不改 `+` 菜单与引用 chip／发送前复检。
- **FEAT-025／STORY-129（第 3 项，独立执行上下文）**：`src/modules/chat/overlay.tsx`（`ChatOverlay` 增加 `"!"`）、`src/modules/chat/Composer.tsx`（`detectTrigger`／`updateTrigger` 增加 `!`、两步任务 CLI 浮层组件、输入区任务 chip、移除 `!` 片段并回焦）、`src/modules/chat/ChatDock.tsx`（`TodoPanel` 行内只读 `! <cli>` 标记与可访问名称）、`src/modules/chat/ChatPanel.tsx`（任务→CLI 指定会话状态、向 `Composer` 传任务清单/已配置 CLI/回调、发送入口统一附加 `[任务执行 CLI 指定]` 指令块、任务变化时清理指定）、`src/modules/chat/chat.css` 或 `composer-reference.css`／`chat-dock.css`（任务 chip、两步浮层、标记样式）、`src-tauri/src/commands/platform_agent.rs`（仅系统提示补充识别 `[任务执行 CLI 指定]` 块并按任务调用既有 `subagent`，不改工具参数/权限协议）；可选 `src/modules/chat/sessionPlan.ts` 仅当需要稳定任务编号时导出纯函数，不改投影解析规则；不新增后端派发命令、DB 变更或依赖。
- 编码前先按用户对 CR-215 §4 D1～D6 的反馈修订 `UI-CR215-v2`（如有），再补设计／软件同条件对照证据；正式软件隔离验证须覆盖真实 `Composer`／`ChatPanel`／`TodoPanel` 与平台提示下的 `!` 两步选择、chip／dock 标记、发送指令块、按任务派发子智能体（含 CLI 不可用/失败不伪造）、边界、1440×900／1100×700／390×844 浅深、`UI-SCROLL-001` 与 CR-212 浮层几何、`@`／`/`／`+` 回归。

### 7.1 软件实现结果与差异（2026-12-29）

- **已落地**：第 1、2 项（FEAT-010／STORY-020，主代理）改 `src/modules/chat/Composer.tsx`（`ReferencePopover`：`fsListTree(rootUri, 12)` 递归检索、空态四态互斥、仅含有候选分组标题、可选目录收窄）与 `chat.css`（`.chat-ref-empty`／`.chat-refpop-scope`）；第 3 项（FEAT-025／STORY-129，独立子代理 `general-2` 执行、主代理复核并重跑）改 `overlay.tsx`（`ChatOverlay` 加 `"!"`）、`Composer.tsx`（`!` 触发、`TaskCliPopover` 两步浮层、`.chat-task-chips` chip）、`ChatDock.tsx`／`chat-dock.css`（任务 dock 只读 `.chat-todo-cli` 标记）、`ChatPanel.tsx`（`taskCliStore`、`buildTaskCliDirective`、`withTaskCliDirective` 在 `startSend`／`submitFirst` 统一附加、向 `Composer`／`TodoPanel` 传参）、`chat.css`、`platform_agent.rs`（仅 `PLATFORM_SYSTEM_PROMPT` 第 9 条）；未改 `switchRuntime`／`ModelPicker`／`composer-hat`／DB／后端协议。
- **实测对照设计**：`@`／`/` 空态 0 分组标题且仅一行「没有匹配项」；深层命中（Composer、fs_tree）、排序、全部文件、目录收窄与返回、加载与 `TREE_NODE_LIMIT` 错误态均通过；`!` 两步浮层（任务1/2/3 → codex/claude/grok/mimo + 不指定）、chip、dock 标记 `!codex`／`!claude`、清除、边界（无任务／无 CLI／CLI 主会话）、句末感叹号不触发、发送正文末尾精确指令块（含 `startSend` 路径与已完成任务不写入、无指定不附加、重复发送不重复追加）、平台提示文本与 `subagent` schema 未变均通过；浮层与卡片 `deltaLeft/Right/Width=0`（1440／390／372）。结果见 `docs/Test/cr215-software-a-results.json`、`docs/Test/cr215-software-b-results.json` 与 [REPORT-CR215-软件实现验证](../../Test/REPORT-CR215-软件实现验证.md)。
- **设计与软件差异（如实登记）**：① 原型工具栏 `!` 按钮仅演示用，正式软件不新增工具栏按钮（入口为输入框 `!`）；② 原型 CLI 行副标题为「描述 · 已配置 · vX.Y.Z」，软件按真实 `SdkState`（仅 id/version）显示「版本 X · 已启用并已安装」，未伪造描述；③ CLI 主会话提示软件无句末「。」（按 PRD/AC 文本）；④ `.chat-taskclipop` 行高收紧至 1.25～1.4 以使第二步 5 行在 320px 内完整显示（`bodyOverflowY=0`）。
- **视觉对照**：设计 22 图 + 软件 27 图（A 13 + B 14）已留存，未由代理判读视觉一致性；不声称「视觉验收通过」。
