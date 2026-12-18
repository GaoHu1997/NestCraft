# LLD-CR169：知识库知识图谱全自动零按钮界面、多格式隐藏 Markdown 中转与自动连线实现方案

- **关联需求与 Story**：
  - 需求：[CR-169 知识库知识图谱全自动零按钮界面、多格式隐藏 Markdown 中转与自动关系连线优化](../PRD/CR-169-知识库知识图谱全自动零按钮界面与自动关系连线.md)（`AC-CR169-01～08`）
  - 唯一主归属 Feature：[FEAT-045 知识卡片层](../Plan/Feature/FEAT-045-知识卡片层.md)（归属 [EPIC-005](../Plan/Epic/EPIC-005-知识阅读与项目授权.md)）
  - 关联 Story：[STORY-179 知识卡片自动生成与自动维护](../Plan/Story/STORY-179-知识卡片自动生成与自动维护.md)、[STORY-172 卡片关系与枢纽桥接](../Plan/Story/STORY-172-卡片关系与枢纽桥接.md)
- **UI 与 DB 基准**：
  - UI 基准：[UI-CR169-v1 知识图谱零按钮全自动星链设计](../UI/文档/UI-CR169-知识图谱零按钮全自动星链设计.md)（[唯一公开原型入口](../UI/仿真原型UI.html?design=knowledge-graph-cr169)），继承 [UI-CR137-v3 微星节点规范](../UI/文档/UI-CR137-知识卡片星链与卡片浮层.md#3-视觉规范) 与 [UI-SCROLL-001 / UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)。
  - DB 结论：复用现有 [DB-CR137](../DB/DB-CR137-知识卡片数据设计.md)（`kb_card*`）与 `CR-088`（`kb_link`）表结构，在 `kb_card_anchor` 中新增轻量可选列 `locatorJson TEXT NOT NULL DEFAULT ''`（向后兼容 `ALTER TABLE ... ADD COLUMN`，记录非 MD 原件的 `sheetName / slideOrdinal / pageOrdinal / region` 精确溯源坐标）及中转投影索引表 `kb_ai_md_projection`（纯派生缓存账本，随时可由原件重建，零存量破坏）。
- **当前阶段声明**：**已获授权正式实现 · 待验收**（2026-12-18 用户「授权你把以上所有都处理完成」；执行账本见 [WP-CR169-FEAT045](WP-CR169-FEAT045-知识图谱全自动与多格式中转工作包.md)，验证结果见 [REPORT-CR169](../Test/REPORT-CR169-知识图谱全自动零按钮与多格式中转验证.md)）。

---

## 1. 受影响模块与职责边界

### 1.1 获编码授权后的受影响代码清单

| 层级 | 文件路径 | 变更职责 |
| --- | --- | --- |
| 隐藏命名空间守卫 | `src-tauri/src/commands/knowledge_files.rs`、`kb_live_directory.rs`、`kb_snapshot.rs`、`kb_performance.rs` | 将现有 `.cards` 内部命名空间守卫扩展为统一内部隐藏命名空间（同时屏蔽 `.cards` 与 `.ai-md`），确保 `.ai-md/` 在左侧目录树、搜索列表、快照编目与文件监控事件中 100% 隐身、零重入。 |
| 非 MD 转 AI 友好 Markdown 引擎 | `src-tauri/src/commands/kb_ai_markdown.rs`（新增模块） | 纯本地 Rust 将 `.docx`、`.pptx`、`.xlsx`/`.xls`/`.csv`、`.pdf`、`.html`/`.htm`、`.mind.json`/`.flow.json` 及图片（`.png`/`.jpg`/`.jpeg`/`.webp`/`.bmp`）翻译为带块级原件溯源注释的结构化 `.ai-md/<noteId>.ai.md`，并按原件指纹自动同步增量更新与级联删除。 |
| 卡片抽取与四维自动连线 | `src-tauri/src/commands/kb_cards.rs` | 扩展 `source_documents` 覆盖上述全部原件格式；非 MD 原件优先读取其对应的 `.ai-md/<noteId>.ai.md` 结构化切片进行规则抽卡，同时将产出的 `kb_card_anchor` 严格写回**原文档** `noteId`、`relativeUri` 与 `locatorJson`；增强术语实体提取并在 `auto_run_scoped` 尾部执行 `sync_auto_links` 直接生成四维 `status='asserted'` 生效连线。 |
| Windows 本地离线 OCR 特性 | `src-tauri/Cargo.toml`（仅启用已有 `windows` crate 的 WinRT OCR feature） | 在现有 `windows = "0.62"` 依赖上启用 `Media_Ocr`、`Graphics_Imaging`、`Storage_Streams`、`Globalization` 特性，零新增第三方外部进程或大体积模型包即可实现本机毫秒级离线图片/扫描页文字识别。 |
| 前端零按钮全自动星图 | `src/modules/knowledge/CardGraph.tsx`、`card-graph.css`、`Reader.tsx` | 工作区标题统一为「知识图谱」；清零画布全部运维按钮、搜索框、新建弹窗与常驻横幅；支持 50+ 篇后台空闲自动续跑、右上角静默同步胶囊完即隐、拓扑连通簇布局、一度邻域连线高亮，以及右侧浮层展示多格式原件徽章与精确位置跳转。 |

---

## 2. 隐藏 AI 友好 Markdown 中转层（`.ai-md/`）架构设计

### 2.1 为什么采用「隐藏 `.ai-md/` 结构化翻译中转 + 原件身份强绑定」

现行 `kb_parser.rs` 面向全文分词检索设计，只输出扁平纯文本（例如把 Excel 每个单元格拆成独立单行、把 Word/PPT 标题和表格全部拍平、完全跳过图片），导致依赖语义结构的图谱抽卡规则在非 MD 文件上大量失效。

通过引入隐藏中转目录 `<知识库根目录>/.ai-md/`：
1. **统一结构化表达**：无论原文件是复杂的 `.xlsx` 多工作表、`.pptx` 多幻灯片、`.docx` 章节表格、`.pdf` 报告还是 `.png` 架构截图，均先翻译为高信噪比的标准 Markdown（含 `# ~ ###` 层级标题、有序/无序列表、GFM `| 表头 |` 表格与引用块），让同一套高质量 Markdown 卡片与实体抽取器在所有格式上发挥 100% 威力；
2. **中转层彻底隐身**：`.ai-md/` 只是后台内部“翻译缓存”，**绝不成为知识库中的第二篇文档**：
   - 存储路径：`<library_root>/.ai-md/<noteId>.ai.md`（写入采用 `.tmp` 原子替换；Windows 创建 `.ai-md` 目录时附加隐藏属性）；
   - 命名空间隔离：`is_card_namespace_component(name)` 升级为识别 `.cards` 与 `.ai-md`（Windows 大小写不敏感），`kb_live_directory`、`kb_snapshot`、`kb_performance`、`source_documents` 全部跳过 `.ai-md` 路径组件——用户目录树看不见、全局文件列表搜不到、知识图谱中更不会出现任何 `.ai.md` 节点。

### 2.2 `.ai.md` 文件格式与块级原件溯源协议（Provenance Mapping）

每个 `<noteId>.ai.md` 由确定性 YAML 元数据头与带 `<!-- @prov ... -->` 锚点的标准 Markdown 块组成：

```markdown
---
schema: nestcraft-ai-md/v1
translatorVersion: ai-md-v1
sourceNoteId: note-8f3a1c...
sourceRelativeUri: 02-评测数据/冷启动压测报告.xlsx
sourceFormat: xlsx
sourceHash: 9c4e71b2...
sourceSize: 48210
sourceMtimeMs: 1766028000000
---

<!-- @prov kind="xlsx-sheet" sheet="热切入对比" sheetOrdinal=1 rows="1-12" -->
## 工作表：热切入对比

| 样本规模 | 优化前耗时 | 指纹跳过优化后 | 降幅 | 核心机制 |
| --- | --- | --- | --- | --- |
| 500 篇混合库 | 1840 ms | 14 ms | -99.2% | 文件指纹增量跳过与单卡索引查询 |
```

**原件溯源铁律（绝不关联到中转文件）**：
- 当 `extract_document` 读取 `<noteId>.ai.md` 抽出卡片时：
  - `kb_card_anchor.noteId` **强制写入 `sourceNoteId`（原文档 ID）**；
  - `kb_card_anchor.relativeUri` **强制写入 `sourceRelativeUri`（如 `02-评测数据/冷启动压测报告.xlsx`）**；
  - `kb_card_anchor.sourceHash` **强制写入原文档 `sourceHash`**；
  - `kb_card_anchor.locatorJson` 写入当前块解析出的原件位置（如 `{"format":"xlsx","sheet":"热切入对比","rows":"1-12"}`、`{"format":"pptx","slide":4}`、`{"format":"pdf","page":7}`、`{"format":"image","ocr":true}`）；
- 在知识图谱详情浮层展示和点击证据跳转时，`Reader.tsx` 直接打开**原文档** `noteId`（若是 PDF 自动跳到对应 `page`，Office 打开 OnlyOffice 原件，图片打开 `ImageZoomViewer` 原图），用户全程只感知原文档！

### 2.3 各非 MD 格式本地结构化翻译细则（零外置运行时）

| 原文档格式 | 本地 Rust 解析栈 | 翻译出的 AI 友好 Markdown 结构与原件定位坐标 |
| --- | --- | --- |
| **Word** (`.docx`) | `zip` + `quick-xml`（读取 `word/styles.xml`、`word/numbering.xml`、`word/document.xml`、`docProps`） | ① 解析 `w:pStyle` / `w:outlineLvl` 映射为 `# ~ ######` 真实章节标题；② `w:numPr` 映射为 `- ` 或 `1. ` 列表；③ `<w:tbl>` 完整还原为 GFM `\| 列1 \| 列2 \|` 表格（转义单元格内换行与竖线）；④ 提取图形 `<wp:docPr descr="...">` 替代文本；记录 `paragraphOrdinal / tableOrdinal`。 |
| **PowerPoint** (`.pptx`) | `zip` + `quick-xml`（读取 `ppt/presentation.xml`、`ppt/slides/slide*.xml`、`ppt/notesSlides/notesSlide*.xml`、`ppt/charts/chart*.xml`） | ① 每页幻灯片按形状坐标 `(off/@y, off/@x)` 从上到下、从左到右排序（彻底修复乱序拼接）；② 标题形状输出 `# 第 N 页：<标题>`；③ 幻灯片表格 `<a:tbl>` 与嵌入图表缓存值转为 GFM 表格；④ 提取图片 `cNvPr/@descr` 替代文本与 `### 演讲者备注`；记录 `slideOrdinal`。 |
| **Excel / 表格** (`.xlsx` / `.xls` / `.csv`) | 现有 `calamine`（同时支持 `.xlsx` 与旧 `.xls`）+ `csv` | ① 每个非空工作表输出 `## 工作表：<SheetName>`；② 自动跳过顶部纯空行，将首行有效列头与数据行拼成标准 GFM `\| 表头 \|` 表格（单表超 60 行时每 60 行分段重复一次表头，使任意切片均自带完整列名上下文，便于规则精准抽取数据卡与主张卡）；记录 `sheetName` 与 `rowStart..rowEnd`。 |
| **PDF** (`.pdf`) | `pdf-extract`（文本层提取）+ 扫描页本地离线 OCR 兜底 | ① 逐页输出 `<!-- @prov kind="pdf-page" page=N -->`；② 基于空行、编号前缀（`1. / 1.1 / 一、`）与短独立行启发式恢复 `##` 章节标题，对齐多列空白制表行转为 GFM 表格；③ 若单页提取有效非空字符 `< 16` 且含嵌入栅格图像对象，解码该页图像走本地离线 OCR 补齐文字。 |
| **图片** (`.png` / `.jpg` / `.jpeg` / `.webp` / `.bmp`) | `png` / `jpeg-decoder` / `image-webp` + Windows 原生 `Windows.Media.Ocr`（非 Windows 环境平滑降级为元数据/文件名主题且不报错） | ① 输出 `# 图像资料：<原文件名去后缀>` 及分辨率信息；② 调用本机系统级 `OcrEngine::TryCreateFromUserProfileLanguages()` 离线识别图中所有文字行，按 `BoundingRect` 纵向分行、同水平线多列对齐为表格行或要点列表输出到 `.ai.md`；③ 提取嵌入图片中的流程节点词、架构模块名与指标文字参与跨格式自动连线；记录 `kind="image-ocr"`。 |
| **网页 / 脑图 / 流程图** (`.html` / `.htm` / `.mind.json` / `.flow.json`) | 现有 `htmd` + `serde_json` | HTML 经 `htmd` 转为保留标题与表格的干净 Markdown；`.mind.json` 按树层级转为 `# / ## / -` 大纲 Markdown；`.flow.json` 将节点文本与有向连线转为 `## 流程节点` 与 `- 节点 A → 节点 B（条件）` 关系列表，天然产出方法卡与流程关系边。 |

### 2.4 原文档变更、重命名与删除的同步状态机

在 SQLite 中维护轻量派生投影账本 `kb_ai_md_projection(libraryId, noteId, sourceRelativeUri, sourceHash, sourceMtimeMs, sourceSize, translatorVersion, mdFileHash, status, updatedAt, PRIMARY KEY(libraryId, noteId))`：

1. **增量判断（$O(1)$ 元数据比对）**：
   - `auto_run_scoped` 扫描当前知识库所有可见原文件（排除 `.cards`、`.ai-md`、`.recycle`）；
   - 若某非 MD 原件的 `(sourceMtimeMs, sourceSize)`（及快照 `sourceHash`）与 `kb_ai_md_projection` 一致且 `translatorVersion == AI_MD_VERSION` 且 `.ai-md/<noteId>.ai.md` 存在，**0ms 直接跳过重译**；
2. **原件新增或内容修改**：
   - 重新运行对应格式翻译器原子覆写 `.ai-md/<noteId>.ai.md`，更新 `kb_ai_md_projection`；
   - 由于 `doc.fingerprint` 纳入了 `mdFileHash`，自动触发该 `noteId` 旧自动卡片对账更新、锚点重定位与全库 `sync_auto_links` 关系重算；
3. **原件重命名或移动目录**：
   - 更新 `.ai.md` 头部与 `kb_card_anchor.relativeUri` 为新路径，既有卡片 `cardId` 与关系连线无缝延续；
4. **原件移入文档回收站或从磁盘删除**：
   - 对所有不在当前活动原文档集合中的 `kb_ai_md_projection.noteId`，**立即删除 `.ai-md/<noteId>.ai.md` 物理文件**、清理投影行，并将该 `noteId` 独占的自动派生卡片置为失效隐藏、指向它的 `origin='auto'` 关系边同步置 `revoked`——图谱与磁盘双双零残留。

---

## 3. 四维跨格式确定性自动连线方案（`sync_auto_links`）

原生 `.md` 与所有非 MD（经 `.ai-md/` 中转）产出的有效节点，在同一事务内按以下四维规则自动生成 `status='asserted'`、`origin='auto'` 关系连线：

| 维度 | 连线触发规则 | 产出 `predicate` 与可读 `rationale` 示例 |
| --- | --- | --- |
| **L1 同文档内部结构与论证** | 同一 `noteId`（同一篇 MD / Word / PPT / Excel / PDF / 图片）内：`method`/`concept` 与同章/同页/同表的 `claim / data / case / question` 自动连线；相邻主张与表格数据/案例自动连线；含明确冲突反驳词对且共享实体生成 `contradicts` 红色虚线。 | `provides_data_for`（`同篇《冷启动压测报告.xlsx》工作表数据支撑该结论`）、`exemplifies`、`uses_method`、`contradicts` |
| **L2 原文显式双链、嵌图与文件名引用** | ① 读取 `kb_link` 的 `[[双链]]`；② 扫描 Markdown/HTML 中的嵌入图片或附件引用 `![...](path/to/img.png)`、`[...](report.xlsx)`；③ 文本中书名号显式提及同库另一原文档标题 `《文件名》`——自动将引用方节点与被引用原文档（如该 `.png` 图片或 `.xlsx` 表格）的核心节点直接连线！ | `derived_from` / `supports`（`原文嵌入并引用架构图《系统拓扑图.png》`、`原文通过 [[双链]] 引用《增量索引架构.md》`） |
| **L3 跨文档/跨格式方法与概念枢纽桥接** | 库内任一 `method` / `concept` 枢纽节点的核心主题词在另一篇不同格式文档（如 PPT 页、Excel 表或架构图 OCR 节点）中被命中，自动登记 `kb_card_hub` 并建立生效桥接连线。 | `uses_method` / `defines`（`跨格式方案《产品汇报.pptx · 第 4 页》应用核心方法「增量指纹跳过」`） |
| **L4 跨文档/跨格式共享高区分度术语星簇** | 跨文档节点共享同一高区分度术语实体（`2 <= df <= max(8, 0.25*N)`，排除泛化词）且尚未被 L2/L3 连通时，选取该术语下度数最高的中心节点建立星簇辐射边（$k-1$ 条边，杜绝 $k(k-1)/2$ 毛球化）。 | `contrasts_with` / `supports`（`跨格式资料共同围绕核心术语「OnlyOffice 预热」`） |

---

## 4. 前端零按钮画布与多格式原件溯源交互（`UI-CR169-v1`）

1. **零运维按钮与后台自动分批续跑**：
   - 画布彻底移除顶栏 6 按钮、搜索框、右下新建按钮、底栏常驻通知条及详情内人工审批/删卡按钮；
   - `documentsRemaining > 0` 时前端在空闲回调自动续跑下一批，右上角静默脉冲胶囊 `正在自动更新图谱 · n/N` 在全部批次完成后自动淡出；
2. **关系拓扑三维星链与一度邻域聚焦**：
   - 按实际连线连通簇与枢纽度中心性分布三维坐标；悬停/选中节点高亮一度关联边并轻绘零碰撞谓词微标，非相邻边降噪；
3. **详情浮层多格式原件溯源展示**：
   - 证据卡片头部直观显示**原文档格式徽章与精确坐标**（如 `[XLSX] 评测报告/冷启动压测报告.xlsx · 表「热切入对比」`、`[PNG] 架构规范/系统拓扑图.png · 图像离线识别`、`[PPTX] 方案汇报/季度架构评审.pptx · 第 4 页`、`[DOCX] 安全设计/知识授权边界.docx · §2.1`、`[PDF] 性能优化/阅读器分包方案.pdf · 第 3 页`），点击整卡即打开对应原文档预览，**绝不出现 `.ai-md` 字样**；
   - 浮层滚动容器 `.cg-body` 严格执行 `UI-SCROLL-001`（700ms 动态显隐）。

---

## 5. 验证计划与变更记录

- **设计阶段验证（本轮执行）**：通过 `docs/Test/verify-cr169-design.mjs` 对 `UI-CR169-v1` 原型执行 Playwright 全场景校验——包括画布零按钮断言、6 种原文档格式（`MD / DOCX / PPTX / XLSX / PDF / PNG`）派生节点与跨格式连线验证、目录与图谱中 `.ai-md / .ai.md` 零暴露断言、点击非 MD 节点证据跳回原格式预览断言、静默同步胶囊完即隐、三视口×浅深主题截图图审及 `UI-SCROLL-001` 700ms 动态滚动验证。
- **正式编码阶段验证（待获授权后执行）**：补充 `.docx / .pptx / .xlsx / .pdf / .png` 真实二进制夹具转 `.ai-md` 单元测试、`.ai-md` 四重隐身隔离测试、原件修改/重命名/删除同步更新与级联清理测试、跨格式四维建边测试及设计/软件成对视觉对照。
- **变更记录**：
  - `2026-12-18 v1`：建立零按钮全自动三维星链与四维自动建边方案。
  - `2026-12-18 v2`：新增 `.ai-md/` 隐藏 AI 友好 Markdown 多格式结构化中转翻译层（覆盖图片离线 OCR、Excel GFM 表格化、PPT 空间排序+备注、Word 标题表格还原、PDF 章节+扫描页兜底）、全链路四重隐身隔离及原文档指纹联动更新与 100% 原件溯源协议。
