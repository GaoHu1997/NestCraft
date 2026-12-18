# LLD-CR172：知识库 Markdown 流程图、数学公式与扩展语法安全渲染方案

- **版本与状态**：`v1.1` · **已授权编码 · 已实现，待验收**（2026-12-18）
- **关联需求、Story 与验收标准**：
  - 需求：[CR-172 知识库 Markdown 流程图、数学公式与常见扩展语法解析补齐](../PRD/CR-172-知识库Markdown流程图公式与扩展语法解析补齐.md)
  - 唯一所属特性与故事：[FEAT-009 知识库目录与正文阅读](../Plan/Feature/FEAT-009-知识库目录与正文阅读.md) → [STORY-238 知识库 Markdown 流程图、公式与扩展语法完整解析](../Plan/Story/STORY-238-知识库Markdown流程图公式与扩展语法解析.md)（`AC-STORY-238-01` ～ `AC-STORY-238-08`）
  - 唯一视觉基准：[UI-CR172-v1](../UI/文档/UI-CR172-知识库Markdown扩展语法渲染设计.md)（公开可操作入口：[仿真原型UI.html?design=knowledge-markdown-cr172](../UI/仿真原型UI.html?design=knowledge-markdown-cr172)）

---

## 1. 当前实现诊断、复用点与不改边界

