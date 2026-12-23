# LLD-CR073：项目管理与需求工作区界面修正实现方案

- 关联需求、Story 与本次设计范围：[CR-073](../PRD/CR-073-项目管理与需求工作区界面修正.md)；[STORY-096](../Plan/Story/STORY-096-项目管理与需求工作区界面修正.md) AC-01～12；[UI-CR073](../UI/文档/UI-CR073-项目管理与需求工作区修正.md)。
- 状态：方案完成，**未授权编码**。本文档只描述预期实现，不代表已修改正式软件。
- 负责人：lead。

## 1. 当前实现与受影响模块

| 区域 | 现状实现 | 本方案影响 |
| --- | --- | --- |
| 图标悬浮层 | `IconPopover` 用 `createPortal` 渲染 `.icon-pop-mask`（`position:fixed; inset:0`，居中），`.icon-pop` 宽 460、`max-height: calc(100dvh - 48px)` | 改为锚定定位 + 限高 420px |
| 编辑项目弹窗 | `ProjectFormModal`：名称单列；图标只读预览；负责人/描述/成员 `disabled` 占位 | 名称与图标同行、图标可点；删除成员；两字段可编辑 |
| 窗口页签 | `.nc-window-tab` `max-width:230px`；`.nc-tab-focus` 为 flex 居中，标题裸文本 | 标题包一层省略容器 |
| 需求工作区 | `.req-workspace` 为 `rail | tree | document-pane | toc` 四列；页签条在 `.req-document-pane` 内 | 增加顶部跨列页签区，正文列与目录列下移 |
| 左轨 | `.req-rail` 含模式切换 + 需求树开关 + 目录开关 | 只留模式切换 |
| 需求树/目录底注 | `.req-tree-foot` 两处（树、目录），树底部含刷新按钮 | 删除；刷新移到标题行 |
| 导图 | `RequirementMindmapPane`：`.req-map-scroll` 仅原生滚动；`selectedVisible` 渲染只读 `.req-map-detail` | 加拖拽平移、Ctrl 滚轮缩放、右侧编辑面板 |
| 导图新增/编辑 | `onAddChild`/`onEdit` 抛给 `Workspace.tsx` 打开 `CreateNodeModal`/`DocEditModal` | 改为面板内联，复用同一表单组件 |
| 设计页 | `DesignPane` 对非 `.md` 一律 `<pre>` 展示并注明「交互 UI 预览尚未接入」 | `.html` 走沙箱 iframe 预览 |
| 设计页左轨 | `design-rail` 含四分区 + 关联需求 + 目录开关 | 只留四分区 |

不改边界：`src/api/index.ts` 的图标白名单与成对保存契约、需求 front matter 解析规则、`renderMarkdown` 资源限制策略、Git 与 AI 侧栏。

## 2. 选定方案

### 2.1 图标悬浮层：锚定 + 限高

1. `IconPopover` 增加 `anchorRef?: React.RefObject<HTMLElement>`（可选）。提供时按锚点矩形计算位置，不提供时保留居中行为（知识库等其他调用点不受影响，可后续复用）。
2. 定位算法（`useLayoutEffect` 内计算，`ResizeObserver` + `scroll`/`resize` 监听重算）：
   - `spaceBelow = viewportH - rect.bottom - 12`，`spaceAbove = rect.top - 12`；
   - 期望高度 `desired = min(420, viewportH - 80)`；
   - 若 `spaceBelow >= min(desired, 320)` 或 `spaceBelow >= spaceAbove` → 下方 `top = rect.bottom + 8`；否则 `top = rect.top - height - 8`；
   - `left = clamp(rect.left, 12, viewportW - width - 12)`；宽度 `width = min(460, viewportW - 24)`；
   - 最终 `top` 再夹紧到 `[12, viewportH - height - 12]`。
