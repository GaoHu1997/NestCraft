# UI-CR117-v2：知识编纂与可审阅维护

- 关联：[CR-117](../../PRD/CR-117-知识自动组织与图检索闭环.md)、[FEAT-029](../../Plan/Feature/FEAT-029-知识编纂与可审阅维护.md)、[STORY-125](../../Plan/Story/STORY-125-来源到知识页候选编纂.md)、[STORY-126](../../Plan/Story/STORY-126-知识候选审阅与维护.md)、[STORY-127](../../Plan/Story/STORY-127-研究与回答候选回写.md)。
- 状态：**设计已冻结、可准入生产 UI 实现（2026-11-30 23:03 Asia/Shanghai）。** 合成可操作稿通过 12/12 浏览器组合、0 JS 异常、60 条动态滚动记录及人工截图核查；正式软件尚未按本版修改，生产实现后仍需同条件视觉对照与用户验收。用户 2026-11-30 19:07 指令授权范围及基线见各 Story。
- 唯一入口仍为[仿真原型UI.html](../仿真原型UI.html)，通过 `?design=knowledge-inline-markdown` 打开；在知识库「管理 → 编纂审阅」进入，不建立第二公开入口。
- 本版可视/交互资源：[index.html](../knowledge-inline-markdown/index.html)、[compile-cr117.js](../knowledge-inline-markdown/compile-cr117.js)、[compile-cr117.css](../knowledge-inline-markdown/compile-cr117.css)、[workbench.js](../knowledge-inline-markdown/workbench.js)、[workbench.css](../knowledge-inline-markdown/workbench.css)。页面只使用内存合成数据，不读写真实知识库、不联网、不调用真实模型。
- 验证脚本：[verify-cr117-design.mjs](../../Test/verify-cr117-design.mjs)；动态截图与结果目录：[cr117-design](../../Test/screenshots/cr117-design/)。冻结 hash、浏览器版本与逐项结果见 §5。

## 1. 视觉方向和继承

沿用知识工作台既有外壳、token、侧栏、管理入口、阅读/图谱/授权/插件能力，不另起品牌或修改存量阅读能力。颜色延续纸白/石墨、索引青绿、差异浅黄、冲突砖红；状态同时使用文字。主视线集中于当前候选差异与证据，队列负责定位，模型配置和维护操作分设工作页签。4px 间距节奏、轻边界和原生 button/input/select/textarea/dialog。

主设计签名：来源证据与差异在同屏可见；“原件未修改”固定出现；任何 generated 内容先进入 Review，不由 AI 写 canonical 或自动当成事实。针对窄屏，保留既有活动侧栏/工作区抽屉行为，并让候选队列排在预览之前。

## 2. 页面及状态覆盖

| 场景 ID | 位置 | 覆盖状态及交互 | 设计/验证状态 |
|---|---|---|---|
| SC-117-01 | 管理 → 编纂审阅 → 候选审阅 | 队列、筛选、键盘选择；来源摘要/实体/概念/主题/索引；待审阅/可发布/冲突/过期/不确定/已拒绝/发布中/已发布 | 已通过（Chrome/Edge，见 §5） |
| SC-117-02 | 候选差异 | +/~/! 逐行差异；基础哈希、来源版本、模型、规则、来源引用；原因、接受、拒绝、重试；发布前复检项目授权、来源版本与目标版本 | 已通过；可见文案中文化，技术字段收进折叠详情 |
| SC-117-03 | 来源证据原生对话框 | 位置/路径/标题/片段/来源哈希/版本、原文；Esc关闭、关闭按钮、回焦；无证据时明确待核验 | 已通过；原生 dialog 开关与回焦 |
| SC-117-04 | 配置与任务 | 模型、正文发送同意、输入/输出/请求预算、目标用途、结构约束；草稿保存/恢复；排队/运行/完成/失败/取消；恢复与重试 | 已通过；草稿跨页签保留 |
| SC-117-05 | 审阅维护 | duplicate_entity/source_conflict/stale_source；所有者合并/拆分/撤销；目标与原因必填；重复 action key 复用 ID、审阅记录 | 已通过；合并/拆分/撤销与审计 ID |
| SC-117-06 | 结构与语义检查 | 孤立页/悬空引用/缺索引可跳转；direct/shared-source/Adamic-Adar/type 贡献与非概率提示；算法/成员/截断/覆盖限制 | 已通过；检查按钮与线索跳转 |
| SC-117-07 | 研究与回答回写 | 可编辑问题、查询、来源范围；显式联网按钮；未配置/拒绝/超时错误；回答粘贴为 AI 候选，支持/不支持源证据两类 | 已通过；无真实网络、模型或私人会话读取 |
| SC-117-08 | 设计场景选择器 | 正常、空、加载、模型结构错误、无权限、无模型、预算不足；研究另有超时和联网拒绝 | 已通过；7 类异常场景 |
| SC-117-09 | 窄/中/宽布局和浅/深主题 | 1440×900、900×900、390×844；390 用既有侧栏关闭/打开操作到达内容，不另造布局 | 已通过；12/12 组合、0 JS 异常、无横向溢出 |

