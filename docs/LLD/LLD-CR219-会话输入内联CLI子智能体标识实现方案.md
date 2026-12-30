# LLD-CR219：会话输入内联 `!<cli>` 子智能体标识实现方案

- 关联需求：[CR-219](../PRD/CR-219-会话输入内联CLI子智能体标识.md)
- 单源验收标准：[STORY-129 AC-STORY-129-CR219-01～07](../Plan/Story/STORY-129-平台主代理派发CLI子智能体.md#cr-219输入框内联-cli-子智能体标识2026-12-29仅需求与设计)
- 有效 UI 设计：[UI-CR219-v1](../UI/文档/UI-CR219-会话输入内联CLI子智能体标识设计.md)（唯一入口 [仿真原型UI.html?design=chat-composer-cr219](../UI/仿真原型UI.html?design=chat-composer-cr219)，设计验证 44/44、18 图）
- 状态：**已实现 · 隔离验证通过 · 待验收**（2026-12-29 获「授权编码」，在 FEAT-025／STORY-129 执行上下文落地；改 `Composer.tsx`／`ChatPanel.tsx`／`ChatDock.tsx`／`chat.css`／`chat-dock.css`／`overlay.tsx` 注释与 `platform_agent.rs` 第 9 条，新增 `scripts/verify-cr219-software.mjs` 并扩展 `scripts/cr215-b-harness/mock-ipc.js` 支持 `draft=1`，移除旧 `scripts/verify-cr215-software-b.mjs`；验证：`node scripts/verify-cr219-software.mjs` 54/54、0 页面异常、15 图；`node scripts/verify-cr215-software-a.mjs` 20/20；`npx tsc --noEmit`、`npx vite build`、`cargo check --lib --offline`、`cargo check --lib --tests --offline` 均 exit 0；详见 REPORT-CR219-软件实现验证；真实 Tauri／WebView2、真实模型遵循度与真实子智能体派发、完整视觉验收与用户验收未执行；未提交／未打包／未发布）。唯一执行边界：`projectId=AI_Delelovelop`，`featureId=FEAT-025`，Story `STORY-129`，AC `AC-STORY-129-CR219-01～07`。
- 本次要解决的问题：用户指出 CR-215 第 3 项「会话中 `!` 派发子智能体」做错——要的是输入框内联标识（类似 `/`），不是任务清单绑定；示例 `测试!codex，修复!dsh，写报告`，不创建任务；带标识的按标识派发子智能体，未带标识的由 AI 判定。

## 1. 当前实现与受影响模块（2026-12-29 只读核查）

| 模块／位置 | 当前实现（CR-215 第 3 项，待撤销／替换） | 本次处理 |
| --- | --- | --- |
| `src/modules/chat/Composer.tsx:16-26` `detectTrigger` | `!` 仅在行首或空白后 `(?:^\|[\s(\[{:：，、])!([^\s!]*)$` 触发；`@`／`/` 分支正常 | `!` 分支改为 `/(?<!!)!([A-Za-z0-9_-]*)$/u`，并增加「光标后紧邻标识字符 / query 完全等于可用 CLI id」抑制；`@`／`/` 不变 |
| `Composer.tsx:32-44` `TaskCliConfig`／`TASK_CLI_STATE_LABEL` | 任务清单 + assignments + cliCandidates + sessionRunner + onAssignTaskCli | 删除；新增只读 `CliMarkerConfig { candidates: SdkState[]; sessionRunner: "cli" \| "platform"; onOpenCliSettings?: () => void }`（或等价独立 props） |
| `Composer.tsx:188-202` `assignTaskCli`、`:225-229` `taskCliName`／`taskCliChips`、`:254` `TaskCliPopover`、`:257-265` `.chat-task-chips`、`:510-590` `TaskCliPopover` | 两步任务→CLI 浮层、输入区任务 chip、选择后只移除 `!` 触发片段并写任务状态 | 全部删除；新增 `CliMarkerPopover`（单步）与选中 `insertToken(`!${id}`)`；无 chip、无任务状态 |
| `Composer.tsx:160-167` `updateTrigger`、`:283-296` 键盘处理 | 通用 picker 行为；`Enter` 有候选即点首行 | `detectTrigger` 传入当前 `cliCandidates`（用于完全匹配抑制）；`Enter` 在 `!` 浮层且 query 为空或无匹配时走 `doSend()` 发送原文，其余沿用 |
| `src/modules/chat/overlay.tsx:6-8,77-86` | `ChatOverlay` 已含 `"!"`；外点关闭 `!` 时回焦输入框 | 保留不改（可清理注释）；`Escape` 全局关闭并回焦已满足 |
| `src/modules/chat/ChatPanel.tsx:318` `buildTaskCliDirective`、`:568-608` `taskCliStore`／`assignTaskCli`／`withTaskCliDirective`／`taskCliLabel`、`:2458`、`:2570` 两处发送接入、`:3213` `TodoPanel` 传参、`:3234` `Composer` 传参 | 会话内存任务→CLI 指定、发送时追加 `[任务执行 CLI 指定]` 指令块、任务 dock 传 `assignments`／`cliLabel` | 全部删除；`Composer` 改传 `cliMarker={{ candidates: cliCands, sessionRunner: currentRunner, onOpenCliSettings: openCliSettings }}`（或等价 props）；`TodoPanel` 恢复 CR-215 之前参数；发送入口恢复原文 `text`，不附加任何块 |
| `src/modules/chat/ChatDock.tsx:44-70`、`src/modules/chat/chat-dock.css:234-250` | `TodoPanel` 新增 `assignments`／`cliLabel` 与 `.chat-todo-cli` 只读标记 | 删除标记与参数／样式，任务 dock 恢复 CR-215 之前形态（不改任务投影、顺序、折叠、状态） |
| `src/modules/chat/chat.css` `.chat-task-chips`／`.chat-task-chip*` | 任务 chip 样式 | 确认无其它引用后删除；新增 `.chat-clipop` 单步浮层样式（可复用既有 `.excl-row` 结构类名，最终以 UI-CR219-v1 视觉为准） |
| `src-tauri/src/commands/platform_agent.rs:238` `PLATFORM_SYSTEM_PROMPT` 第 9 条 | 识别 `[任务执行 CLI 指定]` 指令块并按任务状态派发 | 整条替换为内联 `!<cli>` 标识识别与派发规则（见 §2.3）；`subagent` 工具 schema／执行／权限／通知均不改 |
| `scripts/verify-cr215-software-b.mjs` | 断言任务两步浮层、chip、dock 标记、指令块、按块派发 | 不再作为现行基线；授权实现时新增 `scripts/verify-cr219-software.mjs` 覆盖新 AC，旧脚本保留历史或移除旧断言（不得把旧断言当作回归门槛） |

未受影响（明确不改）：`sessionPlan.ts` 任务投影、`src-tauri/src/commands/subagent.rs` 与 `subagent` 参数／执行、`switchRuntime`／`ModelPicker`／`ComposerHat`／底部运行时芯片、`ReferencePopover` 的 `@`／`/` 空态与递归检索（CR-215 第 1、2 项）、`+` 菜单、引用 chip、`fs_*` 后端接口、数据库、依赖与构建配置。

## 2. 选定方案

### 2.1 输入框触发、单步浮层与插入（`Composer.tsx`）

1. **触发判定**：`detectTrigger(value, caret, cliIds)` 的 `!` 分支：
   ```ts
   const after = value.slice(caret);
   if (/^[A-Za-z0-9_-]/.test(after)) return null;          // 光标在已有标识中间，不重开
   const before = value.slice(0, caret);
   const m = /(?<!!)!([A-Za-z0-9_-]*)$/u.exec(before);      // 行首／空白后／文字后均可（测试!）
   if (!m) return null;
   const query = m[1];
   if (query && cliIds.some(id => id.toLowerCase() === query.toLowerCase())) return null; // 已完成的 !codex 不重开
   return { kind: "!" as const, query, from: m.index };
   ```
   保持 `@`、`/` 分支在前且不变；`updateTrigger` 从当前 `cliMarker.candidates` 取 `cliIds`；触发范围仍由 `range.current = { from, to: caret }` 记录，`overlay.open("!", ta)` 打开浮层。`!` 触发文本不进入正文，只有选择后才以 `!<id>` 形式写入。
2. **单步浮层 `CliMarkerPopover`**：`data-chat-overlay="!"`、`role="dialog"`、`aria-label="选择子智能体"`，复用 `.chat-refpop` 锚定（`.chat-composer-input` 内 `left:0; right:0; bottom:calc(100% + 6px)`，与输入卡片同宽同左右边缘，CR-212 保持）。结构：
   - 头部：`!` + 标题「选择子智能体」+ 筛选词（query 非空显示 `筛选 <query>`，否则「已启用且已安装的 CLI」）+ 关闭 `×`（`aria-label="关闭子智能体选择浮层"`，点击 `overlay.close(true)`）。
   - 主体 `.chat-refpop-body`（`data-scrollbar`，`max-height` 沿用浮层 `340px` 内的可用高度，6 行完整可见）：
     - `sessionRunner !== "platform"`：只读 `.clipop-lock`（`role="status"`）「当前会话由 CLI 直接执行，不支持用 ! 指定其他 CLI 子智能体；请新建栖造 NestCraft 会话」；底部「CLI 主会话：! 保留为普通文本，不插入标识、不派发」。
     - `candidates.length === 0`：`.chat-ref-empty`（`role="status"`）「未配置可用 CLI」+ 可点击行「前往 CLI 配置管理」/「设置 → SDK 与 CLI」调用 `onOpenCliSettings`；底部「未配置可用 CLI 时不插入标识；! 保留为普通文本」。
     - 有候选：按 query 前缀过滤（`id` 或名称，大小写不敏感，`startsWith`）；无匹配只渲染一行 `.chat-ref-empty`（`role="status"`、`aria-live="polite"`）「没有匹配项」，不渲染分组标题；有匹配渲染 `.chat-ref-row.clipop-row`（`data-cli-choose={id}`、`aria-label="{id}（名称），版本 {version}，已启用并已安装"`）：22px 缩写 Logo + 主行 id（名称不同追加小标签，如 `dsh` + `DeepSeek Harness`）+ 副行「版本 X · 已启用并已安装」+ 右侧「↵ 插入 !<id>」。
   - 底部 `.chat-refpop-foot`：有候选「选中后在光标处插入 !<cli>；不选择时 ! 保留为普通文字」。
   - 候选行键盘：沿用 `visibleReferenceRows` 与 `body onKeyDown` 的 `ArrowUp/Down` 循环移动（可复用 `TaskCliPopover` 现有行内导航逻辑），行聚焦 `Enter` 由原生 button 触发点击。
3. **选中插入**：`onPick(id) => insertToken(`!${id}`)`。`insertToken` 已按 `range.current` 替换 `!`+query、关闭浮层、回焦 textarea、在 `requestAnimationFrame` 中把光标置于插入文本之后；不追加空格、不写 `draft.refs`、不改选区外文本。不使用 `pick()`（不产生引用 chip）。
4. **键盘与关闭**：
   - textarea `Enter`（非 Shift、非 IME）：若 `activeOverlay === "!"` 且（query 为空或 `options()` 为空）→ `doSend()` 发送当前原文；否则保持现有「有候选点首行，否则发送」逻辑（即 query 非空且有匹配时 `Enter` 选首行）。`Shift+Enter` 仍换行。
   - textarea `Escape` 或 document 级 `Escape`：`overlay.close(true)` 关闭并回焦，正文与字面 `!` 保持不变（`overlay.tsx` 已处理）。
   - 外点：`overlay.tsx` 现有 `!` 外点关闭＋回焦逻辑保留；点击 textarea 自身不关闭，由 `onClick` 的 `updateTrigger` 重新判定（已完成标识／标识中间不会重开）。
   - 继续输入空格、标点、中文等使 `detectTrigger` 返回 null → `updateTrigger` 关闭浮层，字面 `!` 与已输入字符保留。
5. **不创建任务**：不新增任何任务状态、不调用任务工具、不读写 `sessionPlan`；删除 `taskCli` 全部相关 props／DOM／样式；输入区不再渲染 `.chat-task-chips`。

### 2.2 发送路径（`ChatPanel.tsx`）

- 删除 `buildTaskCliDirective`、`taskCliStore`、`taskCliAssignments`、`taskCliTasks`、`assignTaskCli`、`withTaskCliDirective`、`taskCliLabel` 及 `useEffect` 清理逻辑。
- `ChatPanel.tsx:2458` 恢复 `enrichSendRefs(text, attempt.refs)`；`:2570` 恢复 `performSend(text, snapshot.refs, snapshot.atts, () => {}, snapshot)`；不向消息追加任何指令块，不做任务状态过滤，不持久化标识。
- `TodoPanel`（`:3213`）恢复无 `assignments`／`cliLabel` 的调用；`Composer`（`:3234`）以 `cliMarker` 传入 `cliCands`、`currentRunner`、`openCliSettings`。
- 消息展示、草稿、附件、引用 chip、编辑重发逻辑均不改。

### 2.3 平台主代理系统提示第 9 条（`platform_agent.rs`，仅文本）

将现有第 9 条（`[任务执行 CLI 指定]` 块说明）整条替换为下列语义（最终文案可微调但不得增减行为边界）：

> 9. 内联 CLI 标识：用户消息正文里可能出现形如 `!codex`、`!dsh` 的内联标识（`!` 紧跟某个 CLI 标识，例如「测试!codex，修复!dsh，写报告」），它紧邻其前的任务描述，表示用户本轮明确要求把该任务交给该 CLI 的子智能体执行。对每个带标识的任务，分别调用 subagent 工具派发独立子智能体：`cli` 用标识指定的值，`task` 写包含该任务原文、必要上下文、验收与输出要求的自包含任务说明（标识本身不是任务内容），`taskName` 用任务短名；不同带标识的任务使用不同子智能体，可并行运行、可使用不同 CLI，不得把多个带标识任务合并给同一个子智能体。没有标识的任务（如示例中的「写报告」）由你按第 6 条既有规则自行判定是否派发、派给哪个子智能体或直接处理，不得因为同条消息中其它任务带标识就强行给未标识任务派发子智能体，也不得忽略它。只有位于当前 subagent 工具 cli 可选枚举内的标识才生效；普通感叹号、未知 `!xxx`、代码或引用中的 `!` 按普通文本理解，不据此派发。用户明显在指派当前不可用（未启用／未安装／不在枚举内）的 CLI 时如实说明不可用，不替换成其它 CLI，不伪造子智能体或完成状态。权限仍按第 6 条：用户未明确指定时完全省略 permission 键继承该 CLI 已保存权限与父轮上限，不得升级。该机制不要求、不创建任务清单项，也不依赖任务工具状态。

不改：`subagent`／`wait_subagent`／`list_subagents`／`stop_subagent`／`send_message` 的工具 schema、cli 枚举生成、执行、审批、权限、通知与前端子智能体展示。

### 2.4 错误处理与边界

- 候选加载：`cliCands` 仍来自既有 `sdkCliCandidates()` 异步结果（`ChatPanel.tsx:1633`）；未加载完成前为空时按「未配置可用 CLI」呈现（与既有 CLI 选择器一致），加载后由 React 状态刷新；不新增接口。
- 无可用 CLI、CLI 主会话、无匹配：按 §2.1 呈现，不插入标识、不派发。
- 执行中／审批锁定：输入框禁用（既有 `composerLocked`／`disabled`），无法输入 `!`，不新增行为。
- 未知标识：前端不阻止手动输入；平台主代理按普通文本处理；明显指派不可用 CLI 时如实说明，不替换、不伪造。
- 重复／多个标识、超长消息：按普通文本与既有消息长度／发送校验处理，不新增上限。
- 无持久化：标识随消息文本进入既有会话记录；不新增会话状态、不跨消息保留「指定」。

## 3. UI、DB、权限与兼容性

- **UI**：唯一有效设计 `UI-CR219-v1`（`docs/UI/chat-composer-cr219/`，设计验证 44/44、18 图）；编码须按稿实现并在授权后补设计／软件同条件对照证据。`UI-CR215-v2` 第 3 项、`STORY-048 CR-215` 任务 dock 标记自本设计起作废，不得按旧稿实现。`UI-SCROLL-001`（`UI-CR049-v1`，700ms）：浮层列表 `.chat-refpop-body` 与消息区沿用共享 `data-scrollbar` + `scrollbar.js`，不改滚动条宽度、不用 `overflow:hidden` 隐藏滚动、不重绘正文；编码验证须覆盖初始隐藏／滚动显示／停止隐藏、输入与插入不丢草稿／光标。
- **DB**：不适用。不新增表、字段、迁移；无任务→CLI 指定持久化。
- **接口／后端**：无新增或修改 API／命令；仅修改 `PLATFORM_SYSTEM_PROMPT` 常量文本。`subagent` 协议不变。
- **权限与安全**：沿用既有平台主代理权限与 `subagent` 权限继承（省略 `permission` 继承该 CLI 已保存权限与父轮上限，不升级）；不新增宿主直派、不绕过审批；前端不读取凭证、不记录敏感信息。
- **兼容性**：`@`／`/` 触发与浮层、`+` 菜单、引用 chip、`/goal`、任务 dock（恢复无标记形态）、CLI 主会话、底部运行时芯片、模型／权限选择均保持；删除旧 `[任务执行 CLI 指定]` 兼容分支（该能力从未发布，用户明确要求纠正）。

## 4. 实现步骤与协作边界

单特性执行上下文（FEAT-025／STORY-129）顺序执行，不拆到其它 Feature，不与其它 Feature 并行改 `Composer.tsx`：

1. 核对授权原话、范围与有效设计 `UI-CR219-v1` 版本（hash 见设计文档 §3）；确认工作区无他人未提交的同文件改动。
2. 改 `platform_agent.rs` 第 9 条文本（仅常量）；同步检查既有 Rust 提示词断言（如有引用旧第 9 条文本的测试一并更新）。
3. 改 `Composer.tsx`（触发／`CliMarkerPopover`／插入／Enter 语义／删除任务产物）与 `chat.css`（删旧任务 chip 样式、加 `.chat-clipop`）；改 `ChatPanel.tsx`（删任务指定与指令块、传 `cliMarker`）、`ChatDock.tsx`／`chat-dock.css`（删 dock 标记）。
4. 静态检查：`npx tsc --noEmit`、`npx vite build`、`cargo check --lib --offline`（及受影响 Rust 单测）。
5. 隔离验证：新增 `scripts/verify-cr219-software.mjs`（见 §5），运行并保存结果 JSON／截图；执行相关既有回归（`@`／`/`、CR-212 几何、任务 dock 折叠／状态、发送路径）。
6. 更新验证报告、设计文档软件实现记录、Story 状态与汇总；设计／软件同条件截图对照分别留证；真实 Tauri／WebView2、真实模型派发与用户验收未执行则如实保留未验证，不自动提交／打包／发布。

## 5. 验证计划（授权后）

- **AC-STORY-129-CR219-01（触发与浮层）**：真实 `Composer` 隔离挂载 + 平台 `ChatPanel` 夹具：输入 `测试!`／`修复!d`／`测试!zzz`；断言浮层 `data-chat-overlay="!"`、`role=dialog`、`aria-label="选择子智能体"`、与卡片同宽同左右边缘（1440／1100／390）、6 个候选、过滤只剩 dsh、空态唯一「没有匹配项」、无 CLI 空态与设置入口、CLI 主会话锁提示、`Escape`／外点保留字面 `!`、裸 `!` Enter 发原文、无匹配 Enter 发原文、ArrowDown+Enter 选中、`@`／`/`／`+` 不回归、无工具栏 `!` 按钮。
- **AC-STORY-129-CR219-02（插入与不建任务）**：选中后正文精确为 `测试!dsh`（整段替换、无尾随空格、无 chip、无 `draft.refs` 增加）；连续写 `测试!dsh，修复!codex，写报告。`；点击末尾与光标移到标识中间不重开；删除／编辑标识正常；DOM 无 `.chat-task-chip`／`.chat-todo-cli`／任务 dock 变更；会话状态无任务→CLI 记录；运行时芯片／模型／权限不变。
- **AC-STORY-129-CR219-03（发送原文）**：经 `startSend` 与普通项目首发 `submitFirst` 两路径发送含标识消息：实际发送文本 === 输入原文，无 `[任务执行 CLI 指定]`、无任何追加块、无任务状态过滤、无持久化；仅标识无正文不可发送（沿用既有校验）；编辑重发保持原文。
- **AC-STORY-129-CR219-04（平台提示识别与派发）**：读取 `PLATFORM_SYSTEM_PROMPT`：含内联 `!<cli>` 识别、按标识 `subagent`（cli／task／taskName、独立可并行）、未标识任务由 AI 判定、未知按普通文本、不可用如实说明不替换、权限省略继承；不含旧 `[任务执行 CLI 指定]` 块规则；`subagent` 工具 schema／枚举／执行代码 diff 为空。真实模型遵循度与真实派发不在隔离验证能力内，如实标记未执行或另行授权真实运行。
- **AC-STORY-129-CR219-05（边界）**：CLI 主会话、无 CLI、执行锁定、未知标识、重复标识、`@`／`/`／`+` 回归、任务 dock 原行为回归（折叠／展开／状态／顺序不变，无标记）。
- **AC-STORY-129-CR219-06／07（设计与验证分离）**：设计验证 `node scripts/verify-cr219-design.mjs` 44/44 已通过（本轮）；授权后软件隔离验证与同条件视觉对照另存；`npx tsc --noEmit`、`npx vite build`、`cargo check --lib --offline`；`UI-SCROLL-001` 动态三态（消息区、浮层列表如溢出）；真实 Tauri／WebView2、真实模型／CLI 派发与用户验收未执行则保留未验证。
- **交付与回退**：授权实现后提交聚焦 CR-219（含旧任务绑定实现移除与新验证）；如出现问题，回退该提交即可恢复实现前状态（旧 CR-215 第 3 项行为已被用户否定，不作为回退目标）。不自动推送、打包、发布。

## 6. 工作包义务清单（§7.2.1）

| 义务 | 来源／版本 | 实现位置（授权后） | 验证 |
| --- | --- | --- | --- |
| AC-STORY-129-CR219-01 触发与单步浮层 | STORY-129 CR-219；UI-CR219-v1 `F511EC42…FAC27E6` | `Composer.tsx`、`chat.css` | `verify-cr219-software.mjs`；设计验证 SC-219-01～05、10 |
| AC-STORY-129-CR219-02 插入纯文本、不建任务 | 同上；PRD §2.2 | `Composer.tsx`、`ChatPanel.tsx`、`ChatDock.tsx`、`chat.css`、`chat-dock.css` | 软件隔离 + 设计 SC-219-06、10 |
| AC-STORY-129-CR219-03 原样发送 | 同上；PRD §2.3 | `ChatPanel.tsx` | 软件隔离两发送路径 + 设计 SC-219-08、09 |
| AC-STORY-129-CR219-04 平台提示内联标识规则 | 同上；PRD §2.4；LLD §2.3 | `platform_agent.rs`（仅提示文本） | Rust 文本断言／单测 + 提示词检查 |
| AC-STORY-129-CR219-05 边界与不回归 | 同上；PRD §2.5 | 上述文件 | 软件隔离 + 既有回归 |
| AC-STORY-129-CR219-06 先设计后软件、独立留证 | AGENTS §6.3.1；UI-CR219-v1 | 设计已验证；软件待授权 | 设计 44/44；软件验证与对照另记 |
| AC-STORY-129-CR219-07 验证范围与如实报告 | AGENTS §8.1～8.3；LLD §5 | `scripts/verify-cr219-software.mjs`、验证报告 | 运行结果与未验证项清单 |
| `UI-SCROLL-001`（UI-CR049-v1，700ms） | UI-CR049-滚动条按需显示.md；设计 §5 | 复用 `.chat-refpop-body`／`#chat-body` `data-scrollbar` 与 `scrollbar.js`；不改滚动条宽度、不用 `overflow:hidden` 隐藏滚动 | 设计验证消息区三态通过、浮层列表挂载与无溢出；软件隔离补动态三态 |
| DB 不适用 | PRD §2.5、LLD §3 | 无 DB 改动 | 代码 diff 核对无迁移／表变更 |

未包含（不得顺手实现）：任务清单、任务编号、任务级 CLI 状态、输入区任务 chip、任务 dock 标记、发送指令块、会话运行器切换、工具栏按钮、`+` 菜单项、`subagent` 协议修改、DB 变更、真实派发由前端触发。

## 7. 未决项、假设与变更记录

- 假设（默认取舍，见 CR-219 §5 D1～D8）：`!` 任意光标位置触发；单步候选仅已启用且已安装 CLI；插入纯文本不加空格／chip；标识作用于紧邻其前的任务；裸 `!` 或无匹配 Enter 发送原文；CLI 主会话只读；未知标识按普通文本；正式编码时彻底移除 CR-215 第 3 项任务绑定产物。如用户审阅有不同意见，先改 PRD／设计再实现。
- 未决：无阻塞性需求问题；2026-12-29 已获「授权编码」并落地，验证结果与未验证项见 [REPORT-CR219-软件实现验证](../Test/REPORT-CR219-软件实现验证.md)。
- 变更记录：

| 日期 | 变更 | 影响 |
| --- | --- | --- |
| 2026-12-29 | 新建 LLD-CR219（仅设计） | 撤销 CR-215 第 3 项实现方案；改为内联标识方案；补充触发抑制、提示第 9 条替换文本、工作包义务清单；未改源码。 |
| 2026-12-29 | CR-219 授权编码并实现 | 按本方案落地前端与平台提示词第 9 条，移除旧任务绑定产物与旧验证脚本；软件隔离验证 54/54、15 图，CR-215 第 1、2 项回归 20/20，静态检查通过；真实桌面／模型派发／用户验收未执行。 |