3. 高度约束：`.icon-pop` 的 `max-height` 由内联 style 给出（`desired`），`.icon-pop-b` 继续 `overflow-y:auto` 承担滚动；**禁止** `overflow:hidden` 截断。
4. 交互不变：遮罩改为透明命中层（`background: transparent`）或直接使用 document 级 `mousedown` 外部点击关闭（现状已监听 `document.mousedown`，可去掉遮罩底色但保留点击外部关闭）。为保持「点外部关闭」与视觉轻量，采用：无底色全屏命中层 + `pointer-events` 仅用于关闭判定。
5. 动画：`transform-origin` 依翻转方向设置，`opacity/scale` 120ms；`prefers-reduced-motion` 下禁用。
6. 窄屏：`viewportW < 520` 时改为 `position: fixed; left/right: 12px; bottom: 12px` 的底部弹层，`max-height: min(420px, 70dvh)`。

### 2.2 编辑项目弹窗

1. 新增一行 `.project-name-row`：左侧 `IconPopoverTrigger`（复用卡片上的触发器组件）包 `ProjectIconTile`，右侧 `Field label="项目名称"`。
2. 触发器打开本次弹窗内的 `IconPopover`（受控 state `iconTarget`），`anchorRef` 指向图标砖；保存调用 `api.updateProject(id, name, undefined, icon, iconColor)` 后刷新本地 `project` 状态，不关闭编辑弹窗。
3. 新建项目时图标砖显示类型默认、点击提示「创建后可修改」（不打开悬浮层，因为项目 id 尚未生成）。
4. 删除 `<Field label="成员">` 整行；`ProjectFormModal` 不再出现 `members`。
5. 负责人/描述：受控 `owner`/`description`，随保存一起提交；当 `api.Project` 未含字段（旧后端）时，字段显示只读并给出「当前版本暂不可编辑」说明（由 `"owner" in project` 判定，不伪造可编辑）。
6. 布局：名称行高度与图标砖对齐（`align-items: center`），图标砖 `flex: 0 0 auto`，输入框 `flex: 1 1 auto; min-width: 0`。

### 2.3 窗口页签省略

1. `App.tsx` 页签按钮内：`<span className="nc-tab-label ellipsis">{title}</span>`，图标 `flex:0 0 auto`。
2. CSS：`.nc-tab-label { min-width:0; flex:1 1 auto; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }`；`.nc-tab-focus { justify-content:flex-start; }`（当前居中会在省略时产生左右跳动）；`.nc-tab-close { flex:0 0 28px; }`。
3. 保持 `max-width:230px`、`min-width:0`；`title` 已在按钮上，补 `aria-label` 与完整文本。

### 2.4 需求工作区顶部跨列页签区

结构目标（文档 / 全文 / 导图三模式一致）：

```
.req-workspace (grid)
├── .req-rail            (col 1, row 1..2)
├── .req-main            (col 2, row 1..2)  ← 新的中间容器
│   ├── .req-topbar      (跨 正文列 + 目录列)
│   └── .req-body (grid: 正文列 + 目录列)
│       ├── .req-document-pane / .req-map-area
│       └── .req-toc-pane
└── .req-tree-pane       (col 2 或独立列，row 1..2，位于 rail 与 req-main 之间)
```

实际列序：`rail | tree | req-main(正文 + toc)`。页签条 `.req-topbar` 位于 `req-main` 内，因此天然只覆盖正文与目录两列，**不覆盖需求树**，与用户选择一致。

1. 新增 `.req-main` 容器；原 `.req-document-pane` 与 `.req-toc-pane` 移入 `.req-body`。
2. `.req-topbar` 承载：内部文档页签条 + 工具栏（编辑、派发预检、模式说明），高度按「页签 28px + 工具栏 40px」或合并为单行（设计稿决定，见 UI-CR073 §2.2）。
3. `.req-toc-pane` 顶部不再有独立 40px 标题行穿过页签；标题行 `req-toc-head` 保留但整体下移（自然在 `.req-body` 顶部）。
4. 导图模式：`.req-map-area` 进入 `.req-body` 主列；`props.header`（页签与工具栏）上移到 `.req-topbar`，避免导图区内部再嵌一层页签。
5. 窄屏：`@container (max-width:950px)` 时目录浮层 `top` 由 `80px` 改为基于 `.req-body` 顶部定位（`position:absolute` 相对 `.req-main`，`top` 为页签区高度）。

