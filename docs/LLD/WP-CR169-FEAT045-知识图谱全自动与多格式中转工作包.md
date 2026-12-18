# WP-CR169-FEAT045：知识图谱全自动零按钮、多格式隐藏 Markdown 中转与自动连线正式实现工作包

- **单特性执行会话身份（§7.2.1）**：
  - `projectId`：`AI_Delelovelop`（栖造 NestCraft 仓库根工作区，基线 `HEAD = 8b1cfd6e50cff55bb26ddfc7114c9745669af133`）
  - `featureId`：`FEAT-045`（[FEAT-045 知识卡片层](../Plan/Feature/FEAT-045-知识卡片层.md)，归属 [EPIC-005](../Plan/Epic/EPIC-005-知识阅读与项目授权.md)）
  - 范围 Story：[STORY-179 知识卡片自动生成与自动维护](../Plan/Story/STORY-179-知识卡片自动生成与自动维护.md)、[STORY-172 卡片关系与枢纽桥接](../Plan/Story/STORY-172-卡片关系与枢纽桥接.md)
  - 工作层级：**正式编码、构建、单元/组件测试与设计/软件成对视觉对照验证**（不包含 `git push`、远端发布或便携版 EXE 替换）。
- **用户正式编码授权记录（§5.2）**：
  - 时间：`2026-12-18 12:15+08:00`
  - 原话：「授权你把以上所有都处理完成」（针对上一轮交付的 `CR-169` / `LLD-CR169` / `UI-CR169-v1` 三项推荐策略：零运维按钮画布、隐藏 `.ai-md/<noteId>.ai.md` 多格式结构化中转与 100% 原件溯源、跨格式四维零成本自动连线）。
- **有效设计与方案基准（§6.3.1 / §6.3.3）**：
  - 需求与 AC：[CR-169（AC-CR169-01～08）](../PRD/CR-169-知识库知识图谱全自动零按钮界面与自动关系连线.md)
  - 技术方案：[LLD-CR169](../LLD/LLD-CR169-知识库知识图谱全自动零按钮与自动连线方案.md)
  - UI 基准：`UI-CR169-v1`（[UI-CR169 设计说明](../UI/文档/UI-CR169-知识图谱零按钮全自动星链设计.md) · [唯一公开原型](../UI/仿真原型UI.html?design=knowledge-graph-cr169)），原型 SHA-256 `fb50c1d42cec535c9e6b95cca914932c2134a0eca11acebfc02ec86281ec2cc5`；微星节点继承 `UI-CR137-v3`
  - 滚动条义务：`UI-SCROLL-001`（[UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)，SHA-256 `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`；关联 [CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)）
    - 适用滚动区域：图谱右侧只读详情浮层 `.cg-body`（窄屏 `≤640px` 为底部抽屉滚动区）；画布 `<canvas>`、左上角只读图例 `.cg-legend-readonly`、右上角静默胶囊 `.cg-sync-pill` 无内容滚动。
    - 验证方法：真实 Edge 内核（显式禁用 `--hide-scrollbars`）对正式生产组件执行初始静止隐藏、纯悬停不唤醒、实际滚动显示 `--muted-2` 滑块、连续滚动保持、停止 `700ms` 后自动隐藏及正文宽度零跳动动态验证与成对截图。

---

## 1. 允许修改的文件范围（保护工作区并发未提交改动）

1. **后端（Rust）**：
   - `src-tauri/Cargo.toml`（仅为既有 `windows = "0.62"` 增加 WinRT 离线 OCR 所需特性：`Media_Ocr`、`Graphics_Imaging`、`Storage_Streams`、`Globalization`、`Foundation_Collections`，不新增未知外部依赖）
   - `src-tauri/src/commands/knowledge_files.rs`（`is_card_namespace_component` 扩展覆盖 `.ai-md` 内部隐藏派生命名空间，复用既有四重屏蔽通路）
   - `src-tauri/src/commands/knowledge.rs`（挂载 `#[path = "kb_ai_markdown.rs"] pub(crate) mod ai_markdown;`）
   - `src-tauri/src/commands/kb_ai_markdown.rs`（新建：非 MD 多格式 `.docx / .pptx / .xlsx / .xls / .csv / .pdf / .html / .htm / .mind.json / .flow.json / .png / .jpg / .jpeg / .webp / .bmp` 转隐藏 `.ai-md/<noteId>.ai.md` 结构化翻译器、块级 `<!-- @prov ... -->` 原件溯源协议、指纹增量同步与级联清理）
   - `src-tauri/src/commands/kb_cards.rs`（对接 `.ai-md/` 多格式原文档发现与块级原件溯源锚点 `locatorJson`、增强术语实体抽取、实现四维确定性自动建边 `sync_auto_links` 与原件删改同步撤销悬空边、补充针对性单元测试）
2. **前端（TypeScript / React / CSS）**：
   - `src/api/knowledge-cards.ts`（`CardAnchor` 补充可选 `locatorJson?: string` 类型）
   - `src/modules/knowledge/CardGraph.tsx`（照 `UI-CR169-v1` 重构：移除全部运维按钮、搜索框、新建弹窗、常驻横幅与附属管理侧板；实现 50+ 篇后台空闲自动分批续跑、右上角静默同步胶囊完即隐、连通簇关系拓扑布局、悬停/点选一度邻域连线高亮与零碰撞谓词微标、多格式原件徽章与只读溯源浮层）
   - `src/modules/knowledge/card-graph.css`（照 `UI-CR169-v1` 样式更新并保持 `.cg-body` 的 `UI-SCROLL-001` 700ms 动态显隐）
   - `src/modules/knowledge/Reader.tsx`（仅将管理页 `manageView === 'graph'` 的工作区标题由 `'知识卡片'` 统一为 `'知识图谱'`，保护该文件既有全部未提交改动）
   - 若既有旧组件测试脚本断言了已被 `CR-169` 明确移除的旧顶栏按钮，按新 `AC-CR169-01` 更新对应测试或建立 `CR-169` 软件组件与成对视觉验证套件。
