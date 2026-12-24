# UI-CR190-v1：需求与任务加载态设计

- 状态：设计已定稿，已获编码授权（用户 2026-12-24 选择「授权编码实现（推荐）」）
- 来源：[CR-190](../PRD/CR-190-需求与任务加载提速及加载态美化.md)／[STORY-010 AC-50](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr-190需求与任务加载提速及加载态美化2026-12-24)／[STORY-039 AC-16](../Plan/Story/STORY-039-项目任务工作区与追溯.md#cr-190任务页加载提速与加载态美化2026-12-24)
- 可查看原型：[docs/UI/cr190-loading/index.html](cr190-loading/index.html)（独立自包含，浅色 / 深色与「模拟减少动态」可切换）
- 设计作用域：只替换「加载中」占位，不改变需求页与任务页的正常内容布局、工具栏、页签、滚动条与权限。滚动区域与滚动条显隐策略不变；UI-SCROLL-001 本次不适用（无新增或改动的滚动区域，滚动条按需显隐逻辑沿用现有实现）。

## 1. 设计原则

1. **统一骨架语言**：加载中显示与真实内容结构一致的骨架（列表骨架行 / 文档骨架块 / 卡片骨架块），而不是单个居中文字。
2. **可读状态文本**：每个加载区域同时提供 `role="status"` `aria-live="polite"` 的可读文本与旋转指示（`.ui-spinner`），骨架本身 `aria-hidden="true"`。
3. **不闪烁**：加载持续不足约 150 ms 时不显示骨架，避免缓存命中时闪一下。
4. **动效可降级**：`prefers-reduced-motion: reduce` 时停止 shimmer 位移与旋转（保持静态骨架与文字）。
5. **颜色走令牌**：骨架使用 `--surface-3` / `--line-soft`，旋转指示使用 `--line` / `--accent`，文字使用 `--muted`，浅/深色主题自动一致。

## 2. 共享构件（`src/theme/base.css`）

| 类名 | 规格 |
| --- | --- |
| `.ui-skel` | `display:block; border-radius:6px;` 背景 `linear-gradient(100deg, var(--surface-3) 25%, var(--line-soft) 48%, var(--surface-3) 72%)`，`background-size:220% 100%`，`ui-skel-shimmer 1.3s ease-in-out infinite`（与项目卡片既有 shimmer 同节奏）。 |
| `.ui-spinner` | 14×14 圆环，`border:2px solid var(--line); border-top-color:var(--accent);`，`ui-spinner-spin .7s linear infinite`。 |
| `.ui-loading-caption` | `display:flex; align-items:center; gap:8px; color:var(--muted); font-size:12px; padding:10px 12px;` |
| `@media (prefers-reduced-motion: reduce)` | `.ui-skel` / `.ui-spinner` 动画 `none`。 |

## 3. 需求页（场景编号 REQ-LOAD）

| 场景 | 位置 | 设计 |
| --- | --- | --- |
| REQ-LOAD-01 需求树读取中 | `.req-tree-scroll`（`loading === true` 且延迟标志为真） | 顶部状态行：`.ui-spinner` + 「正在读取需求源…」；下方 8 行骨架行：高 30px、左右内边距 8px、行间 2px；每行 = 24px 类型占位块 + 标题条（宽度 72/64/78/58/70/62/66/54%，缩进 0/22/22/36/36/36/22/36px 模拟 Vision→Epic→Feature→Story 层级）。 |
| REQ-LOAD-02 阅读区文档读取中 | `.req-document-pane` 内阅读区（无当前文档或当前文档 `state === "loading"`） | 状态行：`.ui-spinner` + 「正在读取文档…」；骨架块：2 个 18px 元信息胶囊（74/56px）、标题条 26px 高 / 58% 宽、来源条 10px 高 / 30% 宽、3 组段落条（11px 高，各行宽度 100/94/62%、100/88/74/46%、96/58%）。与正文 padding 对齐（`28px clamp(16px, 3vw, 44px)`）。 |
| REQ-LOAD-03 快速完成 | 加载 < 150 ms | 不显示骨架，直接出现内容。 |
| REQ-LOAD-04 错误/空状态 | 读取结束 | 仍使用既有错误块 / 空状态，不以骨架替代错误或真实空数据。 |

## 4. 任务页（场景编号 TASK-LOAD）

| 场景 | 位置 | 设计 |
| --- | --- | --- |
| TASK-LOAD-01 列表读取中 | 编排面板左侧 `.orch143-list`（`loading` 且当前无任何流/历史项） | 状态行：`.ui-spinner` + 「正在读取任务…」；6 行骨架：高 40px、圆角 6px、行间 4px；每行 = 7px 圆点 + 标题条（76/58/68/50/64/44%）。 |
| TASK-LOAD-02 详情读取中 | 编排主区（`loading || detailLoading`） | 状态行：`.ui-spinner` + 「正在读取任务…」；标题条 22px 高 / 34% 宽；描述条 11px 高 / 48% 宽；3 张卡片骨架（边框 `--line-soft`、圆角 10px、内边距 14px、内部 11px 文本条：60/80/40%、40/80/60%、60/40%）。 |
| TASK-LOAD-03 编排画布懒加载回退 | `Workspace.tsx` 的 `<Suspense fallback>` | 使用全局样式骨架面板（左侧 230px 列表骨架 + 右侧主区骨架），不依赖懒加载 chunk 的 CSS；状态文本「加载编排画布…」。 |
| TASK-LOAD-04 快速完成 | 加载 < 150 ms | 不显示骨架。 |
| TASK-LOAD-05 错误/空状态 | 读取结束 | 保持原错误块、「暂无任务」空态与重试按钮。 |

## 5. 响应式与主题

- ≤ 720px：需求页隐藏目录骨架、需求树骨架宽 190px；任务页左侧骨架宽 150px；骨架块 `min-width:0`，无整页横向溢出。
- 浅色 / 深色：仅用主题变量，无硬编码颜色（原型中为等价变量示例）。
- 键盘/读屏：骨架为装饰 `aria-hidden`，状态文本由 `role="status"` 区域提供；不改变现有焦点顺序与工具栏按钮可用性。

## 6. 资源与版本

- 原型：`docs/UI/cr190-loading/index.html`；版本 `UI-CR190-v1`（2026-12-24）；SHA-256 `48D4A0DEF5D24D4E95AD26B4AE2127354CB6C514610BA171FFE89188504364B4`。
- 实现文件：`src/theme/base.css`（共享骨架、旋转指示与面板骨架）、`src/components/ui.tsx`（`useDelayedFlag`／`LoadingCaption`／`PanelSkeleton`）、`src/modules/projects/RequirementsReading.tsx`（REQ-LOAD-01/02）、`src/modules/projects/projects.css`（需求骨架布局）、`src/modules/orchestration/OrchestrationPanel.tsx`（TASK-LOAD-01/02）、`src/modules/projects/Workspace.tsx`（TASK-LOAD-03 回退 + 任务列表等待解耦）、`src/modules/orchestration/orchestration.css`（任务骨架布局）。
- 状态说明：REQ-LOAD-03／TASK-LOAD-04 的「加载 < 150ms 不显示骨架」由 `useDelayedFlag(flag, 150)` 实现（软件隔离验证通过加载中/完成后两态，未单独注入毫秒级响应样本）；加载源清单阶段阅读区状态文本为「正在读取需求源…」，源清单完成而当前文档仍在读取时为「正在读取文档…」。
- 验证：见 `docs/Test/REPORT-CR190-验证记录.md` 与 `docs/Test/screenshots/cr190/`（17/17，含设计原型与软件隔离预览浅/深色、窄屏、reduced motion 截图）。