### 2.5 需求树与目录导航迁移

1. `.req-rail` 只保留三个模式按钮（文档/全文/导图）+ 分隔线（分隔线后为空则一并移除）。
2. `req-tree-head` 变为：`<b>需求文档</b>` + 刷新图标按钮 + `+` 按钮（刷新在 `+` 左侧）。
3. `req-toc-head` 变为：`<b>{全文目录|本页目录}</b>` + 计数 + 显隐开关（`PaneToggle`），开关放在标题行右侧。
4. 删除两处 `.req-tree-foot` 节点（树底部说明+刷新、目录底部说明）。
5. `PaneToggle` 复用现组件：需求树开关作用于 `treePane`，目录开关作用于 `tocPane`；隐藏后通过标题行开关恢复（开关自身在面板内，隐藏后面板不可见 → 需要保留一个恢复入口：将树/目录开关同时保留在 `.req-topbar` 工具栏右侧作为兜底入口，仅当对应面板隐藏时显示「显示需求树／显示目录」按钮）。

> 说明：这是本次唯一的方案取舍。若只把开关放进标题行，面板关闭后将无入口恢复。方案取「标题行内开关（面板可见时）+ 顶部工具栏兜底按钮（面板隐藏时）」，两者控制同一 `PaneToggle` 状态。

### 2.6 导图：平移、缩放、右侧编辑面板

1. **平移**：
   - `canvasRef` 上注册 `pointerdown`（仅当 `event.target` 命中 `.req-map-scroll` 或 `.req-map-scaled`/`.req-map-inner`/`svg` 等非节点区域）；
   - `setPointerCapture`，记录起点与 `scrollLeft/scrollTop`；`pointermove` 时 `if (distance > 4) dragging = true` 并写回 `scrollLeft/Top`；
   - `pointerup` 清除；`dragging` 时 `cursor: grabbing`；拖拽不触发 `onSelect`。
2. **缩放**：`wheel` 监听（`{ passive: false }`），`if (!(e.ctrlKey || e.metaKey)) return;` → `preventDefault()`；按 `-deltaY` 计算步进（每 100 一点 ≈ 0.1），夹在 `[0.5, 1.8]`，按 0.1 取整；以指针相对画布中心为锚点，缩放后修正 `scrollLeft/Top` 保持指针下内容不漂移。
3. **编辑面板**：
   - 抽出 `NodeEditorPanel`（受控 props：`node | draft`、`mode: "edit" | "create"`、`parent`、`onSave`、`onCancel`）；
   - 复用 `Workspace.tsx` 现有 `NodeFields` 表单与 `frontMatter`/`patchFrontMatter`/`acSection`/`writeAcSection` 工具函数（保持校验与 AC 编号规则单一来源）；
   - 面板宽度 320px（沿用 `.req-map-detail` 宽度），内容滚动遵守 UI-SCROLL-001；
   - 保存：编辑 → 读最新磁盘内容并比对基线（沿用 `DocEditModal` 的冲突检测），写回；新建 → 沿用编号分配逻辑（`CreateNodeModal` 的 max+1 与目录存在性检查）。
4. **新建下级占位**：
   - `onAddChild(node)` 改为在导图状态中置 `draft = { parentId, kind }`，画布渲染一个临时节点（虚线边框 + 「未保存」标记），右侧面板切换为 create 表单；
   - 取消：清除 `draft`，不落盘；保存：分配编号 → 写文件 → `onReload()` → 选中新节点；
   - 占位节点不参与折叠计数与目录（或：目录临时显示并标记「草稿」，采用前者以避免出现无效目录项）。
