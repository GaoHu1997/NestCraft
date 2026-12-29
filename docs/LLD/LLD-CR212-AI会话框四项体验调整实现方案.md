# LLD-CR212：AI 会话框四项体验调整实现方案

- 状态：**已实现 · 隔离验证通过 · 待验收（2026-12-29 用户回复「授权编码」后按两个 Feature 执行上下文落地；部分 A 隔离验证 14/14、部分 B 82/82、0 页面异常；`npx vite build` 通过；`npx tsc --noEmit` 因他人未提交的 `ChatPanel.tsx:2406` 既有类型错误失败；未提交、未打包、未发布）**。
- 日期：2026-12-29。
- 关联需求：[CR-212](../PRD/CR-212-AI会话框四项体验调整.md) · [UI-CR212-v1](../UI/文档/UI-CR212-AI会话框四项体验调整设计.md) · 唯一原型 [仿真原型UI.html?design=chat-composer-cr212](../UI/仿真原型UI.html?design=chat-composer-cr212)。
- 单源验收标准：[STORY-021 AC-STORY-021-CR212-01～03](../Plan/Story/STORY-021-多会话历史与后台任务.md#cr-212新建-ai-会话不弹成功提醒2026-12-29仅需求设计)（部分 A，FEAT-011）；[STORY-124 AC-STORY-124-CR212-01～07](../Plan/Story/STORY-124-AI会话布局与过程呈现优化.md#cr-212底部预留变更摘要基线与输入框浮层同宽2026-12-29仅需求设计)（部分 B，FEAT-010）。
- 执行边界（`AGENTS.md §7.2.1`）：部分 A 与部分 B 分属 FEAT-011／FEAT-010，授权后已在两个独立执行上下文中分别编码与验证（主代理执行部分 A；独立子代理 `general-1` 执行部分 B，主代理复核 diff 并独立重跑验证脚本），文件无重叠。见 §6 实现结果。

## 1. 本次要解决的问题（只读核查事实）

| 问题 | 位置 | 根因 |
| --- | --- | --- |
| 新建 AI 会话弹成功提醒 | `src/modules/workspace/WorkspaceHome.tsx:506`（`createInProject`）；旧设计原型 `docs/UI/workspace-cr196/cr196.js:920` | 新建成功后显式调用 `toast(...)`（默认项目）；设计原型对普通项目也弹 toast。`ChatPanel.newSession()/enterDraft()` 本身不弹成功 toast，问题集中在新建入口包装层 |
| 底部留白偏高 | `src/modules/chat/chat.css:513`；`src/modules/chat/stats-bar.css:3-8/20-24/25-37` | 窄档槽 `58px` + wrap `padding-bottom:10px` = `68px`；同文件第 23 行窄档 `.chat-stat-btn { min-height:24px; font-size:10px; line-height:14px }` 与第 25–37 行基础规则同特异性但写在前面，被基础规则 `min-height:26px; font-size:11px` 覆盖，窄档两行实测高 `53px`（26+1+26），槽内空余多且压缩规则未生效 |
| `+M -N` 偏高 | `src/modules/chat/WorkspaceChangesBar.tsx:91-93`；`src/modules/chat/workspace-changes.css:32-66` | `button.chat-ws-changes-toggle` 为 `display:inline-flex; align-items:center`，三个子项（标签、`+M`、`-N`）各自成为 flex 子项，按盒子垂直居中而非文字基线对齐；`+`／`-` 又是 `inline-flex` + `10px/15px` 等宽字体，真实 CSS 夹具实测基线比标签高约 `4.2px` |
| `+` 浮层过宽 | `src/modules/chat/chat.css:513/548`；`src/modules/chat/Composer.tsx:192/347`；`src/modules/chat/chat-reading-column.css:25-28/270/275` | `.chat-refpop` 定位祖先为 `.chat-composer-wrap`，固定 `left:12px; right:12px`；而 wrap 左右内边距随阅读列档位变化（宽档 `var(--chat-col-l/r)`、中档 `44/14`、窄档 `34/14`），与卡片边缘不一致；372px 侧栏卡片 `323px`、浮层 `347px`，宽屏面板 `1000px` 时卡片 `780px`、浮层 `976px` |

结构确认：`ChatPanel.tsx:3005` 渲染 `.chat-composer-wrap`，`:3033` 在其内渲染 `.chat-composer-input`（`hidden={!!currentApproval}`）；`Composer.tsx:191-208` 的 `+` 浮层（`.chat-refpop.chat-addpop`）与 `@`／`/` 浮层（`ReferencePopover`，同为 `.chat-refpop`）均与 `.chat-composer` 卡片同级渲染在 `.chat-composer-input` 之内。因此把定位上下文放在 `.chat-composer-input` 上，`left:0; right:0` 即精确等于卡片宽，无需改 JSX 结构。

## 2. 选定方案

### 2.1 部分 A：新建 AI 会话不弹成功提醒（FEAT-011／STORY-021）

1. `src/modules/workspace/WorkspaceHome.tsx` 的 `createInProject` 删除 `if (projectId === DEFAULT_PROJECT_ID) toast("已在「默认项目」新建临时会话（草稿），文件存放在 data/default-project");`（第 506 行），并清理因此不再使用的 `toast` 依赖（若该回调无其它 `toast` 调用）。
2. 核对所有新建入口无成功提示：工作区项目行／默认项目行 `+`（`WorkspaceHome` → `controller.newSession()`／`enterDraft`）、项目 AI 工作台「会话历史」头部 `+`、项目页 AI 侧栏 `+`、会话区头部 `+`。若某入口存在局部成功 `toast`（编码前逐一 `Select-String` 核对 `newSession|createInProject|enterDraft|新建会话` 邻近 `toast(`），同样删除成功分支。
3. 保留：失败路径 `catch (e) { toast(errorText(e), "err"); }`（`WorkspaceHome.tsx:477/543` 等创建相关错误）、草稿保存失败错误提示、欢迎区「已恢复上次未发送草稿」徽标（`ChatWelcome.tsx`）；不动归档/删除/置顶/重命名/分叉/移除项目等既有提示。
4. 设计原型侧：`UI-CR212-v1` 已实现「新建入口不调用 `toast`」的演示与 `window.__cr212.toastCalls` 计数；旧原型 `workspace-cr196` 保留为历史资源，不回改。

### 2.2 部分 B：底部预留（FEAT-010／STORY-124）

1. `src/modules/chat/chat.css:513`：`.chat-composer-wrap { padding: 8px 12px 10px; }` → 底部 `8px`（`padding: 8px 12px 8px`）；左右内边距仍由 `chat-reading-column.css` 的档位规则覆盖，不改。
2. `src/modules/chat/stats-bar.css`：
   - 基础规则保持 `.chat-panel .chat-stats-slot { height: 36px; flex: 0 0 36px; }`（宽档不变）。
   - 基础 `.chat-stat-btn` 规则（现第 25–37 行）保持在原位；将窄档 `@container chat-panel (max-width: 619px)` 块移到基础规则**之后**（或把窄档选择器写为 `.chat-panel .chat-stats.cr074-stats .chat-stat-btn`，特异性高于基础规则）。窄档取值：
     ```css
     .chat-panel .chat-stats-slot { height: 44px; flex-basis: 44px; }
     .chat-stats.cr074-stats { gap: 1px 6px; padding-inline: 2px; }
     .chat-panel .chat-stats.cr074-stats .chat-stat-btn { font-size: 10px; line-height: 14px; min-height: 20px; padding: 2px 4px; }
     ```
   - 预期：窄档两行 = `20 + 1 + 20 = 41px ≤ 44px`，`align-content:center` 在 44px 槽内垂直居中；卡片底到面板底 = `44 + 8 = 52px`。宽档 = `36 + 8 = 44px`。
   - 槽位高度不随统计空白／完整／部分／零值改变；统计文案、图标、详情弹层、`chat-stat-pop` 不改。
3. 回归关注：窄档统计含长 token 文本时允许换行（`white-space:normal; overflow-wrap:anywhere` 保持），`max-width:100%` 保持；不得用 `overflow:hidden` 裁切。

### 2.3 部分 B：变更摘要同一基线（FEAT-010／STORY-124）

1. `src/modules/chat/WorkspaceChangesBar.tsx:91-93`：把三个并列子项收进单个行内容器，保留原有 `data-testid`、`aria-label` 与文案：
   ```tsx
   <span className="chat-ws-changes-summary">
     <span>{summary.files.length}个文件已更改</span>
     <span className="chat-ws-stat-add" data-testid="chat-workspace-additions" aria-label={`新增 ${summary.totalAdditions} 行`}>+{compact(summary.totalAdditions)}</span>
     <span className="chat-ws-stat-del" data-testid="chat-workspace-deletions" aria-label={`删除 ${summary.totalDeletions} 行`}>-{compact(summary.totalDeletions)}</span>
   </span>
   ```
   （JSX 中三段之间不写多余空白文本节点，间距用 CSS margin 控制，避免不同字体下空白宽度漂移。）
2. `src/modules/chat/workspace-changes.css`：
   ```css
   .chat-ws-changes-summary { display: inline; line-height: 15px; white-space: nowrap; }
   .chat-ws-stat-add,
   .chat-ws-stat-del { display: inline; padding: 0; border-radius: 0; background: transparent; font-family: var(--mono); font-weight: 600; font-size: 10px; line-height: inherit; white-space: nowrap; }
   .chat-ws-stat-add { color: var(--diff-add-ink); margin-left: 4px; }
   .chat-ws-stat-del { color: var(--diff-del-ink); margin-left: 3px; }
   ```
3. 触发器 `.chat-workspace .chat-ws-changes-toggle` 保持 `display:inline-flex; align-items:center; height:24px; gap:0`（`gap` 不再作用于三段；若保留 `gap:4px` 也不影响单子项），`hover`／`[aria-expanded="true"]` 样式、覆盖层触发与定位逻辑不改。
4. 预期：三段同处一个行盒，基线一致（探针偏差 `0px`，验收阈值 `≤0.5px`）；`+M` 绿 `-N` 红、透明无底色、`aria-label` 与 `data-testid` 不变；无变更时整个按钮仍 `hidden` 不占宽。

### 2.4 部分 B：输入框浮层与卡片同宽同左右边缘（FEAT-010／STORY-124）

1. `src/modules/chat/chat.css`：
   - 新增 `.chat-composer-input { position: relative; }`（如已有同名规则则合并）。
   - `.chat-refpop`（第 548 行）改为 `position: absolute; left: 0; right: 0; width: auto; bottom: calc(100% + 6px);`，其余 `max-height: 320px; z-index: 45; border; border-radius; box-shadow; padding: 6px; overflow: hidden;` 保持。
2. 不改 `Composer.tsx`／`ChatPanel.tsx` 结构：`+`（`.chat-addpop`）、`@`、`/` 三浮层已是 `.chat-composer-input` 的直接子元素，`left:0; right:0` 相对 `.chat-composer-input` 的内容盒（`padding` 为 0）即等于 `.chat-composer` 卡片宽与左右边缘。
3. 垂直位置：原相对 wrap 为 `bottom: calc(100% - 4px)`（浮层底边压在 wrap 顶边下 4px，浮层位于整块输入区上方）；新相对 `.chat-composer-input` 为 `bottom: calc(100% + 6px)`，即浮层底边位于输入容器（工作区信息行顶）上方 `6px`，仍在消息区上方展开，与卡片之间保留工作区信息行高度 + 6px，不遮挡卡片。设计原型实测 `gapAboveInput = 6px`。
4. 不改浮层内部结构、搜索框、选项、键盘导航（`ArrowDown/ArrowUp`）、`Escape`／外点关闭、回焦触发器与 `aria-*`；浮层内部滚动沿用 `UI-SCROLL-001`（`.chat-refpop-body` 原生滚动 + 共享 700ms 机制）。
5. 窄档压缩（可选同文件微调）：`@container chat-panel (max-width: 619px)` 下 `.chat-ws-changes-toggle` 字号 `10.5px`、`·` 间距略收，避免 372px 下摘要与分支挤压；分支按钮维持单行省略（设计原型采用值）。

## 3. 影响范围、权限、兼容性与 DB

- 影响文件（授权后）：`src/modules/workspace/WorkspaceHome.tsx`（部分 A）；`src/modules/chat/{chat.css, stats-bar.css, workspace-changes.css, WorkspaceChangesBar.tsx}`（部分 B）。不改后端、IPC 接口、数据库结构与数据口径；**DB 不适用**。
- 权限与安全：不涉及权限、凭证、外部调用；不新增网络请求。
- 兼容性：纯 CSS 尺寸／对齐调整与一个提示调用移除，无数据迁移、无持久化字段变更；不改变工具类与 `data-testid` 契约。
- 性能：仅 CSS 与结构微调，无新增监听器或重绘。

## 4. 实施步骤与验证计划（获授权后）

| 步骤 | Feature／Story | 内容 | 验证 |
| --- | --- | --- | --- |
| S1 | FEAT-011／STORY-021 | 删除默认项目新建成功 toast 并核对所有新建入口 | 隔离软件回归：点击各新建入口后 `toast` 调用计数为 0、临时行／欢迎态出现；人为失败路径仍出现 `err` toast；归档撤销等既有提示回归 |
| S2 | FEAT-010／STORY-124 | `chat.css` 底部内边距、`stats-bar.css` 槽高与窄档级联顺序 | 隔离组件（真实 `ChatPanel`／`StatsBar` + 真实 CSS）：372px 窄档 `44+8=52px`、两行 `41px` 完整；1440 宽档 `36+8=44px`；空／满统计 `cardTop` 不变；`getComputedStyle` 核对窄档 `min-height:20px/font-size:10px` |
| S3 | FEAT-010／STORY-124 | `WorkspaceChangesBar.tsx` 行内汇总结构 + `workspace-changes.css` 行内基线 | 基线探针三段偏差 `≤0.5px`（宽／窄、浅／深）；`+` 绿 `-` 红无底色；无变更隐藏；点击展开与 Escape 回焦 |
| S4 | FEAT-010／STORY-124 | `.chat-composer-input` 定位 + `.chat-refpop` 重锚 | `+`／`@`／`/` 浮层 `left/right/width` 与 `.chat-composer` 偏差 `≤1px`（372／390／1100／1440）；开关不推动布局、无横向溢出；Escape／外点关闭回焦；`UI-SCROLL-001` 三态与嵌套隔离 |
| S5 | 两 Feature | 设计／软件同条件成对截图与差异结论；静态检查与构建 | `npx tsc --noEmit`、`npm run build`、隔离软件验证与既有 CR-182／CR-210／CR-200 回归；视觉逐场景对照由具备读图能力的验证者完成 |

- 回退：任一改动均可独立回滚（单文件 CSS／组件还原即可），无数据或接口迁移，回退风险低。
- 设计验证已完成：`node scripts/verify-cr212-design.mjs` 38/38、0 页面异常、23 张截图（[REPORT-CR212-设计验证](../Test/REPORT-CR212-设计验证.md)）。正式软件验证尚未执行。

## 5. 未决项、假设与变更记录

| 日期 | 说明 |
| --- | --- |
| 2026-12-29 | 初版方案：确认四项根因（新建议入口 toast、槽高 58+10 与窄档统计规则被覆盖、flex 盒居中导致基线偏移约 4.2px、浮层锚定 wrap 而 wrap 内边距随档位变化）；选定「移除成功提示保留失败提示」「槽 44/36 + 内边距 8」「行内汇总容器同基线」「锚定 `.chat-composer-input`」四项方案；DB 不适用；待用户确认设计并明确「授权编码」。 |

未决／假设：

- 假设 372px 侧栏窄档统计为两行（设计实测 2 行、内容高 41px）；若真实统计文案更长出现第三行，须在实现阶段按 AC-STORY-124-CR212-02 重新核对（不得裁切或用 `overflow:hidden` 掩盖）。实现中以长文案夹具测得 2 行 41px、槽 `scrollHeight=44px` 无溢出；真实用户数据的最长文案仍属未验证边界。
- `Composer.tsx` 是否在其它分支渲染 `.chat-refpop` 于 `.chat-composer-input` 之外需编码前复核；已复核 `+`（`.chat-addpop`）与 `@`／`/` 均渲染在 `.chat-composer-input` 内，隔离验证四档浮层偏差均为 0，未改 JSX 结构。
- 编码授权已于 2026-12-29 取得并完成实现，见 §6。

## 6. 实现结果（2026-12-29，已获「授权编码」，两个 Feature 执行上下文）

- **部分 A（FEAT-011／STORY-021，主代理）**：`src/modules/workspace/WorkspaceHome.tsx` `createInProject` 删除默认项目新建成功 `toast(...)` 并去掉依赖项；其余新建入口核查无成功提示。隔离验证 `node scripts/verify-cr212-software-a.mjs` **14/14、0 页面异常**（结果 `docs/Test/cr212-software-a-results.json`、截图 `docs/Test/screenshots/cr212-software-a/`），覆盖默认项目／编码项目／办公项目／非 Git 项目 `+`、AI 工作台历史 `+`、打开会话后再次新建均 0 条提示（含真实 `ToastProvider` 探针正向对照），草稿保存失败仍弹 `err`、会话置顶等非新建提示保留、深色与 390×844 无溢出。
- **部分 B（FEAT-010／STORY-124，独立子代理 `general-1` 执行，主代理复核并重跑）**：`src/modules/chat/chat.css`（`.chat-composer-wrap` 底部 `8px`、`.chat-composer-input { position: relative }`、`.chat-refpop { left:0; right:0; width:auto; bottom:calc(100% + 6px) }`）；`src/modules/chat/stats-bar.css`（`@container` 窄档块移到基础规则之后；槽 `44px`、按钮 `20px/10px/14px`）；`src/modules/chat/WorkspaceChangesBar.tsx`（三段收进 `.chat-ws-changes-summary`，保留 `data-testid` 与 `aria-label`）；`src/modules/chat/workspace-changes.css`（`.chat-ws-changes-summary` 行内容器、`+M`/`-N` `display:inline; line-height:inherit`、`margin-left` 间距、窄档 `10.5px/14px` 微调）。隔离验证 `node scripts/verify-cr212-software-b.mjs` **82/82、0 页面异常**（结果 `docs/Test/cr212-software-b-results.json`、17 张截图 `docs/Test/screenshots/cr212-software-b/`）：372 窄档槽 44px + 底 8px = 52px、两行统计 41px 完整、空白同高；1440 宽档槽 36px + 8px = 44px；基线偏差 0px；`+`／`@`／`/` 四档浮层 `dLeft=dRight=dWidth=0`、距输入容器 6px；`UI-SCROLL-001` 消息区与 `@` 浮层列表三态与嵌套隔离通过。
- **静态检查与构建**：`npx tsc --noEmit` exit 2，仅 1 处 `ChatPanel.tsx(2406,81)` 类型错误，属他人未提交改动（非本次授权范围，未代改；本次改动文件无类型错误）；`npx vite build` exit 0（1m 10s）。
- **观察项 OBS-CR212-B-01（既有，未扩大范围修复）**：372px 窄档且 106 文件摘要 + 工作树 + 分支同行时，`.chat-workspace` 内部 `scrollWidth` 超 2px（`composer-hat.css` 的 `.chat-workspace-repository` 压缩所致）；本次改动已将其由 5px 降至 2px，文档／面板级横向溢出均为 0。后续由负责 `composer-hat.css` 的特性处理。
- **状态**：已实现 · 隔离验证通过 · 待验收；逐场景设计／软件视觉对照、真实 Tauri／WebView2、用户验收未执行；未提交、未打包、未发布。详见 [REPORT-CR212-软件实现验证](../Test/REPORT-CR212-软件实现验证.md)。