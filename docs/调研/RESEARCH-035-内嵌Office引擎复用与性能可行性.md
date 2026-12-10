# RESEARCH-035：内嵌 Office 引擎复用与性能可行性

- 日期：2026-12-09；负责人：主代理；唯一归属 [FEAT-009](../Plan/Feature/FEAT-009-知识库目录与正文阅读.md)／[STORY-118](../Plan/Story/STORY-118-知识库编辑与绘图技术调研.md)。
- 来源：用户“调研一下genoffice，看能否直接抄一下他的代码，让知识库本身具备office能力，速度比onlyoffice”。本轮评估能否更快，不自行确定具体提速指标。
- 层级与边界：调研／方案；仅更新本报告、调研追踪、导航及本地参考索引。未修改正式源码、依赖、运行配置、UI 或构建产物；没有换内核的正式编码授权。
- 状态：源码核查完成，方案待评审；同文件性能、视觉与保存兼容性未实测。现行 ONLYOFFICE 需求不因本报告改变。
- 方法：浅克隆公开仓库，固定 `52e5d1e4b13929738261e48a5ae85f2a3e0e59ab`；阅读许可、包清单、打开／保存、渲染、渐进加载、桥接及测试。未安装或执行上游、未调用模型、未访问新的私人文档。GitHub 搜索 API 成功定位项目，随后遇限流，改为 Git 克隆与固定提交原件核查。

## 1. 建议结论

**可以在履行许可义务后直接复用大量代码，技术上可让知识库内嵌 Word／Excel／PPT 的阅读和编辑。建议分模块移植，先对 PPTX 做隔离验证，再决定是否替换现有内核。尚无同样本证据证明它比 ONLYOFFICE 更快。**

这不是一个包装 ONLYOFFICE 的壳：DOCX 使用自有 OOXML 解析／补丁保存与 Tiptap／ProseMirror；PPTX 使用自有解析／元素补丁保存与 RenderTree／Konva；XLSX 使用 Rust 读取／计算引擎、Univer 界面和 OOXML 写回层。它具备可复用的核心代码。

| 选择 | 收益 | 风险与代价 | 建议 |
| --- | --- | --- | --- |
| 整套复制 Electron 应用 | 最接近上游完整形态 | 带入另一套运行时、文件／设置／AI／更新体系；不能自然继承知识库授权与保存 | 不作为内嵌接入首选 |
| 移植引擎与编辑器，宿主接 Tauri | 在现有正文区实现阅读／编辑，复用现有文件与权限体系 | 要适配 Node/Electron API、字体和依赖；不是复制几个 React 组件即可完成 | **首选；PPTX 先验证，DOCX／XLSX 分阶段** |
| 仅接 CLI／MCP | 快速补充 AI 创建／修改 Office 产物 | 不提供正文区交互编辑，不能独立满足“知识库本身具备 Office” | 可作独立后续增强 |

## 2. 源码证据与可复用范围

所有上游链接固定到同一提交。存在源码、包说明或测试不等于本项目集成已通过。