5. `RequirementMindmapPane` 需新增 props：`onRequestCreate(parent)`、`onRequestEdit(source)`、`editor`（面板状态与回调），或改为在 `RequirementsReading` 统一持有 draft 状态再下发。

### 2.7 设计页 HTML 预览

1. `DesignPane` 判断：`/\.html?$/i.test(current)` → 预览分支。
2. 读取文件文本后，用 `URL.createObjectURL(new Blob([text], { type: "text/html" }))`（或 `srcDoc`）注入 `<iframe sandbox="allow-same-origin? no" />`：
   - **必须**不包含 `allow-scripts`；本方案不使用 `allow-same-origin`（`srcdoc` 场景下同时用 `allow-scripts` 才有风险；这里二者都不用）；
   - 采用 `srcDoc` 更简单，避免 objectURL 生命周期管理；
   - 外层加 `title`、`loading` 状态、`onError`/超时提示；
   - 若文档依赖相对资源（CSS/图片），沙箱内相对路径会失效 → 面板顶部给出说明「预览不加载外部与相对资源」并提供「源码」切换。
3. 「源码」切换按钮沿用现有 `draft.editing` 思路，独立为 `viewMode: "preview" | "source"`；预览只读，不写文件。
4. `.md` 保持现状；其他类型（`.css/.ts` 等）保持源码展示。

### 2.8 设计页左轨精简

1. 删除 `.design-rail` 中「关联需求」按钮与 `PaneToggle`（目录）。
2. 目录显隐开关移到 `.design-topbar` 右侧（与编辑、导出同排），沿用 `tocPane` 状态。
3. 左轨仅保留 `DESIGN_SECTIONS` 四个按钮。

## 3. 接口与数据

- 无新增 IPC 命令。
- `api.updateProject` 已支持 `owner`/`description`（CR-072 在途改动）；本方案不改变签名，仅在调用处传入。
- 需求写回沿用 `fsReadFile` → 比对 → `fsWriteFile`，无新契约。

## 4. UI / DB / 权限 / 兼容性

- UI：见 [UI-CR073](../UI/文档/UI-CR073-项目管理与需求工作区修正.md)，8 组场景 + 深色/窄屏。
- DB：不适用（复用 CR-072 字段）。
- 权限：无变化；HTML 预览按最小权限沙箱执行，不授予脚本与同源。
- 兼容：已保存图标、项目字段、需求文档格式不变；`IconPopover` 不传 `anchorRef` 时行为回退到居中，保证知识库现有调用不破坏。

## 5. 实现步骤与并行边界

| 步骤 | 内容 | 文件边界 |
| --- | --- | --- |
| S1 | 设计稿：`cr073.css` / `cr073.js` + 定点修改，UI-CR073 登记 | `docs/UI/workbench-v4/**` |
| S2 | 图标悬浮层锚定限高 | `src/components/icon-tiles.tsx`、`src/theme/cr051-v6.css` |
| S3 | 编辑项目弹窗（同行/可改/去成员/可填字段） | `src/modules/projects/ProjectHome.tsx`、`projects.css` |
| S4 | 窗口页签省略 | `src/App.tsx`、`src/theme/cr044.css` |
| S5 | 需求工作区布局重排 + 树/目录导航迁移 | `RequirementsReading.tsx`、`projects.css` |
| S6 | 导图平移/缩放/编辑面板 | `RequirementMindmapPane.tsx`、`Workspace.tsx`（表单复用） |
| S7 | 设计页 HTML 预览 + 左轨精简 | `Workspace.tsx`、`projects.css` |
| S8 | 验证与成对证据 | 见 TEST-CR073 |

