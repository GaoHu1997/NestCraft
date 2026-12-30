# LLD-CR208：逆向特性评分节点与需求树评分标记实现方案

- 关联：[CR-208](../PRD/CR-208-逆向特性评分节点与需求树评分标记.md)；[STORY-142 CR-208](../Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr208)、[STORY-170 CR-208](../Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr208)、[STORY-010 CR-208](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr208)。
- 状态：**已授权编码并实现（2026-12-28）· 隔离验证通过 · 待验收**；真实运行/桌面/DB 未验证，Rust 定向单测因本机 `0xC0000139` 未运行。实现与验证记录见[REPORT-CR208-软件实现验证](../Test/REPORT-CR208-软件实现验证.md)；本文保留为设计依据，实际落盘位置见该报告 §1。**2026-12-29 CR-217 增量（§7）：已授权编码并实现（隔离验证 59/59、待验收；见 §7.6 与 [REPORT-CR217-软件实现验证](../Test/REPORT-CR217-软件实现验证.md)）；评分标记位置、文档去评分与点击悬浮详情以 [UI-CR217-v1](../UI/文档/UI-CR217-需求树评分位置与悬浮详情设计.md) 为准。**
- 责任边界（编码时按 §7.2.1 分执行会话）：评分语义、台账写入与来源记录 → FEAT-005；评分节点与 reverse@7 模板 → FEAT-031；需求树标记展示 → FEAT-003。共享 DB 迁移在 FEAT-005 会话内完成，其他会话只读复用。

## 1. 当前实现与受影响模块

- 逆向默认模板 `reverse@6`：`src/modules/orchestration/templates.ts`（start → scan → 三域取证 → extract 自动对账写入 → prd/lld/db/ui 并行 → 汇聚 → end，13 节点）；运行器与登记回执在 `src-tauri/src/commands/orchestration/`。
- 需求树/导图展示：`requirementMindmap.ts`、`RequirementMindmapPane.tsx`（FEAT-003）；需求实体以 `docs/Plan/*.md` front matter 为源，`requirement_index` 为派生投影。
- 持久化：SQLite，表结构由 `src-tauri/src/db.rs` 迁移管理；`requirement_index` 可重建。

## 2. 选定方案

### 2.1 流程节点（FEAT-031）

- 模板版本化新增 `reverse@7`：完整复制 `reverse@6` 的节点、契约与自动对账行为，在 `join`（设计资料汇聚）之后、`end` 之前插入评分节点 `score`。`flowTemplate` 的默认版本从 6 升为 7；已保存的 reverse@6 及更早流程按其保存版本运行，不迁移。
- 节点类型沿用 `exec`，新增非阻断配置 `required: false`（或等效 `nonBlocking: true`）：运行器对该节点失败／超时／输出无效的处理从「运行失败」改为「记录评分未完成并继续」，不进入需求评审轮次语义，不占用修正额度，不重置预算；运行终态仍由原有规则判定。
- 评分节点提示词契约（新版本化）：输入为宿主封存的受管只读材料；输出仅 JSON：`{"scores":[{"featureId":"FEAT-…","semantics":0-100,"summary":"≤200字"}]}`，`featureId` 必须逐字引用登记回执中的 Feature ID；非法输出整批拒绝，不入台账。

### 2.2 评分语义与台账（FEAT-005）

- 宿主在评分节点输出校验后，为每个 Feature 计算三项分项并合成总分：
  - 可证性（确定性）：该 Feature 关联能力／AC 的 `evidenceRefs` 可解析且 `path` 属于本次冻结快照清单的比例，百分制。
  - 覆盖（确定性）：该 Feature 关联 surface 中覆盖账本 `covered` 的比例，百分制。
  - 语义（模型参考）：评分节点输出的 `semantics`，clamp 到 0–100。
  - 总分 `round(0.4×可证性 + 0.3×覆盖 + 0.3×语义)`，四舍五入整数；权重常量集中定义，不散落。
