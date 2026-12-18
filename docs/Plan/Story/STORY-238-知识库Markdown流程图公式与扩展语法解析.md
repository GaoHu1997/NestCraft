---
id: STORY-238
type: story
title: "知识库 Markdown 流程图、公式与扩展语法完整解析"
parent: FEAT-009
---

# STORY-238：知识库 Markdown 流程图、公式与扩展语法完整解析

- **类型**：缺陷修复与既有阅读能力完善
- **唯一所属 Feature / PRD**：[FEAT-009 知识库目录与正文阅读](../Feature/FEAT-009-知识库目录与正文阅读.md) ／ [CR-172](../../PRD/CR-172-知识库Markdown流程图公式与扩展语法解析补齐.md)
- **来源与确认依据**：2026-12-18 用户反馈「我发现知识库中 md 文档有的流程图没有解析为图，而是代码，你需要修复，同时看看其他的有没有漏解析的，比如公式等」；同日审阅 CR-172 / LLD-CR172 / UI-CR172-v1 后回复「**授权编码**」，确认推荐方案范围。
- **负责人 / 优先级 / 状态 / 依赖**：lead ／ P0 ／ **已授权编码 · 已实现，待验收** ／ 复用现有知识库 Markdown 阅读管线与安全沙箱，无跨 Feature 前置阻塞。
- **目标**：作为知识库使用者，我希望打开包含 Mermaid 流程图/时序图、LaTeX 数学公式、Frontmatter 属性、Callout 提示块、内嵌附件图、脚注与多语言代码块的 Markdown 文档时，阅读模式能直接离线解析并美观呈现完整图形、公式与排版结构，而不再裸露原始代码或被误解析破坏。
- **本次包含**：
  1. Mermaid 图表（`flowchart/graph`、`sequenceDiagram`、`classDiagram`、`stateDiagram-v2`、`erDiagram`、`gantt`、`pie`、`mindmap`、`gitGraph` 及 `mmd`/`flowchart` 兼容围栏）纯本地离线 SVG 渲染、浅深主题同步、图/码切换、缩放/全屏灯箱与单图错误局部降级；
  2. LaTeX 数学公式（行内 `$...$` / `\(...\)`、块级 `$$...$$` / `\[...\]` / ```` ```math|latex|katex ````）前置词法保护与离线 KaTeX 排版、防货币 `$100` 误判、单公式语法错误局部提示；
  3. YAML Frontmatter 头部属性胶囊栏渲染（消除末尾 `---` 误变 `<h2>` 及污染 TOC 目录）；
  4. Obsidian / GitHub Alerts 风格 `> [!TYPE]` Callout 语义提示卡及 `+/-` 折叠支持；
  5. Obsidian `![[图片|尺寸]]` 内嵌解析、`[[#本页标题]]` 页内自锚点跳转、GFM `[^1]` 脚注双向定位、`==文字高亮==` 及只读任务复选框规范化；
  6. 围栏代码块复用工作台已有语言词法器实现离线语法着色、语言标签与一键复制。
- **明确不包含**：
  - 不将 ProseMirror 排版内编辑器改为图形拖拽流程图编辑器或可视化公式编辑器（编辑态保持文本围栏与无损保护块，切回阅读态即时渲染）；
  - 不调用任何外部网络渲染服务或远端 CDN 字体；
  - 不修改知识库数据库表结构、AI 授权范围或跨 Feature 业务模块。

---

## 验收标准

- **AC-STORY-238-01（Mermaid 多图种离线渲染与局部降级）**：给定包含 ```` ```mermaid ````（含流程图、时序图、类图、状态图、甘特图等）或兼容围栏的 Markdown 文档，当在知识库阅读模式打开时，则渲染为清晰矢量的图表卡片并支持「图形 / 源码」切换、放大查看与源码复制，切换浅色/深色主题时图表配色自动同步；当某段 Mermaid 存在语法错误时，仅该卡片显示错误定位提示与可复制源码，其余图表和正文排版正常展示。
- **AC-STORY-238-02（LaTeX 数学公式离线排版与防误判）**：给定包含行内公式（如 `$E=mc^2$`、`$\alpha_1 + \beta_2$`）与块级公式（`$$...$$` 或 ```` ```math ````）及普通美元金额（如 `$100 ~ $200`）、代码内 `$PATH` 的文档，当阅读时，则公式以本地离线字体精确排版（下标 `_` 与 `*` 不被 `marked` 误拆为斜体），超宽块级公式可在块内横向按需滚动，金额与代码内 `$` 保持原样不误判，单个损坏公式仅在原位高亮提示原因而不打断全文。
- **AC-STORY-238-03（YAML Frontmatter 头部属性提取与目录纯净）**：给定首部含 `--- ... ---` YAML 元数据的 Markdown 文档，当阅读时，则在正文顶部渲染为紧凑的文档属性摘要条（超过 4 项可展开/收起），不把闭合 `---` 渲染为 `<h2>` 标题，右侧「本页目录」仅包含正文真实 `# ~ ######` 章节。
- **AC-STORY-238-04（Callout / Alerts 提示块与折叠）**：给定含 `> [!NOTE]`、`> [!TIP]`、`> [!IMPORTANT]`、`> [!WARNING]`、`> [!CAUTION]` 及 `> [!INFO]- 折叠说明` 的块引用，当阅读时，则渲染为带对应语义色边、图标与标题的提示卡，不再裸露 `[!TYPE]` 原文，且带 `+` / `-` 标记的提示卡可正常点击或键盘展开/收起。
- **AC-STORY-238-05（内嵌图、自锚点、脚注与行内高亮）**：给定含 `![[库内图片.png|480]]`、`[[#本页章节]]`、`[^1]` 脚注与 `==重点==` 的文档，当阅读时，则内嵌图片经库内安全通道加载并可点击缩放，点击本页自锚点与脚注上标/返回箭头可在页内平滑滚动定位，`==重点==` 渲染为柔和主题荧光标记，普通 `[[跨文档双链]]` 与文末「引用本文」保持不退化。
- **AC-STORY-238-06（围栏代码块语法着色与复制）**：给定含主流语言标识（如 `java`、`rust`、`typescript`、`python`、`sql`、`json`、`yaml`、`bash`）的围栏代码块，当阅读时，则展示主题适配的语法着色、右上角语言标识与「复制」按钮，点击复制将纯代码文本写入剪贴板并给出明确状态反馈。
- **AC-STORY-238-07（安全沙箱与编辑往返无损）**：给定含恶意载荷（如 Mermaid `click` `javascript:`、SVG `<script>`/`onload`/`<foreignObject>` 脚本、公式 `\href{javascript:...}`、外链图片）的 Markdown 文档，当阅读时，则严格零脚本执行、零外部网络请求；当切入「编辑」模式修改普通段落并自动保存后再切回「阅读」时，未修改的 Mermaid、公式、Frontmatter 与 Callout 原件字节 100% 无损保留且重新渲染一致。
- **AC-STORY-238-08（多视口视觉一致与 `UI-SCROLL-001` 动态滚动）**：给定浅色与深色主题、`1440×900` / `900×900` / `390×844` 视口，当浏览含宽流程图、长块级公式、代码块与长目录的文档时，则主页面无横向溢出冲突，正式实现与 `UI-CR172-v1` 设计逐场景一致；正文滚动区、右侧长目录、宽公式块与代码块均遵守 `UI-SCROLL-001`（初始与悬停隐藏、实际滚动显示 `--muted-2` 滑块、连续滚动重置计时、停止 `700ms` 隐藏、嵌套滚动互不唤醒、宽度零跳动）。

---

## 方案与 UI 准入

- **技术方案**：[LLD-CR172 知识库 Markdown 扩展语法解析与安全渲染方案](../../LLD/LLD-CR172-知识库Markdown流程图公式与扩展语法渲染方案.md)
- **数据设计**：本故事仅涉及前端/Worker Markdown 阅读解析与 DOM 安全净化，不新增或修改任何 SQLite 表结构，DB 不适用（原件存储与索引继续复用 [DB-FEAT-008](../../DB/DB-FEAT-008-知识原件切片与全文索引.md)）。
- **UI 准入（§6.3.1 & §6.3.3）**：
  - 可操作设计版本：**`UI-CR172-v1`**
  - 唯一公开入口：[仿真原型UI.html?design=knowledge-markdown-cr172](../../UI/仿真原型UI.html?design=knowledge-markdown-cr172)（内部资源：`docs/UI/knowledge-markdown-cr172/index.html`）
  - 设计说明与场景覆盖：[UI-CR172-v1 设计文档](../../UI/文档/UI-CR172-知识库Markdown扩展语法渲染设计.md)（覆盖 `SC-172-01` 全语法正常阅读、`SC-172-02` 图表缩放灯箱与图/码切换、`SC-172-03` 局部语法错误容错降级、`SC-172-04` 编辑态保护与原文模式对照、`SC-172-05` 深色主题同步、`SC-172-06` `390×844` 窄屏自适应、`SC-172-07` `UI-SCROLL-001` 700ms 动态滚动与嵌套隔离）
  - `UI-SCROLL-001` 绑定：读取并遵循 [UI-CR049-v1](../../UI/文档/UI-CR049-滚动条按需显示.md)（SHA-256 `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`），受影响滚动容器包括正文阅读流 `.kb-main`、右侧本页目录 `.kw-sidebar-scroll`、超宽流程图视口 `.kb-diagram-stage`、超长块级公式 `.kb-math-block` 与代码块 `pre`。
  - 编码授权状态：**2026-12-18 用户「授权编码」已确认，正式实现已完成**。

## 实现位置

- `package.json` / `package-lock.json`：新增固定依赖 `mermaid ^11.17.2`、`katex ^0.16.47`（均 MIT，本地离线字体随构建分发）。
- `src/modules/knowledge/markdown.worker.ts`：Frontmatter 属性栏提取、前置数学词法扩展（block/inline）、Mermaid 槽位卡片、Callout 折叠转换、GFM 脚注、`==高亮==` 与代码块卡片。
- `src/modules/knowledge/MarkdownContent.tsx`：data-md-anchor 锚点恢复、checkbox 只读化、主线程懒加载增强效果、图/码切换、灯箱、复制、主题观察。
- `src/modules/knowledge/markdownEnhancements.ts`、`markdownCodeHighlight.ts`、`markdown-extensions.css`（新增）：KaTeX / Mermaid 按需懒加载安全渲染、CodeMirror 词法器复用着色、主题令牌与截图样式。
- `src/modules/knowledge/linkRender.ts`：`![[内嵌图|尺寸]]` 与 `[[#本页标题]]` 自锚点解析。
- 验证：[scripts/verify-cr172-software.mjs](../../../scripts/verify-cr172-software.mjs) + [scripts/cr172-software-harness.tsx](../../../scripts/cr172-software-harness.tsx) → [cr172-software-results.json](../../Test/cr172-software-results.json)。

## 验证结果与当前结论

- **设计阶段验证（2026-12-18）**：见 [REPORT-CR172](../../Test/REPORT-CR172-知识库Markdown扩展语法设计验证.md) 与 [cr172-design-results.json](../../Test/cr172-design-results.json)。
- **正式实现验证（2026-12-18）**：`npx tsc --noEmit` 通过；`npx vite build` 通过并生成独立懒加载 chunk（`katex` 261.33 kB / gzip 77.57 kB、`mermaid.core` 634.94 kB / gzip 150.28 kB、`markdownEnhancements` 9.87 kB / gzip 3.44 kB）；`node scripts/verify-cr172-software.mjs` **20/20 通过，7 张截图，0 页面异常**。详见 [REPORT-CR172 正式实现验证](../../Test/REPORT-CR172-知识库Markdown扩展语法正式实现验证.md)。
- **验收结论**：**待用户验收**。真实 Tauri 桌面宿主的全量成对视觉、真实人工验收未执行。