### 1.1 当前实现瓶颈
1. **Worker 仅运行裸 `marked`（`src/modules/knowledge/markdown.worker.ts`）**：
   - `marked.lexer(data.source)` 与 `marked.parser([token])` 未注册任何数学、Frontmatter、Callout、脚注或高亮扩展；
   - 遇到 ```` ```mermaid ```` 输出普通 `<pre><code class="language-mermaid">`，遇到 `$a_1 + a_2$` 将两个 `_` 之间的 `1 + a` 误解析为 `<em>1 + a</em>`；
   - 遇到首部 YAML `---\nkey: val\n---` 把闭合 `---` 当成 Setext `<h2>` 输出，污染正文首屏与右侧 TOC。
2. **主线程 `DOMPurify` 一刀切拦截（`src/modules/knowledge/MarkdownContent.tsx:65`）**：
   - `FORBID_TAGS: [..., 'svg', 'style']` + `FORBID_ATTR: ['style', 'src', 'srcset', 'background']`；
   - 一刀切禁掉 `svg` 与内联 `style` 后，无论 Worker 是否产出公式或矢量图，KaTeX 的精确垂直偏移（`style="height:...;vertical-align:..."`）与 Mermaid SVG 均无法存活。
3. **双链装饰器 `decorateLinks`（`src/modules/knowledge/linkRender.ts`）缺失图像嵌入与自锚点**：
   - 未区分前导 `!`（`![[image.png|480]]`），且 `parseLinkInner` 在 `name` 为空时直接拒绝 `[[#本页标题]]`。
4. **代码块未复用已有词法高亮能力**：
   - 编码区 `src/modules/editor/syntax.ts` 已随应用打包 `@codemirror/lang-*` 与 `@codemirror/legacy-modes`（覆盖 Java / Rust / TS / JS / Python / SQL / C# / C++ / Go / YAML / XML / Bash / PowerShell / TOML / JSON 等 25+ 语言），而知识库阅读区代码块仍为纯素色文本。

### 1.2 复用点与明确不改边界
- **完全保留的分批流式调度与缓存账本**：继续沿用 `markdown.worker.ts` 的 `16 KiB / 128 标签` ACK 流式帧协议、`MarkdownContent.tsx` 的 `batchCache`、`allocateHeadingIds` 标题去重、`recordKnowledgeDocumentRetention` 内存预算账本以及 `ContinuousMarkdownDocument.tsx` 大文件字节流读取；
- **完全保留的无损排版编辑边界**：`MarkdownInlineEditor.tsx` 与 `markdownEditing.ts:127` 已将 `$$`、`$...$`、`---`、`[!`、`[[` 识别为原样保护或代码围栏，本方案不侵入 ProseMirror 事务模型，确保编辑普通段落写回磁盘时扩展语法字节零损耗；
- **严格单特性隔离**：不修改 `src-tauri/**` Rust 后端、不改 SQLite 表结构、不改 `FEAT-045` 知识图谱与 `FEAT-008` AI 索引切片。

---

## 2. 总体架构与核心渲染流水线

为兼顾**首包体积（延续 CR-165 `Reader` 拆包成果，无公式/流程图文档零额外解析开销）**、**大文档主线程不卡顿**与**最高等级 XSS 安全隔离**，采用「**Worker 结构化词法占位 + 按需懒加载渲染引擎 + 双通道受控安全净化**」架构：

```text
Markdown 原文 (source)
  │
  ▼ [1. markdown.worker.ts 后台线程]
  ├─ 文档级前置扫描：
  │   ├─ 首部 YAML Frontmatter 剥离 → 产出 <section data-md-frontmatter="..."> 结构化属性块（不进 h1~h6）
  │   └─ 全文 GFM Footnote 定义收集 [^id]: ... → 建立 definitions 字典并在尾帧产出 <section class="kb-footnotes">
  ├─ 自定义 Marked Extensions（先于默认 inline 强调执行）：
  │   ├─ Block Math (`$$...$$` / `\[...\]` / ```math|latex|katex) → 产出受控数学占位/或 Worker 内按需调用 KaTeX
  │   ├─ Inline Math (`$...$` / `\(...\)`, 含货币防误判守卫) → 先于 `*`/`_` 拦截，产出数学节点
  │   ├─ Mermaid Fence (```mermaid|mmd 及关键字匹配的 ```flowchart|graph|sequence) → 产出 <div class="kb-mermaid-slot" data-code="...">
  │   ├─ Callout Blockquote (`> [!TYPE][+-] title`) → 产出 <div|<details class="kb-callout" data-callout="type">
  │   ├─ Highlight (`==text==`) & FootnoteRef (`[^id]`) → 产出 <mark class="kb-md-mark"> 与 <sup class="kb-fn-ref">
  │   └─ Code Fence (```lang) → 产出带语言头与复制按钮槽位的 <div class="kb-code-card" data-lang="...">
  │
  ▼ [2. MarkdownContent.tsx 主线程接收 Chunk]
  ├─ 主文档 HTML 净化：DOMPurify 严格白名单（仍禁 script/iframe/object/embed/form/外链 img src/任意 style，
  │   仅对受控 `data-md-*` 槽位与 MathML 安全标签放行）
  ├─ 章节 ID 分配 (`allocateHeadingIds`) → 生成稳定 TOC（Frontmatter 与 Callout 标题不污染 TOC）
  ├─ 双链与内嵌增强 (`decorateLinks` v2)：
  │   ├─ `![[image.png|480]]` → 生成 `<img data-md-source="image.png" data-md-width="480">` 交由既有 4 并发 `resolveImage` 队列加载并接入点击缩放
  │   ├─ `[[#本页章节|别名]]` → 映射当前 `toc` 标题 slug 生成页内 `<a href="#h-..." class="kw-link kw-link-self">`
  │   └─ `[[跨篇笔记]]` → 保持 CR-088 三态（已解析 / 歧义候选 / 未解析新建）
  │
  ▼ [3. 按需懒加载增强层（仅当当前文档实际命中对应槽位时动态 import）]
  ├─ 命中 `.kb-math-slot` → 动态 `import('katex')`（离线 woff2 + `renderToString({ throwOnError: false, trust: false })`）
  ├─ 命中 `.kb-mermaid-slot` → 动态 `import('./mermaidRenderer')`（IntersectionObserver 视口优先渲染 + 主题响应 + 专用 SVG 净化 + 图/码切换 + 灯箱缩放 + 局部错误卡）
  └─ 命中 `.kb-code-card[data-lang]` → 复用 `@codemirror` 轻量词法器离线着色 + 一键复制反馈
```

---

## 3. 八大语法模块详细技术设计

### 3.1 Mermaid 图表渲染与沙箱隔离（对应 `AC-STORY-238-01`、`AC-STORY-238-07`）
1. **按需分包与零闲置开销**：
   - 新增依赖 `mermaid`（MIT 许可），通过 `() => import('mermaid')` 封装在独立异步 chunk `mermaidRenderer.ts` 中；不含 Mermaid 的普通 Markdown 文档**零字节加载**该 chunk。
2. **围栏识别规则**：
   - 标准语言名：`mermaid`、`mmd`（大小写不敏感）；
   - 兼容围栏：当语言名为 `flowchart`、`graph`、`sequence`、`gantt`、`mindmap` 且首行非空文本匹配对应 Mermaid 语法声明头时，自动识别为 Mermaid 图表。
3. **严格离线与安全配置**：
   ```ts
   mermaid.initialize({
     startOnLoad: false,
     securityLevel: 'strict', // 禁用一切 click 回调与内联脚本
     htmlLabels: false,       // 优先纯 SVG <text>/<tspan>，消除 foreignObject HTML 注入面
     suppressErrorRendering: true, // 禁止向 document.body 乱插全局报错 DOM
     theme: isDark ? 'dark' : 'neutral',
     themeVariables: isDark ? DARK_MERMAID_VARS : LIGHT_MERMAID_VARS,
   });
   ```
   - 渲染得到的 `svg` 字符串再经专用 `sanitizeMermaidSvg(svg)` 二次净化：`DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed', 'a'], FORBID_ATTR: ['onload', 'onerror', 'onclick', 'href', 'xlink:href'] })`；
   - 输入防护：单个 Mermaid 代码块上限 `64 KiB`、最大边/节点指令数有界检查，超限直接走局部降级提示卡并提供源码查看。
4. **交互外壳与主题同步**：
   - 每个图表挂载为卡片：顶栏左示 `流程图 · Mermaid`（自动识别具体图种：流程图 / 时序图 / 类图 / 状态图 / ER 图 / 甘特图 / 脑图 / 饼图），右设 `[图形 | 源码]` 分段按钮、`放大查看`（打开复用工作台模态层的矢量缩放查看器，支持 `50% ~ 300%` 缩放与适应窗口）与 `复制` 按钮；
   - 监听 `document.documentElement.dataset.theme`（`MutationObserver`），浅深色切换时以同一源码重新生成对应主题配色的 SVG 并替换缓存。
5. **单图语法错误局部容错**：
   - 先调用 `await mermaid.parse(code, { suppressErrors: false })` 捕获行列错误信息；若失败，仅在该 `.kb-md-diagram-card` 内渲染琥珀色诊断条（例如 `流程图语法未闭合（第 4 行）：Expecting 'SQE', got 'PS'`）＋ 下方带行号的原始代码块，**绝不调用 `MarkdownContent` 的整篇 `fallback()`**。

### 3.2 LaTeX 数学公式词法与离线排版（对应 `AC-STORY-238-02`）
1. **词法优先级与货币防误判算法**：
   - 新增依赖 `katex`（MIT 许可，自带全部本地 `.woff2` 字体，无任何联网行为）。
   - 在 `marked` 扩展中注册 `blockMath` 与 `inlineMath` tokenizer：
     - **块级 `blockMath`**：匹配独立行或跨行 `$$[\s\S]+?$$`、`\\\[[\s\S]+?\\\]`，以及语言为 `math` / `latex` / `katex` 的围栏代码块；
     - **行内 `inlineMath`**：
       - 支持 `\(...\)`；
       - 对单美元符 `$expr$` 实施四重守卫：
         1. 前一字符不能是 `\`（保留 `\$` 转义）或字母数字（避免 `foo$bar$`）；
         2. 开头的 `$` 后紧跟**非空白且非 `$`** 字符（排除 `$ 100`）；
         3. 结尾的 `$` 前紧跟**非空白且非 `\`** 字符，且不跨空行；
         4. 结尾的 `$` 后**不能紧跟数字或货币单位字母**（排除 `$100 - $200`）；若表达式内部为纯数字格式（如 `$19.99$` 无运算符/字母）且紧邻货币语境也可安全规避。
2. **安全渲染参数与样式放行**：
   - 调用 `katex.renderToString(tex, { displayMode, throwOnError: false, strict: 'ignore', trust: false, output: 'htmlAndMathml', maxSize: 20, maxExpand: 1000 })`：
     - `trust: false` 彻底禁止 `\url`、`\href{javascript:...}`、`\htmlId`、`\htmlStyle`、`\htmlData` 等潜在注入命令；
     - `maxExpand: 1000` 防止恶意递归宏定义（`\def\a{\a\a}`）耗尽 CPU/内存；
   - 由于 KaTeX 渲染在主线程完成 **DOMPurify 主文档净化之后**，针对独立 `.kb-math-slot` 的纯文本 `data-tex` 属性填入（或由 KaTeX 直接生成至独立容器节点），既避免主文档开放任意 `style` 属性带来的 CSS 注入风险，又完整保留 KaTeX 分数线、根号与上下标的 `em` 级精确定位。

### 3.3 YAML Frontmatter 安全提取（对应 `AC-STORY-238-03`）
- 在 `markdown.worker.ts` 对文档起始位置匹配 `/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/`（仅限文件第 1 行，正文中间的 `---` 仍按 `<hr>` 或表格处理，且上限 `16 KiB`）；
- 使用轻量无依赖行级 YAML 子集解析器（提取标量 `key: value` 与列表 `tags: [a, b]` / `- item`，不引入含任意对象反序列化风险的完整 YAML 库，解析不了的复杂嵌套平滑折叠为只读元数据源码查看）；
- 输出 `<header class="kb-frontmatter" data-md-frontmatter="1">`，展示文档标签胶囊与键值属性，**不产生任何 `<h1>~<h6>` 节点**，从根源消除闭合 `---` 变 `<h2>` 与污染右侧 TOC 的缺陷。

### 3.4 Callout / GitHub Alerts 语义块（对应 `AC-STORY-238-04`）
- 在 `blockquote` 渲染管线检测首段首行是否匹配 `/^\[!([A-Za-z]+)\]([+-])?(?:[ \t]+([^\n]*))?(?:\n|$)/`；
- 归一化类型映射为 6 套与工作台 `cr051-v6` 色板对齐的语义主题：
  - `info / note / todo` → 钴蓝（`--primary`）
  - `tip / hint / important` → 青绿/靛紫（`--teal` / `--violet`）
  - `success / check / done` → 翠绿（`--success`）
  - `warning / caution / attention / question` → 琥珀（`--warning`）
  - `danger / error / failure / bug` → 绯红（`--danger`）
  - `quote / cite / example` → 石墨灰（`--ink-2`）
- 当带有 `+` 或 `-` 折叠修饰符时，输出 `<details class="kb-callout" data-callout="..." open?>` + `<summary class="kb-callout-title">`，无需额外脚本即可获得原生键盘 Enter/Space 折叠与无障碍支持。

### 3.5 Obsidian 内嵌图 `![[...]]`、自锚点 `[[#...]]`、脚注与行内高亮（对应 `AC-STORY-238-05`）
1. **内嵌附件 `![[target|sizeOrAlt]]`**：
   - 扩展 `decorateLinks(holder, links, { headings })`：识别紧邻前导 `!` 的 `![[...]]`；
   - 若目标后缀为受支持光栅图片（`png / jpg / jpeg / gif / webp`）且已解析出相对路径（或当前目录同名图片），直接替换为 `<figure class="kb-md-embed-figure"><img data-md-source="..." alt="..." data-md-width="480" /></figure>`，无缝复用 `MarkdownContent.tsx:131` 现有的 4 并发 `resolveImage` 安全字节头校验管线，并在点击已加载图片时复用 `ImageZoomViewer` 放大浏览；
   - 若目标为非图片文档（如 `![[接口规范.pdf]]`、`![[子说明]]`），渲染为紧凑的库内嵌入引用跳转卡（显示文件图标 + 标题 + `点击打开原文档`）。
2. **本页自锚点 `[[#章节名]]` / `[[#章节名|显示文字]]`**：
   - `parseLinkInner` 允许 `name === '' && heading !== null`，标记 `selfAnchor: true`；
   - 在 `MarkdownContent.tsx` 完成全文 `toc` 汇总后，按归一化标题文本匹配当前文档 `toc` 中的 `id`，生成 `<a href="#${id}" class="kw-link kw-link-self"># ${display || heading}</a>`，点击直接复用现有 `#` 安全滚动定位。
3. **GFM 脚注 `[^id]`**：
   - Worker 扫描顶层 `^\[\^([^\]]+)\]:[ \t]+` 定义并生成稳定净化 ID `kb-fn-${slug}` 与返回锚点 `kb-fnref-${slug}-${n}`；点击角标与 `↩` 返回符均走页内 `#` 锚点定位。
4. **行内高亮 `==text==` 与只读任务框**：
   - 非代码区间 `/==([^\s=](?:[^=\r\n]*?[^\s=])?)==/` 渲染为 `<mark class="kb-md-mark">`；
   - 阅读态 `DOMPurify` 后处理统一为 `input[type="checkbox"]` 写入 `disabled` 属性，消除无效点击歧义。

### 3.6 围栏代码块离线语法高亮与复制（对应 `AC-STORY-238-06`）
- 排除已被 Mermaid / Math 接管的围栏后，普通代码块包裹为：
  ```html
  <div class="kb-code-block" data-code-lang="java">
    <div class="kb-code-head">
      <span class="kb-code-lang">java</span>
      <button type="button" class="kb-code-copy" data-action="copy-code">复制</button>
    </div>
    <pre><code class="language-java">...</code></pre>
  </div>
  ```
- 挂载后按语言名异步复用工作台已安装的 `@codemirror/lang-*` / `@codemirror/legacy-modes` 词法流对可见代码块生成轻量语义 token span（关键字 / 字符串 / 注释 / 类型 / 数字 / 注解），零新增语法库体积；事件委托处理 `.kb-code-copy` 点击写入剪贴板并切换 `已复制` 状态 1.5s。

---

## 4. 安全、性能、数据与兼容性设计

| 维度 | 设计约束与保障措施 |
| --- | --- |
| **XSS 与脚本隔离** | ① 主文档 `DOMPurify` 继续封禁 `script/iframe/object/embed/form/video/audio` 及外链 `href`/`src`；② KaTeX 强制 `trust: false` + `maxExpand: 1000`；③ Mermaid 强制 `securityLevel: 'strict'` + `htmlLabels: false` + 二次 SVG 白名单剥离事件与外链；④ Frontmatter 仅提取纯文本标量/数组，不执行任何模板表达式。 |
| **零外网请求（离线 100%）** | Mermaid JS、KaTeX JS/CSS/WOFF2 字体与 CodeMirror 词法器全部本地打包，不请求任何外部 CDN、字体或图片 URL。 |
| **性能与包体积预算** | `Reader` 首屏主包不预加载 `mermaid` 或 `katex`；仅当打开的 Markdown 文档含对应标记时按需加载对应异步 chunk。单篇多流程图文档使用 `IntersectionObserver`（`rootMargin: '320px'`）视口优先渲染，避免 20 张大图同时阻塞主线程。 |
| **编辑往返与导出兼容** | ① `MarkdownInlineEditor` 保持现有 `protected` 原样保留与 `code_block` 纯文本编辑，修改普通段落写回磁盘不改动未编辑块字节；② 导出 Word（`exportKnowledgeWord`）读取 `#pageContentBox` 时，已渲染的公式文本与图表说明均可随正文导出。 |
| **数据库（DB）** | 无持久化表结构变更，DB 不适用。 |
| **滚动条（`UI-SCROLL-001`）** | 正文区 `.kb-main`、右侧目录 `.kw-sidebar-scroll`、宽流程图容器 `.kb-diagram-stage`、宽公式块 `.kb-math-block` 与代码块 `pre` 全部继承全局 `scrollbar.ts` 的 700ms 按需滚动显隐，不设常显滚动条、不用 `overflow: hidden` 裁切宽图/宽公式、滚动停止 700ms 后透明隐藏且布局零跳动。 |

---

## 5. 代码变更拆分与验证结果

### 5.1 拟变更文件清单（单特性 `FEAT-009` 边界内）
1. `package.json`：新增固定版本 `mermaid`（MIT）与 `katex` + `@types/katex`（MIT），登记第三方许可证；
2. `src/modules/knowledge/markdown.worker.ts`：接入 Frontmatter 前置提取、Math 前置词法 token、Mermaid 槽位输出、Callout 块转换、GFM 脚注、`==高亮==` 与代码块卡片头部结构；
3. `src/modules/knowledge/mermaidRenderer.ts`（新增懒加载子模块）：主题同步 Mermaid 初始化、语法预检、SVG 二次净化与内存 LRU 缓存；
4. `src/modules/knowledge/mathAndCodeEnhance.ts`（新增懒加载子模块）：KaTeX 按需渲染与复用现有 CodeMirror 语言词法器的代码块着色；
5. `src/modules/knowledge/linkRender.ts`：补齐 `![[附件图|尺寸]]` 与 `[[#本页章节]]` 解析；
6. `src/modules/knowledge/MarkdownContent.tsx` & `markdown-reading.css`：挂载后按需激活公式/图表/代码着色、图/码切换、图表放大灯箱、代码一键复制、只读任务框及浅深色样式。

### 5.2 验证与回归计划
- **设计阶段（本轮执行）**：运行 `node docs/Test/verify-cr172-design.mjs`，通过唯一公开入口 `仿真原型UI.html?design=knowledge-markdown-cr172` 在无头 Edge（禁用 `--hide-scrollbars`）对 8 类语法、图/码切换、灯箱放大、局部错误降级、浅/深主题、`1440 / 900 / 390` 视口及 `UI-SCROLL-001` 700ms 动态滚动与嵌套隔离执行自动化检查并逐张人工目视审查截图。
- **正式实现阶段（待用户授权编码后执行）**：
  1. `tsc --noEmit` 与 `vite build`（校验 `mermaid` / `katex` 独立拆入异步按需 chunk，不膨胀 `App` 与 `Reader` 首包）；
  2. 扩展语法安全与边界单测（货币 `$100` 不误判、公式 `$a_1 + b_2$` 不变斜体、Frontmatter 不进 TOC、恶意 SVG/LaTeX 注入零执行、单图/单公式损坏局部降级、ProseMirror 编辑保存原件字节无损）；
  3. 正式软件组件 Playwright 成对视觉对照（与 `UI-CR172-v1` 同视口同样例截图逐项比对 + `UI-SCROLL-001` 三帧动态滚动核验）。

### 5.3 实际实施记录（2026-12-18）

- 用户于 2026-12-18 回复「授权编码」。实际落地：`package.json` / `package-lock.json` 新增 `mermaid ^11.17.2`、`katex ^0.16.47`；修改 `src/modules/knowledge/markdown.worker.ts`、`MarkdownContent.tsx`、`linkRender.ts`；新增 `markdownEnhancements.ts`、`markdownCodeHighlight.ts`、`markdown-extensions.css`（§5.1 中 `mermaidRenderer.ts` / `mathAndCodeEnhance.ts` 的草案名按实际拆分合并为这两份实现）。
- 验证：`npx tsc --noEmit` 通过；`npx vite build` 通过（katex / mermaid.core / markdownEnhancements 独立异步 chunk）；`node scripts/verify-cr172-software.mjs` **20/20 通过、7 张截图、0 页面异常**。详见 [REPORT-CR172 正式实现验证](../Test/REPORT-CR172-知识库Markdown扩展语法正式实现验证.md)。