- 写入评分台账（[DB-CR208](../DB/DB-CR208-逆向特性评分台账数据设计.md)）：每 Feature 每次有效评分一行，含分项来源、模型、提示词版本、runId、时间、文档哈希；同一 run 重试以 `(runId, featureId)` 幂等去重，历史行保留。
- 来源台账：自动登记写入路径（现有 `register-requirements` / 对账落盘）在 create 或成功 update 后追加/更新来源行 `origin=ai-reverse`、写入 run、时间、写入时文档哈希；人工编辑路径不触碰该表。
- 评分与来源写入均不修改需求 Markdown、front matter、`requirement_index` 及任何需求状态；写失败只影响评分可用性，不影响登记回执。

### 2.3 需求树展示（FEAT-003）

- 新增只读查询（建议 `reverse_requirement_scores_list(projectId)`）：一次返回 `{entityId, origin, latest:{score,band,evidenceScore,coverageScore,semanticsScore,current:boolean,docHash,scoredAt,runId,scorerModel,provider,promptVersion}, history:[…]}`；`current` 由「最近一条 scored 且 documentHash 与当前 Feature 文档哈希一致」判定，当前哈希由现有需求源扫描的文档哈希提供。
- 前端在 Feature 节点行尾渲染标记（复用现有节点渲染管线，不新增层级）：`AI逆向 · 86`（分档色）、`AI逆向 · 未评分`、`AI逆向 · 评分已过期`、`已确认` 附加标。标记为按钮，点击／聚焦在右侧详情区（导图详情面板复用）展示分项、模型、时间、run、文档版本与历史评分列表；无任何写操作入口。
- 台账查询失败或为空时标记降级（未评分／不显示），不阻塞树加载；数据为合成夹具设计（[UI-CR208-v1](../UI/文档/UI-CR208-需求树逆向特性评分标记设计.md)）。

## 3. 复用机制与取舍

- 复用：冻结快照与覆盖账本（评分分项的确定性来源）、登记回执（Feature ID 与文档哈希）、requirement_index 文档哈希（current 判定）、导图详情面板与滚动机制（展示）、运行器节点执行与重试分类（非阻断语义）。
- 取舍：总分由宿主合成而非模型直出，保证公式可复现、分项可解释；语义分仅为参考项。评分不入需求文档，避免机器元数据污染人工正文，代价是台账与文档哈希需要联查判定过期。
- 不采用：「低于阈值自动覆盖」——与现行「不按模型置信度胜出」冲突；评分失败回填估算分——失败即未评分，不伪造。

## 4. 兼容性与安全

- reverse@1～6 保存流程行为不变；`requirement_index` 与需求扫描不感知评分表。
- 台账不随索引重建清空；实体删除后来源与评分历史保留（只读审计），删除的需求不自动恢复。
- 无凭证、无私密数据；评分输入仅限本次运行封存材料。评分结果可复现性依赖冻结快照与提示词版本登记。

## 5. 实现步骤与验证计划（编码授权后）

1. FEAT-005：DB 迁移（两张新表）+ 来源台账写入 + 评分合成与幂等写入 + 单测（公式、去重、哈希过期判定、非法输出拒绝）。
2. FEAT-031：reverse@7 模板 + 评分节点非阻断执行语义 + 定向回归（节点失败不改变终态、预算不重置、旧模板回归）。
3. FEAT-003：只读查询 + 树标记与详情面板 + 软件隔离验证（按 UI-CR208-v1 场景与 UI-SCROLL-001 动态）。
4. 集成：三会话产物按 LLD 接口联调；真实模型评分质量与完整视觉另行验证，不以设计稿通过代验收。

## 6. 未决项与假设

- 权重 0.4/0.3/0.3 为默认值，正式实现前可在评审中调整一次；调整即变更记录。
- 「已确认」的人工确认入口本轮不实现（仅保留展示形态），如需交互另立需求。
- 分档阈值（80/60）与未评分/过期文案随 UI-CR208-v1 固定；软件实现须与设计稿一致。

