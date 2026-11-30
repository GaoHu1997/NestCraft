# RESEARCH-014：知识库 Office 与绘图开源选型

- 版本：v0.2，2026-11-27；类型：开源选型与线上能力补充核实；关联 [STORY-118](../Plan/Story/STORY-118-知识库编辑与绘图技术调研.md)；[NestCraft 落地方案](../LLD/LLD-FEAT-009-知识资料编辑与绘图方案.md)。
- 选型条件：Windows Tauri 2／WebView2、React 18／Vite、单用户本地文件库；看能否离线运行、重开原件、独立分发、接入保存和权限。候选能力来自上游文档、入口源码及许可证；尚未安装、编译或跑真实编辑器，不把厂商兼容性描述当实测。

## 0. 补充核实：线上在线文档、在线表格与 ONLYOFFICE

**原调研遗漏了线上产品的 ONLYOFFICE 编辑链路，现更正。** 截至 2026-11-27，[线上知识库页面](https://doc.zyplayer.com/doc-wiki)直接加载 [ONLYOFFICE Documents API](https://office.zyplayer.com/web-apps/apps/api/documents/api.js)；该 API 返回 HTTP 200、约 65 KB，文件头包含 `Ascensio System SIA`、`DocsAPI`、`DocEditor` 和 AGPL 许可信息。

线上主脚本 [main-CK34g4z6.js](https://doc.zyplayer.com/assets/main-CK34g4z6.js)（检查时约 2.23 MB）包含以下确定事实：

1. 调用 `POST /doc-wiki/open-api/getOnlyofficeConfig` 获取编辑器配置。
2. 请求包含 `url`、`name`、`key`、`fileType`、`pageId`、`version`、`mode`、`zoom` 等参数。
3. 查看时传 `mode: "view"`，编辑时传 `mode: "edit"`。
4. 得到配置后执行 `new DocsAPI.DocEditor(editorId, config)`，由 ONLYOFFICE 负责文档、工作表和幻灯片编辑界面。
5. 页面受 `systemSetting.onlyOfficeEnable` 控制；关闭时显示未配置服务并提供下载入口。

从前端固定脚本可取得两组格式：

| 线上 ONLYOFFICE 操作 | 扩展名 |
| --- | --- |
| 查看 | `doc`、`ppt`、`xls`、`docx`、`pptx`、`xlsx`、`csv`、`oform`、`docxf`、`wps` |
| 编辑 | `doc`、`ppt`、`xls`、`docx`、`pptx`、`xlsx`、`csv`、`oform`、`docxf`、`pdf`、`wps` |

前端脚本还显示该产品并非所有格式都交给 ONLYOFFICE：该页面另有 PDF.js、Luckysheet、富文本、Markdown、draw.io、Excalidraw、Univer、脑图等按格式路由的编辑器或查看器。图片、音视频和大量文本／代码扩展名由各自的查看路径处理。它们不能全部被概括为 ONLYOFFICE 能力。

同日从主脚本的 `allSupportTypes` 与相邻路由数组可取得下列线上扩展名集合。下表是**前端声明的支持集合**；“查看／编辑”是路由及已见的编辑器能力，不能替代逐样件保真与保存验证。

| 路由类别 | 完整扩展名集合 | 已知操作与实现 |
| --- | --- | --- |
| 图片 | `jpg`、`jpeg`、`jfif`、`png`、`gif`、`webp`、`bmp`、`svg`、`svgz` | 图片查看；不是 Office 编辑。 |
| 音频 | `mp3`、`wav`、`ogg`、`aac`、`flac`、`webm` | 音视频查看器。 |
| 视频 | `mp4`、`webm`、`ogv`、`ogg` | 音视频查看器。 |
| 文本／代码 | `txt`、`md`、`css`、`js`、`html`、`htm`、`xml`、`json`、`properties`、`vue`、`yml`、`yaml`、`sql`、`java`、`c`、`cpp`、`py`、`php`、`go`、`rb`、`sh`、`bat`、`log`、`conf`、`ini`、`gitignore`、`dockerfile`、`mdown`、`markdown`、`rst`、`pl`、`asp`、`aspx`、`jsp`、`r`、`ipynb`、`tex`、`texi`、`texinfo`、`groovy`、`scala`、`lua`、`swift`、`kt`、`kts`、`clj`、`cljs`、`cljc`、`coffee`、`dart`、`erl`、`hrl`、`ex`、`exs`、`elm`、`hs`、`lhs`、`lisp`、`lsp`、`l`、`cl`、`scm`、`ss`、`rkt`、`jl`、`ts`、`mts`、`cts`、`cs`、`ps1`、`mjs`、`cjs`、`h`、`hpp`、`cc`、`cxx`、`pyw` | Markdown／富文本／代码编辑器；在线原件编辑组件将代码类交给代码编辑器，是否可保存仍由页面权限和只读状态控制。 |
| 图形与文档页 | `drawio`、`html`、`doc`、`ppt`、`xls`、`docx`、`pptx`、`xlsx`、`csv`、`oform`、`docxf`、`pdf`、`ofd`、`wps`，以及除 `md` 外的文本集合 | `drawio` 交给嵌入图形编辑器；Office 集合按上表交给 ONLYOFFICE 或查看器；PDF 另有 PDF.js 路径；OFD 另有专用渲染。 |

主脚本还能看到 `Luckysheet`、`Univer`、`mindmap`、`excalidraw`、`tinymce`、`pdfjs` 等动态资源。它们是产品级页面／原始文件编辑路由的组成部分，不应把所有 `editorType` 都推断为同一种文件格式。

**开源代码与线上产品的差异必须单独说明。** 对 GitHub 固定快照 `KQYwen/zyplayer-doc` 的 `dev-new @ 4699b64122213944ae6862b6ce414d3620197fac` 扫描后，源码中可确认 Luckysheet、富文本、docx4j 等能力，但未找到 `getOnlyofficeConfig`、`DocsAPI`、ONLYOFFICE 前端编辑组件或可见的回调保存后端。因此：

- 线上产品可以证明“这种产品形态可行”，也展示了编辑器路由和配置边界。
- 当前 GitHub 分支不能证明“下载源码即可得到完整 ONLYOFFICE 在线编辑”。
- 前端 `getOnlyofficeConfig` 请求并未直接暴露 `callbackUrl`；根据 ONLYOFFICE 协议，文件访问地址、JWT 和保存回调通常应由服务端配置返回，但不能凭压缩前端补写服务端实现细节。

**可采用的范围：**

| 可复用对象 | 结论 |
| --- | --- |
| 按扩展名装载不同编辑器、统一保存状态和权限入口的页面结构 | 可以借鉴，改写成 NestCraft 自己的编辑器注册表。 |
| ONLYOFFICE `DocsAPI` 嵌入形态 | 只在已有 Document Server、文件服务、JWT 与回调基础设施时采用。 |
| 线上产品的配置接口或保存链路 | 当前开源快照没有，不能“直接抄”；必须按 ONLYOFFICE 官方接口自行实现。 |
| Luckysheet 的在线表格实现 | 可读源码并核对版本／许可后复用具体机制；不能把它当作 XLSX 原格式无损编辑的保证。 |

## 1. 绘图：适合直接复用的代码

| 候选及源码证据 | 许可证与复用颗粒度 | 推荐用法／限制 |
| --- | --- | --- |
| [Simple Mind Map：`simple-mind-map/index.js`](https://github.com/wanglin2/mind-map/blob/5ee941de4aa135057383af47f08b4e1b7e172c26/simple-mind-map/index.js)、[功能和格式](https://github.com/wanglin2/mind-map/blob/5ee941de4aa135057383af47f08b4e1b7e172c26/README_MORE_ZH.md) | MIT。直接复用 `simple-mind-map` 包或其中所需插件；`getData(true)`／`setFullData()` 是值得优先验的存取点。 | **脑图首选**。已有节点编辑、布局、历史、导出插件；先确认中文长标签、样式复原和 PNG/SVG。上游支持 XMind／Markdown 等导入导出，但版本与构造差异须测。Web 产品壳、示例、字体和图片不要整站复制。 |
| [LogicFlow：`packages/core/src/LogicFlow.tsx`](https://github.com/didi/LogicFlow/blob/d60a2161cdbe6a4e6ea6e77e146b4d328d9c7560/packages/core/src/LogicFlow.tsx)、[扩展目录](https://github.com/didi/LogicFlow/tree/d60a2161cdbe6a4e6ea6e77e146b4d328d9c7560/packages/extension) | Apache-2.0。`@logicflow/core`＋按需取 `@logicflow/extension`，用 `render`／`getGraphData` 接自有文件层。 | **流程图首选**。节点、箭头、自定义形状、历史和快捷键已有基础；只编排编辑器工具栏、格式保存和导出。BPMN 适配扩展不是流程运行引擎，也不是读写 `.drawio` 的承诺。 |
| [draw.io 网页编辑器](https://github.com/jgraph/drawio/blob/44dc33fb1ec64c9675b4346e667191a4e0de24de/README.md)、[Embed mode](https://www.drawio.com/doc/faq/embed-mode) | 网页仓库源码 Apache-2.0；形图库、图标、模板、商标有额外边界。独立 [Desktop 壳](https://github.com/jgraph/drawio-desktop) 是 GPL-3.0，不能沿用网页仓库标签。 | **现有 `.drawio` 互通的候选**。先用已安装桌面端，或验证锁定版本的本机/自托管嵌入，XML 数据借 `postMessage` 协议回传；上游 Readme 将该仓库称为测试版本。首版不整包搬运，也不默认用公网 iframe 打开私人文件。 |
| [Excalidraw](https://github.com/excalidraw/excalidraw/blob/dabd83c4aa6b9e42d0dd0a42be62200eb8e3cce9/README.md) | MIT。可复用 `@excalidraw/excalidraw` React 组件，另核字体、导出资产和本地加载。 | **自由白板候选**，保存 `.excalidraw` JSON，适合手绘、标注、便签。按需再加；首版不与流程图并列做两套。 |
| [Mermaid](https://github.com/mermaid-js/mermaid/blob/6374e521f43fde5cfc60d65410c1aa033af29aaf/README.md)／[Markmap](https://github.com/markmap/markmap/blob/9fc5493cf7939e7f266fd26ef4e5d234c2557a6d/README.md) | 均 MIT。直接用渲染包，避免复制编辑站。Markmap 的 Markdown→树转换也可单独验证。 | 分别用于 Markdown 文本图、Markdown→交互脑图。渲染预览不会写回图形化编辑，也不能代替拖拽编辑；渲染外部资料时须禁止脚本和远程资源。 |
| [JSON Canvas 1.0](https://github.com/obsidianmd/jsoncanvas/blob/456f843cb293df4f4ab1763e22ccb46a80b307c8/spec/1.0.md) | MIT，复用的是开放格式规范，仓库不是现成编辑器。 | P2 知识关系画布互通候选：卡片可引用笔记、附件、链接，有手工摆放和关系边；与自动链接图谱和自由白板是三个场景。 |

## 2. Office：区分原格式编辑和轻量表格

| 候选及源码证据 | 可复用方式 | 主要限制与结论 |
| --- | --- | --- |
| [LibreOffice core](https://github.com/LibreOffice/core/blob/f56c9bb514705f3b06b43fb7fd5a629339c77980/README.md)／[官方许可](https://www.libreoffice.org/about-us/licenses/) | 首版建议调用用户已有的独立桌面应用编辑副本。现有 `soffice` 转 PDF 路径仅继续承担预览，不直接改成 GUI 编辑入口。 | 项目含 MPL-2.0 等 copyleft 许可和不同文件/组件条款，不能按 GitHub 自动标签为整套二进制做分发判断。兼容性仍按 DOCX／XLSX／PPTX 和样件验证。 |
| [ONLYOFFICE Desktop Editors](https://github.com/ONLYOFFICE/DesktopEditors/blob/f05b333402617733e8ed226c00fbfd53cfb1a1fe/README.md) | AGPL-3.0 桌面程序，可离线处理 DOCX／XLSX／PPTX。作为已安装外部编辑器候选，与系统关联的 Microsoft Office／LibreOffice 并列。 | Desktop 是独立程序，不是可插入 Tauri 窗口的 React 包。直接复制或重新分发要单独核查；不把「支持」等同于无损。 |
| [ONLYOFFICE DocumentServer](https://github.com/ONLYOFFICE/DocumentServer/blob/9d8ece172a2375d88b7170719d4e698155b66a10/Readme.md)／[保存回调](https://api.onlyoffice.com/docs/docs-api/usage-api/callback-handler/)／[JWT 签名](https://api.onlyoffice.com/docs/docs-api/additional-api/signature/) | **最适合“完整 Office 内嵌”的服务路线**。AGPL-3.0、部署独立编辑服务；宿主生成受控文件 URL、唯一 `document.key`、编辑器配置和保存回调，服务通过回调交回结果。 | `web-apps` 只是服务组件，不能单独当完整引擎。NestCraft 需要实现临时工作副本、JWT 校验、`callbackUrl` 验签、状态处理、保存失败回退、版本与原子替换。回调状态 2 表示可保存，3 表示保存错误，4 表示无修改关闭，6／7 是强制保存成功／错误；不能把编辑器关闭当成落盘成功。服务型路线对单机离线知识库增加独立运行时和文件流向变化，不能默认打包进 Tauri。Community、Developer、Enterprise 分发和部署条件要对拟用版本分别核对。 |
| [Collabora Online](https://github.com/CollaboraOnline/online/blob/5f933cc7660db599234a6aadad225e738965f348/README.md)／[根目录许可说明](https://github.com/CollaboraOnline/online/blob/5f933cc7660db599234a6aadad225e738965f348/COPYING) | 根 `COPYING` 指向 MPL-2.0，实际部署还涉及 LibreOffice 核心和其他组件。服务端路线，可用宿主 WOPI 文件接口做读、锁、写；适合已有同类基础设施或 ODF 优先。 | 主源码协作走 Gerrit；不适合首版直接复制前端。和 DocumentServer 的取舍看样件保真、部署和许可，避免维护两套保存集成。 |
| [SuperDoc](https://github.com/superdoc/docx-editor/blob/3b531c489cc5c860c71b3eb6a4db5b1f30493580/README.md) | **仅 DOCX 内嵌备选**。README 提供浏览器编辑／OOXML 导出的例子，含批注与修订；AGPL-3.0，另有商业许可。 | 若只需 Word 且不准备运维文档服务器，可做专项试点；仍验证断网、资源、本地中文排版和实际重开。不能补齐 XLSX、PPTX。 |
| [Univer：开源与商业边界、保存示例](https://github.com/dream-num/univer/blob/2ae8b60e1c4b5d6a04278f5c5e3ce26d6677e8ae/README.md) | **库内轻量表格首选**。Apache-2.0 开源 Web SDK 核心，使用 Sheets Core、Facade API、`workbook.save()` JSON 快照；可验证公式、筛选及 CSV 互通。 | 快照是内部结构，原生 XLSX 导入／导出对应另发的文件转换能力；DOCX/PPTX 等也不能从演示或包名推断开源核心能原格式往返。可以做台账，不能当现有 Office 原件编辑的替代品。 |

**怎么「直接抄」更划算：**绘图先直接用发行包；确认某个导出/适配能力无正式接口时，再按提交挑文件，保留 LICENSE、NOTICE、版权和修改记录，核对资源与传递依赖。Office 首版复用已安装桌面程序，后续若要内嵌，复用明确的应用接口；不搬整个参考产品。最终选定前按包、文件、商标、资源和发行方式完成复核。

## 3. 还能加什么，以及值不值得先做

| 顺序 | 能力 | 推荐边界与可复用项 |
| --- | --- | --- |
| P1 | 模板、收藏/最近、标签与精准引用 | 先做 SOP、会议纪要、决策记录模板。用「复制出处链接」和格式定位提升日常复用，利用现有 Markdown、图谱和检索，不另建知识空间。 |
| P1 | PDF／Office 可引用文本 | 验证可靠提取，并按页、工作表范围或幻灯片引用。遇到无文本层或复杂对象保留元数据，后续逐格式处理；可复用现有搜索和授权，检索单立 FEAT-008 工作包。 |
| P2 | 本地 PDF 批注 | 已用 [PDF.js](https://github.com/mozilla/pdf.js/blob/e473982703af9037218726158a7b0ca2e9c86f13/README.md)（Apache-2.0）。先用页码、选区/坐标、文件版本作独立高亮／批注，避免为首版重写原 PDF 或直接开放外部表单、动作。 |
| P2 | 网页剪藏 | [Mozilla Readability](https://github.com/mozilla/readability/blob/ab4027a8b37669745016869a37a504727992b2ba/README.md)（Apache-2.0）提取文章正文；优先主动剪藏和本机转换，记录 URL 与时间、净化 HTML。登录墙和 SPA 不保证。 |
| P2 | 扫描件/图片 OCR | [Tesseract.js](https://github.com/naptha/tesseract.js/blob/a1ca80d9e31c34512d0ded75ff8821ddcf3f2f91/README.md)（Apache-2.0）可试 Worker/WASM，本地打包语言模型；不能直接处理 PDF，扫描件先逐页栅格化。先测中文识别及速度，识别结果不覆盖源文件。 |
| P2 | 白板、关系画布、AI 草图 | 白板用于手绘，关系画布用于排布已有资料，后续 AI 只生成用户可审阅的脑图/流程图候选；继承项目只读授权，用户确认后才入库。 |

## 4. 核实记录

- GitHub 仓库元数据、固定提交源码或 README，以及上游许可、嵌入和保存文档已核对。GitHub 搜索接口本次返回 403，改用已识别仓库的元数据、源码和官方链接逐项核查；不据此宣称穷尽所有 GitHub 方案。
- 交付检查：33 个新增本地链接可解析，Story 与 Feature 双向关联、调研编号唯一；17 个本地参考快照的提交与登记一致且均被 Git 忽略。四个重点候选的 9 个本地证据文件逐一核对 Git blob 指纹一致；`git diff --check` 通过。
- 已对照 NestCraft 现有阅读器、PDF／Office 预览后端、需求树导图与知识图谱。真实 Office 版本往返、原生 Windows WebView2、离线资源／包体／性能和最终分发许可均未验；按[方案](../LLD/LLD-FEAT-009-知识资料编辑与绘图方案.md)门槛验证后才确认落地。
- 2026-11-27 补充核实：线上 zyplayer-doc 页面、ONLYOFFICE API 与主脚本均返回 200；线上前端确实存在 `mode: "view"`／`mode: "edit"` 和 `DocsAPI.DocEditor` 调用。GitHub 固定快照未找到对应 ONLYOFFICE 服务端保存链路，故本次把它结论修正为“线上已验证、开源快照不可完整复刻”。
- 2026-11-27 补充实测：NestCraft 的隔离 Tauri／WebView2 已完成 31 个样件、149 项断言、31 张截图和 0 JS 异常；DOCX／XLSX／PPTX／RTF 经 LibreOffice 转 PDF 后真实显示，PDF 直接显示，Markdown／HTML／脑图／流程图保存 IPC 通过。详见 [全格式 IPC 矩阵报告](../Test/REPORT-KNOWLEDGE-Office全格式IPC矩阵.md)。

## 5. 修订后的选型结论

| 场景 | 应采用 | 理由 |
| --- | --- | --- |
| 单机知识库中的现有 DOCX／XLSX／PPTX | 首版使用已安装的 Office／ONLYOFFICE Desktop／LibreOffice 打开受管工作副本，确认后另存或由宿主原子提交 | 不需要新服务，现有格式由成熟桌面程序处理；仍必须防止外部程序直接覆盖原件。 |
| 多人在线编辑、需要在应用内直接改原格式 | 可选连接自托管 ONLYOFFICE Document Server，并自行实现文件服务、JWT、回调保存与版本控制 | 产品形态已被线上参考证明；但“可嵌入前端”不等于 GitHub 开源仓库已附赠完整后端。 |
| 新建轻量在线表格 | Univer 或经验证版本／许可的 Luckysheet 作为内嵌候选 | 可复用开源 Web 表格，不承担打包整套文档服务；必须单独验证公式、筛选、中文和 XLSX 交换。 |
| 只有 DOCX 且不需要表格、幻灯片 | SuperDoc 做 DOCX 专项试点 | 比部署三类文档服务轻，但不能补齐 XLSX／PPTX，仍需原格式保真和许可验证。 |
| 文档预览 | 保留当前 LibreOffice 转 PDF 与 PDF.js，不把预览链路改造成保存链路 | 本轮已实测 DOCX／XLSX／PPTX／RTF／PDF 页面能显示；预览 PDF 不能作为编辑后验证据。 |
| 脑图与流程图 | 统一知识库入口和保存状态，分别保留树模型与节点／边模型，各自使用专用编辑器 | 两类图的结构、布局与操作不同；合并一个入口可行，合并成一种数据格式会牺牲编辑能力和可恢复性。 |
