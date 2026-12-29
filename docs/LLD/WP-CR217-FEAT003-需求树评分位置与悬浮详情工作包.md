# WP-CR217-FEAT003：需求树评分标记位置与悬浮详情工作包

- 状态：**已执行 · 隔离验证 59/59、0 页面错误、21 图 · `tsc`/`npm run build`/CR-189 36/36 通过 · 待验收**；真实 Tauri/WebView2、真实台账、CR-066 远程调试回归与用户验收未执行。结果见 [REPORT-CR217-软件实现验证](../Test/REPORT-CR217-软件实现验证.md)；未提交/未推送/未打包。
- 任务：CR-217（[PRD](../PRD/CR-217-需求树评分位置调整与点击悬浮详情.md)／[STORY-010 AC-STORY-010-CR217-01～05](../Plan/Story/STORY-010-需求树与详细文档预览.md#cr217)／[LLD-CR208 §7](../LLD/LLD-CR208-逆向特性评分节点与需求树评分标记实现方案.md#7-cr-217-增量评分标记位置与悬浮详情2026-12-29仅设计)）；工作层级：正式编码实现 + 本地隔离验证（不发布、不打包、不提交）。
- 授权：2026-12-29 用户回复「授权编码」，覆盖 FEAT-003 范围内的 CR-217 实现与本地验证；单 Feature 执行会话 `projectId=AI_Delelovelop / featureId=FEAT-003`，不修改其它 Feature 的源码。
- 采用设计版本：[UI-CR217-v1](../UI/文档/UI-CR217-需求树评分位置与悬浮详情设计.md)（`docs/UI/requirement-score-cr217/index.html` SHA-256 `AE8A102ED214943B27B50A97300D93D48975A6273F43DC449AE74254B5EC9C1C`；唯一入口 `仿真原型UI.html?design=requirement-score-cr217`；设计验证 45/45、15 图，见 [REPORT-CR217-设计验证](../Test/REPORT-CR217-设计验证.md)）。
- 允许修改文件：`src/modules/projects/ReverseScoreView.tsx`、`src/modules/projects/RequirementsReading.tsx`、`src/modules/projects/RequirementMindmapPane.tsx`、`src/modules/projects/projects.css`；新增 `scripts/verify-cr217-software.mjs`（与必要的隔离夹具/验证记录）；同步 CR-217／CR-208／STORY-010／UI-CR217 等文档。不改：Rust、DB、API、评分模板/提示词、需求 Markdown、依赖/配置/发布产物。
- 不包含：评分公式/阈值/台账/查询接口、D-208-02「已确认」附加标、D-208-04 导图紧凑标记设计缺口、需求层级/编号/灯笼/导图几何/折叠/文档正文与既有滚动交互。

## 验收标准与设计对照

| AC | 本轮实现/验证映射 |
| --- | --- |
| AC-STORY-010-CR217-01 标记位置 | `RequirementsReading.tsx` 树行改为 `.req-tree-main` 两行：`.req-tree-open` 第一行（类型＋标题），`.req-tree-sub` 第二行（`.req-tree-code`＋`ReverseScoreMark`）；`projects.css` 调整 `.req-tree-main/.req-tree-sub/.req-tree-code`；软件隔离验证几何断言：mark.top ≥ title.bottom，\|mark.cy−code.cy\| ≤1.5，mark.left−code.right 4–8px，非标题行/非行尾；状态/胶囊样式沿用 CR-208 |
| AC-STORY-010-CR217-02 文档无评分 | 删除 `RequirementsReading.tsx` 文档模式 `ReverseScoreDetail` 分支与 `RequirementMindmapPane.tsx` 右侧详情面板评分块/本地人工说明；验证 `.req-reader`／`.doc-pane`／`.req-map-detail` 无评分元素与字样，需求 Markdown 未写入评分 |
| AC-STORY-010-CR217-03 点击悬浮详情 | 新增 `ReverseScorePopover`（`ReverseScoreView.tsx`，`createPortal` 到 `document.body`，`role="dialog"`，`aria-label="评分详情"`，只读 `ReverseScoreDetail`）；`ReverseScoreMark` 增加 `expanded`／`controlsId`／锚点回调；树与导图标记点击切换浮层且不打开/不切换文档、不改变导图选中节点；再次点击/外点/Esc 关闭、Esc 回焦、同一时间单浮层 |
| AC-STORY-010-CR217-04 定位与滚动 | `ReverseScorePopover` 计算 `position:fixed` 锚定：宽 min(360px, 100vw−16px)、最大高度所选方向可用高度并封顶 560px、边距 ≥8px、下方优先/上方更宽裕时上翻/水平垂直夹取；内部 `.req-score-popover-scroll { overflow:auto }` 复用 `installScrollbarReveal()`（UI-SCROLL-001，700ms）；监听 resize/scroll/zoom 重定位 |
| AC-STORY-010-CR217-05 主题/降级/回归 | 深浅主题语义令牌样式；空台账/查询失败/`scan_failed` 沿用 `deriveFeatureScoreView` 降级；隔离验证无未捕获错误、无横向溢出、折叠/导图几何/CR-189 回归 |

## UI-SCROLL-001 义务（强制）

- 规范：[UI-CR049-滚动条按需显示](../UI/文档/UI-CR049-滚动条按需显示.md)（UI-CR049-v1，SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C`）；共享机制 `src/components/scrollbar.ts`（SHA-256 `302FB15EEB04B6D64390EB165731E23F32A44C262D2B1518138A55F9CBFFC246`）、`src/theme/base.css`（SHA-256 `EA2C7083103DE4AA3E7C5AB145B30A4EDEAB04C40ED7BA02672A9DCFF0C90E9F`）。
- 本次滚动区域／状态：新增浮层 `.req-score-popover-scroll`（动态挂载；初始隐藏 → 实际滚动显示 → 连续滚动重置 → 停止 700ms 隐藏；内容超高才产生滚动）；既有树 `.req-tree-scroll`、文档 `.req-reader`、导图 `.req-map-detail-scroll`／`.req-map-unrolled` 保持原行为与嵌套隔离；无新增横向滚动条。
- 实现文件：`ReverseScoreView.tsx`（内部滚动容器，`overflow:auto`，不禁用滚动）、`projects.css`（不覆盖滚动条宽度/`display`/`overflow:hidden`）、复用 `src/components/scrollbar.ts` 全局监听。验证：软件隔离脚本用真实滚动（scrollTop/滚轮）逐状态检查初始隐藏、滚动显示、连续滚动保持、停止 700ms 隐藏、嵌套隔离与树/文档 scrollTop 保持；另保存真实动态截图序列作为证据。缺项/失败/未执行不得记通过（本工作包执行后回填验证报告）。

## 执行与验证计划

1. 修改 `ReverseScoreView.tsx`／`RequirementsReading.tsx`／`RequirementMindmapPane.tsx`／`projects.css`。
2. 新增 `scripts/verify-cr217-software.mjs`（真实组件 + 真实 CSS + 合成 IPC 的隔离验证，覆盖 AC-CR217-01～05，复用 CR-208 夹具数据形态）。
3. 运行隔离验证、`npx tsc --noEmit`、`npm run build`、相关回归（`verify-cr189-software.mjs`、`verify-cr066-software.mjs` 如适用）；记录实际结果与未验证范围到 `docs/Test/REPORT-CR217-软件实现验证.md`。
4. 同步 CR-217 PRD／STORY-010／UI 设计说明／需求汇总／设计资源索引与验证记录。真实 Tauri/WebView2 整窗、真实台账数据与用户验收不在本轮可执行范围，保持未验证。