权限夹具在无权限时清空侧栏候选总量、候选标题、来源量及证据正文，仅显示授权提示；不得用被拒绝候选名称辅助说明。发布成功是合成状态，标注生成页/索引/图谱已更新，不声称真实落盘。

## 3. 交互与数据展示契约

- 任务启动只使用明确配置；未同意正文发送或模型未配置时不启动，提供去配置的出路。预算不足、结构失败、取消都保留旧代、旧发布和用户手写页。
- 队列筛选只改变列表；候选箭头键改变选择，Enter 激活原生按钮；切换 tab 用左右/Home/End 和 roving tabindex。
- 打开证据使用原生 `<dialog>`，Escape/关闭键关闭并恢复触发焦点；证据只读，不将缺失权限的 title/count/snippet 放入 DOM 可见区。
- 接受/拒绝/重试须填写原因；接受动作复检来源授权、sourceHash、目标 expectedHash，失败必须保留原 candidate。拒绝保留审阅日志；重试新建 attempt，不覆盖旧候选。
- 合并/拆分/撤销均为所有者操作，先展开确认表单，target 与 reason 必填；合成审阅 ID、操作者、时间、动作与原因呈现于 Audit。合并别名/撤销支持不删除源文档或手写内容。
- Lint 与社区排序只生成待审阅线索，给出贡献、算法、成员及截断/上限说明；不能自动添事实边。
- 研究问题/查询/来源范围均可编辑；联网请求显式点击。在无真实网络配置的设计稿里，明确显示“未配置”而不生成伪造结果。粘贴回答后 append 到同一 candidate queue；没有原始证据时状态为 model_uncertain 并禁发布。
- 动态场景选择器仅为可操作设计夹具；不得用于正式软件，也不改变真实授权状态。

## 4. 滚动与无障碍

采用 [UI-CR049](UI-CR049-滚动条按需显示.md) / [CR-049](../../PRD/CR-049-滚动条仅在滚动时显示.md)，即 `UI-SCROLL-001` v1、停止后 700ms 隐藏。相关资源实现复用 [scrollbar.js](../workbench-v4/scrollbar.js)。受影响滚动目标：workspace-detail 页面正文、队列、diff、证据列表；页面与内部容器独立计时。验证包括无溢出/静止隐藏、实际滚轮出现、目标独立、重复滚动延长计时、停止700ms隐藏、输入值/光标/元素宽度不变。hover/focus 不能唤醒；不以 `overflow:hidden` 禁用内容滚动、不变更滚动条宽度。

按钮使用原生控件；tabs 使用 `role=tablist/tab/tabpanel` 及键盘方向键；错误用 `role=alert`、运行状态用 `role=status`、加载用 `aria-busy`；焦点环、对话框回焦、表单必填和文字状态覆盖颜色状态。将以真实 wheel input 检查，而不仅检查 DOM class。

