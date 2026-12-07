# LLD-CR116：AI 会话阅读列与过程呈现实现方案

- 关联：[CR-116](../PRD/CR-116-AI会话布局与过程呈现优化.md)／[STORY-124](../Plan/Story/STORY-124-AI会话布局与过程呈现优化.md)／[UI-CR116-v3](../UI/文档/UI-CR116-AI会话布局与过程呈现.md)／[FEAT-010](../Plan/Feature/FEAT-010-AI上下文与能力引用.md)。工作台外壳关联 FEAT-021，不新增第二父项。
- 本轮执行身份：`featureId=FEAT-010`，只实现 STORY-124 的 AC-CR116-01～08；不扩到其他 Feature。
- 授权：用户 2026-11-30 明确「授权编码」，2026-12-03 就拖拽线间距「授权修改」。范围=按 UI-CR116-v3 实现正式软件与构建验证；不含发布、替换安装版、Git 提交推送、数据库迁移或依赖新增。

## 1. 当前实现与受影响模块

| 现有结构 | 现状 | 本轮处理 |
| --- | --- | --- |
| `ChatPanel.tsx` | 侧栏与工作台共用同一会话实例（`variant` 区分），根元素 `.chat-panel` 已设 `container-type: inline-size` | 挂阅读列控制器，写入 CSS 变量与把手 |
| `MessageList.tsx` | `.chat-msgs-wrap` 内含 `.chat-msgs` 与右侧 `TurnNavigator` | 接收把手插槽，渲染在 `.chat-msgs-wrap` 内 |
| `TurnNavigator.tsx` | 右侧 288px 容器、浮框优先向左弹出 | 改左侧窄条（28px），浮框改为优先向右弹出 |
| `message-zcode.css` | 过程块摘要/详情间距、图标尺寸、`chat-agent-glyph` 三点方块 | 统一 14px 线性图标＋20px 容器，重排间距 |
| `chat.css` / `composer-reference.css` | `.chat-msgs` 与 `.chat-composer-wrap` 各自水平内边距 | 由统一变量接管左右留白，输入与消息同边缘 |

不改：消息/工具/轮次数据与运行语义、会话存储、权限、模型、API、DB、发布产物。

## 2. 选定方案

### 2.1 阅读列（AC-01、02、03、05）

新增 `src/modules/chat/reading-column.tsx`：

- `useReadingColumn()` 持有 `{ left, right } | null`（`null`＝自动），按容器实测宽度分档：
  - 宽档 `≥900`：自动 `side = max(44, round((width − 780) / 2))`，内容列 ≤780；拖动后固定值，内容列下限 520。
  - 中档 `620–899`：`left = 44`、`right = 14`，不显示把手。
  - 窄档 `<620`：`left = 34`、`right = 14`，不显示把手。
- 通过 ResizeObserver 监听 `.chat-panel`；变量写到面板根：`--chat-col-l`、`--chat-col-r`，并写 `--chat-scroll-gutter`（`offsetWidth − clientWidth`，让右边缘计入原生滚动占位）。
- 交互：指针按下 1:1 跟随（rAF 合并）、拖动中 `body` 类抑制选择、双击/Home 恢复自动、方向键 8px、Shift 32px、`aria-valuenow/min/max` 与可访问名称。
- 宽度只存在组件内存（不落盘、不进设置），符合 UI-CR116 的宽度约定。

把手视觉沿用项目既有约定（CR-045 `.pane-handle` 同源：静息透明、hover/focus/拖动 1px 主色、无外描边焦点框——BUG-006 结论），但因语义是"内容列留白边界"而非侧栏宽度，使用独立类名 `.chat-col-handle`，避免继承 `left/right` 定位副作用。

UI-CR116-v3：10px 命中区向留白侧外移 9px，1px 提示线位于命中区外侧，与正文保持 8px 间距，命中区仅压入内容边界 1px；右留白下限由 8px 调为 10px，避免极限宽度下提示线贴到面板边缘。

### 2.2 轮次小条左移（AC-04、05）

- `.chat-turn-nav`：`left: 4px; right: auto; width: 28px; align-items: flex-start`，保持 10×3/16×4 刻度、原容器滚动与按需滚动条。
- `placeLabel`：改为优先向右弹出（`tick.right + gap`），右侧不足再向左，最后夹在视口内。
- 不移除 `TurnNavigator` 的 props 契约，不改 `onJump`、`activeId` 语义；不新增常驻摘要列表。

### 2.3 过程图标与间距（AC-06、07）

