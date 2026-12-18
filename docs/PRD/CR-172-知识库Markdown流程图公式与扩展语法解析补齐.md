# CR-172：知识库 Markdown 流程图、数学公式与常见扩展语法解析补齐

- **状态**：**已确认 · 已授权正式编码 · 已实现，待验收**（2026-12-18）
- **来源**：2026-12-18 用户反馈——「我发现知识库中 md 文档有的流程图没有解析为图，而是代码，你需要修复，同时看看其他的有没有漏解析的，比如公式等」
- **确认与授权记录**：2026-12-18 用户审阅 CR-172、LLD-CR172 与 UI-CR172-v1 可操作设计后明确回复「**授权编码**」，授权按推荐方案在 `FEAT-009 / STORY-238` 单特性工作包内正式实现全部 8 类语法补齐。此前设计阶段（待确认）仅做全链路只读排查、需求/方案与可操作设计，未修改正式源码；授权后的正式实现与验证见 [REPORT-CR172 正式实现验证](../Test/REPORT-CR172-知识库Markdown扩展语法正式实现验证.md)。
- **唯一归属层级**：
  - [EPIC-005 知识阅读与项目授权](../Plan/Epic/EPIC-005-知识阅读与项目授权.md) → [FEAT-009 知识库目录与正文阅读](../Plan/Feature/FEAT-009-知识库目录与正文阅读.md) → [STORY-238 知识库 Markdown 流程图、公式与扩展语法完整解析](../Plan/Story/STORY-238-知识库Markdown流程图公式与扩展语法解析.md)
- **关联方案、设计与验证**：
  - 技术方案：[LLD-CR172 知识库 Markdown 扩展语法解析与安全渲染方案](../LLD/LLD-CR172-知识库Markdown流程图公式与扩展语法渲染方案.md)
  - UI 设计：[UI-CR172-v1 知识库 Markdown 流程图、公式与扩展语法阅读设计](../UI/文档/UI-CR172-知识库Markdown扩展语法渲染设计.md)
  - 唯一公开可操作原型：[仿真原型UI.html?design=knowledge-markdown-cr172](../UI/仿真原型UI.html?design=knowledge-markdown-cr172)
  - 设计验证记录：[cr172-design-results.json](../Test/cr172-design-results.json) · [REPORT-CR172](../Test/REPORT-CR172-知识库Markdown扩展语法设计验证.md)

---

## 1. 全链路代码只读审计：漏解析语法根因清单

经对现行知识库 Markdown 阅读管线（`package.json`、`src/modules/knowledge/markdown.worker.ts`、`src/modules/knowledge/MarkdownContent.tsx`、`src/modules/knowledge/linkRender.ts`、`src/modules/knowledge/markdownEditing.ts`、`src/modules/knowledge/knowledgeHtmlUtils.ts`）逐文件排查，定位到当前仅使用**裸默认 `marked.lexer` + `marked.parser` + 严苛 `DOMPurify`（禁 `svg` 与 `style`）**，共存在 **8 类常见 Markdown / Obsidian 知识库语法漏解析或错乱问题**：