## 5. 设计验证、版本与准入

**准入结论：设计可准入生产 UI writer 按本冻结版本实施（2026-11-30 23:03 Asia/Shanghai）。** 本结论只针对合成设计资源与设计验证；正式软件尚未按本版修改，生产实现后仍须完成设计/软件同条件对照和用户验收，不能把本结论当作软件已完成或用户已验收。

### 5.1 冻结版本与执行命令

- 冻结版本：UI-CR117-v2（2026-11-30）。
- 命令：在项目根目录执行 `node docs/Test/verify-cr117-design.mjs`。
- 浏览器：本机 Chrome `158.0.8127.37`、Edge `158.0.4370.33`；Playwright 启动参数显式 `ignoreDefaultArgs:['--hide-scrollbars']`，未注入测试隐藏样式。
- 视口与主题：1440×900、900×900、390×844 × 浅/深，共 12 组合。
- 结果：12/12 组合通过；`pageErrors=0`；344 张截图；60 条动态滚动记录；结果文件 [results.json](../../Test/screenshots/cr117-design/results.json)。

### 5.2 资源 SHA-256

| 资源 | SHA-256 |
|---|---|
| `compile-cr117.js` | `dd5051b0b5f7efd4a1a8e41960fa5966a6ca45873a8d1f1cc98f71c5e62e1052` |
| `compile-cr117.css` | `2452977e8c79d981e303ba0caded970218962947e2fb7d5f1dfd0f293edde775` |
| `index.html` | `45c2de6735ea6cbdd8de19d0a9852351a17850347603ce5ccfbf90acd7e523b6` |
| `workbench.js` | `6a0de633f742576c384dfa0cbbaf67aa4136d3e0270cf9e662744a5b04960dec` |
| `workbench.css` | `f3fea2271a3a0957371f7afb35380d6b9a0a3c2ed09d288ebbcfd0c8621a9bd9` |
| `scrollbar.js` | `78c43b2fc7badcfb1ad7fd7dc5436879f9f14a357a7f39ca0b32aa511f233fc3` |
| `UI-CR049-滚动条按需显示.md` | `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c` |
| `CR-049-滚动条仅在滚动时显示.md` | `16c9f4297ff0332051f4f754001c73e2fd90ae86aed98701725cc484e7c60c66` |

### 5.3 逐项结果

失败 0 项；本表适用检查全部执行。未执行或无法在合成设计内验证的项目见 §5.5。

| 检查项 | 结果 |
|---|---|
| 入口与结构 | 通过；唯一入口 1 个编纂工作台，7 个候选、4 个页签、固定“原件未修改” |
| 横向溢出 | 通过；12/12 组合 `document.scrollWidth <= clientWidth + 1` |
| 窄屏缩进 | 通过；390 宽度下 `reading-area.x=40`，内容实际起点约 52（rail 40 + 12 内边距），不再重复计入 rail |
| 四页签截图 | 通过；候选审阅、配置与任务、维护与线索、研究回写，窄屏另含滚动到底部 |
| 来源证据对话框 | 通过；原生 dialog 打开、Esc 关闭、触发按钮回焦 |
| 冲突与原因门禁 | 通过；手写冲突候选禁止发布，缺原因不能接受/拒绝/重试 |
| 配置与任务 | 通过；草稿保存/恢复跨页签保留；模型未配置/未同意正文时不启动；失败重试与取消恢复可用 |
| 接受/拒绝与审计 | 通过；发布与拒绝状态正确，审计记录保留 |
| 所有者维护 | 通过；合并/拆分/撤销生成 `review-3/4/5`，目标与原因必填 |
| 检查与线索跳转 | 通过；结构检查 3 项线索，跳转回到候选审阅 |
| 研究与回写 | 通过；空问题、未配置联网、超时、联网拒绝均有明确状态；回答成为第 8 个 AI 候选 |
| 异常场景 | 通过；正常、空、加载、模型格式错误、无权限、无模型、预算不足 |
| 动态滚动 | 通过；初始隐藏、hover/focus 不唤醒、实际滚轮显示、连续滚动延长、停止 700ms 隐藏、嵌套隔离、宽度/草稿/光标不变；共 60 条记录 |
| 可见文案 | 通过；可见文本仅剩版本号 `UI-CR117-v2`、键盘键名 `Tab`/`Enter` 与计量单位 `token`；`sourceHash`、`generation`、`baseHash`、`source manifest` 等收进折叠详情或改为中文 |

