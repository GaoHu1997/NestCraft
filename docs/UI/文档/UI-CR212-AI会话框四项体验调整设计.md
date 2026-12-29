# UI-CR212-v1：AI 会话框四项体验调整设计

- 状态：**已授权编码并实现（`UI-CR212-v1` 为现行有效设计；设计验证 38/38，软件隔离验证部分 A 14/14、部分 B 82/82，均 0 页面异常；待验收，逐场景设计／软件视觉对照未由代理判读、真实 Tauri／WebView2 与用户验收未执行，未提交／未打包／未发布）**。
- 日期／版本：2026-12-29，`UI-CR212-v1`。
- 关联需求：[CR-212](../../PRD/CR-212-AI会话框四项体验调整.md)
- 唯一归属：
  - 部分 A（新建不弹成功提醒）：[EPIC-006](../../Plan/Epic/EPIC-006-AI会话与任务协作.md) → [FEAT-011](../../Plan/Feature/FEAT-011-会话历史与后台任务.md) → [STORY-021 AC-STORY-021-CR212-01～03](../../Plan/Story/STORY-021-多会话历史与后台任务.md#cr-212新建-ai-会话不弹成功提醒2026-12-29仅需求设计)，[STORY-251](../../Plan/Story/STORY-251-工作区多项目会话树.md#cr-212工作区新建会话入口去成功提醒联动2026-12-29仅需求设计) 引用同一 AC。
  - 部分 B（底部预留、变更摘要基线、输入框浮层同宽）：[EPIC-006](../../Plan/Epic/EPIC-006-AI会话与任务协作.md) → [FEAT-010](../../Plan/Feature/FEAT-010-AI上下文与能力引用.md) → [STORY-124 AC-STORY-124-CR212-01～07](../../Plan/Story/STORY-124-AI会话布局与过程呈现优化.md#cr-212底部预留变更摘要基线与输入框浮层同宽2026-12-29仅需求设计)。
- 方案链接：[LLD-CR212](../../LLD/LLD-CR212-AI会话框四项体验调整实现方案.md)
- 唯一公开原型入口：[仿真原型UI.html?design=chat-composer-cr212](../仿真原型UI.html?design=chat-composer-cr212)
  - 工作区宽档（项目行 `+`）：`?design=chat-composer-cr212&view=workspace`
  - AI 工作台宽档（历史 `+`）：`?design=chat-composer-cr212&view=workbench`
  - 项目 AI 侧栏 372px 窄档：`?design=chat-composer-cr212&view=sidebar`（可加 `popover=plus|at|slash`、`theme=dark`、`stats=empty`、`state=clean`）
- 滚动条义务：**UI-SCROLL-001**，采用 [UI-CR049-v1](UI-CR049-滚动条按需显示.md)（700ms）；适用容器为消息区 `#chat-body` 与三个输入框浮层内部列表（`.chat-refpop-body`），共享 `docs/UI/workbench-v4/scrollbar.js`，不改变滚动条宽度、不重绘正文。

## 1. 视觉与交互规格

### 1.1 四项设计采用值（对照现状只读核查）

| 项 | 现状（只读核查） | 设计采用值 | 说明 |
| --- | --- | --- | --- |
| ① 新建 AI 会话成功提醒 | 默认项目 `+` 弹「已在「默认项目」新建临时会话（草稿），文件存放在 data/default-project」；普通项目 `+` 设计原型也弹 toast | **所有新建成功入口不调用 toast／成功浮层**：工作区项目行 `+`、默认项目行 `+`、项目 AI 工作台「会话历史」`+`、项目页 AI 侧栏 `+` 成功后仅以临时「新会话」行 + 选中高亮 + 草稿欢迎态 + 计数变化反馈 | 失败仍 `toast(errorText(e), "err")`；欢迎区「已恢复上次未发送草稿」轻徽标保留；归档撤销／删除／置顶／重命名／分叉／移除项目提示不变 |
| ② 底部预留（输入卡片下方） | 窄档统计槽 `58px` + 底部内边距 `10px` = `68px`；窄档统计项 `min-height:26px/11px` 被基础规则覆盖，两行高 `53px` | 窄档：槽 `44px` + 内边距 `8px` = **`52px`**；窄档统计项 `min-height:20px; font-size:10px; line-height:14px; padding:2px 4px`，`gap:1px 6px`，两行内容高 `41px`；宽档：槽保持 `36px` + 内边距 `8px` = **`44px`** | 槽位高度固定（空白／完整／部分／零值同高），Composer 不因统计数据出现而移动；输入卡片内部 textarea 与工具栏尺寸不变 |
| ③ 变更摘要 `N个文件已更改 +M -N` | 按钮 `inline-flex; align-items:center` 内三个 flex 子项盒居中，`+M -N` 基线比前置文字高约 `4.2px` | 按钮内单个行内汇总容器 `.chat-ws-changes-summary`（`display:inline; line-height:15px`），三段 `display:inline` 共享同一文字基线；`+M`／`-N` 等宽 `600 10px` 且 `line-height` 继承 | 基线偏差实测 `0px`（验收阈值 `≤0.5px`）；文案、`+` 绿（`--diff-add-ink`）`-` 红（`--diff-del-ink`）、透明无底色、`aria-label`／`data-testid`、无变更隐藏、点击展开既有变更清单与 Escape 回焦不变 |
| ④ 输入框浮层宽度（`+`／`@`／`/`） | `.chat-refpop` 以 `.chat-composer-wrap` 为定位祖先，固定 `left:12px; right:12px`；372px 侧栏卡片 `323px`、浮层 `347px`（宽 24px、左偏 22px）；宽屏卡片 `780px`、浮层 `976px` | 输入卡片容器 `.chat-composer-input` 设 `position:relative`；`.chat-refpop { position:absolute; left:0; right:0; width:auto; bottom:calc(100% + 6px) }` → 浮层左／右／宽与 `.chat-composer` 卡片一致（偏差 `0px`，阈值 `≤1px`），位于输入容器上方 6px | `+` `.chat-addpop`、`@` 引用、`/` 能力与指令三者同一 `.chat-refpop` 体系；开关不推动消息区／卡片／统计槽；再次点击、外点、`Escape` 关闭并回焦触发器；`aria-expanded`／`role="dialog"`／可访问名称完整 |

### 1.2 设计要点（供后续编码照稿实现）

- **底部预留的级联修正**：窄档 `.chat-stat-btn` 规则必须位于基础规则之后或提高特异性（设计原型采用 `.chat-panel .chat-stats.cr074-stats .chat-stat-btn`），否则 `min-height`／`font-size` 会被后面的基础规则覆盖，导致 44px 槽放不下两行（内容 53px 溢出）。
- **基线的结构原因**：flex 容器（按钮）下各子项按盒子居中，不是文字基线对齐；单行内格式化上下文里，`inline` 段落、`inline` 的 `+M` 与 `-N` 共享行盒基线，问题才会消失。不要改为 `align-items: baseline` 硬调，也不要把 `+M`／`-N` 留在 flex 子项层。
- **浮层锚点**：不要继续用 `.chat-composer-wrap` 的固定 12px 内缩——wrap 左右内边距随阅读列档位变化（宽档 `var(--chat-col-l/r)`、中档 `44/14`、窄档 `34/14`），只有锚定卡片容器本身 `left:0; right:0` 才能在所有档位与滚动条占位下恒定同宽。
- **不改变**：CR-182 宽档 `36px` 槽位、空满同高原则与 `+` 绿 `-` 红无底色；BUG-068 阅读列拖宽上下同步；CR-210 欢迎态、只读项目标识与临时行；CR-200／CR-209 草稿生命周期；输入卡片内部结构。

## 2. 场景与状态覆盖矩阵

| 场景编号 | 场景／状态 | 主题与视口 | 验证方式 |
| --- | --- | --- | --- |
| SC-212-01 | 工作区项目行 `+`（普通编码项目、折叠项目、默认项目）新建成功：不弹任何成功提示，出现选中临时「新会话」行并切草稿欢迎态；提示机制自检（`demoToast`）证明空调用可被识别 | 浅色 1440×900 | `scripts/verify-cr212-design.mjs` |
| SC-212-02 | 项目 AI 工作台「会话历史」`+` 与项目页 AI 侧栏 `+` 新建成功不弹提示；新建失败仍弹错误提示且不进入成功草稿态 | 浅色 1440×900、372px 侧栏 | `scripts/verify-cr212-design.mjs` |
| SC-212-03 | 底部预留：372px 侧栏窄档 `44+8=52px`、两行统计 `41px` 完整无溢出；空白统计槽高不变、卡片坐标不动；宽档 `36+8=44px`；1100×700 中档 `44px`、统计单行；深色一致；390×844 窄档 `52px` | 浅／深；1440×900、1100×700、390×844、372px | `scripts/verify-cr212-design.mjs` |
| SC-212-04 | 变更摘要 `N个文件已更改 +M -N` 三段基线偏差 `≤0.5px`（宽档／窄档／深色）；无变更隐藏不占宽；变更清单浮层展开／Escape 回焦且不推卡片 | 浅／深；1440×900、372px | `scripts/verify-cr212-design.mjs` |
| SC-212-05 | 输入框浮层 `+`／`@`／`/` 与卡片同宽同左右边缘（`≤1px`）且距输入容器 6px：372px 侧栏三浮层、1440×900 宽档、1100×700 中档、390×844；开关不推布局；Escape／外点关闭回焦；`aria-expanded`／`role="dialog"`／名称完整；草稿与选区不丢 | 浅色；1440×900、1100×700、390×844、372px | `scripts/verify-cr212-design.mjs` |
| SC-212-06 | `UI-SCROLL-001`：消息区与浮层列表初始静止及悬停不显示、实滚仅目标容器显示（滚动条颜色随状态变化）、停止 700ms 隐藏、嵌套不唤醒 | 浅色 1440×900、372px | `scripts/verify-cr212-design.mjs` |
| SC-212-07 | 三视图（工作区宽档、AI 工作台宽档、372px AI 侧栏）在浅／深与 1440×900／1100×700／390×844 下无横向溢出、0 页面异常；计算样式（槽高、统计项高／字号、wrap 内边距、容器 `position:relative`、浮层 left/right/宽、摘要 `inline` 与行高）客观核对 | 浅／深；全视口 | `scripts/verify-cr212-design.mjs` |

不适用状态说明：

- 加载中／错误统计态的槽高与完整态相同，本 CR 未改统计口径与详情内容；设计原型只演示「空白预留」与「完整数据」两态以核对槽位与两行排布。
- 新建会话不再存在成功提示态；失败提示沿用既有 toast 样式（在 SC-212-02 中以 `err` 路径演示）。
- 输入框浮层不增删菜单项，仅改容器宽度与锚点；菜单内容沿用既有「添加与指令／引用／能力与指令」结构。（**2026-12-29 CR-215 局部补充**：输入框浮层新增 `!` 任务 CLI 指定浮层（`data-chat-overlay="!"`，在输入框为任务清单中的每条任务选择已配置 CLI），沿用本设计的锚定与同宽几何；`+`／`@`／`/` 的菜单项与结构不变；`@`／`/` 的空态与分组标题条件、`@` 递归检索由 [UI-CR215-v2](UI-CR215-AI会话引用空态递归与感叹号CLI指定设计.md) 替代，本稿历史验证不改写。）

## 3. 设计资源与 SHA-256 指纹

| 资源路径 | SHA-256 | 职责 |
| --- | --- | --- |
| `docs/UI/chat-composer-cr212/index.html` | `92AA1CB3F45955ECB274AC159BFD825823F26AC044E68A6E15FAE4389565817F` | 三视图（工作区／AI 工作台／372px AI 侧栏）+ 单一 AI 会话面板 + `+`／`@`／`/` 浮层 + 变更清单 + 读数条 |
| `docs/UI/chat-composer-cr212/cr212.css` | `2BD4AAF860DCF80C038D152D086683A4E8F8AFF5BF0568462E4BAEAEE4375B76` | 底部预留 `44/36+8px`、窄档统计项 `20px/10px`、变更摘要行内基线、浮层锚定输入卡片、容器查询档位 |
| `docs/UI/chat-composer-cr212/cr212.js` | `48208A62FD330A27BC2F97C1BCD7B44F3CDDF2DB4E28F47403B634F84B9143C9` | 视图切换、新建不弹提示与失败提示、统计／变更状态、浮层与变更清单交互、几何与基线探针、`window.__cr212` 验证接口 |
| `docs/UI/仿真原型UI.html` | `3F28632BA0FFD993A60CEDE40A9C1D5832B243F874CBD110187F8C61D9D0EAA9` | 唯一公开入口：登记 `chat-composer-cr212` 并透传 `view/theme/state/stats/popover` |

依赖复用（未修改）：`docs/UI/workbench-v4/tokens.css`、`base.css`（含 `.scrollbar-active` 规则）、`scrollbar.js`（700ms 共享显隐）、`brand-assets-v2/logo-sail.png`。

## 4. 替代范围与旧基线处理

- 旧设计稿 `docs/UI/chat-composer-cr182`（UI-CR182-v1.3）、`docs/UI/chat-new-cr210`（UI-CR210-v1.1）、`docs/UI/workspace-cr196`（UI-CR196-v1.x）**本体不修改**，保留历史 hash、验证脚本与验收证据。
- 受影响部分由 `UI-CR212-v1` 替代：
  1. 窄栏统计槽 `58px` → `44px`，底部内边距 `10px` → `8px`（[UI-CR182-v1.3 §1.3](UI-CR182-AI会话变更入口与底部布局稳定.md) 与 [CR-182](../../PRD/CR-182-AI会话区变更入口与底部布局稳定.md) 中的旧值记为历史）。
  2. 变更摘要 `+M -N` 排版结构（原并排 flex 子项 → 行内同一基线）；文案、配色、无底色与交互不变。
  3. 输入框浮层原型的锚点语义（`chat-composer-cr182` 的 `.composer-area` 相对定位 → 正式结构与本设计的 `.chat-composer-input`）。
  4. 新建会话成功提示（[UI-CR196](UI-CR196-主菜单折叠与工作区会话管理设计.md) 普通项目新建提示、[CR-201](../../PRD/CR-201-工作区默认项目与模型交互调整.md) 默认项目新建提示、旧原型 `workspace-cr196/cr196.js` 行为记为历史）。
- 旧文档已加「已被 UI-CR212-v1 替代」注记的位置：`UI-CR182` §1.3、`CR-182` PRD §3、`UI-CR196` 顶部修订说明、`CR-201` PRD §2.1、`STORY-124 AC-STORY-124-CR182-04`。

## 5. UI-SCROLL-001 义务账

| 容器 | 是否适用 | 设计值 | 设计验证 |
| --- | --- | --- | --- |
| 消息区 `#chat-body`（`data-scrollbar`） | 适用 | 初始与悬停滚动条透明、实滚显示、停止 700ms 隐藏 | 已测三态与 `scrollbar-color` 变化（SC-212-06） |
| 输入框浮层列表 `#pop-plus/#pop-at/#pop-slash .chat-refpop-body`（`data-scrollbar`） | 适用 | 同上；仅目标容器显示，消息区不被唤醒 | 已测（SC-212-06） |
| 工作区变更清单 `#changes-pop-body`（`data-scrollbar`） | 适用 | 同上（CR-182 既有，本 CR 不改语义） | 设计演示中同机制；未单独断言（记为未覆盖项） |
| 左侧树／历史列表 `.side-scroll`（`data-scrollbar`） | 适用（演示壳） | 同上 | 未单独断言（非本次改动范围） |
| 输入卡片 `textarea` | 不适用本次改动 | 沿用原生滚动，开关浮层不丢草稿与选区 | 已测草稿与选区保持 |

禁止事项：不得用 `--hide-scrollbars`、测试专用隐藏样式、`overflow:hidden`、切换滚动条宽度或布局跳动替代；本次未采用上述任何手段，槽高恒定。

## 6. 验证与未验证

- 执行：`node scripts/verify-cr212-design.mjs` → **38/38 通过、0 失败、0 页面异常**（`2026-12-29T03:55:43.613Z`），结果 [cr212-design-results.json](../../Test/cr212-design-results.json)，截图 23 张于 `docs/Test/screenshots/cr212-design/`，详见 [REPORT-CR212-设计验证](../../Test/REPORT-CR212-设计验证.md)。
- 客观证据包含：几何读数（槽高、底部合计、卡片宽、浮层左右与宽度偏差、基线探针）、计算样式断言、交互状态（`toastCalls`、`hidden`／`aria-*`、焦点、草稿与选区）与滚动三态（类名 + `scrollbar-color`）。
- **未验证项（如实登记）**：本代理当前无视觉读图能力，23 张同条件截图仅作为**待合格验证者／用户目视核对**的证据，逐场景设计视觉对照未由本代理判读，不能记为「视觉验收通过」；真实 Tauri／WebView2、真实 `ChatPanel` 组件渲染与正式软件对照、用户验收均未执行（未授权编码）。

## 7. 正式软件实现位置（2026-12-29 获「授权编码」后已落地）

按 `AGENTS.md §7.2.1` 分两个 Feature 执行上下文；实现后设计稿未改动，软件按照 `UI-CR212-v1` 落地并通过隔离验证（详见 [REPORT-CR212-软件实现验证](../../Test/REPORT-CR212-软件实现验证.md)）：

- **FEAT-011／STORY-021（部分 A）**：`src/modules/workspace/WorkspaceHome.tsx` 移除默认项目新建成功 toast（`createInProject` 中 `if (projectId === DEFAULT_PROJECT_ID) toast(...)`），核对 `ChatPanel.newSession()/enterDraft()`、项目工作台与 AI 侧栏 `+` 入口无新增成功提示；保留失败 `toast(..., "err")`、欢迎区恢复草稿徽标与其他提示；补充隔离软件回归（新建成功 toast 调用计数为 0、失败仍 1）。
- **FEAT-010／STORY-124（部分 B）**：`src/modules/chat/chat.css`（`.chat-composer-wrap` 底部内边距 `10px → 8px`、`.chat-composer-input { position: relative }`、`.chat-refpop { left:0; right:0; width:auto; bottom:calc(100% + 6px) }`）、`src/modules/chat/stats-bar.css`（窄档槽 `58px → 44px`，窄档 `.chat-stat-btn` 规则移到基础规则后并改为 `min-height:20px; font-size:10px; line-height:14px; padding:2px 4px`）、`src/modules/chat/WorkspaceChangesBar.tsx`（三段收进单个行内 `.chat-ws-changes-summary`，保留 `data-testid` 与 `aria-*`）、`src/modules/chat/workspace-changes.css`（`.chat-ws-changes-summary`、`.chat-ws-stat-add/.chat-ws-stat-del` 改 `display:inline` 并继承行高、保留配色与无底色），并按需调整 `ChatPanel.tsx`／`Composer.tsx` 结构（不改业务逻辑），补齐正式软件隔离验证与设计／软件同条件对照。
### 7.1 软件实现结果与差异（2026-12-29）

- **已落地**：部分 A 仅改 `WorkspaceHome.tsx`；部分 B 仅改 `chat.css`、`stats-bar.css`、`workspace-changes.css`、`WorkspaceChangesBar.tsx`（采用设计与 LLD 值，含窄档摘要 `10.5px/14px` 微调）；未改 `ChatPanel.tsx`／`Composer.tsx` 结构，未改后端、DB、依赖或配置。
- **实测对照设计值**：窄档 372 槽 44px + 底 8 = 52px、两行统计 41px 无溢出、空白同高；宽档 36 + 8 = 44px；变更摘要三段基线最大偏差 0px（阈值 0.5px）；`+`／`@`／`/` 四档浮层 `dLeft=dRight=dWidth=0`、距输入容器 6px；`UI-SCROLL-001` 消息区与 `@` 浮层三态通过。结果见 `docs/Test/cr212-software-b-results.json`、`docs/Test/cr212-software-a-results.json`。
- **与设计原型的已知差异（观察项 OBS-CR212-B-01）**：软件真实组件在 372px 窄档且 106 文件摘要 + 工作树 + 分支同行时，`.chat-workspace` 内部 `scrollWidth` 超 2px（来自授权范围外 `composer-hat.css` 的 `.chat-workspace-repository` 压缩；本次改动已由 5px 降至 2px）；设计原型对应位置无溢出。文档级与面板级横向溢出均为 0。后续由负责 `composer-hat.css` 的特性处理，本 CR 不扩大范围。
- **视觉对照**：逐场景设计／软件成对截图（设计 23 张 + 软件 22 张）已留存，但未由代理判读视觉一致性；不声称「视觉验收通过」。