<a id="7-cr-217-增量评分标记位置与悬浮详情2026-12-29仅设计"></a>
## 7. CR-217 增量：评分标记位置与悬浮详情（2026-12-29，已实现）

- 关联：[CR-217](../PRD/CR-217-需求树评分位置调整与点击悬浮详情.md)／[STORY-010 AC-STORY-010-CR217-01～05](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr217)／[UI-CR217-v1](../UI/文档/UI-CR217-需求树评分位置与悬浮详情设计.md)。状态：**已授权编码并实现（2026-12-29）· 隔离验证 59/59 · 待验收**；实际落盘与验证见 §7.6 与 [REPORT-CR217-软件实现验证](../Test/REPORT-CR217-软件实现验证.md)。DB 不适用（复用 [DB-CR208](../DB/DB-CR208-逆向特性评分台账数据设计.md) 两表与 `reverse_requirement_scores_list`，无迁移与接口变更）。
- 依据：用户 2026-12-29 反馈「需求树上的评分调整位置，放到下面编码的旁边，不要放到标题上。另外文档中不要出现评分内容。评分详情点击评分悬浮显示」。§2.3 中「行尾渲染」「右侧详情面板/文档展示评分块」的展示约定被本节局部替代；评分语义、台账、公式、分档阈值、文案与降级规则沿用 §2.1／§2.2／§2.3 其余内容。

### 7.1 当前实现与受影响文件

- `src/modules/projects/RequirementsReading.tsx`：`.req-tree-row` 内在 `.req-tree-open` 之后渲染 `ReverseScoreMark`（行尾）；`document()` 在 `mode==="document"` 的 Feature 前插入 `ReverseScoreDetail`；句柄 `reverseScores` / `reverseScoreState` 及查询逻辑保留。
- `src/modules/projects/RequirementMindmapPane.tsx`：节点内渲染 `ReverseScoreMark`（`req-map-score`）；右侧详情面板头部之后渲染 `ReverseScoreDetail`／`ReverseScoreLocalNote`。
- `src/modules/projects/ReverseScoreView.tsx`：`ReverseScoreMark`（按钮，`onActivate` 回调）、`ReverseScoreDetail`（只读详情块）、`ReverseScoreLocalNote`（本地人工说明）。
- `src/modules/projects/projects.css`：树行两行布局、评分胶囊、评分详情块、导图紧凑标记样式。
- `scripts/verify-cr208-software.mjs`、`scripts/verify-cr189-software.mjs` 等隔离夹具对 `.req-tree-open small`、`.req-tree-row .req-score-mark`、`.req-reader .req-score-detail`、`.req-map-detail .req-score-detail` 有旧断言；CR-217 已以新增 `scripts/verify-cr217-software.mjs` 覆盖新交互；旧脚本保留为历史，不再作为 CR-217 通过依据。`src/smoke/ui-suite.ts` 若触及旧选择器同步核对。

### 7.2 选定方案