| 序号 | 漏解析类别 | 常见文档写法 | 现行代码真实表现与根因位置 |
| --- | --- | --- | --- |
| **1** | **Mermaid 流程图 / 时序图 / 类图 / 状态图 / ER 图 / 甘特图 / 脑图**（用户首指问题） | ```` ```mermaid ````（以及兼容写法 ```` ```flowchart ````、```` ```graph ````、```` ```sequence ````、```` ```mmd ````） | ① `package.json` 未集成 `mermaid` 渲染引擎；② `markdown.worker.ts:12` 直接将其当作普通代码块输出 `<pre><code class="language-mermaid">...</code></pre>`；③ `MarkdownContent.tsx:65` 的 `DOMPurify` 显式配置了 `FORBID_TAGS: [..., 'svg', ...]`，即便产出 SVG 也会被整块剥离。 |
| **2** | **LaTeX 数学公式（行内与块级）**（用户点名问题） | 行内 `$E = mc^2$`、`$\sum_{i=1}^n x_i$`；块级 `$$...$$` 以及围栏 ```` ```math ```` / ```` ```latex ```` / ```` ```katex ```` | ① `package.json` 未集成 `katex` 与配套离线字体；② `marked` 默认无数学词法规则，不仅原样暴露 `$...$` / `$$...$$` 源码，**公式中的下标 `_` 与乘号 `*`（如 `$a_1 + a_2$`）还会被 `marked` 误解析为 `<em>` 斜体导致公式文本残缺错乱**；③ `MarkdownContent.tsx:65` 的 `FORBID_ATTR: ['style']` 会剔除 KaTeX HTML 排版必需的 `vertical-align` / `height` / `top` 定位样式，且未放行 MathML 标签；④ 尽管 `markdownEditing.ts:127` 已特意把 `$...$` / `$$` 识别为受保护语法以防编辑损坏，但阅读端完全未解析。 |
| **3** | **YAML Frontmatter 文档属性头** | 文档首部 `---\ntitle: ...\ntags: [架构, AI]\ndate: 2026-12-18\n---` | 知识库笔记（含 Obsidian 笔记与 `.cards/*.card.md`）普遍带 YAML Frontmatter，`marked.lexer` 默认不识别首部 Frontmatter，**把末尾 `---` 误当作 Setext 二级标题 `<h2>` 渲染，所有键值挤在同一行粗体标题中并污染右侧「本页目录（TOC）」**。 |
| **4** | **Callout / Admonition 提示块（Obsidian & GitHub Alerts）** | `> [!NOTE] 标题`、`> [!TIP]`、`> [!IMPORTANT]`、`> [!WARNING]`、`> [!CAUTION]`、`> [!BUG]` 及 `> [!INFO]-` 折叠提示块 | `markdownEditing.ts:127` 已识别 `\[!` 为受保护扩展块，但阅读端 `markdown.worker.ts` 仅当作普通 `<blockquote>`，既无语义色卡与图标，原样残留在正文第一行的 `[!WARNING]` 标记与 `+/-` 折叠语法也无法折叠/展开。 |
| **5** | **Obsidian 式内嵌附件图片与本页标题自锚点** | `![[架构图.png]]`、`![[架构图.png\|640]]`、`[[#本页章节]]`、`[[#本页章节\|别名]]` | ① `linkRender.ts:17` 仅把 `[[...]]` 转为文字双链，`![[image.png]]` 会渲染成前带裸感叹号 `!` 的普通链接，不会调用 `resolveImage` 展示库内图片；② `linkRender.ts:11` 遇到无文件名的 `[[#本页标题]]` 直接 `if (!name) return null` 放弃解析，页面残留原始 `[[#标题]]` 文本（`UI-CR088` 历史已知遗留差异）。 |
| **6** | **GFM 脚注（Footnotes）** | 正文角标 `[^1]`、`[^note]` 与文末定义 `[^1]: 说明内容` | `marked` 核心默认不含 GFM 脚注扩展；正文直接裸露 `[^1]`，底部定义行连成普通段落，既无上标跳转也无返回锚点。 |
| **7** | **围栏代码块语法着色、语言标签与复制按钮** | ```` ```java / rust / python / sql / ts / json / yaml / bash ```` | 编码区 `src/modules/editor/syntax.ts` 已内置 25+ 语言词法解析器（CodeMirror 6 / StreamParser），但知识库 Markdown 阅读端未复用，所有代码块均为无着色的纯黑白文本，且缺少语言角标与一键复制代码按钮。 |
| **8** | **行内高亮、上下标与任务复选框视觉微调** | `==重点标记==`、`<mark>`、`H~2~O` / `x^2^`、`- [x] 已办` | Obsidian 常用 `==高亮==` 直接裸露等号；只读阅读态任务列表原生 `<input type="checkbox">` 未设为只读态，点击会有假勾选错觉但实际不落盘。 |

---

## 2. 需求目标与功能规格

### 2.1 Mermaid 图表本地离线安全渲染（P0）
1. **覆盖图种与围栏别名**：
   - 支持标准 ```` ```mermaid ```` 围栏，并兼容旧笔记常见的 ```` ```mmd ```` 以及内容明确以 Mermaid 关键字开头的 ```` ```flowchart ```` / ```` ```graph ```` / ```` ```sequence ```` 围栏。
   - 支持流程图（`flowchart` / `graph`）、时序图（`sequenceDiagram`）、类图（`classDiagram`）、状态图（`stateDiagram-v2`）、实体关系图（`erDiagram`）、甘特图（`gantt`）、饼图（`pie`）、思维导图（`mindmap`）与 Git 分支图（`gitGraph`）。
2. **交互控件与视觉适配**：
   - 每个图表渲染在带轻量顶栏的**图表容器卡（`.kb-md-diagram-card`）**内：左侧显示图种微标（如 `流程图 · Mermaid`），右侧提供 **`图形 / 源码` 切换**、**`缩小 / 100% / 放大`（或点击全屏灯箱放大查看宽大图）** 与 **`复制源码`** 按钮。
   - **浅色 / 深色主题自动跟随**：切换系统或应用 `light / dark` 主题时，图表配色、文字、连线与节点底色自动同步重绘，杜绝深色模式下黑字黑线不可读。