### 5.4 人工截图核查

截图目录：`docs/Test/screenshots/cr117-design/`。已实际查看 `chrome-desktop-review-light.png`、`chrome-medium-review-dark.png`、`chrome-narrow-config-dark.png`、`chrome-narrow-research-light.png`、`chrome-desktop-maintenance-light.png`、`chrome-desktop-scroll-active-light.png`，并补看 `chrome-narrow-config-bottom-light.png`、`chrome-desktop-evidence-active-light.png`、`chrome-narrow-scroll-idle-dark.png`。确认宽/中/窄布局、浅深主题、窄屏无过度左缩进、维护页与配置任务文案已中文化、活动滚动条仅在目标容器显示、静止态不显示。

### 5.5 未验证范围

- 正式软件未按本版实现，未做设计/软件成对视觉对照；本冻结不替代软件验证。
- 未接真实后端、数据库、模型、网络、项目授权或持久化；全部数据和状态为内存合成夹具。
- 仅验证本机 Chrome 与 Edge；Firefox、Safari、真实移动触控、系统覆盖式滚动条、缩放/辅助技术未验证。
- 未验证真实大数据量、长任务、模型费用、失败恢复落盘和用户验收。

## 6. 边界与待核验

- 仅更新 CR117 可视设计资源、CR117 设计验证脚本/证据、本说明和索引 CR117 条目；不编辑正式软件、backend/API/schema、其他 Feature 或用户数据。
- 合成登录/授权、模型名、来源、哈希、检查结果及任务 ID 均为展示性夹具，不是真实测量。文案明示合成。
- 运行环境的 Playwright 以本机缓存模块路径加载；需记录 Chrome、Edge 实际可运行情况。任何一种不可用时要把该浏览器明确标为未验证。
- 后续生产实施必须按本版或更新后的明确版本实施；UI改动先回到本版资源更新并重新验收，不以现有代码实现反向覆盖视觉基准。

## 7. 变更记录

- 2026-11-30（初版）：v2 合成设计添加配置/任务、证据 diff、冲突分类、所有者审阅、结构/语义检查、研究回答回写、无权限隐藏与测试场景；浏览器动态验收进行中。
- 2026-11-30（冻结）：完成可见文案中文化，`sourceHash`、`generation`、`baseHash` 等技术标识收进“版本与来源详情”或改为中文；修复窄屏重复计入 rail。冻结复验 12/12、0 JS 异常、344 张截图、60 条动态滚动记录，人工查看通过；结论“设计可准入”，SHA 与未验范围见 §5。

- 2026-12-01（生产实现）：按本版实现生产 UI（`KnowledgeCompile.tsx`、`compile-diff.tsx`、`compile-maintenance.tsx`、`compile-workbench.css`、`api/knowledge-compile.ts`；Reader 仅加入口）。`npm run build` exit 0；生产矩阵 **12/12、516 截图、72 条动态滚动记录、0 JS 错误**。窄屏真实壳隐藏主导航，验证时先在桌面宽度导航再切 390，并收起文件树抽屉。

- 2026-12-01（契约差异）：canonical 合并允许目标实体留空＝新建规范实体；本版“目标必填”据此放宽，UI 以“留空创建”呈现，不生成假 ID。设计稿与生产软件未做同条件逐场景成对截图，仍以各自矩阵结果为限。