1. **树行结构与位置**：`.req-tree-row` 维持「折叠箭头｜主内容｜更多菜单」三段 flex；新增 `.req-tree-main`（纵向 flex）承载两行：第一行保留为按钮 `.req-tree-open`（仅类型标签＋标题），第二行新增 `.req-tree-sub`（编码按钮 `.req-tree-code`＋`ReverseScoreMark`）。编码与标题按钮仍各自可点击打开文档（避免在按钮内嵌套按钮）；评分标记不再作为行尾兄弟节点。CSS 将原 `.req-tree-open` 的两列网格限制在第一行，`.req-tree-sub { display:flex; align-items:center; gap:6px; min-height:22px; }`，胶囊沿用现有 `.req-score-mark` 尺寸/分档色/圆点/aria。不新增数据字段与查询。
2. **文档去评分**：删除 `RequirementsReading.tsx` `document()` 中 `mode==="document" && source.kind==="feature"` 的 `ReverseScoreDetail` 分支（并移除不再使用的 import）；`RequirementMindmapPane.tsx` 右侧详情面板删除 `scoreItem/scoreView` 计算与 `ReverseScoreDetail`／`ReverseScoreLocalNote` 渲染（移除对应 import）。`ReverseScoreLocalNote` 如无其它引用则删除导出与样式；`ReverseScoreDetail` 仅由悬浮详情复用。文档正文、标题、元数据、源文件行、全文预览与 Map 正文/AC/元数据保持不变；需求 Markdown/front matter 不新增任何评分字段。
3. **点击悬浮详情**：新增顶层只读浮层组件（建议 `ReverseScorePopover`，位于 `ReverseScoreView.tsx`，使用 `createPortal` 挂到 `document.body`）：
   - Props：`item: ReverseRequirementScoreItem`、`anchor: HTMLElement | null`、`onClose: () => void`。`RequirementsReading` 与 `RequirementMindmapPane` 各自保存当前打开标记（`{entityId, anchor}`），点击/键盘激活同一标记切换关闭，激活另一标记切换内容与锚点，`aria-expanded`／`aria-controls="req-score-pop"` 同步。树中标记点击须 `stopPropagation` 且不得调用 `open(source)`；导图中标记点击不得调用 `onSelect(node.id)`（不改选中节点/右侧详情）。
   - 内容：在浮层内渲染现有 `ReverseScoreDetail`（可原样复用其结构/文案/字段与固定声明；不新增按钮/输入）。`role="dialog"`、`aria-label="评分详情"`、`aria-modal="false"`；不设焦点陷阱，焦点保留在触发标记。
   - 关闭：document `mousedown` 捕获/冒泡监听判断目标不在浮层内且不是当前触发标记时关闭；`keydown` Escape 关闭并 `anchor.focus()`；点击同一标记切换关闭；组件卸载清理监听。`onClose` 不重复回焦（只有 Esc 显式回焦）。
   - 定位：`useLayoutEffect` 在内容/锚点变化时测量并设置 `position:fixed` 坐标；宽度 `min(360px, innerWidth-16px)`，先以 `max-height: min(560px, innerHeight-24px)` 测量自然高度，计算下方/上方可用高度（各留 8px 视口边距 + 6px 间距），按 UI-CR217-v1 规则选择下方/上方并设置 `max-height = max(120, min(560, 所选方向可用高度))`，水平夹取 `[8, vw-pw-8]`，垂直再夹取 `[8, vh-ph-8]`；`resize` 与捕获阶段 scroll（不含浮层内部滚动）时重算，锚点滚出视口可保持或由现有容器判断；不得因树滚动/导图 transform 缩放改变尺寸。z-index 高于需求工作区（如 1000）。
   - 滚动：浮层外壳 `overflow:hidden` 仅用于圆角；内部 `.req-score-popover-scroll { flex:1; min-height:0; overflow:auto; }` 承载 `ReverseScoreDetail`。复用 `src/components/scrollbar.ts` 的全局捕获监听（`document` capture scroll 自动为实际滚动容器添加 `.scrollbar-active` 并在最后滚动 700ms 后移除），无需改 `UI-SCROLL-001` 共享机制；不得用 `overflow:hidden` 禁用内部滚动或改滚动条宽度。
4. **样式**：`projects.css` 新增 `.req-tree-main`／`.req-tree-sub`／`.req-tree-code` 与 `.req-score-popover`／`.req-score-popover-scroll` 令牌样式（主题语义色、边框、圆角 12px、阴影）；现有 `.req-score-detail` 规则可去掉文档内边距/底边改为浮层内部间距，保留详情标题/总分/分项/元数据/历史/声明样式。保留 `.req-map-node > .req-score-mark` 紧凑规则不变；`.req-tree-open small` 旧选择器改为 `.req-tree-code small`（并同步相关测试/设计夹具选择器）。不修改 `requirementMindmap.ts` 几何与灯笼。
5. **降级**：`reverseScores` 查询失败/为空/`scan_failed` 行为沿用现有：无标记或按 `deriveFeatureScoreView` 显示未评分，不阻塞树/文档；浮层仅在可渲染标记时存在，无额外请求。