- 新增统一图标容器 `.chat-ico`（20×20、圆角 5、1px 边、浅底）＋ `.chat-ico-think/-agent/-tool/-group` 类型色；SVG 14px、`stroke-width:1.5`。
- `BrainOutline`→思维气泡线性图标；`ToolSummaryIcon` 沿用语义类别但包进 `.chat-ico-tool`；工具组用层叠图标；`chat-agent-glyph` 三点方块换为三节点网络。
- 图标包在 `span` 后，`details[open] > summary > svg:first-child` 的旋转规则不再误转图标；chevron 仍由既有 `.chat-process-chevron` 等类旋转。
- 间距：摘要 `min-height:26px`、gap 7px；过程体 gap 8px；工具/思考/子智能体详情左缩进 27px、上下 6px；正文与过程区间距 12px；保留失败状态文本与退出码。

### 2.4 滚动与状态保持（AC-08）

- 不新增 `overflow:hidden`、不改滚动条宽度、不重建输入节点；拖宽只写 CSS 变量。
- 采用 UI-SCROLL-001／UI-CR049-v1（700ms），消息区、轮次容器、思考、工具输出仍用原生 `overflow-y:auto`，由共享 `src/components/scrollbar.ts` 着色。

## 3. 文件清单（实际改动）

| 文件 | 变更 | 状态 |
| --- | --- | --- |
| `src/modules/chat/reading-column.tsx` | 新增：控制器 hook、把手组件、滚动占位实测 | 完成 |
| `src/modules/chat/chat-reading-column.css` | 新增：变量对接、把手视觉、中／窄档、过程图标与间距 | 完成 |
| `src/modules/chat/TurnNavigator.tsx` | 浮框优先向右弹出（小条在左），夹在视口内 | 完成 |
| `src/modules/chat/turn-navigator.css` | 小条改左侧窄条；窄屏只缩浮框宽度 | 完成 |
| `src/modules/chat/MessageList.tsx` | 把手插槽；思考／工具／工具组／子智能体统一 `ProcessIcon` | 完成 |
| `src/modules/chat/ChatPanel.tsx` | 接入 `useReadingColumn`、把手插槽、样式导入 | 完成（4 处接入） |

未改动 `message-zcode.css`：过程块的间距与图标覆盖统一下沉到 `chat-reading-column.css`，靠后者加载顺序覆盖，避免与并行会话在该文件上的改动冲突。`.chat-agent-glyph` 等旧类规则保留但已无引用，未删除以缩小本次改动面。

## 4. 验证结果

| 项 | 结果 |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `npm run build` | exit 0 |
| 隔离预览（mock IPC，CDP 真实指针／键盘，1440×900） | **13/13 通过、0 页面异常** |
| 覆盖项 | 同宽同边缘、8px 提示线间距、双侧各 48px 拖动、草稿／焦点／选区保持、8／32／Home、滚动三帧、372px 侧栏隐藏把手、左侧小条、20×20 与 14px 图标 |
| 设计原型 | UI-CR116-v3 20/20 |

证据：[REPORT-CR116](../Test/REPORT-CR116-AI会话布局设计验证.md)、`docs/Test/screenshots/cr116-software/`（`docs/Test/` 被 `.gitignore` 排除）。

### 4.1 实现中修复的缺陷

1. **重置失效**：`reset()` 原用 `removeProperty` 删除 React 管理的行内变量，React 判定值未变而不再写回，变量回退 CSS 默认值，列宽被放大（实测 770→942）。改为写入自动值并让状态收敛为 `null`。
2. **拖动抢焦点**：指针按下时把手拿走焦点，草稿在但焦点丢。改为记录拖动前焦点元素并在结束后归还。
3. **右边缘错位 10px**：`--chat-scroll-gutter` 原为硬编码 10px 回退；首帧测量早于消息区挂载，读到 0。改为 rAF + ResizeObserver + MutationObserver 实测写入。

## 5. 未验证项

- 真实 Tauri／WebView2 渲染与字体回退；系统 IME、撤销；完整 Tab 顺序。
- 设计稿与软件截图逐像素对照（夹具与视口不同条件），只做同口径几何与交互对照。
- AC-07／08 的全场景软件侧复测（轮次容器、工具长输出的动态序列），原语与共享滚动实现未改。

## 6. 风险与回退

- 风险：`.chat-panel` 同时承载侧栏与工作台，变量需随容器宽度重算；已用 ResizeObserver + 容器查询双保险。
- 风险：图标结构调整可能影响既有 `details[open]` 旋转选择器；已改为类选择器承担 chevron。
- 回退：本轮为独立新文件＋局部样式覆盖，删除新样式导入即可恢复原布局；不改数据与接口，无迁移。
