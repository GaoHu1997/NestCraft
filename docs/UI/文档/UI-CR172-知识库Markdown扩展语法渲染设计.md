# UI-CR172-v1：知识库 Markdown 流程图、数学公式与扩展语法完整解析设计

- **版本与状态**：`UI-CR172-v1` · **已授权编码 · 已实现，待验收**（2026-12-18）
- **唯一归属层级**：[EPIC-005 知识阅读与项目授权](../../Plan/Epic/EPIC-005-知识阅读与项目授权.md) → [FEAT-009 知识库目录与正文阅读](../../Plan/Feature/FEAT-009-知识库目录与正文阅读.md) → [STORY-238 知识库 Markdown 流程图、公式与扩展语法完整解析](../../Plan/Story/STORY-238-知识库Markdown流程图公式与扩展语法解析.md)（`AC-STORY-238-01` ～ `AC-STORY-238-08`）
- **关联需求与技术方案**：[CR-172 需求规格](../../PRD/CR-172-知识库Markdown流程图公式与扩展语法解析补齐.md) · [LLD-CR172 技术方案](../../LLD/LLD-CR172-知识库Markdown流程图公式与扩展语法渲染方案.md)
- **唯一公开可操作原型入口**：[仿真原型UI.html?design=knowledge-markdown-cr172](../仿真原型UI.html?design=knowledge-markdown-cr172)（内部运行资源：[knowledge-markdown-cr172/index.html](../knowledge-markdown-cr172/index.html)）
- **设计验证记录与资源指纹**：[cr172-design-results.json](../../Test/cr172-design-results.json) · [REPORT-CR172](../../Test/REPORT-CR172-知识库Markdown扩展语法设计验证.md) · [13 张验证截图](../../Test/screenshots/cr172-design/)
  - `docs/UI/仿真原型UI.html` SHA-256：`031e91ab80a7d53c6026aae9f4c51e91c3c5ecc397a077e0fb7443b7174581bf`
  - `docs/UI/knowledge-markdown-cr172/index.html` SHA-256：`f569268ccfe8ac0a5cabc8ef9ecae06f1f636a32e6b867c00e2df4dc9a5ea61a`
  - `UI-SCROLL-001`（[UI-CR049-v1](UI-CR049-滚动条按需显示.md)）SHA-256：`a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`
- **对应正式软件实现（已落地）**：`src/modules/knowledge/MarkdownContent.tsx`、`markdown.worker.ts`、`linkRender.ts`、`markdownEnhancements.ts`、`markdownCodeHighlight.ts`、`markdown-extensions.css`。

---

## 1. 设计继承与本次新增/替代边界

| 界面区域 / 规则 | 采用基线 | 本版（`UI-CR172-v1`）继承与新增说明 |
| --- | --- | --- |
| 知识库阅读器三栏外壳 | `UI-CR111-v2` + `UI-CR157-v1` | **完整继承**：最左 `46px` 活动栏（仅 `目录 / 管理` 两项，插件已迁设置中心）、左侧空间文件树、顶栏 `44px`（折叠开关 / 文件名 / 保存状态 / `阅读 \| 编辑` 双页签 / 目录开关）、正文最大阅读宽 `840px`、右侧纯净章节目录、文末只读「引用本文」反向链接卡。 |
| Markdown 连续流与原文模式 | `UI-CR084-v1` + `UI-CR112-v2` | **完整继承**：保留「排版阅读 / 查看原文」无损往返能力与大文档连续排版流，不分页截断。 |
| Mermaid 图表卡片与缩放灯箱 | **新增**（替代原普通素色 `<pre><code>` 回退） | 将 ```` ```mermaid ````（及 `mmd` / 兼容流程围栏）解析为带 `36px` 轻量工具条的 `.kb-md-diagram-card`：左示图种微标，右设 `[图形 \| 源码]` 分段切换、`放大`（矢量多档缩放灯箱，支持 `Escape` 关闭）与 `复制` 按钮；浅/深色主题自动切换节点填充与连线色板；单图语法错误局部降级为琥珀色诊断条＋源码，绝不破坏全文其余排版。 |
| LaTeX 行内与块级数学公式 | **新增**（修复原裸露 `$` 与下标 `_` 斜体错乱） | 行内 `$...$` / `\(...\)` 采用数学衬线字体等比例内联排版；块级 `$$...$$` / ```` ```math ```` 采用 `surface-2` 柔底圆角卡居中呈现，超宽公式块内按需横向滚动；`$100 ~ $200` 货币与代码变量 `$WORKSPACE_ROOT` 保持字面量；单公式未闭合仅原位琥珀虚线框提示。 |
| 其余 6 类扩展语法视觉组件 | **新增补漏** | ① **YAML Frontmatter**：顶部 `10px` 圆角属性胶囊栏（标签青绿胶囊＋双列键值，超 4 项可展开/收起，零 `<h2>` 误判、零 TOC 污染）；② **Callout / Alerts**：`3.5px` 语义左边框＋图标标题＋`+/-` 原生 `<details>` 折叠；③ **Obsidian `![[图片\|尺寸]]` 与 `[[#本页锚点]]`**：受检内嵌图框（点击灯箱缩放）与青绿胶囊页内锚点；④ **GFM 脚注 `[^1]`**：上标角标与文末分割线脚注双向锚点；⑤ **围栏代码块**：`32px` 语言头＋一键复制反馈＋复用已有词法器的浅深双主题着色；⑥ **`==高亮==` 与只读任务框**：主题自适应 `<mark>` 荧光底色，阅读态任务复选框 `disabled` 只读化。 |
| 滚动条行为 | [UI-SCROLL-001 / UI-CR049-v1](UI-CR049-滚动条按需显示.md) | **强制遵守**：正文主滚动区 `.kb-main`、左侧文件树、右侧目录 `.kw-sidebar-scroll`、宽流程图容器 `.kb-diagram-stage`、超宽块级公式 `.kb-math-block` 与代码块 `pre` 初始及纯悬停全透明隐藏，仅在实际滚动的目标容器显示 `--muted-2` 细滑块，连续滚动重置计时，停止 `700ms` 后自动隐藏，嵌套滚动互不唤醒且正文宽度 `0px` 跳动。 |