### 7.3 实现拆分、验证与回退

- 单 Feature（FEAT-003）内聚改动：`ReverseScoreView.tsx`（新浮层 + 现有详情复用）→ `RequirementsReading.tsx`（树行两行 + 移除文档评分块 + 浮层状态）→ `RequirementMindmapPane.tsx`（移除右栏评分块 + 节点标记浮层）→ `projects.css`（新增/调整样式）→ 验证脚本与报告。无并行跨 Feature 写入，无 DB/API/Rust 改动。
- 编码授权后验证计划：更新/新增隔离组件验证，覆盖 AC-STORY-010-CR217-01～05：树内几何（标记在第二行编码右侧，非标题行）、文档区无评分 DOM/文本、点击/Enter/Space/外点/Esc/单浮层/不切换文档、未评分/过期/不可核验/高/中/低状态、无写操作按钮、浮层定位（下方/翻转/夹取/顶层）、1440×1100×390、浅深主题、`UI-SCROLL-001` 动态滚动（真实滚动、连续滚动、停止 700ms 隐藏、树/文档滚动不受影响）、空台账/查询失败/`scan_failed` 降级与 `verify-cr189-software.mjs`／既有树/导图回归；另按 §6.3.1／§8.1 做同条件设计-软件视觉对照。未授权前不修改正式源码，不以本设计验证替代软件验证。
- 回退：改动仅限前端展示，回退对应文件即可恢复 CR-208 原位/文档评分块/详情面板展示；无数据迁移或持久化影响。

### 7.4 未决项与假设

- 导图节点评分标记位置不变（沿用 CR-208 紧凑胶囊）；本次仅将点击行为改为弹出同一浮层并移除右侧详情评分块。若后续要求导图标记也改位置需另立设计。
- D-208-02「已确认」附加标与 D-208-04 导图紧凑标记设计缺口不在本节范围，继续沿用既有登记。
- 本设计假定正式实现继续使用现有 React/portal/主题令牌与 `src/components/scrollbar.ts` 全局机制；不引入新依赖。
### 7.5 工作包义务清单（CR-217，编码授权后须随实现核对）

