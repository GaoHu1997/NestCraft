# LLD-CR140-FEAT013：通用页滚动穿透根因与方案

- 身份：`AI_Delelovelop / FEAT-013`；关联 [STORY-023](../Plan/Story/STORY-023-设置中心弹框与菜单重组.md)、[UI-CR140-013-v1](../UI/文档/UI-CR140-FEAT013-通用滚动边界.md)。
- 授权：2026-12-07 用户「授权编码」，本域只修通用页正文穿透。正式所有权为 `src/modules/settings/general.css`，有必要时 `SettingsGeneral.tsx`；共享设置壳／其它 Feature 样式必须由协调层分派。
- 工作区：起始 `main@2cea63e877a9407a0317f4d313b1d8e1c0c96fb2`，开始时 Git 工作区干净；并行工作互不覆盖。

## 根因与选定方案

已确认设置中心全部页常驻挂载，仅外层 `hidden` 显隐。`general.css` 用 `.set-scroll:has(.g-general)` 设顶部内边距为 0，而模型页的 `cr085-models.css` 后载且用同等优先级 `.set-scroll:has(.cr135-provider-list)` 设 32px。隐藏模型页仍匹配 `:has()`，因此通用页最终也有 32px。sticky 工具条 `top:0` 钉在内容边界，上方内边距继续暴露滚动中的正文。现有“增加不透明背景、取消负上边距”的历史修复不能消除这个选择器污染根因。

可选方案：把工具条移出滚动区，能隔离但需要改变组件结构与监听、增加页特判；或仅提高 z-index／添加遮罩，不能根治内边距污染。选定最小修复：通用页顶部内边距规则改为 `.set-scroll:has(> div:not([hidden]) > .g-general)`，明确只在当前可见直接页生效，并保留工具条 `margin-top:0`。该规则更精确且不依赖加载顺序，不改变字段、滚动、保存和数据。

模型规则限定可见页由 FEAT-014 负责，防止同类隐藏页污染其它设置页；该配合不由本域越权修改。分组跳转条仍位于滚动容器，现有 `.g-group` scroll-margin 与监听复用。

## 义务与验证

| 义务 | 实现位置 | 验证 |
| --- | --- | --- |
| AC-CR140-013-01 正文不穿透标题与工具条 | general.css | 默认／中段、浅深、同条件设计／软件截图与顶边几何辅助 |
| AC-CR140-013-02 隐藏页不污染通用内边距 | general.css | 常驻模型页已渲染，切换通用后 computed padding 为 0 |
| AC-CR140-013-03 草稿、分组跳转与窄屏保持 | 无组件结构变化 | 1100／390及编辑后滚动／切换返回 |
| UI-SCROLL-001／UI-CR049-v1 | 共享既有机制，general.css 不改 overflow | 初始隐藏、滚动显示、连续保持、停止700ms、嵌套隔离与原生输入保持 |

DB 复用现有 `setting_default`；本域只改变布局规则，无 schema、持久化字段、迁移或权限变化，不生成空 DB 文档。前端 TypeScript／Vite 构建由集成层统一执行，纯 CSS 变化可在隔离正式组件预览先检查；真实宿主与视觉证据按本域报告如实登记。回退为还原本域 CSS 小改，不触碰数据。

## 2026-12-21 回归：CR-168 统一壳覆盖（BUG-053）

- 关联：[STORY-023 BUG-053 段](../Plan/Story/STORY-023-设置中心弹框与菜单重组.md#bug-053通用页顶部与分组条滚动穿透回归2026-12-21)、[BUG-053](../PRD/BUG-053-设置通用页顶部与分组条滚动穿透回归.md)、[UI-CR140-013-v2](../UI/文档/UI-CR140-FEAT013-通用滚动边界.md)、[WP-FEAT013-BUG053](WP-FEAT013-BUG053-通用页滚动边界回归.md)。
- 当前实现事实：`general.css` 的 `.set-scroll:has(> div:not([hidden]) > .g-general) { padding-top: 0; }` 仍在；但 `cr168-unified.css` 后载，先有 `.set-modal .set-scroll { padding: 18px 24px 28px; }`，又有 `.set-modal .set-scroll:has(> div:not([hidden]) > .g-general) { padding-top: 18px; }`（specificity 0,4,1），覆盖 CR-140 的 0px。`.g-bar` 的 `top: 0` sticky 落在 18px 的内容边上，形成标题下 18px 缝；滚动时正文被命中于该缝。修复前实测 `paddingTop=18px`，`scrollRect.top=169`，`bar.top=187`，`scrollTop=480` 时条上方 2px 的 `elementFromPoint` 为 `.g-group-h`。
- 候选方案：A. 提高 z-index／加遮罩——不改根因，造成遮盖与命中区错位，拒绝；B. 把 `.g-bar` 移出滚动容器——改动结构、监听与锚点，超范围，拒绝；C. 撤销 `cr168-unified.css` 中对通用页的 `padding-top:18px` 后置覆盖，保留 `general.css` 可见页 0px 规则——最小、与 v1 有效设计一致，选定。
- 保留的 CR-168 规格：`.set-modal .set-scroll` 的左右 24／底 28、其它页的 18/24/28、统一 68px 页头、1040×700 外框与二次页签。不得因撤销一条规则改变其它设置页。
- UI-SCROLL-001（UI-CR049-v1，700ms）：本域不动滚动机制/宽度/`overflow`；验证通用正文 `.set-scroll` 与 `.g-jump` 的初始隐藏、实际滚动显示、连续滚动保持、停止 700ms 隐藏、嵌套隔离，以及悬停不唤醒和输入/选区保持。
- 实现与验证：修改仅限 `src/modules/settings/cr168-unified.css`（移除对 `.g-general` 的顶部 18px 覆盖并注释该边界）、`src/modules/settings/general.css`（注释说明回归归属，不改规则）；新增 `scripts/verify-cr140-regression.mjs` 对真实 `SettingsCenter` 隔离组件在 1440×900（浅/深）、1100×700、390×844 下实测 `padding-top`、`.g-bar`/滚动区顶边几何、滚动后条上方命中、切页返回、编辑保持与动态滚动；复跑 `verify-cr168-software.mjs` 保持壳回归。证据见 [REPORT-BUG053-FEAT013-通用页滚动边界回归验证](../Test/REPORT-BUG053-FEAT013-通用页滚动边界回归验证.md)。
- 回退：只还原该 CSS 一条覆盖（恢复 CR-168 时的写法）与相关新增回归文件/文档；不涉及数据、IPC 或构建产物。未授权 git push、发版、替换便携版。
- 实际结果（2026-12-21）：`verify-cr140-regression.mjs` 192/192 通过、`verify-cr168-software.mjs` 33/33 通过、`npm run build` exit 0；真实 Tauri 桌面/WebView2 未执行。详见 [REPORT-BUG053-FEAT013-通用页滚动边界回归验证](../Test/REPORT-BUG053-FEAT013-通用页滚动边界回归验证.md)。