3. **语法错误局部降级（不拖垮整篇文档）**：
   - 当某一段 Mermaid 代码存在语法错误或超过安全节点上限时，**仅该图表卡就地展示友好诊断条（指明错误行/原因）并保留可复制的原始代码块**，决不触发整篇文档回退到 `cr084-markdown-source` 纯源码模式，周围段落与其它正常图表不受任何影响。
4. **严格离线与安全沙箱**：
   - 强制 `securityLevel: 'strict'`，禁止图内 `click` 回调执行 JS 或打开外部 URL，输出 SVG 经专用 SVG 安全白名单净化（禁 `<script>`、`<foreignObject>` 任意脚本、`on*` 事件与外链 `xlink:href`），零外部 CDN 请求。

### 2.2 LaTeX 数学公式解析与离线排版（P0）
1. **完整定界符与防货币误判规则**：
   - **块级公式**：支持多行与单行 `$$ ... $$`、`\[ ... \]`，以及 ```` ```math ```` / ```` ```latex ```` / ```` ```katex ```` 围栏代码块（居中独立成块，超宽公式支持容器内按需横向滚动）。
   - **行内公式**：支持 `$ ... $` 与 `\( ... \)`。严格遵循 Pandoc / GitHub 数学定界规则防止普通美元金额误判：起始 `$` 右侧紧邻非空白字符，结束 `$` 左侧紧邻非空白字符且右侧不紧跟数字（例如 `$100 ~ $200` 保持普通文本，`$x_1 + y_2 = 10$` 正常渲染为公式）；支持 `\$` 转义输出字面量 `$`；围栏代码块与行内反引号 `` `...` `` 内部的 `$` 永不解析为公式。
   - **先于 Markdown 行内强调词法提取**：在 `marked` 处理 `*` / `_` 之前识别数学 token，彻底根除公式下标 `a_i, b_j` 被切成 `<em>` 斜体的问题。
2. **离线字体与异常降级**：
   - KaTeX 字体（`.woff2`）与样式全部随前端静态资源本地打包，断网 100% 一致渲染；
   - 单个公式存在未闭合括号或未知宏时，`throwOnError: false` 局部以琥珀色提示色保留原 LaTeX 表达式并带悬浮错误说明，不中断全文排版。

### 2.3 其余 6 类常见漏解析语法同批补齐（P1）
1. **YAML Frontmatter 属性折叠条**：
   - 仅识别文档第 1 行起始的标准 `--- ... ---` YAML 头部；提取 `title`、`tags`、`aliases`、`date` / `updated`、`author`、`status` 等元数据渲染为正文顶部温和紧凑的**文档属性胶囊栏**（超出 4 个字段可折叠展开），不再误渲染为 `<h2>` 标题，**且绝不混入右侧 TOC 目录树**。
2. **Callout / GitHub Alerts 语义提示卡**：
   - 识别块引用首行 `> [!TYPE]` / `> [!TYPE]+` / `> [!TYPE]- 自定义标题`（支持 `NOTE`、`INFO`、`TIP`、`IMPORTANT`、`SUCCESS`、`QUESTION`、`WARNING`、`CAUTION`、`DANGER`、`BUG`、`EXAMPLE`、`QUOTE` 等常见类型，大小写不敏感）。
   - 渲染为带左侧主题强调边、SVG 语义图标与标题栏的提示卡；带 `+`（默认展开）或 `-`（默认折叠）后缀时渲染为原生可键盘操作的 `<details class="kb-callout">` 折叠卡。
3. **Obsidian 内嵌图片 `![[...]]` 与本页标题锚点 `[[#...]]`**：
   - `![[图片名.png]]`、`![[子目录/图片.webp|480]]` 自动对接知识库安全图片解析器（`resolveImage` + 尺寸约束），并支持点击进入现有 `ImageZoomViewer` 缩放查看；非图片附件（如 `![[规范.pdf]]`）渲染为清晰的库内文件跳转卡片。
   - `[[#本页章节]]` / `[[#本页章节|显示名]]` 自动匹配当前文档由 `allocateHeadingIds` 生成的标题 ID，点击平滑滚动定位至对应章节。
4. **GFM 脚注（Footnotes）**：
   - 支持正文 `[^id]` 上标角标与文末自动汇总的 `<section class="kb-footnotes">` 脚注区，提供双向页内 `#fn-*` / `#fnref-*` 平滑滚动定位（复用现有 `#` 页内安全锚点拦截器，绝不触发外跳）。
5. **围栏代码块语法高亮与一键复制**：
   - 复用工作台已安装的语言词法器（不额外引入重型高亮库），在阅读态为常见代码语言着色，代码块右上角悬浮/固定轻量语言名与「复制」按钮（复制成功后 1.5s 显示「已复制」反馈）。
6. **行内 `==高亮==` 与只读任务列表规范化**：
   - 非代码区间的 `==文本==` 渲染为 `<mark class="kb-md-mark">` 柔和荧光底色（浅/深主题自适应）；
   - 阅读模式下 GFM 任务列表 `- [ ]` / `- [x]` 复选框标记 `disabled` / `aria-readonly="true"` 防止无效假点击，编辑模式仍保持原有可点击切换完成状态能力。

---

## 3. 本次范围与明确不包含事项

### 本次包含
- 知识库 Markdown 阅读器（`MarkdownContent.tsx`、`ContinuousMarkdownDocument.tsx`、`markdown.worker.ts`、`linkRender.ts` 及导出 Word 预览容器 `#pageContentBox`）对上述 8 类语法的完整离线解析、主题跟随、局部容错降级与安全净化；
- 与现有「阅读 / 原文」切换、「阅读 / 编辑」模式切换、大文档分批流式挂载（CR-084 / CR-112-v2）、右侧章节目录（TOC）、文末「引用本文」反向链接卡（CR-111）及 `UI-SCROLL-001` 700ms 按需滚动的无缝兼容。

### 明确不包含（边界控制）
- **不改写 ProseMirror 排版编辑器（`MarkdownInlineEditor.tsx`）为图形化流程图或公式编辑器**：编辑模式下，`mermaid` / `math` 代码块继续作为代码围栏直接编辑文本，`$...$` / `$$...$$` / `[!CALLOUT]` / `---frontmatter---` 继续受现有无损源片段保护机制保护（编辑普通段落绝不损坏原件中的公式、流程图或 Frontmatter 字节），切回「阅读」模式即时重绘为最新图形与公式；
- **不联网加载外部渲染服务或字体**：不使用 PlantUML 远端服务器、MathJax CDN 或 Kroki 云端接口；
- **不跨 Feature 修改 AI 索引、知识卡片图谱（`FEAT-045`）或项目需求模块**（共享 `renderMarkdown` 是否后续同步复用可在确认阶段决定，默认本次聚焦知识库 `FEAT-009` 单特性闭环）。

---

## 4. 验收标准索引（唯一事实源见 STORY-238）

详见 [STORY-238：知识库 Markdown 流程图、公式与扩展语法完整解析](../Plan/Story/STORY-238-知识库Markdown流程图公式与扩展语法解析.md#验收标准)：
- `AC-STORY-238-01`：Mermaid 多图种离线渲染、主题跟随、图/码切换、缩放查看与单图语法错误局部降级；
- `AC-STORY-238-02`：LaTeX 行内/块级公式离线渲染、防 `$100` 货币误判、防下标 `_` 斜体破坏与单公式错误局部降级；
- `AC-STORY-238-03`：YAML Frontmatter 属性栏提取且不污染 H2 标题与右侧 TOC 目录；
- `AC-STORY-238-04`：Callout / GitHub Alerts 语义提示卡及 `+/-` 折叠交互；
- `AC-STORY-238-05`：Obsidian `![[图片]]` 内嵌展示、`[[#本页标题]]` 页内跳转、GFM 脚注双向跳转与 `==高亮==`；
- `AC-STORY-238-06`：围栏代码块多语言语法着色、语言标签与一键复制；
- `AC-STORY-238-07`：安全边界（零脚本执行、零外链请求、SVG/MathML 白名单净化）与编辑往返原件无损保护；
- `AC-STORY-238-08`：浅/深主题、`1440×900` / `900×900` / `390×844` 多视口零横溢视觉一致性与 `UI-SCROLL-001`（700ms）动态滚动显隐及嵌套隔离。

---

## 5. 确认记录

- 2026-12-18：用户审阅 CR-172 排查清单、LLD-CR172 与 UI-CR172-v1 可操作设计后明确回复「授权编码」，确认按推荐方案一次补齐上述 8 类漏解析语法。随后在 `FEAT-009 / STORY-238` 单特性工作包内完成正式实现、`tsc --noEmit`、`vite build` 与软件组件验证（20/20）。

### 变更记录

| 编号 | 日期 | 说明与依据 |
| --- | --- | --- |
| CR-172 | 2026-12-18 | 用户反馈知识库 Markdown 流程图未解析为图而是显示代码，并要求一并排查公式等其他漏解析项。完成全链路只读代码审计、8 类漏解析项梳理、`STORY-238`、`LLD-CR172` 与 `UI-CR172-v1` 可操作设计及自动化验证；用户回复「授权编码」后已正式实现（见 [正式实现验证](../Test/REPORT-CR172-知识库Markdown扩展语法正式实现验证.md)）。 |
