# LLD-CR066：需求思维导图与阅读视图实现

- 关联需求：[CR-066](../PRD/CR-066-需求思维导图与阅读视图重构.md)；归属 [FEAT-003](../Plan/Feature/FEAT-003-需求维护与交付验收.md)／[STORY-010](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr-066需求思维导图与阅读视图重构)；设计：[UI-CR066-v2](../UI/文档/UI-CR066-需求思维导图与阅读视图.md)。
- 数据库：本轮**无数据结构变更**。需求正文、编号、父子关系沿用既有 Markdown 文件权威与 `requirement_index` 派生索引，DB 不适用。

> **CR-187／CR-188／CR-189 实现状态（2026-12-24，已授权编码，验证中）**：原 r2 的模型“Vision 子分支”、导图左侧目录和节点元数据详情已由 [CR-187](../PRD/CR-187-需求导图节点详情与模型特性关联.md)、[CR-188](../PRD/CR-188-需求导图折叠自动定位与去除目录.md)、[CR-189](../PRD/CR-189-导图模型灯笼悬挂与未关联模型折叠.md)、[UI-CR066-v3.2 §7～§9](../UI/文档/UI-CR066-需求思维导图与阅读视图.md#9-cr-189模型灯笼纵向悬挂与未关联模型折叠展开2026-12-24) 取代。用户 2026-12-23 明确“授权编码实现四项（推荐）”后，正式前端先按 §3.3、§3.4 实现并通过 CR-187/188 隔离预览验证 29/29；2026-12-24 用户进一步要求模型像挂灯笼一样竖着挂在 Feature 下方、未关联模型改为顶部按钮展开底部整齐网格，已按 §3.5 同步原型（15/15）与正式前端（`npm run build` 通过，`verify-cr189-software` 36/36）。真实 Tauri／WebView2、真实项目源与用户验收未执行。

> **CR-216（2026-12-29）模型数据库化增补**：本文件 §2/§3 中模型来自 `docs/DB` 文件、解析 Feature 文档 DB 编号、模型详情为源 Markdown 的实现说明由 [LLD-CR216](LLD-CR216-数据库设计模型迁移实现方案.md) 取代：模型存应用 SQLite `design_model` 族表（一表一模型，标题中文名（表名），`design_model_list` 只读），Feature 关联存 `design_model_feature`；导图/详情/设计页/逆向写入同步改为数据库口径（`requirementModels.ts`、`RequirementMindmapPane.tsx`、`RequirementsReading.tsx`、`Workspace.tsx`、`reverse_template.rs`、`templates.ts`）。灯笼几何、折叠、未关联网格、正文/AC 详情与 UI-SCROLL 规则沿用；历史记录保留追溯。

## 1. 当前实现与受影响模块

改动前（CR-045 遗留）：需求工作区三种阅读方式共用一个正文容器，导图是「上方 44% 高的 `.req-map-area` 树形列表 + 下方正文」的拼接；导图节点是 `ul/li` 树，没有连线、没有目录、没有悬浮详情，也没有页内新增；「愿景」中文命名；预览与导图模式下都并排需求树；顶部工具栏重复提供「全文预览／思维导图」按钮；预览正文所有实体一律 H1，目录没有父子层级。

| 模块 | 文件 | 改动 |
| --- | --- | --- |
| 导图几何 | `src/modules/projects/requirementMindmap.ts`（新增） | 层级布局、贝塞尔连线、节点宽度估算、层级标签、子级收集 |
| 导图面板 | `src/modules/projects/RequirementMindmapPane.tsx`（新增） | 画布、节点、连线 SVG、导图目录、右侧悬浮详情、页内新增、缩放折叠 |
| 阅读容器 | `src/modules/projects/RequirementsReading.tsx` | 三种方式分离、Vision 命名、顶部去重、目录折叠、预览分级 |
| 样式 | `src/modules/projects/projects.css` | 导图区、节点、连线、详情框、导图目录、目录折叠、窄屏回落 |
| 设计资源 | `docs/UI/workbench-v4/requirements-mindmap.js`、`requirements-workspace.js`、`requirements-workspace.css`、`data.js` | 同构实现与夹具 |

## 2. 选定方案

### 2.1 导图几何（`requirementMindmap.ts`）

- **数据源**：`ReadingSource[]`（含完整源清单）→ `MindmapSourceNode { id, kind, parentId, title }`。`id` 取 `entityId`，缺失时回落到 `source.key`。
- **层级**：`Vision → Epic → Feature → Story/Bug`。`mindmapChildren(node)` 取 `parentId === node.id` 的直接子项；Vision 额外收纳 `parentId` 为空的条目，避免丢失需求。
- **布局**（`layoutMindmap`）：递归 `place(node, depth, x)`。父节点宽度由 `mindmapNodeWidth(title)` 估算（中文 13px／西文 7px，另加 66px 内边距与 72px 三枚图标位，夹在 200～320px）。子节点横向偏移 `父宽 + 58px`；纵向依次排开（间距 16px），父节点 y 取首末子节点中点居中。节点高度固定 46px。
- **连线**：`mindmapEdgePath(from, to)` 生成 `M x1 y1 C … x2 y2` 三次贝塞尔，控制点水平外推 `max(24, Δx/2)`。
- **关系缺失**：`broken = kind !== "vision" && !!parentId && !集合中有 parentId`，渲染为虚线红框，不丢弃。

### 2.2 导图面板（`RequirementMindmapPane.tsx`）

- 画布用 `position:relative` 容器 ＋ 绝对定位节点 ＋ 同尺寸 `<svg>` 叠底层画连线；缩放通过外层 `.req-map-scaled` 的 `width/height` 乘以 zoom 实现（不用 CSS `zoom`，避免不同引擎下 offset 计算不一致），内层 `.req-map-inner` 保持原始尺寸。
- 目录与画布共用 `mindmapChildren` 与同一 `collapsed` 集合，保证两者层级永远一致。
- 目录点击定位：按 `target.offsetLeft * zoom` 换算后 `scrollTo` 到画布中心。
- 详情框为 `position:absolute; right:0; top:0; bottom:0`，覆盖在画布右侧（悬浮语义），窄屏时改为底部覆盖。
- 新增：节点上按类型给出可新增的下级类型（`MINDMAP_CHILD_KIND`），点击调用既有的 `onAddChild(node)`（与需求树「更多操作 → 新增特性／用户故事」同一条链路），成功后整体重载。

### 2.3 阅读容器（`RequirementsReading.tsx`）

- `isMap` / `isPreview` / `showTree = !isMap && !isPreview` 决定导航组成：文档＝需求树＋本页目录；预览＝无左树＋全文目录；导图＝导图目录（由面板自带）＋无右侧目录。
- 顶部工具栏移除「全文预览」「思维导图」按钮，只保留说明文字与当前文档操作。
- 预览分级：`PREVIEW_HEADING = { vision: "h2", epic: "h3", feature: "h4", story: "h5", bug: "h5", file: "h2" }`；文档方式仍用 H1。`ReadingHtml` 增加 `baseLevel` 参数，源文件内的 H1 相对实体标题下沉一级，保证不与实体标题同级。
- 目录折叠：`tocCollapsed: Set<string>` 存被折叠标题 id；`tocVisible` 用「隐藏层级」扫描过滤——处于折叠父级之下且层级更深的后续条目隐藏，遇同级或更高级条目恢复；`tocHasKids` 判定是否有下级，决定是否显示折叠按钮。

## 3. 关键取舍

| 取舍 | 选择 | 理由 |
| --- | --- | --- |
| 缩放实现 | 外层尺寸乘算 + 内层固定尺寸 | CSS `zoom` 在不同引擎下 `offsetLeft` 语义不一致，会破坏目录定位；乘算方式可精确换算滚动位置 |
| 连线绘制 | SVG 叠层 | 与节点同坐标系，缩放时无需重算路径；`pointer-events:none` 不挡节点点击 |
| 导图与文档容器关系 | 导图区作为 `.req-workspace` 直接子元素，正文容器 `hidden` | 保证画布占满剩余高度（页签条与工具栏移入导图区内部），避免旧「上导图下正文」残留 |
| 详情框位置 | 覆盖式悬浮（absolute）而非并排 | 用户明确要求「悬浮框」；并排会永久占用 320px 画布宽度 |
| 新增范围 | 只允许一级下级（Vision→Epic→Feature→Story） | 与 CR-045 既有新建规则一致，避免跨级新增破坏层级 |
| 预览是否保留需求树 | 移除 | 用户明确「不同的菜单」，各自独立导航；预览由右侧全文目录承担定位 |
| 目录折叠的数据源 | 复用渲染后的标题层级 | 预览分级修好后目录天然有父子层级，不需要另建目录树数据结构 |

## 3.1 r2 增补（2026-11-23 同日追加三点）

### 3.1.1 折叠控件移到连线连接处

| 项 | 做法 |
| --- | --- |
| 位置 | 折叠按钮是父节点右边缘的独立控件（`left = node.x + node.width`, `top = node.y + node.height/2`，18px 圆形，`margin:-9px` 居中于连线起点） |
| 显隐 | 基础规则 `opacity:0; pointer-events:none`；`.req-map-inner:hover` 时显示；已折叠分支（`aria-expanded="false"`）常驻可见 |
| 节点卡片 | 只保留「新增下级」「在文档中打开」（模型节点为「打开模型文档」），不再有折叠按钮，避免图标重叠 |

节点卡片不再承载折叠动作后，`mindmapNodeWidth` 的图标位从 72px 调整为 50px（两个图标）。

### 3.1.2 预览四级全量与四级目录

- 正文分级：`PREVIEW_HEADING = { vision:"h2", epic:"h3", feature:"h4", story:"h5", bug:"h5", file:"h2" }`，`ReadingHtml` 增加 `baseLevel` 使源文件内 H1 相对实体标题下沉一级。
- 目录主体由**实体树**生成（`previewOutline`），不再是正文标题序列：Vision→Epic→Feature→Story 四级，模型作为项目级分支列在末尾；每项带 `hasKids` 标记，折叠状态按实体 id 存在 `tocCollapsed`。
- 文档方式仍用 `toc`（正文标题层级）与本页目录。

### 3.1.3 模型融入

- 新增 `src/modules/projects/requirementModels.ts`：`readDesignModels(rootUri)` 读 `docs/DB/*.md`（`fsListTree` 深度 20，与设计工作区一致），从首行标题 `# DB-xxx：标题` 解析稳定身份；读不到时用路径占位并标注未读取，不伪造标题。
- 导图：模型作为 `kind:"model"` 的节点加入集合，`mindmapChildren` 在 Vision 下额外收纳模型（项目级独立分支），与 Vision 之间画**虚线**关联边（`MindmapEdge.dashed`），节点用虚线边框。
- 预览：正文末尾追加「数据库／领域设计模型」段落，逐个列出标题、编号与源文件，并提供跳转到「设计 → 数据库」页签的入口（`Workspace.tsx` 的 `designFocus` ＋ `DesignPane.focus`）。
- 模型不是 Story 的第二父项，也不按名称猜需求关联；无 `docs/DB/` 时列表为空。

## 3.3 CR-187：节点正文详情与模型附属关联（2026-12-22，仅设计方案）

- **需求节点详情**：默认只读。节点点选时加载被选源的实际正文；Story/Bug 同步呈现完整 AC。状态/负责人/来源等结构元数据弱化置于正文之外。单击“编辑”才转入现有编辑表单，保存/取消复用既有路径；切换节点清除上一源内容。空正文、源缺失、读取失败保持不同状态。
- **模型正文**：`docs/DB/` 文档仍是唯一模型内容来源，节点详情渲染源中已有表/实体、字段、类型、约束、关系与正文；源未提供则明确标注，禁止从模型标题合成。模型视图只读，表格宽度约束在详情容器内，超宽局部滚动。
- **模型关系图投影**：需求 parent 链仍仅表示 Epic→Feature→Story。对有明确 Feature—模型关系的每一对，在该 Feature 的直接图节点集合中生成一个 `model-link` 展示投影，按 Story 兄弟节点布局，通过虚线关系边指向稳定模型源身份；不写入 `ReadingSource.parentId`、不参与需求层级/统计/目录。多个 Feature 可各生成关系投影，但共同指向同一模型源。未关联模型收纳在项目级“未关联模型”。
- **关联数据来源已确认**：2026-12-22 用户选择“Feature 文档列模型编号”。正式实现只从 Feature Markdown 文档显式声明的 DB-xxx 编号构建 Feature—Model 关系；一个 Feature 可列多个编号，一个 DB 模型可被多个 Feature 引用。不从模型文档反向猜 Feature，不按名称/关键词推断；无效/不存在目标保留为待核对信息。只读投影和解析约定不新增数据库表；原型 `featureIds` 仅为合成夹具。
- **实施顺序与验证**：关联来源已确认；2026-12-23 用户明确“授权编码实现四项（推荐）”后已与 CR-188 同批实现。实际实现：`requirementModels.ts` 保留模型源 Markdown 正文并提供 `declaredModelIds` 只读解析 Feature 文档显式 DB 编号（去掉代码围栏、Markdown 链接目标与 URL 后匹配 `DB-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*`）；`requirementMindmap.ts` 按编号生成 `MODEL-LINK:<featureId>:<modelId>` 附属投影（`relationFeatureId` 与模型源身份分开，缺模型文档标 `missingModel`），不再把模型挂为项目级树分支；`RequirementsReading.tsx` 在地图模式读取 Feature 源文档、向面板提供同源读取状态；`RequirementMindmapPane.tsx` 渲染源正文/AC 详情与默认只读→「编辑」表单切换、模型源 Markdown（表格自动包本地横滚容器）及未关联模型独立区域，`projects.css` 增加对应样式。原型设计验证 27/27（[REPORT-CR187-CR188 设计](../Test/REPORT-CR187-CR188-设计验证.md)）；正式软件 `npm run build` 通过、隔离预览 29/29（[软件实现验证报告](../Test/REPORT-CR187-CR188-软件实现验证.md)），覆盖多 Feature 共享同一模型源、Feature/Story 详情、模型表字段、未关联无表提示、编辑/取消、折叠定位、UI-SCROLL-001 700ms 及窄屏；真实项目源缺源/空正文/读取错误与 Tauri／WebView2 尚未验证。

## 3.4 CR-188：折叠自动定位与去除导图目录（2026-12-23，实现验证中）

- 关联需求：[CR-188](../PRD/CR-188-需求导图折叠自动定位与去除目录.md)、[STORY-010 AC-45～46](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr-188需求导图折叠自动定位与去除目录2026-12-23)、[UI-CR066-v3.1 §8](../UI/文档/UI-CR066-需求思维导图与阅读视图.md#8-cr-188折叠自动定位与去除导图目录2026-12-23仅需求设计)。
- 状态：**2026-12-23 用户明确“授权编码实现四项（推荐）”后已按本节方案实现到正式前端，`npm run build`（含 `tsc --noEmit`）通过，隔离生产预览软件验证 29/29；真实 Tauri／WebView2、真实项目源与用户验收未执行（验证中／待验收）。**
- 实现前软件事实（已修复）：`RequirementMindmapPane.tsx` 曾渲染 `<aside className="req-map-outline-pane req-tree-pane">` 导图目录与 `outline` memo；`RequirementsReading.tsx` 的 `setMapCollapsed` 仅更新集合、布局重排后不定位目标节点；`panOffset` 与画布滚动位置保持折叠前旧值；`selectedVisible` 仅控制详情是否渲染、`mapSelected` 状态未清除；节点详情为元数据 + 编辑入口摘要；模型由 `requirementMindmap.ts` 作为项目级独立分支挂在 Vision 下。
- 已实现修改点：
  1. **去除导图目录**：已删除 `RequirementMindmapPane.tsx` 的导图 `outline` memo、`<aside className="req-map-outline-pane req-tree-pane">` 及 `.req-map-outline*`／`.req-map-outline-pane` 样式（含 720px 窄屏规则）；`RequirementsReading.tsx` 导图模式不渲染需求树；`.req-body > .req-map-area` 直接占满左侧轨道之后全宽，右侧 320px 详情仍为 `position:absolute` 覆盖浮层，窄屏 `@media (max-width: 720px)` 回落底部。文档模式需求树、预览模式全文目录保持。
  2. **折叠／展开自动定位**：`RequirementMindmapPane` 新增统一 `toggleFold(id)`：先将 `panOffset` 重置为 `{x:0,y:0}`，设置 `locate` 为被操作节点（`__all__` 为根节点 `rootId`），再调用父级 `onToggleFold`；布局按新 `collapsed` 重算后，`locate` effect 用目标节点 `offsetLeft/offsetTop/offsetWidth/offsetHeight`、`zoom`、已清零的 `panOffset` 与画布 `clientWidth/clientHeight` 计算 `scrollTo` 使目标完整可见并尽量居中，同步 `scrollRef`；折叠根节点后若旧滚动/平移使根节点不可见会被重新定位回视口且无空白。`selectedId` 不在新布局节点（含模型关联节点）且不属于未关联模型时调用 `onCloseDetail()` 清除 `mapSelected` 并关闭详情；展开不恢复已清除选区。BUG-060 的拖动阈值、平移、Ctrl/⌘ 滚轮缩放锚点、重置与适应窗口行为保持（软件验证含平移 `[-280,-200]` 后折叠复位与重置 `[1,0,0]`）。
  3. **CR-187 同批实现**：需求节点详情与「需求→文档」同源：`RequirementsReading` 的 `mapSelectedSource` 触发原 `load` 读取链并把 `reads[key]` 传给面板；详情状态区分加载中、读取失败（含重试）、空正文与渲染错误；Story/Bug 从正文 `## 验收标准` 小节解析 AC 条目并在正文外单独渲染，正文移除重复小节；元数据置于正文之后；默认只读，「编辑」才进入既有 `NodeEditorPanel`，取消回到详情。模型详情用 `readDesignModels` 保留的完整源 Markdown，移除首个 H1 后经 `renderMarkdown(...,{restrictResources:true})` 渲染，`table` 自动包装 `.req-model-table-scroll` 局部横滚（无表格时明确说明源文档未提供表格形式的表／实体结构），保留「打开模型文档」。模型关联投影按 Feature 源文档显式 DB 编号生成 `MODEL-LINK:<featureId>:<modelId>`，与 Story 同列于 Feature 右侧、虚线连接；`MODEL-LINK` 内部 id 与模型源 `DesignModel.id` 分开，多 Feature 共享同一模型源；未关联模型集中在画布下方 `.req-map-unlinked` 区域并可打开只读模型详情；缺失模型文档显示「未找到模型文档（待核对）」，不按名称猜测。未修改需求 `parentId`、编号、统计或数据库持久化。
  4. **已执行验证**：`npm run build`（`tsc --noEmit` + Vite build）通过；`node scripts/verify-cr187-cr188-software.mjs` **29/29**（1440×900 与 700×820 窄屏、Edge 159 headless、`?preview=design` 内存夹具）；`scripts/verify-cr066-project-root.mjs` 45/45、`scripts/verify-bug023-models.mjs` 6/6 通过；设计与软件截图见 [软件实现验证报告](../Test/REPORT-CR187-CR188-软件实现验证.md)。未执行：真实 Tauri／WebView2、真实项目 `docs/DB` 与 Feature 源解析、空正文/缺源/读取错误异常态、真实原生滚动与用户验收；发布/便携版替换不在授权范围。
- 数据库：不适用；无持久化结构、索引、迁移或协议变更。Feature—模型关系为只读投影（来源为 Feature Markdown 显式 DB 编号），模型正文来自现有 `docs/DB/` 文档。
- 未决项：`declaredModelIds` 采用去掉代码围栏、Markdown 链接目标与 URL 后的显式 `DB-…` 编号匹配；真实项目文档中若有其他语义的 DB 编号提及也会形成待核对关联，需在真实项目读取后复核；本轮未实测真实项目解析。

## 3.5 CR-189：灯笼悬挂与未关联模型折叠网格（2026-12-24）

- 关联需求：[STORY-010 AC-47／48（修订 AC-42／43）](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr-189模型灯笼纵向悬挂与未关联模型折叠展开2026-12-24)、[CR-189](../PRD/CR-189-导图模型灯笼悬挂与未关联模型折叠.md)、[UI-CR066-v3.2 §9](../UI/文档/UI-CR066-需求思维导图与阅读视图.md#9-cr-189模型灯笼纵向悬挂与未关联模型折叠展开2026-12-24)。
- 状态：2026-12-24 用户反馈直接驱动，沿用 2026-12-23 同一 STORY-010 授权范围；先更新原型（`verify-cr189-design` **15/15**）再同步正式前端。`npm run build`（`tsc --noEmit` + Vite）通过，`node scripts/verify-cr189-software.mjs` **36/36**（含 CR-187/188 回归），报告见 [REPORT-CR189](../Test/REPORT-CR189-灯笼悬挂与未关联折叠验证.md)。真实 Tauri／WebView2、真实项目源异常态与用户验收未执行；未发布、未替换便携版。
- **灯笼布局实现**（`src/modules/projects/requirementMindmap.ts`）：
  - 新增 `MINDMAP_LANTERN_HEIGHT=34`、`MINDMAP_LANTERN_GAP=12`、`MINDMAP_LANTERN_START_GAP=22`、`MINDMAP_LANTERN_MAX_WIDTH=220` 与节点／边 `lantern` 标记。
  - `MindmapChildIndex` 新增 `lanterns: Map<featureId, MindmapSourceNode[]>`；`buildMindmapChildIndex` 将有 `relationFeatureId` 的模型节点收进 `lanterns` 并跳过 `direct`／`orphans`，不再作为 Story 同级子项；`mindmapChildren` 的项目／Vision 根兜底跳过悬挂灯笼，避免被当作断链需求挂根；`mindmapFoldableIds` 将拥有灯笼的 Feature 标为可折叠。
  - `layoutMindmap` 仍按需求子项布局 Story 列；在放置 Feature 后，若未折叠，则将其 `lanterns` 按 Feature 文档显式顺序放在 Feature 正下方：宽 `min(Feature宽,220)` 居中、高 34、首项距 Feature 底边 22、后续间距 12；每条关系生成 `MindmapEdge {dashed:true, lantern:true}`，路径由 `mindmapLanternEdgePath` 计算为 Feature 底边中心到灯笼顶边中心的竖线。若悬挂栈底 `+ MINDMAP_V_GAP` 超过全局 `cursor`，推进 `cursor`，为后续节点预留纵向空间并计入整图高度。折叠 Feature 时其 Story 子树与灯笼均不放置，展开恢复。
- **未关联面板实现**（`RequirementMindmapPane.tsx`、`projects.css`）：
  - 新增本地状态 `unlinkedOpen`（默认 `false`）与 `showUnlinked = featureModelIds !== undefined && unlinkedModels.length > 0`；工具栏在「全部展开」右侧渲染 `.req-map-unlinked-toggle` 按钮（数据库图标 + 「未关联模型」 + `.req-map-count` 数量徽标，`aria-expanded` 与 `.on` 展开态）。无未关联模型时按钮与面板均不渲染。
  - 默认不渲染 `.req-map-unlinked`；展开时渲染 `#req-map-unlinked-panel` 与 `.req-map-unlinked-grid`，卡片为 `.req-map-unlinked-item`（`data-model-id`，点击 `onSelect(model.id)` 打开只读模型详情并在选中时 `.on`）。点击按钮收起时，若 `selectedUnlinked` 存在则调用 `onCloseDetail()` 清除选中并关闭详情。
  - CSS：`.req-map-node.lantern` 圆角虚线卡片、`overflow:visible`、顶部 `::before` 8px 圆形挂环；`.req-map-edges path.lantern` 青绿 3-3 竖向虚线；工具栏按钮及数量徽标；底部 `.req-map-unlinked-grid` 使用 `display:grid; grid-template-columns:repeat(auto-fill,minmax(180px,1fr)); gap:8px; max-height:160px; overflow:auto;`，卡片 `width:100%; height:38px`，图标/编号/标题单行省略。
- **夹具与验证**：`src/smoke/design-preview.ts` 与 `docs/UI/workbench-v4/data.js` 为 PRJ-1042 增加无关联的 `DB-004`／`DB-005` 合成模型（无表结构正文），使网格展示多卡片排列；原型脚本 `scripts/verify-cr189-design.mjs` 15/15；软件脚本 `scripts/verify-cr189-software.mjs` 36/36（灯笼几何、竖向虚线、零重叠、Feature 折叠联动、未关联默认隐藏/按钮/4 卡等宽等高网格/详情/收起清理、CR-187/188 详情与折叠定位、UI-SCROLL-001 三态、700px 窄屏、文档/预览目录、打开模型文档）。旧 `verify-cr187-cr188-*.mjs` 中“模型与 Story 同列／未关联始终显示”断言已被本轮取代，保留为历史证据。

## 3.2 r3：无真实 Vision 时项目根节点回退

- 仅当需求源中没有真实 `kind=vision` 时，`RequirementsReading` 创建不写入业务源的 `displayRoot` 投影：标题取 `project.name`，正文由项目根目录文件清单查找 `README.md` 并读取；README 不存在时以空正文呈现，读取权限或 IO 错误仍展示为读取错误，不伪装成文件缺失。
- 展示投影使用内部 `kind=project`，仅在当前展示集合中将 Epic 归入项目根节点；不修改源节点 `parentId`、需求树数据或磁盘文件。导图另行保留无父或缺父的非 Epic 项，并保留缺父标记，避免静默丢失。模型仍保持项目级独立分支。真实 Vision 存在时不创建该投影，沿用既有 Vision 展示。
- 全文预览及目录将项目根节点作为 H2／第一级；Epic／Feature／Story 仍依次下沉一层。文档树与导图均可显示项目名根节点；非真实根节点不显示生成的 ID、状态、来源路径或编辑／派发入口。导图保留项目名到未挂父 Epic 的展示连线。
- UI-SCROLL-001 适用区域仍是需求树、正文／README 预览、全文目录与导图画布；本次不改滚动容器、布局宽度或共享滚动条计时机制。按规范沿用 UI-CR049-v1，正式动态滚动对照仍需单独核验。
- 数据设计：无持久化字段、无 DB 变更；README 为项目现有源文件，只读访问。
- 本会话执行身份：`projectId=a387421a-3117-4522-bc4c-9c2c059fdb4c`、`featureId=FEAT-003`、`STORY-010/AC-39`；Git 基线 `main@5f305b0bc8d7d4d41a3834898931f865f2da88e8` 加既有未提交工作区。本次只改上述阅读／投影／导图文件、配套设计、测试脚本及文档；不改后端、依赖、业务存储、其他 Feature 或便携安装版。CR-153 其他会话在同一组件中的 bodyOnly 与 toolbar 派发差异保护。
- 义务清单：`R3-01` AC-39 的真实 Vision 优先、项目根标题、README 存在／缺失／读取失败，以 `scripts/verify-cr066-project-root.mjs` 验证；`R3-02` 阅读／预览／目录／导图一致且源对象不写入，以同脚本和后续交互对照验证；`R3-03` UI-CR066-v2 可视设计与软件同条件对照，未验证；`R3-04` UI-SCROLL-001／UI-CR049-v1 的初始隐藏、实际滚动、连续滚动、停止 700ms 隐藏、嵌套隔离及正文/编辑状态保持，适用于需求树／README／预览／目录／导图，沿用 `src/components/scrollbar.ts`，本轮动态视觉未验证。不得以构建或纯逻辑通过替代 R3-03/04。
- 实际流程缺口：原型资源与书面设计已更新，但进入软件修改前未完成可视核验／覆盖准入及总览登记；后续尝试受浏览器点击超时与截图不可用阻塞。本增量不满足完整 UI 准入与视觉验收门槛，不记为完成；需补齐可视核验后复检实现。
- 2026-12-17 续验：专用打开文档统一切阅读方式；原型排序／折叠／目录共用展示父关系，布局使用副本。导图按完整源关系而非折叠可见性分析可达；对不可达分量先沿父链找到代表，再向下标记分量，单代表挂根并标 broken，不改源关系。覆盖缺父、可达／不可达循环、后代先出现及正常折叠，45 项专项和 60 项 CR-153 回归通过；浏览器仍点击超时／截图不可用，R3-03/04 保持未验证。

## 3.6 2026-12-26 模型关联解析修复（CR-187 修订）

- 关联需求：[CR-187](../PRD/CR-187-需求导图节点详情与模型特性关联.md) 2026-12-26 修订、[STORY-010 AC-49](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr-187-模型关联解析修复2026-12-26)。
- 触发与授权：用户 2026-12-26 反馈「产生的导图中为什么模型没有挂在特性下面」并指令「修复一下，会不会是反复执行流程导致的」。核实与反复执行流程无关：挂接关系只由当前 Feature 源文档的编号解析决定，`declaredModelIds` 为纯函数、`readDesignModels` 在途请求完成后即清除、模型与编号每次从磁盘重读，没有跨次累加或被流程改写的状态。直接修复授权来自该指令；本次只改关联解析，不改 UI 布局、需求层级或持久化。
- 修复前的解析缺口（三处都在只读投影层）：
  1. `declaredModelIds` 用 `\]\([^)]*\)` 剥掉了 Markdown 链接目标，而本仓 Feature 文档绝大多数把模型写成 `[DB](../../DB/DB-CR174-xxx.md)`／`[数据](../DB/DB-CR078-xxx.md)`，`DB-编号` 只在链接地址里，导致 68 个 Feature 只有 13 个、65 篇模型只有 10 篇能挂上，其余 55 个进入未关联面板。
  2. `parseModelTitle` 要求 `DB-编号：标题` 带冒号；`# DB-CR130 新会话默认值数据契约`、`# DB-CR133 …`、`# DB-CR136 / FEAT-031：…` 会退化成文件名派生 id（尾部带 `--`），与 Feature 写的编号无法匹配。
  3. `modelById` 以模型编号为键，`DB-CR032`（逆向分片检查点／同步基线与语义追踪）与 `DB-CR107-FEAT020`（产物证据绑定／阶段证据计划）两组同编号文档后者覆盖前者；`DB-CR088-知识库链接索引.md` 标题编号是 `DB-CR086`，Feature 按文件名写 `DB-CR088` 也匹配不上。
- 选定方案（实现位置）：
  - `src/modules/projects/requirementModels.ts`：`declaredModelIds` 仅剔除代码围栏与 http(s) URL，保留正文、标题、链接文字和链接目标中的 `DB-编号`；`parseModelTitle` 识别以 `DB-编号` 开头的标题（编号后可为结尾／空白／冒号／顿号／斜杠）并清理分隔符；`DesignModel` 增加 `aliasIds`（文件名携带的其它 DB 编号）；新增 `resolveDeclaredModels(models, declaredId)` 按精确编号或别名解析；`loadDesignModels` 对重名编号的后续文档给出 `编号#序号` 唯一 id 并把原编号记入 `aliasIds`。
  - `src/modules/projects/requirementMindmap.ts`：`mindmapSource` 用同一口径（模块保持只读、无运行时 import，供 vm 加载的 `verify-cr066-project-root` 直接运行）逐篇生成 `MODEL-LINK:<featureId>:<modelId>` 灯笼，命中多篇各生成一条；只有声明编号匹配不到任何模型文档时才生成 `missingModel` 待核对占位。
  - `src/modules/projects/RequirementMindmapPane.tsx`：`unlinkedModels` 改为按解析后的实际模型 id 判定已关联，避免别名或重名文档已悬挂仍出现在「未关联模型」。
- 验证：`npx tsc --noEmit`、`npm run build` 通过；新增 `node scripts/verify-requirement-model-links.mjs` **8/8**（链接目标／围栏／URL、冒号／无冒号／斜杠标题、文件名别名、重名多文档、投影与灯笼布局）；`verify-bug023-models.mjs` 6/6、`verify-cr066-project-root.mjs` 45/45、`verify-cr189-software.mjs` **36/36** 通过。本仓真实 `docs/` 模拟：65 篇模型文档（含 `DB-CR032#2`、`DB-CR107-FEAT020#2` 重名）、68 个 Feature 中 28 个挂灯笼共 59 条、关联 32 个模型、未关联 33 个（修复前 13 Feature／14 条／10 模型／55 未关联）。`verify-cr187-cr188-software.mjs` 是 CR-189 之前的老脚本（等待默认展开的未关联面板与 Story 同列断言），超时属既有历史脚本失配，不是本次回归依据。
- 未验与边界：真实 Tauri／WebView2、真实项目源界面操作与用户验收未执行；未重新打包或替换便携版。数据库：不适用（仍为只读投影，无持久化变更）。

## 4. 兼容性与风险

- **命名改动范围**：仅显示层。`kind` 取值仍是 `vision`，编号规则不变，后端协议不变。
- **预览正文的 DOM 层级变化**：实体标题由 H1 变为 H2～H5，依赖文档内锚点的链接仍按 id 定位，不受影响；`ReadingHtml` 的锚点重写逻辑不变。
- **导图在大项目下的性能**：节点数 = 需求条目数（当前项目 18 个）。布局为 O(n)，SVG 路径与节点同量级；未做虚拟化，若单项目超过千级条目需另评估。
- **Epic 归位**：源文件未声明 `parent` 的 Epic 依既有解析规则挂到项目 Vision 下。这是既有行为，CR-066 未改变，只在导图中显式呈现为 Vision→Epic 连线。

## 5. 实现步骤与验证

1. 先改可操作设计资源（`workbench-v4`）并跑设计断言（25 项）；
2. 再按稿实现正式软件（`requirementMindmap.ts` → `RequirementMindmapPane.tsx` → `RequirementsReading.tsx` → `projects.css`）；
3. `npm run build`（含 `tsc --noEmit`）通过；
4. 跑软件行为断言（27 项，含 UI-SCROLL-001 滚动条四帧与 700px 窄屏回落）；
5. 保存设计与软件的成对截图，实际结果见 [REPORT-CR066](../Test/REPORT-CR066-需求思维导图与阅读视图验证.md)。

## 6. 未决项与假设

- **假设**：导图「适应窗口」按画布可用区等比缩放，下限 40%（低于 50% 会导致节点不可读，故下限取 40%、上限 100%）。
- **未验证**：真实 Tauri 端到端（本次用 `?preview=design` 隔离夹具验证 React 组件行为）；深色主题下的导图配色；真实项目下 Epic 缺失 `parent` 时的归位显示。
- **后续**：CR-187／CR-188／CR-189 已获授权并实现正式前端，原型与隔离预览验证通过；真实 Tauri／WebView2、真实项目源解析、异常态与用户验收仍未完成，保持验证中／待验收。