并行建议：S2/S3 与 S4 与 S5/S6 与 S7 之间文件不重叠可并行；S5 与 S6 都触碰 `RequirementsReading.tsx`／导图 props，需串行或同一执行者。

## 6. 验证与回退

- 验证：见 [TEST-CR073](../Test/TEST-CR073-项目管理与需求工作区修正验证.md)。构建 `npm run build`（含 `tsc --noEmit`）；受影响页面手工回归；滚动条三帧；导图拖拽/缩放三帧；设计与软件成对截图。
- 回退：界面级；按步骤独立回退。HTML 预览异常时可回退到源码视图（功能内置），无需回滚发布。

## CR-153：需求正文直显实施包

- 身份：`AI_Delelovelop / FEAT-003`，仅 [STORY-096 AC-13](../Plan/Story/STORY-096-项目管理与需求工作区界面修正.md#验收标准)；需求 [CR-153](../PRD/CR-153-需求实体正文直接呈现.md)。用户“授权编码”，并明确要求在当前会话实施、不另开会话；作为本轮上下文隔离流程例外，误开会话已停止且确认未写文件。
- 设计：UI-CR073-r2 / CR-153，SC-073-13/14；唯一原型与设计资源已先更新。实际视觉核验尚未完成：本地 IAB 文件导航受限，改由本地 Vite 服务打开后，导航及 Page.enable 连续超时；无其他可用浏览器连接。当时软件开发准入阻塞；用户随后选择“允许先改源码”作为本次例外（下方记录），不把语法检查当可视核验。
- 源码事实：`src/modules/projects/RequirementsReading.tsx` 的 document 渲染额外添加实体元信息、标题、源路径、元数据折叠区及标题旁派发按钮；真实正文已由 `splitReadingFrontMatter` 去掉 front matter，再经受限 `renderMarkdown` 渲染。
- 最小方案：仅文档模式且 kind 为 epic/feature/story 时去掉以上展示包装，保留真实正文标题层级、空正文提示、加载／失败／重试。派发沿同一回调和原文参数移至既有顶部操作栏，不改变禁用条件。预览及导图原样保留，不修改前后端读写契约、权限或同步行为。
- 允许修改：`RequirementsReading.tsx`、必要的需求阅读定向测试／验证资源及本任务文档；不修改其他会话在途源码，不改共享滚动机制。数据库不适用：只是既有只读源的呈现变化。
- 必需义务：AC-13 验证 epic/feature/story、含／不含标题、空正文与 front matter 隔离；SC-073-14 验证树／Tab／目录及正文外编辑和派发、预览与导图不回归；UI-SCROLL-001 采用 UI-CR049-v1 与 CR-049，区域为正文／目录及嵌套代码或表格，核验初始隐藏、实际滚动显示、连续滚动、700ms 停止隐藏、嵌套隔离、不跳宽及复制选区保留。动态与同条件成对视觉缺证不得记通过。
- 当前结果：用户通过选项“允许先改源码”明确豁免本次编码前可视核验，要求视觉与动态滚动保持未验证。已按以上最小方案修改正式组件；`node scripts/verify-cr153-requirement-body.mjs` 60/60通过（直接提取实际TSX渲染分支及toolbar，执行SSR和真实回调，非浏览器），覆盖三类正文／loading／error／空正文、全文与Vision保留、派发位置/原文参数/禁用。第一次`tsc --noEmit`通过；紧随的`npm run build`因另会话新增ReadingSource.kind=project而在requirementMindmap.ts及kindNames索引报错，已告知该会话协调修复，不覆盖其接口变更。对应会话随后补齐project类型接口（只在本组件kindNames增加project标签，其他改动由该会话负责），重新运行定向检查60/60及`npm run build`的类型阶段通过；默认输出目录`src-tauri/dist/assets`遇EPERM，Vite清理失败，未强制清理或终止占用进程。改用独立临时目录运行`vite build --outDir <TEMP>/cr153-build-20261217 --emptyOutDir false`通过（1408模块，19.86s）。对方另报告默认`npm run build`已通过，本会话不将该报告当自行执行结果。未操作正式桌面或便携版，视觉、动态滚动及用户验收未执行。

### 续验：浏览器连接恢复尝试

用户要求“继续”后，仅当前会话补验、不新开会话。旧浏览器绑定失效，reset后重新初始化；本地Vite的`?preview=design`隔离软件页面已加载并返回完整首页AX。点击“项目管理 4”先经AX、后经唯一role locator分别超时，读取AX显示仍在首页，截图报compositor未返回帧超时。未进入需求正文，未点击派发、未产生真实任务，也未生成可用视觉或动态滚动证据；停止重放输入，待宿主浏览器连接恢复。当前CR-066集成工作区复跑CR-153检查60/60及`tsc --noEmit`通过。实际交互、成对视觉及UI-SCROLL-001继续未验证；正式源码本次未再改动。

## 7. 未决项、假设与变更记录

| 编号 | 内容 | 状态 |
| --- | --- | --- |
| A-073-01 | 需求页签区是否与工具栏合并为单行 | 交由设计稿确定（UI-CR073 §2.2 采两行：页签 28px + 工具栏 40px，与现状高度一致，避免正文可视高度变化） |
| A-073-02 | 设计页目录开关落点 | 取「顶部文档操作区」为默认 |
| A-073-03 | 导图编辑面板是否复用 `NodeFields` | 采用复用，保证校验规则单一来源 |
| A-073-04 | 需求树/目录关闭后的恢复入口 | 采用「标题行开关 + 顶部兜底按钮」 |
| 变更 | 2026-11-24 建立 | — |

## BUG-060：需求导图平移与 Ctrl 滚轮缩放修复工作包

- **工作层级／授权**：正式软件修复；用户 2026-12-22 明确回复「授权修复」，范围仅 [BUG-060](../PRD/BUG-060-需求导图平移与Ctrl滚轮缩放不可用.md) AC-BUG060-01～04。唯一执行身份 `projectId=AI_Delelovelop`、`featureId=FEAT-001`、`storyId=STORY-096`；不扩大到 FEAT-003 其它需求，不发布、不替换便携版。
- **设计准入**：复用已确认 [UI-CR073-r1 SC-073-06](../UI/文档/UI-CR073-项目管理与需求工作区修正.md)（设计文件 SHA-256 `222372257F5868E3256FA25D6F3F1C050E7616F8A5096C068B52106E87F47A82`）；仅修实现，不改变既有抓手、空白拖动、50%～180%、10% 步进及 Ctrl／⌘ 指针锚定交互。已核对当前设计资源并确认无需改可视稿。CR-073 §3.7 与 STORY-096 AC-07 原先写“画布中心”为锚点，与 UI 稿的“以指针为锚点”冲突；本次对齐为指针锚点，更新需求／Story，而非改设计。
- **基线与工作区保护**：基线 `HEAD=a34348ddab438dff4f7c472e6d6f96c539ec9160`。实现开始前 `RequirementMindmapPane.tsx` SHA-256 `0FD8EDE00BE2A0271B42091A5ACE7F8D12DE06EAEED86AA00F8B13275C9A4167`；`projects.css` SHA-256 `06BF8FF671B176454B87FCA79A194602F3384C99E15C2266A16A263D52BD4EDA`。这两个源码目标当时无工作区差异；仓库其它大量已修改／未跟踪文件属于既有工作，不触碰、不清理、不回退。
- **调查得到的代码缺口**：现实现仅调节 `.req-map-scroll.scrollLeft/scrollTop`，当导图内容未溢出容器时该值无法变化，空白拖动表现为无效；缩放只改变 `.req-map-scaled` 的宽高，内部节点／连线未做等比缩放，故图上没有视觉缩放。现有 `onCanvasWheel` 还依赖 React 委托 wheel 事件执行 `preventDefault`，需改为对画布注册明确 `{ passive: false }` 的原生监听，确保组合滚轮不触发页面缩放。
- **最小方案**：在 `.req-map-inner` 以左上为 transform origin 等比缩放图形，同时与缩放后虚拟宽高同步；用持久的局部平移偏移（translate）而非只改滚动位置，使内容未溢出时仍可平移；Ctrl／⌘ wheel 原生非被动监听下计算指针对应的图形坐标并更新 pan offset，保持指针锚定；普通滚轮继续原生滚动；重置／适应窗口清空平移偏移；目录定位计入缩放和平移坐标。保留 4px 点击阈值、节点／折叠／编辑控件命中排除和原有滚动行为。
- **义务清单**：`R-BUG060-01` 空白区域实拖位移、点击阈值与不误选；`R-BUG060-02` 50%／100%／180%边界、10%步进、指针锚点和浏览器默认缩放被阻止；`R-BUG060-03` 节点、折叠点、面板、普通滚轮及模式切换回归；`R-BUG060-04 UI-SCROLL-001` 采用 UI-CR049-v1，涉及 `.req-map-scroll`、`.req-map-outline`、`.req-map-detail-scroll`，验证初始隐藏、真实滚动、连续滚动、停止 700ms 隐藏、父子隔离及编辑输入保持；`R-BUG060-05` 同视口／主题／夹具设计和软件成对截图，逐项目视说明差异。构建通过不能替代动态和视觉证据。
- **允许修改范围**：`src/modules/projects/RequirementMindmapPane.tsx`、必要的 `src/modules/projects/projects.css`、本 Story / BUG-060 / 本 LLD，以及本缺陷专属验证脚本与证据。禁止改 `RequirementsReading.tsx`、共享滚动实现、其它 Feature、依赖、IPC、持久数据和发布物，除非验证发现必须扩大时先回到需求／设计决策。
- **验证计划**：先运行定向脚本，使用实际浏览器 pointer/wheel 或 DOM 事件行为检测在内容溢出与未溢出时均可平移、图节点几何真实缩放、Ctrl 默认动作被阻止且锚点稳定；再做视口／主题下 UI 成对目视和 UI-SCROLL-001 动态记录；执行 `npm run build`。ego-browser 不可用时不得伪称真实桌面验收，说明采用的本地 Chromium／隔离方式及未验证范围。
- **初始验证状态**：CR-073 现存 `verify-cr073-software.mjs` 只以 scroll offsets / 百分比文本检查交互，不能证明未溢出时平移或图本身等比变换；旧脚本以合成事件测试且会改写截图，未经调整不直接作为 BUG-060 的充分证据。此前 `ego-browser` 命令未在环境 PATH 上，UI Skills registry 请求失败（网络不可用）；需使用不干扰用户浏览器的本地隔离验证方式。
- **验证结果**：`src/modules/projects/RequirementMindmapPane.tsx` 最终 SHA-256 `8AB395C98BEE6090B45C53818DEE92EF2B44532175DB91DF4CDE87B86FF3844C`；`UI-CR049-v1` 规范 SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`。`node scripts/verify-bug060-software.mjs` 在 Chrome 159／1440×900 下 15 项通过：含 50% 无溢出时真实 CDP 鼠标平移、3px 阈值、Ctrl wheel scale 与锚点、50／180 边界、普通滚轮、节点点击、重置及 UI-SCROLL-001 初始隐藏／滚动显示／700ms 隐藏。`npm run build` 通过（tsc + Vite 2333 modules，13.71s）。详细限制见 [REPORT-BUG060](../Test/REPORT-BUG060-需求导图平移缩放修复验证.md)：Tauri/WebView2、深色／窄屏、编辑面板嵌套滚动及同数据成对视觉仍未验；BUG-060 保持部分验证、待桌面补验／用户验收。