---

## 2. 场景与状态覆盖矩阵

参考视口：`1440×900`（宽屏工作台）、`900×900`（中等窗口）、`390×844`（超窄响应式）、`1280×680`（动态滚动校验），覆盖 `light` 与 `dark` 双主题：

| 场景编号 | 对应 AC | URL 参数 / 触发方式 | 视觉与交互表现 | 验证截图证据 |
| --- | --- | --- | --- | --- |
| `SC-172-01` | `AC-01~06` | `?design=knowledge-markdown-cr172&scene=ready&theme=light` | 正常排版阅读全景：Frontmatter 属性胶囊栏（右侧 TOC 仅 7 个真实章节）、Mermaid 流程图与时序图 SVG、LaTeX 行内/块级公式（`$100~$200` 未误判）、Callout 提示与折叠卡、`![[内嵌图]]`、`[[#本页锚点]]`、`==高亮==`、Rust 着色代码块与 GFM 脚注、文末引用本文卡完整呈现。 | `01-1440-light-overview-top.png`、`02-1440-light-math-callout-embed.png`、`03-1440-light-code-footnotes-refs.png` |
| `SC-172-02` | `AC-01` | `&scene=diagram-zoom` 或点击图表「放大」/「源码」 | 图表卡片可就地切换「图形 / 源码」；点击「放大」打开居中矢量灯箱弹窗，支持 `75% / 100% / 135%` 真实尺寸缩放与 `Escape` 关闭。 | `04-1440-light-diagram-zoom-modal.png` |
| `SC-172-03` | `AC-01/02` | `&scene=syntax-error` | 局部语法错误容错：第 1 幅未闭合流程图就地显示琥珀色错误行诊断与原始代码，未闭合行内公式原位琥珀提示；同篇第 2 幅时序图、块级 RRF 公式与其余章节 100% 正常排版，不触发全文源码降级。 | `05-1440-light-partial-error-isolation.png` |
| `SC-172-04` | `AC-07` | `&scene=edit-protect` 或切换顶部「编辑」/「查看原文」 | 切入「编辑」模式时阅读辅助栏自动隐藏，普通段落可直接编辑，Frontmatter / Mermaid / LaTeX 公式原字节受保护不丢失；「查看原文」完整呈现原始 Markdown。 | `06-1440-light-edit-mode-protection.png` |
| `SC-172-05` | `AC-01/08` | `&scene=ready&theme=dark` | 深色主题：阅读器纸张、Mermaid 节点填充（`#1e293b` / `#142f28`）与连线（`#94a3b8`）、公式文字、Callout 柔底与代码语法高亮同步切换高对比深色令牌。 | `07-1440-dark-overview.png`、`08-1440-dark-math-and-code.png` |
| `SC-172-06` | `AC-08` | `900×900` 与 `390×844` 视口 | `900px` 自动收起右目录抽屉；`390px` 自动收起左右侧栏抽屉并将 Frontmatter 改为单列栅格，宽图与长公式在各自卡片内安全滚动，整页 `scrollWidth <= innerWidth` 零横溢。 | `09-900-light-medium-viewport.png`、`10-390-dark-narrow-responsive.png` |
| `SC-172-07` | `AC-08` | `UI-SCROLL-001` 700ms 动态序列与嵌套横向滚动 | 初始静止与纯悬停无滑块 → 纵向滚动激活细滑块 → 连续滚动保持 → 停止 700ms 消失（正文宽恒为 `756px`）；横向滚动超长块级公式仅唤醒公式容器自身，父级正文区零误唤醒。 | `11-scroll-01-idle.png`、`12-scroll-02-scrolling.png`、`13-scroll-03-stopped.png` |

---

## 3. 设计验证结论与软件开发准入边界

- **设计验证结果（2026-12-18）**：Windows / Microsoft Edge Headless（禁用 `--hide-scrollbars`），执行 `node docs/Test/verify-cr172-design.mjs`，**26/26 项检查全部通过、0 页面异常、0 `console.error`**。首轮人工图审捕获的 3 处细节（CSS `[hidden]` 优先级、折叠 Callout 标题残留 `[!WARNING]-` 字样、灯箱 135% transform 缩放边距）已当场修正并复跑通过，最终 13 张截图全部经人工逐张目视核验无误。
- **实施与验收状态**：用户 2026-12-18 回复「授权编码」后已在 `FEAT-009 / STORY-238` 单特性工作包内按 `UI-CR172-v1` 实施。`node scripts/verify-cr172-software.mjs` **20/20 通过、7 张软件截图、0 页面异常**；具体见 [REPORT-CR172 正式实现验证](../../Test/REPORT-CR172-知识库Markdown扩展语法正式实现验证.md)。真实 Tauri 桌面宿主全量视觉与用户验收仍未执行。
