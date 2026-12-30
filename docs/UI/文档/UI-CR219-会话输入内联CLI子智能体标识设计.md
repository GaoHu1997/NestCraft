# UI-CR219-v1：会话输入内联 `!<cli>` 子智能体标识设计

- 状态：**已授权编码并实现（`UI-CR219-v1` 为现行有效设计；设计验证 44/44、18 图；软件隔离验证 54/54、0 页面异常、15 图；`npx tsc --noEmit`、`npx vite build`、`cargo check --lib --offline`、`cargo check --lib --tests --offline` 均 exit 0；CR-215 第 1、2 项回归 20/20；待验收：真实 Tauri／WebView2、真实模型／CLI 派发、完整视觉验收与用户验收未执行，未提交／未打包／未发布）**。
- 日期／版本：2026-12-29，`UI-CR219-v1`（新设计，替代 `UI-CR215-v2` 的第 3 项及 [STORY-048 CR-215](../../Plan/Story/STORY-048-会话任务折叠与目标管理.md#cr-215任务-dock-显示任务指定-cli-标记联动2026-12-29仅需求与设计) 任务 dock 标记联动；`@`／`/` 部分沿用 `UI-CR215-v2`，不在本次范围）。
- 关联需求：[CR-219](../../PRD/CR-219-会话输入内联CLI子智能体标识.md)
- 唯一归属：[EPIC-006](../../Plan/Epic/EPIC-006-AI会话与任务协作.md) → [FEAT-025 平台主代理运行时](../../Plan/Feature/FEAT-025-平台主代理运行时.md) → [STORY-129 AC-STORY-129-CR219-01～07](../../Plan/Story/STORY-129-平台主代理派发CLI子智能体.md#cr-219输入框内联-cli-子智能体标识2026-12-29仅需求与设计)；输入区交互复用 [FEAT-010](../../Plan/Feature/FEAT-010-AI上下文与能力引用.md) 的浮层锚定／键盘／空态约定，不另建 Feature 或 AC。
- 方案链接：[LLD-CR219](../../LLD/LLD-CR219-会话输入内联CLI子智能体标识实现方案.md)
- 唯一公开原型入口：[仿真原型UI.html?design=chat-composer-cr219](../仿真原型UI.html?design=chat-composer-cr219)
  - 场景参数 `scene`：`picker-open`（默认）、`picker-filter`、`picker-empty`、`markers`、`literal`、`sent`、`sent-unmarked`、`cli-main`、`no-cli`；`theme=dark` 可叠加。
  - 也可在原型输入框直接键入 `!`、字母过滤、点击候选／Enter／ArrowDown／Escape 操作；不新增工具栏 `!` 按钮（原型无该按钮，正式软件同样不新增）。
- 滚动条义务：**UI-SCROLL-001**，采用 [UI-CR049-v1](UI-CR049-滚动条按需显示.md)（700ms）；适用容器为子智能体选择浮层列表 `#body-excl`（`data-scrollbar`）与消息区 `#chat-body`（`data-scrollbar`）；共享 `docs/UI/workbench-v4/scrollbar.js`，不改变滚动条宽度、不重绘正文。

## 1. 视觉与交互规格

### 1.1 设计采用值（对照现状只读核查）

| 项 | 现状（源码只读核查，2026-12-29） | 设计采用值 | 说明 |
| --- | --- | --- | --- |
| `!` 触发 | `Composer.tsx:16-26` `detectTrigger` 的 `!` 规则要求行首或空白后 `(?:^\|[\s(\[{:：，、])!`，`测试!codex` 紧贴文字不触发；命中后打开 `TaskCliPopover` 两步任务浮层 | 光标前紧邻的 `!` 可出现在行首、空白后或文字后：`/(?<!!)!([A-Za-z0-9_-]*)$/`；已完整键入某可用 CLI id（如刚插入的 `!codex`）或光标位于已有标识中间（后面仍紧邻 `[A-Za-z0-9_-]`）时不再弹层；`@`／`/` 规则不变 | 触发范围是 `!` 到光标之间的 `[A-Za-z0-9_-]*`；选中后整段替换为 `!<cli>`；未选中时 `!` 保留为普通文本 |
| 浮层结构 | `TaskCliPopover`：第一步任务清单（来自 `plan.tasks`／`plan.todos`，编号 任务1／2／3…），第二步 CLI 列表 + 「不指定（由平台主代理决定）」+ 返回任务列表；`role="dialog"`、`aria-label="为任务指定 CLI"` | **单步**「选择子智能体」浮层（`.chat-refpop.chat-clipop`，`data-chat-overlay="!"`，`role="dialog"`，`aria-label="选择子智能体"`，与输入卡片同宽同左右边缘，CR-212 锚定保持）：头部 `!` + 标题「选择子智能体」+ 当前筛选词（空时为「已启用且已安装的 CLI」）+ 关闭 `×`；主体只列已启用且已安装 CLI；底部一行说明「选中后在光标处插入 !<cli>；不选择时 ! 保留为普通文字」 | 无任务列表、无任务编号、无「不指定」行、无返回按钮；不出现分组标题 |
| 候选行 | `TaskCliPopover` 的 `.excl-row` 两步 CLI 行（Logo + id + 版本 + 已启用并已安装 + 选中态） | 行 `.chat-ref-row.clipop-row`：`22px` Logo（CLI 缩写字形，不伪造品牌图标）+ 主行 `id`（`dsh` 等名称不同的 CLI 追加小标签显示名称，如 `DeepSeek Harness`）+ 副行「版本 X · 已启用并已安装」+ 右侧 `↵ 插入 !<id>`；`aria-label` 含 id／名称、版本与状态 | 候选来源 `cliCands`（`sdk_cli_candidates` 过滤 `enabled && installState === "installed"`），过滤按 id／名称前缀、不区分大小写；未启用／未安装不出现 |
| 空态／无 CLI | 无任务时提示「当前会话还没有任务…」；无 CLI 时「未配置可用 CLI」+ 设置入口 | 过滤无匹配：只显示一行「没有匹配项」（`.chat-ref-empty`，`role="status"`，`aria-live="polite"`），0 分组标题、0 候选行；未配置任何可用 CLI：「未配置可用 CLI」+「前往 CLI 配置管理（设置 → SDK 与 CLI）」行；两者底部说明随之切换 | 与 CR-215 `@`／`/` 空态口径一致 |
| CLI 主会话 | `TaskCliPopover` 只读说明，不记录不派发 | 浮层主体只显示只读说明「当前会话由 CLI 直接执行，不支持用 ! 指定其他 CLI 子智能体；请新建栖造 NestCraft 会话」，不提供候选、不提供设置入口，底部说明「CLI 主会话：! 保留为普通文本，不插入标识、不派发」 | `runner !== "platform"`；`!` 不被移除 |
| 插入形态 | 任务级指定存 `ChatPanel` 会话状态；输入区 `.chat-task-chips` 可移除 chip；任务 dock 行 `.chat-todo-cli` 显示 `! <cli>` | **纯文本内联标识 `!<cli>`** 直接写入 textarea 光标处，替换触发片段；光标停在标识之后；**不自动追加空格、不加 chip、不加高亮包裹**；可编辑可删除，一条消息可多个（可同可不同） | 与用户示例 `测试!codex，修复!dsh，写报告。` 完全一致；不加空格所以示例中 `，` 直接跟在 `!codex` 后 |
| 任务与发送 | 发送时 `ChatPanel.withTaskCliDirective` 追加 `[任务执行 CLI 指定]` 指令块（仅仍待处理且已指定任务），按任务状态过滤，重复发送不重复追加 | **不创建任务、不读取／不改任务清单、无任务 chip、无 dock 标记、不追加指令块**；发送正文就是输入框原文（含 `!<cli>`），不清洗、不重写、不持久化；插入标识时不派发、无独立派发按钮 | 任务 dock 与 CR-215 之前完全一致，不新增任何标记 |
| 发送后演示（仅原型） | 演示指令块 + 按任务派发子智能体卡 | 用户气泡原文 `测试!codex，修复!dsh，写报告。`；主代理说明「「测试」按 codex 派发独立子智能体；「修复」按 dsh 派发独立子智能体；未带标识的「写报告」由我按既有规则判定，无需委派、直接处理」；2 张既有风格子智能体卡（`测试 · codex 子智能体`、`修复 · dsh 子智能体`，各带 `!codex`／`!dsh` 徽标与「运行中」）；底部说明「未创建任务，未追加任何指令块」 | 仅设计演示，真实派发与结果由平台主代理既有 `subagent` 工具完成，失败不伪造 |

### 1.2 设计要点（供后续编码照稿实现）

- **内联标识，不是任务绑定**：`!` 只是消息文本的一部分，和 `/skill` 一样在输入框里触发候选并在选中后写入文本；不要读写 `sessionPlan`、不要在 `ChatPanel` 建任务→CLI 状态、不要给 `TodoPanel` 传 `assignments`、不要在任何发送入口改写消息正文。
- **触发正则与已完成标识抑制**：`detectTrigger` 的 `!` 分支改为 `/(?<!!)!([A-Za-z0-9_-]*)$/u`（不要求前置空白，支持 `测试!`；`!!` 不重复触发）；当 query 非空且与任一 `cliCandidates[].id` 大小写不敏感完全相等时返回 `null`——既避免刚选中插入的 `!codex` 因点击／方向键重新弹层，也让手动键入完整 id 时浮层自然收起；光标后紧邻 `[A-Za-z0-9_-]`（位于已有标识中间）同样返回 `null`，避免编辑已有标识时误弹层并破坏文本。`@`／`/` 分支保持原样。
- **单步浮层与键盘**：`overlay.tsx` 的 `"!"` 保留；`Composer.tsx` 以新的 `CliMarkerPopover`（或同职责组件）替换 `TaskCliPopover`，删除 `TaskCliConfig`、`TASK_CLI_STATE_LABEL`、`assignTaskCli` 与 `taskCli` 属性，新增 `cliCandidates: SdkState[]` 与 `sessionRunner: "cli" | "platform"`（或合并为一个只读配置对象）。`ArrowDown/Up` 在候选行间移动；行聚焦 `Enter` 原生点击选中；textarea 内 `Enter`：浮层打开且 query 非空且有候选 → 选首行；query 为空（裸 `!`）或无匹配 → 发送原文；`Escape`／外点关闭并回焦、保留字面 `!`；继续输入空格／标点／中文等非 `[A-Za-z0-9_-]` 字符时触发失效自动关闭。
- **插入**：选中候选调用既有 `insertToken(`!${candidate.id}`)`（`range.current` 即触发范围 `!`+query），替换后光标在标识末尾，不加尾随空格、不加 `draft.refs`、不加 chip；`insertToken` 已具备关闭浮层、回焦与 `requestAnimationFrame` 设置光标，可直接复用。
- **候选来源**：复用 `ChatPanel` 既有 `cliCands`（`sdk_cli_candidates` 过滤 `enabled && installState === "installed"`）；`cliCands` 为空显示无 CLI 空态与设置入口（复用 `openCliSettings`）；CLI 主会话（`currentRunner !== "platform"`）只读说明。
- **平台主代理提示**：`platform_agent.rs` 的 `PLATFORM_SYSTEM_PROMPT` 第 9 条整条替换为内联标识识别规则（仅提示文本，不改 `subagent` schema／执行／权限）：`!<cli>` 紧邻某项任务描述时表示用户明确要求把该任务委派给该 CLI 子智能体，分别调用 `subagent`（`cli`=标识、`task`=自包含任务说明、`taskName`=任务短名），不同带标识任务用不同子智能体、可并行；未带标识的任务由主代理按既有规则判定是否派发或自己处理；未知 `!xxx`／普通感叹号按普通文本；指定 CLI 不可用时如实说明、不替换不伪造；权限省略继承既有规则；标识本身不属于任务内容。
- **清理旧实现**：删除 `Composer.tsx` 的任务浮层／chip、`ChatDock.tsx`／`chat-dock.css` 的 `.chat-todo-cli` 标记与参数、`ChatPanel.tsx` 的 `taskCliStore`／`buildTaskCliDirective`／`withTaskCliDirective` 及两处发送入口调用、`chat.css` 中仅供任务 chip 的样式（确认无其它引用后删除）、`platform_agent.rs` 旧第 9 条；不保留 `[任务执行 CLI 指定]` 兼容分支。`scripts/verify-cr215-software-b.mjs` 随实现改为新验证脚本或移除旧断言，不再以旧任务绑定结果作为基线。
- **不新增**：无后端命令、无 DB 表／字段／迁移、无新依赖、无工具栏按钮、`+` 菜单项不变、模型／权限／运行时芯片不变、`@`／`/` 与引用 chip 不变。
- **滚动条**：浮层列表与消息区继续使用共享 `data-scrollbar` + `scrollbar.js`（700ms）；不改滚动条宽度、不用 `overflow:hidden` 隐藏滚动、不重绘正文；输入框自身滚动保持原生，输入 `!` 与选择候选不丢草稿／光标。

## 2. 场景与状态覆盖矩阵

| 场景编号 | 场景／状态 | 主题与视口 | 验证方式 |
| --- | --- | --- | --- |
| SC-219-01 | `picker-open`：输入「测试!」打开单步「选择子智能体」浮层，6 个已启用且已安装 CLI（codex／claude／grok／mimo／kimi／dsh）全部可见，0 分组标题，无任务／chip／dock 标记／指令块／工具栏 `!` 按钮；浮层与卡片同宽同左右边缘（偏差 ≤1px）且位于卡片上方 | 浅色 1440×900、深色 | `scripts/verify-cr219-design.mjs` |
| SC-219-02 | `picker-filter`：输入「修复!d」按前缀过滤只剩 dsh（含版本与状态） | 浅色 1440×900 | 同上 |
| SC-219-03 | `picker-empty`：输入「测试!zzz」只显示一行「没有匹配项」（`role="status"`），0 标题、0 候选行 | 浅色 1440×900、390×844 | 同上 |
| SC-219-04 | `no-cli`：未配置可用 CLI 显示「未配置可用 CLI」+「前往 CLI 配置管理（设置 → SDK 与 CLI）」入口，不伪造候选 | 浅色 1440×900 | 同上 |
| SC-219-05 | `cli-main`：CLI 主会话只读说明，不提供候选、不插入、不派发 | 浅色 1440×900 | 同上 |
| SC-219-06 | `markers`：输入「测试!codex，修复!dsh，写报告。」原样保留多个内联标识，识别 codex×1、dsh×1，浮层关闭；DOM 无任务 chip／任务 dock／指令块 | 浅色 1440×900 | 同上 |
| SC-219-07 | `literal`：句末感叹号「完成了!」继续输入后不构成标识、无弹层、字面 `!` 保留 | 浅色 1440×900 | 同上 |
| SC-219-08 | `sent`：发送后用户气泡原文不变、无指令块；演示主代理为带标识的「测试」「修复」分别派发 codex／dsh 独立子智能体，未标识的「写报告」由 AI 判定直接处理；0 任务／指令块 | 浅色 1440×900、深色、390×844 | 同上 |
| SC-219-09 | `sent-unmarked`：消息「写报告。」无任何标识 → 0 个子智能体，由 AI 按既有规则判定直接处理；0 任务／指令块 | 浅色 1440×900 | 同上 |
| SC-219-10 | 真实输入交互：键入「测试!d」→ 过滤 dsh → 点击插入 `!dsh`（光标在末尾、回焦、无 chip）→ 点击末尾不重开 → 光标移到标识中间不弹层 → 继续键入「，修复!」→ 过滤 `co` → Enter 选 codex → 输入「，写报告。」→ 发送原文并演示派发 dsh／codex；另覆盖 Escape、裸 `!` Enter 发原文、无匹配 Enter 发原文、继续输入标点关闭、外点关闭、ArrowDown+Enter | 浅色 1440×900 | 同上 |
| SC-219-11 | 几何与视口：`picker-open` 在 1440×900／1100×700／390×844 浅深均与卡片同宽（偏差 ≤1px）、无横向溢出；`sent` 390×844 无溢出；6 个候选完整 | 浅／深；三档视口 | 同上 |
| SC-219-12 | `UI-SCROLL-001`：消息区可滚动时初始与悬停隐藏、实际滚动显示、停止约 700ms 隐藏；浮层列表挂共享 `data-scrollbar`，夹具下 6 个候选不溢出（无滚动条可显示） | 浅色 1440×480（消息区）、390×844（浮层） | 同上 |

不适用状态说明：不提供任务筛选／任务编号（本设计没有任务维度）；不提供「不指定」行（未写标识即不指定，由 AI 判定）；无独立派发按钮、无宿主直派；不新增骨架屏；`@`／`/` 场景与 `+` 菜单不在本次范围（沿用 UI-CR215-v2 的已验证设计）。

## 3. 设计资源与 SHA-256 指纹

| 资源路径 | SHA-256 | 职责 |
| --- | --- | --- |
| `docs/UI/chat-composer-cr219/index.html` | `133B7D4A29C0A170E12BFD0C85751C11F48FCA2BCFA989EC65BF21A79F26221E` | 会话壳 + 输入区 + 单步 CLI 选择浮层（`#pop-excl`）+ 发送后演示区 + 场景选择器与读数条 |
| `docs/UI/chat-composer-cr219/cr219.css` | `091B147FAD4C81E6A8D6BB24B7E0C76E6EF647CE3BA639E5D13911512649051B` | 浮层与卡片同宽锚定、单步候选行、空态、只读锁提示、发送后子智能体卡、CR-212 底部预留保持 |
| `docs/UI/chat-composer-cr219/cr219.js` | `F511EC42FD4C26FE2457E4623A5079EB2D086D3B0C6C23EB11EA01862FAC27E6` | CLI 夹具（6 个）、触发／过滤／选择／插入／发送交互、字面 `!` 边界、演示派发、`window.__cr219` 验证接口 |
| `docs/UI/仿真原型UI.html` | `A1DD011D8B43532ACC55D1B9C8E2FDFE316E5727BE2D38CD28167858E374AAE4` | 唯一公开入口：登记 `chat-composer-cr219` 并透传 `scene/theme` |

依赖复用（未修改）：`docs/UI/workbench-v4/tokens.css`、`base.css`（含 `.scrollbar-active`）、`scrollbar.js`（700ms 共享显隐）。设计原型夹具为合成数据（6 个 CLI 及版本号、会话标题与两轮对话、演示子智能体卡），不代表真实用户配置或真实运行结果。

## 4. 替代范围与旧基线处理

- 旧设计资源不修改，保留为历史：`docs/UI/chat-composer-cr215/`（`UI-CR215-v2`，hash 保持）、`chat-composer-cr212`、`chat-composer-cr182` 等。`UI-CR215-v2` 的 `@`／`/` 空态与递归检索设计继续有效；其第 3 项 `!` 任务指定（`task-excl-*` 场景、任务 dock 标记、chip、指令块）自 `UI-CR219-v1` 起**已替代、不得再作为开发依据**。
- 受影响部分由 `UI-CR219-v1` 替代：
  1. `!` 浮层从「两步：任务清单 → CLI + 不指定」改为「单步：已启用且已安装 CLI」，`aria-label` 改为「选择子智能体」，新增筛选词显示与底部说明。
  2. `!` 触发从「行首或空白后」放宽为「光标处任意位置，已完整匹配 CLI id 时抑制」，支持 `测试!codex` 紧贴写法。
  3. 输入区任务 chip、任务 dock `! <cli>` 标记、发送时 `[任务执行 CLI 指定]` 指令块与任务状态过滤全部撤销；改为纯文本内联标识原样随消息发送。
  4. 平台主代理识别从「识别指令块并按任务状态派发」改为「识别消息正文内联标识并按标识派发；未标识任务由 AI 判定」。
- 与 [CR-212](UI-CR212-AI会话框四项体验调整设计.md)／[UI-CR212-v1](UI-CR212-AI会话框四项体验调整设计.md)：继续沿用「输入框浮层与卡片同宽同左右边缘、锚定 `.chat-composer-input`」与底部预留；不改 `+`／`@`／`/` 菜单项与结构（仅新增 `!` 浮层的单步内容与触发放宽）。
- 与 [CR-114](../../PRD/CR-114-会话统一runtime入口与平台默认.md)：**不替代、不修改**——`!` 不切换当前会话运行器、不改底部运行时芯片、模型与权限；仅平台主代理会话可插入，CLI 主会话只读说明。

## 5. UI-SCROLL-001 义务账

| 容器 | 是否适用 | 设计值 | 设计验证 |
| --- | --- | --- | --- |
| 子智能体选择浮层列表 `#body-excl`（`data-scrollbar`） | 适用（候选超出浮层最大高度时） | 初始与悬停透明、实际滚动显示、停止 700ms 隐藏；`max-height: 340px`，6 个候选在 1440／390 夹具下完整可见不溢出 | 已核对 `data-scrollbar` 挂载、初始无 `.scrollbar-active`、无横向溢出；夹具下不溢出，动态滚动显隐未在本夹具触发（机制与消息区共用 `scrollbar.js`） |
| 消息区 `#chat-body`（`data-scrollbar`） | 适用 | 同上 | 1440×480 下可滚动：初始透明、悬停不唤醒、设置 `scrollTop` 后 `.scrollbar-active` + `scrollbar-color` 变化、停止 850ms 后移除并恢复透明（截图 `17-scrollbar-active-light.png`） |
| 输入框 `textarea.chat-ta` | 本次无滚动样式改动 | 沿用原生滚动；插入标识不丢草稿／光标／选区外文本 | 交互用例验证插入后原文与光标位置保持；未改其滚动样式 |

禁止事项：未使用 `--hide-scrollbars`、测试专用隐藏样式、`overflow:hidden` 禁用滚动、切换滚动条宽度或布局跳动；未改变正文宽度或重绘消息区。

## 6. 验证与未验证

- 执行：`node scripts/verify-cr219-design.mjs` → **44/44 通过、0 失败、0 页面异常**（结果文件 `ranAt`：2026-12-29T23:47:40Z），结果 [cr219-design-results.json](../../Test/cr219-design-results.json)，截图 18 张于 `docs/Test/screenshots/cr219-design/`，详见 [REPORT-CR219-设计验证](../../Test/REPORT-CR219-设计验证.md)。
- 客观证据包含：公开入口转发与参数透传；浮层几何（`deltaLeft/Right/Width ≤ 1px`、浮层在卡片上方）；候选 id／版本／状态文本；空态文本与 `role`；锁提示与无 CLI 入口；任务 chip／dock／指令块 DOM 计数为 0；标识识别结果；发送后用户气泡原文、子智能体卡 CLI／任务文本、未标识任务说明；真实键入交互全链路与字面 `!` 边界；三档视口与深浅主题无横向溢出；`UI-SCROLL-001` 三态。
- 本代理已目视核对 `01-picker-open-light.png`、`09-sent-light.png`、`13-picker-open-390x844-light.png`：浮层与卡片对齐、6 个候选完整、发送后仅原文与子智能体卡、无任务区／指令块；其余截图作为同条件证据留存。**不声称完成正式软件视觉验收或用户验收。**
- **软件实现验证（2026-12-29 获「授权编码」后）**：`node scripts/verify-cr219-software.mjs` → **54/54 通过、0 失败、0 页面异常**，15 图于 `docs/Test/screenshots/cr219-software/`，详见 [REPORT-CR219-软件实现验证](../../Test/REPORT-CR219-软件实现验证.md)；`node scripts/verify-cr215-software-a.mjs` 回归 20/20。已目视对照关键场景（单步浮层、两个标识、发送原文、390 窄档）结构一致；差异登记见报告 §4（真实 `CliLogo` 替代原型缩写 Logo；`SdkState` 无独立名称字段故软件行只显示 id；原型发送后子智能体卡为设计演示；软件真实会话壳与默认折叠任务 dock 不变）。
- **仍未验证（如实登记）**：真实 Tauri／WebView2、真实 CLI 配置与版本、真实平台模型对内联标识的遵循度、真实 `subagent` 派发与结果回流、完整视觉验收与用户验收未执行；软件隔离验证使用合成 `__ipc` 与 Edge headless，不冒充真实桌面验收。

## 7. 正式软件实现位置（2026-12-29 获「授权编码」后已落地）

按 `AGENTS.md §7.2.1` 单特性执行：`projectId=AI_Delelovelop`，`featureId=FEAT-025`，Story `STORY-129`，AC `AC-STORY-129-CR219-01～07`；有效设计 `UI-CR219-v1`，方案 `LLD-CR219`。2026-12-29 获「授权编码」后已按下列文件落地并验证；旧 CR-215 第 3 项产物与旧 `scripts/verify-cr215-software-b.mjs` 已移除。

- **删除／撤销（CR-215 第 3 项）**：
  - `src/modules/chat/Composer.tsx`：`TaskCliConfig`、`TASK_CLI_STATE_LABEL`、`TaskCliPopover`、`assignTaskCli`、`taskCli` 属性、`.chat-task-chips` 渲染、`taskCliChips`／`taskCliName`。
  - `src/modules/chat/ChatDock.tsx` 与 `src/modules/chat/chat-dock.css`：`TodoPanel` 的 `assignments`／`cliLabel` 参数与 `.chat-todo-cli` 标记及样式。
  - `src/modules/chat/ChatPanel.tsx`：`taskCliStore`、`taskCliTasks`、`taskCliAssignments`、`assignTaskCli`、`buildTaskCliDirective`、`withTaskCliDirective`、`startSend`／`submitFirst` 中的指令块接入，以及传给 `Composer`／`TodoPanel` 的 `taskCli` 参数。
  - `src/modules/chat/chat.css`：仅供任务 chip 的 `.chat-task-chips`／`.chat-task-chip*` 样式（确认无其它引用后删除）。
  - `src-tauri/src/commands/platform_agent.rs`：`PLATFORM_SYSTEM_PROMPT` 第 9 条旧的 `[任务执行 CLI 指定]` 识别说明。
  - `scripts/verify-cr215-software-b.mjs`：任务绑定／chip／dock／指令块断言不再作为基线，已于 2026-12-29 授权实现时移除（历史结果 JSON／报告保留），由 `scripts/verify-cr219-software.mjs` 替代。
- **新增／替换**：
  - `src/modules/chat/Composer.tsx`：`detectTrigger` `!` 分支放宽为 `/(?<!!)!([A-Za-z0-9_-]*)$/u` 并按 `cliCandidates` 完全匹配抑制；新增 `CliMarkerPopover` 单步浮层（结构／文案／空态／锁提示／底部说明按 UI-CR219-v1）；选中调用 `insertToken(`!${id}`)`；textarea `Enter` 在 query 为空或无匹配时发送原文；删除任务相关状态。
  - `src/modules/chat/ChatPanel.tsx`：向 `Composer` 传 `cliCandidates={cliCands}` 与 `sessionRunner={currentRunner}`（或合并配置对象）及 `onOpenCliSettings`；删除任务指定状态与发送改写。
  - `src/modules/chat/chat.css`（或 `composer-reference.css`）：新增 `.chat-clipop` 单步浮层样式（标题、筛选词、候选行、底部说明、锁提示、无 CLI 行），与原型一致；复用 CR-212 锚定与同宽规则。
  - `src-tauri/src/commands/platform_agent.rs`：`PLATFORM_SYSTEM_PROMPT` 第 9 条替换为内联 `!<cli>` 标识识别与派发规则（仅提示文本；不改 `subagent` 工具 schema／执行／权限继承）。
  - `scripts/verify-cr219-software.mjs`：真实组件隔离验证，覆盖 AC-STORY-129-CR219-01～07 与设计／软件对照证据。
- **不改**：`overlay.tsx`（`"!"` 已在枚举中，可保留；仅注释清理可选）、`sessionPlan.ts` 任务投影、`subagent` 工具参数与执行、`switchRuntime`／`ModelPicker`／`ComposerHat`、后端 `fs_*` 与其它命令、DB、依赖与构建配置。
- **授权后验证计划**：隔离验证覆盖真实 `Composer`／`ChatPanel` 与平台提示文本：`!` 触发与过滤、选中插入纯文本（无 chip／任务／指令块／dock 标记）、多标识、字面 `!`、裸 `!` Enter、无匹配 Enter、Escape／外点、CLI 主会话、无 CLI、发送原文、平台提示含内联规则且不含旧指令块规则、`@`／`/`／`+` 回归、1440×900／1100×700／390×844 浅深、CR-212 浮层几何、`UI-SCROLL-001`；`npx tsc --noEmit`、`npx vite build`、`cargo check --lib --offline`；设计／软件同条件截图对照分别留证；真实 Tauri／WebView2、真实模型派发与用户验收未执行则如实保留未验证。