| 能力 | 实读证据 | 可拿到什么／适配边界 |
| --- | --- | --- |
| DOCX 引擎 | [parse.ts:451](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/packages/docx-engine/src/parse.ts#L451)、[patch.ts:1006](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/packages/docx-engine/src/patch.ts#L1006) | 原始内容锚点、段落／结构补丁保存；满足未改条件时返回原始文件字节。完整编辑界面还依赖 apps/docs 的转换、分页、字体和交互，不只一个 engine 包 |
| DOCX 性能机制 | [parse-off-thread.ts](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/apps/docs/src/renderer/parse-off-thread.ts)、[phased-content.ts](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/apps/docs/src/renderer/phased-content.ts) | Worker 转移 ArrayBuffer；先挂载 64 块，再每次追加 128 块，192 块以下一次挂载。完整解析与首屏 DOM 构造是不同阶段；保存必须等尾部加载完成 |
| PPTX 引擎 | [index.ts:1179](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/packages/pptx-engine/src/index.ts#L1179)、[zip.ts:68](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/packages/pptx-engine/src/zip.ts#L68) | 自有模型、母版／布局继承、元素补丁、未理解对象 passthrough；存在 Node crypto、Buffer、流式文件 API，不能直接当纯浏览器包导入 Tauri |
| PPTX 渲染与操作 | [pptx-render/package.json](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/packages/pptx-render/package.json)、[slides-main.ts:1180](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/apps/slides/src/main/slides-main.ts#L1180)、[Slides preload](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/apps/slides/src/preload/index.ts) | EMU→px、文本度量、RenderTree、Konva；主进程持有模型／编辑会话，preload 经 Electron IPC 暴露操作。Tauri 需替换这层桥接，同时接字体和保存 |
| XLSX 读取／计算 | [Rust Cargo.toml](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/apps/sheets/native/xlsx-engine/Cargo.toml)、[lib.rs:278](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/apps/sheets/native/xlsx-engine/src/lib.rs#L278)、[xlsx-sidecar-client.ts](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/apps/sheets/src/main/xlsx-sidecar-client.ts) | calamine／IronCalc、JSON 行协议 sidecar、区域读取、索引与取消。可保持独立 Rust 进程，宿主改接 Tauri；不能直接复制 Node child_process 客户端 |
| XLSX 界面／写回 | [Sheets package.json](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/apps/sheets/package.json)、[xlsx-gateway](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/packages/xlsx-gateway/package.json) | Univer 0.25.1 系列界面、OOXML patch、公式／透视／图表域逻辑；gateway 本身不含 Electron／Univer，但完整能力还依赖应用层 |

上游 CLI 和 MCP 可为 AI 访问文档提供另一入口，但不能代替 UI 移植；本轮没有核完整工具路由与权限实现，不把它们列为可立即接通的受检能力。PDF、Markdown、HTML、账号与 AI 供应商体系不纳入本次移植建议。

## 3. “直接抄”的许可结论

- [根 LICENSE](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/LICENSE) 是 Apache-2.0。允许商业使用、修改、分发；须提供许可文本、保留相关版权／归属，修改文件须有明确修改说明，并保留适用 NOTICE。仅改包名或删除来源不符合要求。
- [NOTICE](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/NOTICE) 单独列出字体、Unicode、WordNet、Fluent 图标等来源。完整第三方通知在打包时生成，源码仓中没有现成完整产物，不能因此认为没有第三方义务。
- [ee/LICENSE](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/ee/LICENSE) 是独立企业许可，生产使用／分发需协议；**不纳入复制范围**。本轮核到所读主要应用／引擎包清单无 ee 直接依赖，不能替代最终依赖闭包扫描。
- [vendor/mtx/LICENSE](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/packages/pptx-engine/src/vendor/mtx/LICENSE) 为 MPL-2.0，`ctf.ts`／`lzcomp.ts` 明示来自 libeot。分发涉及该部分时，需按 MPL 对受覆盖文件提供源码与通知；不能用根目录 Apache 声明覆盖这些文件。这也说明 README“运行依赖均为宽松许可”的概述不足以放行所有 vendored 代码。
- 品牌／Logo 不随 Apache 授权。界面使用本项目名称，法定版权归属保留。移植前逐文件固定许可证、依赖闭包、字体／WASM／native 包和通知输出；当前不是完成法律与发行合规审查。

## 4. 速度：有提速机会，尚未证明

本项目已有 [BUG-045 实测](../Test/REPORT-BUG045-Office打开性能验证.md)：同一 33,381,449 字节、66 页 PPT，标准优化构建在服务已启动时首次 `onDocumentReady` 为 **24.998 秒**，两次缓存重开 **2.029／1.777 秒**。这是特定版本和样件的历史结果，且不是严格的点击到首张可操作指标；本轮未重新测当前便携版。

现行源码已包含后台预热、宿主准备缓存、只读转换 key 复用、取消及隐藏暂停，不能拿早期每次重转换的旧结论来比较。现行文件包括 `src-tauri/src/commands/kb_onlyoffice.rs` 和 `src/modules/knowledge/OnlyOfficeDocument.tsx`。历史报告指出剩余冷开等待主要在服务取文件之后，不能全部归因于单一转换函数。

| 可能更快的机制 | 证据能支持到哪里 | 实际限制 |
| --- | --- | --- |
| 移除 Document Server／HTTP 文档取回／iframe 编辑器初始化路径 | 有自己的解析和渲染，实现上可不经过这些固定环节 | 移植后仍有文件读写、模型传输、字体、Canvas 和安全检查，不等于零准备 |
| DOCX Worker＋分段挂载 | 不让解析长期阻塞 UI，限制首轮 DOM 构造 | 不是只解析第一页；特殊 altChunk 可回退 UI 线程；大文档依然可能慢 |
| XLSX 渐进索引＋视口读取 | 普通大数据表可先提供局部区域 | Rust `lib.rs` 在发现 drawings／charts／embeddings／特定图片时禁用渐进路径；不能保证复杂 Excel 同样获益 |
| 局部补丁保存 | 有保留原 XML／媒体的机制，可减少不必要重建 | PPTX `savePptx` 仍重组 ZIP，流式写出解决连续大缓冲内存问题，不自动等于局部磁盘写或固定更快 |

**两个关键反证**：PPTX 的 `PackageArchive.open` 在计量解压检查后仍遍历全部 ZIP 条目读入内存；`openPptx` 遍历全部幻灯片，应用层先构建全部渲染页，不能宣传为“第一页按需解析”。DOCX 上游 [122 页 benchmark](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/apps/docs/tests/phased-open-122p-benchmark.test.ts) 明确以工作量而非墙钟计时断言，jsdom 不提供实际布局；其历史 97 秒描述不是优化后的成绩，更不是与 ONLYOFFICE 的公平对照。

上游 [大型 XLSX benchmark 脚本](https://github.com/genspark-ai/genoffice/blob/52e5d1e4b13929738261e48a5ae85f2a3e0e59ab/apps/sheets/scripts/benchmark-large-xlsx.ts) 分开测 open、首视口、全索引，并要求外部样件；本轮没有执行它，也没有 GenOffice 的本机毫秒成绩。因此不提供虚构的加速倍数。

## 5. 接入建议与技术取舍

### 5.1 先做 PPTX 隔离验证

PPT 是本项目已有明确慢样件和历史基线的格式。建议先验证“同一知识库正文壳内直接显示 PPTX”，同时保留现有内核；通过后再增加编辑保存。

可选技术路径：

1. **引擎放浏览器 Worker、文件／保存放 Rust**：更符合 Tauri 现有体系，不额外带 Node；代价是替换 PPTX 引擎的 Node crypto／Buffer／文件流、字体扫描与部分宿主依赖，需要浏览器依赖闭包验证。
2. **本地 Node sidecar 持有引擎，Tauri 桥接**：更接近原实现，可降低第一轮 TS 引擎移植量；代价是分发运行时、JSON／二进制模型传输、生命周期及额外内存，且 Electron 字体／窗口 API 仍要拆除。

推荐正式方向为方案 1；若依赖闭包成本过大，隔离验证可先用方案 2 测出引擎本身的性能上限，再决定是否值得继续。不将这个取舍登记为已确认架构，也不为调研擅自引入任一运行时。

后续移植范围候选：PPTX engine／render／ops，必要的字体度量、编辑状态与组件；DOCX engine 加必要分页／Tiptap 转换；XLSX Rust engine／gateway 加受检 Univer 界面。上游 React 19、Tiptap 3、Vite 7 与本项目 React 18、现有 ProseMirror／Vite 6 有差异，禁止直接全局升级依赖以迁就整包复制。

### 5.2 保持原件和能力真实性

- 现有哈希冲突检测、受管工作副本、原子替换、取消／超时和权限复核必须保留；上游直接路径保存不能替代本项目契约。
- `savePptxToFile` 会先截断目标，上游自己通过同目录临时文件＋原子替换包装；本项目不得直接把知识原件路径传给它。
- “字节保留”须区分整文件、ZIP 内条目、原始 XML 片段和未知对象。PPTX 保存重新生成 ZIP；命名空间前缀存在规范化，不能承诺任意文件保存后整包字节不变。DOCX 未改返回原字节也有具体条件。
- 原样保留未知对象不等于可视正确或可编辑；OLE、外链图表、SmartArt、动画、中文断行／字体、公式须独立核对。旧 DOC／XLS／PPT 是转换为新格式副本，不能承诺原旧格式写回。
- 上游 DOCX 打开存在 512MiB 上限，ZIP 有部件／解压预算；不能静默复制为本项目新的文件体积拒绝门槛，也不能删除解压安全检查来换速度。须结合现行 CR-112 的无任意体积拒绝要求另行设计。
- 新引擎不新增知识授权／检索语义；缓存是否复用现有账本、目录与清理策略由 LLD 确定，不预设数据库迁移。

## 6. 验证计划与下一步

以下是建议验证，均**未执行**，不作为产品已确认验收标准。

| 项目 | 建议做法／放行条件 |
| --- | --- |
| 性能 | 同机器／电源／字体／视口／文件 SHA，按“应用全冷、应用已启动但文件无缓存、同版热开”分组；交替顺序、多轮记录中位数／P95与内存。统一从点击到首张实际绘制且可操作计时，另计全量就绪，不用占位或解析结束代替 |
| 样件 | 获授权的 BUG-045 同一 66 页 PPT；中文、多图、图表／外链缓存、嵌入对象、复杂形状；DOCX 长文分页、XLSX 大纯数据与含图表分别验证。不因已有报告而擅自获取更多私人文件 |
| 保存 | 未改／改一处／增删页、保存失败、原件外改冲突、强制退出恢复；重开比对正文、部件关系及缓存，原件校验保护，必要时在原生 Office 复核 |
| UI | 先出正文、工具栏、失败／不支持／保存冲突与窄深色设计，登记当前设计版本后才开发；成对核对同样件视觉，不以未知内容保留替代显示正确 |
| 滚动 | UI-SCROLL-001：正文、缩略图、编辑区及长错误的初始隐藏／实际滚动显示／停止隐藏、嵌套隔离、编辑选区保持；正式任务完整读取规范并记录版本与动态证据 |
| 授权／隔离 | 保留知识读写权限、路径边界、哈希 CAS、宏／外链／OLE 既有策略；缓存污染、取消、进程重启与超时可复核 |
| 迁移门槛 | 先列必须保真的对象与最低编辑范围，再比较速度；性能更快且必需能力不退化才讨论默认切换。不支持项需要明确提示或回退，不能靠丢内容实现提速 |

建议推进顺序：**PPTX 打开与性能验证 → PPTX 编辑保存 → DOCX → XLSX**。前一格式的收益不代签后一格式结果。PPTX 和 DOCX 在同一 FEAT-009 下按故事小步推进；AI 工具与知识授权另按所属 Feature 明确边界。

需要用户决策的是是否接受这一试点方向、必须保真的高级对象和编辑范围，以及最终是替换还是保留备用；不需要为了完成本轮只读调研反复确认。正式开发另需明确编码授权，之后更新 PRD／Story、LLD、可操作 UI 与验证工作包；当前无发布、迁移或验收状态变更。

## 7. 本轮实际核查与限制

- 已完成：项目定位、固定提交克隆、主要许可与企业目录区分、DOCX／PPTX／XLSX 关键链路读取、上游测试语义核对、本项目现行打开缓存／保存契约和历史性能报告对照。
- 文档验证：本报告相对文件链接逐项检查，失效 0；本轮涉及的受管文档 `git diff --check` 通过；参考目录仍被 `.gitignore` 排除，上游固定快照工作区无修改。仅为文档交付，未运行正式软件构建或测试。
- 未执行：上游构建／测试／程序启动、同样本速度比较、视觉保真、编辑后 Office 互通、完整传递依赖／发行许可核查。本轮文档检查不等于这些项目通过。
- 2026-12-10 独立工作区复验已完成，实际结果见 [REPORT-RESEARCH035](../Test/REPORT-RESEARCH035-GenOffice独立工作区验证.md)：DOCX 核心测试通过，PPTX 全量 schema 校验受 `xmllint` 缺失阻塞，XLSX gateway 有一项默认高迭代哈希超时；Docs／Slides 构建与 Rust sidecar 检查通过。仍无 ONLYOFFICE 同样本速度结论。
- 追踪：本项目相关现行基线见 [CR-112](../PRD/CR-112-知识库阅读与Office组件整合.md)、[性能工作包](../LLD/WP-FEAT009-Office打开性能.md)、[BUG-045 验证](../Test/REPORT-BUG045-Office打开性能验证.md)。本调研只扩充 STORY-118 的研究证据，不覆盖历史验收或把 2026-11-27 的旧预览路线重新设为现行。