- 需求与 AC：[CR-217](../PRD/CR-217-需求树评分位置调整与点击悬浮详情.md)、[STORY-010 AC-STORY-010-CR217-01～05](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr217)。设计：[UI-CR217-v1](../UI/文档/UI-CR217-需求树评分位置与悬浮详情设计.md)（资源 `docs/UI/requirement-score-cr217/index.html` SHA-256 `AE8A102ED214943B27B50A97300D93D48975A6273F43DC449AE74254B5EC9C1C`）；设计验证 [REPORT-CR217-设计验证](../Test/REPORT-CR217-设计验证.md) 45/45、15 图。允许修改文件（编码授权后）：`src/modules/projects/ReverseScoreView.tsx`、`RequirementsReading.tsx`、`RequirementMindmapPane.tsx`、`projects.css` 与对应隔离验证脚本/夹具；不改 Rust、DB、API、评分模板、依赖配置。不包含：评分公式/阈值/台账/查询接口、D-208-02「已确认」附加标、D-208-04 导图紧凑标记设计缺口、文档正文/需求层级/灯笼/导图几何。
- **`UI-SCROLL-001`（UI-CR049-v1；规范 `docs/UI/文档/UI-CR049-滚动条按需显示.md` SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`；共享机制 `src/components/scrollbar.ts` SHA-256 `302FB15EEB04B6D64390EB165731E23F32A44C262D2B1518138A55F9CBFFC246`、`src/theme/base.css` SHA-256 `EA2C7083103DE4AA3E7C5AB145B30A4EDEAB04C40ED7BA02672A9DCFF0C90E9F`）**：本次受影响滚动区域为新增浮层内部 `.req-score-popover-scroll`（动态挂载，内容超高时内部纵向滚动；状态：初始/静止隐藏 → 实际滚动显示 → 连续滚动重置 → 停止 700ms 隐藏），以及既有树 `.req-tree-scroll`、文档 `.req-reader` 须保持原行为不被新样式/监听影响；不新增横向滚动条。实现方式：浮层内部 `overflow:auto` + 复用全局 `installScrollbarReveal()` 捕获监听（只给实际滚动且溢出的容器加 `.scrollbar-active`，最后事件 700ms 后移除）；禁止用 `overflow:hidden` 禁用滚动、禁止用切换滚动条宽度/`display` 伪造显隐、禁止测试专用隐藏样式或 `--hide-scrollbars`。编码后验证方式：真实滚动（滚轮/scrollTop）逐状态检查初始隐藏、滚动显示、连续滚动不提前隐藏、停止 700ms 后隐藏、嵌套隔离与树/文档滚动保持；提供同条件设计/软件动态截图序列或录像，不得以静态截图、class 存在或构建通过替代视觉验收（详见 AGENTS §6.3.3 与 UI-CR049 规范 §3）。
- 编码授权后已复读本清单（含 UI-SCROLL-001 源版本与规范原文）并按 §7.6 执行；软件隔离验证通过，未验证范围见 REPORT-CR217-软件实现验证 §4。

### 7.6 实际实现与验证结果（2026-12-29，授权编码后）

- 实际落盘：`ReverseScoreView.tsx` 新增 `REVERSE_SCORE_POPOVER_ID`／`ReverseScorePopover`（`createPortal(document.body)`、`role=dialog`、`aria-label=评分详情`、`aria-modal=false`、内部 `.req-score-popover-scroll`、`placeScorePopover` 定位、resize/捕获 scroll 重定位、外部 mousedown 关闭、Escape 回焦触发标记）；`ReverseScoreMark` 增加 `expanded`/`controlsId`/`aria-haspopup`/`aria-controls` 并回传锚点；删除未再使用的 `ReverseScoreLocalNote`。`RequirementsReading.tsx` 树行改为 `.req-tree-main`(`.req-tree-open` 标题行 + `.req-tree-sub` 的 `.req-tree-code` 与 `ReverseScoreMark`)；文档模式删除 `ReverseScoreDetail` 分支；新增浮层状态 `scorePopover`／`scorePopoverRef`／`closeScorePopover`／`toggleScorePopover`，项目/修订/模式/加载变化关闭浮层，`open()` 关闭浮层；移除 `reverseScoreState` 状态与传参。`RequirementMindmapPane.tsx` 节点标记改为 `ReverseScorePopover`（不调用 `onSelect`），右栏删除评分块/本地说明，移除 `reverseScoreState` 属性；`repositionKey={zoom}` 使缩放后重定位；选中/折叠/创建/编辑变化关闭浮层。`projects.css` 对应两行布局、浮层与标记展开环样式。
- 验证：`node scripts/verify-cr217-software.mjs`（新增脚本，真实组件＋真实 CSS＋合成 IPC）**59/59、0 页面错误、21 图**（结果 `docs/Test/screenshots/cr217-software/results.json`，报告 [REPORT-CR217-软件实现验证](../Test/REPORT-CR217-软件实现验证.md)）；`npx tsc --noEmit` exit 0；`npm run build` exit 0；`node scripts/verify-cr189-software.mjs` 36/36；设计稿同条件结构对照 12/12。`verify-cr066-software.mjs` 未执行（缺远程调试浏览器，ECONNREFUSED 9334）。设计稿 `verify-cr217-design.mjs` 45/45 保持；真实 Tauri/WebView2、真实 SQLite 台账、真实模型评分、完整成对视觉评审与用户验收未执行。旧 `verify-cr208-software.mjs` 的旧展示断言由新脚本替代，保留为历史。
- `UI-SCROLL-001` 实际结果：新增浮层内部滚动（`overflow-y:auto`、`scrollHeight>clientHeight`、`scrollTop` 增长）静止隐藏→滚动显示→连续保持→停止 700ms 隐藏通过；树与文档滚动既有行为分别通过且嵌套不互唤醒；隔离验证采用浏览器真实 scroll 事件与 `scrollTop` 动态断言＋滚动中截图（`06/07`），真实桌面滚轮/触控与动态视觉验收未由合格视觉验证者执行，保持待验收。

<a id="cr-218-评分标记胶囊尺寸缩小2026-12-29仅设计"></a>
## 7.7 CR-218 增量：评分标记胶囊尺寸缩小（2026-12-29，仅设计）

- 关联：[CR-218](../PRD/CR-218-评分标记胶囊尺寸缩小.md)／[STORY-010 AC-STORY-010-CR218-01～03](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr218)／[UI-CR218-v1](../UI/文档/UI-CR218-评分标记胶囊缩小设计.md)。状态：**仅需求与可操作设计，未授权编码；正式软件仍为 CR-217 已实现尺寸，未按本节修改**。DB 不适用（复用 DB-CR208，无迁移/接口变更）。
- 依据：用户 2026-12-29 反馈「评分太大了看起来不协调，需要缩小一点」，问答确认缩小对象为「评分标记胶囊」：需求树与导图节点上的「AI逆向 · 分值」胶囊高度、字号、内边距，文案/分档色/aria 不变；浮层总分大数字 32px 不缩小。
- 影响文件（编码授权后）：仅 `src/modules/projects/projects.css`（尺寸样式）与对应软件验证脚本/夹具；不改组件逻辑、Rust、DB、API、评分模板/提示词、依赖配置、需求 Markdown。
- 精确改动（仅 `projects.css`）：
  - `.req-tree-sub { min-height: 22px → 18px; }`（行高随内容自然收敛）。
  - `.req-score-mark`（需求树基础）：`height: 22px → 18px; font-size: 12px → 10px; padding: 0 8px → 0 6px; gap: 5px → 3px;` 圆角 `999px` 不变；`border: 1px`、`line-height: 1` 不变。
  - `.req-score-mark .req-score-dot`：`width/height: 7px → 5px`。
  - `.req-map-node > .req-score-mark`：`height: 18px → 16px; font-size: 9.5px → 9px; padding: 0 6px → 0 5px; gap: 3px → 2px; margin-right: 2px` 保持；`.req-map-node > .req-score-mark .req-score-dot`：`width/height: 5px → 4px`。
  - 不改：`.req-tree-open/.req-tree-code` 第一行/第二行结构、标记位置/左右间距、`.req-score-mark[aria-expanded="true"]` 环、`.req-score-popover*` 全部尺寸（含 `.req-score-total .num` 32px）、滚动条规则。
- 影响与兼容：需求树行高略降、导图节点内标记更紧凑；文字/aria/点击目标仍满足原交互规则；1440/1100/390 无溢出、浅深主题、CR-217 浮层定位与 UI-SCROLL-001 机制不变。设计验证 `node scripts/verify-cr218-design.mjs` **46/46、0 页面错误、15 图**（[REPORT-CR218-设计验证](../Test/REPORT-CR218-设计验证.md)）。
- `UI-SCROLL-001`：不新增/不修改滚动容器与共享 `installScrollbarReveal()` 机制；尺寸变化不改变树/文档/浮层滚动条按需显隐（700ms），设计验证回归通过；编码后软件验证沿用 `verify-cr217-software.mjs` 更新尺寸断言并回归 UI-SCROLL-001。
- 编码后验证计划：更新或新增软件隔离验证中树胶囊 18px/10px/内边距 0 6px/间距 3px/圆点 5px、导图紧凑胶囊 16px/9px/内边距 0 5px/间距 2px/圆点 4px 断言；其余 CR-217 交互/滚动/主题/视口/CR-189 回归保持；同条件设计/软件视觉对照。当前未授权，均未执行。