3. **文档与验证记录**：
   - `docs/PRD/CR-169-*.md`、`docs/LLD/LLD-CR169-*.md`、`docs/LLD/WP-CR169-*.md`、`docs/UI/文档/UI-CR169-*.md`、`docs/UI/文档/设计资源索引.html`、`docs/Plan/Feature/FEAT-045-*.md`、`docs/Plan/Story/STORY-179-*.md`、`docs/Plan/Story/STORY-172-*.md`、`docs/Test/REPORT-CR169-*.md`、`docs/需求汇总.md`、`docs/README.md`。

---

## 2. 必需义务清单与验证账本（§7.2.1）

| 义务编号 | 关联源与版本 | 实现文件 | 验证方式 | 当前状态 |
| --- | --- | --- | --- | --- |
| `OBL-169-01` (`AC-CR169-01`) | `CR-169` / `UI-CR169-v1`：工作区标题统一为「知识图谱」，画布清零全部运维按钮、搜索框、新建卡片、常驻横幅与浮层人工按钮 | `CardGraph.tsx`、`card-graph.css`、`Reader.tsx` | 正式软件组件 Playwright DOM + 成对截图核验 | **通过** |
| `OBL-169-02` (`AC-CR169-02`) | `CR-169` / `UI-CR169-v1`：50+ 篇后台空闲自动分批续跑；仅同步运行中于右上角展示无按钮脉冲胶囊，完成后自动淡出隐藏 | `CardGraph.tsx`、`kb_cards.rs` | 组件异步批次续跑与胶囊自动隐藏断言 + 截图 | **通过** |
| `OBL-169-03` (`AC-CR169-03`) | `CR-169` / `LLD-CR169 §2`：图片（本地离线 OCR）、DOCX、PPTX、XLSX/XLS/CSV、PDF、HTML、脑图/流程图自动转隐藏 `.ai-md/<noteId>.ai.md` 并抽出图谱节点 | `kb_ai_markdown.rs`、`kb_cards.rs`、`Cargo.toml` | Rust 真实二进制/图像夹具单元测试（3/3 + 44/44） | **通过** |
| `OBL-169-04` (`AC-CR169-04`) | `CR-169` / `LLD-CR169 §2.1`：`.ai-md/` 在目录树、文件监听、快照编目与知识图谱中四重隐身零暴露 | `knowledge_files.rs`、`kb_ai_markdown.rs`、`kb_cards.rs` | Rust 目录/快照/图谱零泄露单测（13/13 + 44/44） | **通过** |
| `OBL-169-05` (`AC-CR169-05`) | `CR-169` / `LLD-CR169 §2.2`：非 MD 派生节点锚点与关系 100% 绑定原文档 `noteId / relativeUri / locatorJson`，点击证据打开原文档定位 | `kb_ai_markdown.rs`、`kb_cards.rs`、`CardGraph.tsx` | Rust 单测 + 前端组件点击 `onOpen` 断言与截图 | **通过** |
| `OBL-169-06` (`AC-CR169-06`) | `CR-169` / `LLD-CR169 §2.4`：原文档修改、改名或删除时，同步重译或级联删除 `.ai-md`、更新节点并自动撤销悬空连线 | `kb_ai_markdown.rs`、`kb_cards.rs` | Rust 原件修改/删除级联同步单测 | **通过** |
| `OBL-169-07` (`AC-CR169-07`) | `CR-169` / `LLD-CR169 §3`：跨格式四维确定性自动连线（同篇论证、双链/嵌图/文件名引用、跨篇枢纽、共享术语星簇）直接 `asserted` 上图；悬停/选中一度邻域高亮；无权限 `KB_ACCESS_DENIED` 零泄露 | `kb_cards.rs`、`CardGraph.tsx` | Rust 四维连线与撤权单测 + 前端 Canvas 绘制与高亮检查 | **通过** |
| `OBL-169-08` (`AC-CR169-08` / `UI-SCROLL-001`) | `UI-CR169-v1` + `UI-CR049-v1`：`1440×900`、`900×900`、`390×844` × 浅/深主题成对视觉一致；`.cg-body` 初始/悬停隐藏滑块、滚动显示、停止 700ms 隐藏、正文零跳动 | `CardGraph.tsx`、`card-graph.css` | 禁用 `--hide-scrollbars` 的 Edge 成对截图对照与 700ms 动态滚动序列（21/21） | **通过** |

---

## 3. 执行结果与检查点（2026-12-18）

- **状态**：**技术与成对视觉验证全部通过 · 待用户最终验收**（[REPORT-CR169](../Test/REPORT-CR169-知识图谱全自动零按钮与多格式中转验证.md)）。
- **实现文件指纹**：
  - `src/modules/knowledge/CardGraph.tsx` SHA-256：`133aa02262724b4c4cc207c82e1f55fcb91fda494de07faaa5f620348eea2789`
  - `src/modules/knowledge/card-graph.css` SHA-256：`ade38b81c01fb275fe3c9821cc48c102161c223b41f81a2ec1b00fc77dfefe99`
  - `src-tauri/src/commands/kb_ai_markdown.rs` SHA-256：`0dccfc98b6f067c15db535ea336d11299a43fcbcd5014ea58b881e79f923589e`
- **未验证边界**：真实 Tauri WebView2 桌面端宿主窗口人工实操与用户验收待执行；未推送远端、未替换便携版 EXE。
