# LLD-CR112：知识库阅读与Office组件整合

## 2026-12-01 v2修复方案（替代重叠的v1限额/降级方案）

- 身份：FEAT-009；来源及授权见CR-112现行增量。工作包：[检查点](../Test/cr112-reader-fixes-checkpoint.md)；准入UI-CR112-v2，先于源码。当前源码未改，待执行。
- Office将Session原件Vec改为工作区文件路径，受保护原件句柄分块复制并流式FNV版本校验；HTTP响应从文件读取，不clone整份原件。不依赖files::FILE_LIMIT决定Office打开、转换输出或保存上限。ONLYOFFICE配置需核对上传/转换服务与nginx请求限额，采用支持值取消人为体积门槛。读写仍保留受保护根、实体身份、版本CAS和备份/冲突回退。保存需要以文件流实现排它原子替换，不能将上限改成u64::MAX后仍read_to_end；保留原有小文件共用函数契约供其他Feature使用。
- 服务生命周期：应用setup后台预热已安装组件；启动单飞互斥与可读取的启动状态分离，状态命令异步/不等待长启动锁。状态为missing/starting/ready/failed/stopped，失败保存真实错误并显式重试；已打开会话切换/卸载/关闭保护继承。健康检查有限期限，服务存活与真正就绪区分；宿主loading超时有明确终结。不得无限自动重试或隐瞒启动错误。
- PDF字节读取使用独立有限执行槽及有界等待，避免共享两槽try_acquire被占用直接报解析失败。进入IO前及获得槽后检查取消，IPC响应仍为不超过256KiB的受保护range；源修订/库/窗口复核保持；租约关闭无需抢占读取槽。前端同样区分真实PDF解析错误和可恢复调度状态。
- Markdown保持完整token的Markdown语义：不以16KiB原始token或128标签限制宣布全文limited。Worker可按token分批，单个大表不拆成非法Markdown；主线程安全净化分批插入，保留完整章节、表格、代码块和双链。连续DOM使用content-visibility或同等分组布局控制渲染开销；须验证长表末尾可达和目录跳转，不以提高常量作为唯一修复。原文由用户显式切换，连续全文，不再手工「上一段/下一段」。源/库缓存和编辑契约如受影响须明确回归，不擅自改其他Feature索引预算。
- 数据：无持久化业务结构变更；流式会话仍复用本机工作目录及恢复元数据。纯瞬时服务阶段不新增数据库表。
- UI义务：见UI-CR048末尾v2和检查点；源码实现前登记资源指纹，之后同条件成对视觉、长表末尾、Office大于25MiB、并发PDF、启动失败/恢复与UI-SCROLL动态证据。

### 内核滚动适配（UI-SCROLL-001，同一设计基线）

- 已定位ONLYOFFICE 10.0.0.169的滚动条为SDK Canvas，不是父document的原生滑块；Word/Sheet/Slide分别导出AscCommon.P2b/Acg/oNc，均有canvas与bind(scrollvertical/scrollhorizontal)契约。受管SDK加载后追加本项目独立适配脚本，不改混淆代码主体、不改变overflow/宽度/焦点或编辑节点。源码保留版权，脚本与版本标记独立落在本项目源码。
- 适配器仅在真正滚动位置变化事件中调整对应Canvas的opacity，静止为0、活动为1并700ms后0；连续事件刷新计时。opacity保持原Canvas布局与命中区域，悬停/聚焦不唤醒。Word/Sheet/Slide分别记录各自事件位置映射，升级版本契约失效需报错而不冒充已覆盖；只修改本应用受管runtime，不读写用户系统Office。
- 内核普通DOM和PerfectScrollbar列表使用实际scroll事件及独立计时；hover样式不能覆盖静止态。原本隐藏区域保持隐藏。验证SDK默认静止、滚动后、连续、停止、hover；截图序列和位置读数不依赖测试隐藏样式，签名保存、草稿、光标和选择保持由真实Office输入/保存回归核验。

下文为v1方案及验证历史，不能以其中保留25MiB/整篇源码降级放行本增量。

- 关联：CR-112／FEAT-009／STORY-014 AC-33～39；需求：[CR-112](../PRD/CR-112-知识库阅读与Office组件整合.md)。
- 执行身份：`projectId=AI_Delelovelop`、唯一`featureId=FEAT-009`；不得修改FEAT-028实体提取、实体API/来源映射/图谱及快照实体查询工作。
- 阶段：仅设计和合成复现完成后方可进入正式源码实现；界面基线使用UI-CR112-v1，经实际查看和SHA-256登记。

## 已复现事实与边界

- ONLYOFFICE宿主仅在Reader `officeView` 条件成立且`sizeBytes<=25*1024*1024`时挂载。其余Office文件进入通用分页Reader；Rust `kb_preview::prepare`在非PDF转换分支调用`kb_office::soffice_path`。这是可证实的静态路由根因，但需在测试夹具中验证25MiB边界及无LibreOffice回退；ONLYOFFICE命令同样读取`files::FILE_LIMIT`，不能仅删前端阈值即宣称支持更大文件。
- PDF路径不调用Office转换器：后端PDF原件直接交给PDF.js。真实组件合成有效PDF的基线探针通过，页文本与Canvas均存在；实际用户失败未复现。损坏PDF提示和状态需验证，但不宣称解决现场问题。
- 真实Markdown组件探针：图片因DOMPurify `FORBID_TAGS`移除；出链异步加载后的正文未再执行双链装饰（预加载对照通过）；含Markdown图片的整块被`importMarkdown`保护，块内普通文字亦无法编辑。0 JS异常。frontmatter保留且之后普通段可编辑的现行实现是通过对照。

## 方案

- 依格式能力选择ONLYOFFICE或只读失败态，不使用LibreOffice兜底。对超出现行受管读写上限的Office文件明确限制，除非单独证明上下游限额、工作区、服务请求、回写与恢复链均安全支持；不放宽25MiB常量。编辑权限/格式规则依ONLYOFFICE现有协议，错误关闭会话但保留原件和可恢复工作副本，不自动转换成未确认格式。
- 删除本应用LibreOffice检查、下载、编辑入口和委托；仅移除本应用受管目录，不扫描或卸载Program Files/PATH中用户组件，也不删除历史`data/office/LibreOffice`用户目录。迁移时不自动删除已有组件数据。ONLYOFFICE、语义模型、CSV与PDF.js独立能力保留。
- Markdown阅读：仅对经过签名校验的PNG/JPEG/GIF/WebP data图片显示；库内相对图片由`kb_preview_image(libraryId,noteId,source)`读取，后端绑定库及当前文档、规范化相对段，拒绝越根/绝对路径/file:/外链/SVG，复用SafeRoot及files::data，返回KnowledgeFileData后由safeImageSource校验格式/MIME/真实签名。前端不自动请求http(s)/file:/任意绝对路径；受限外链与失败图片显示alt和可读原始源地址占位，原Markdown字节保留。图片独立原件仍按原25MiB策略；正文库内单图先检查2MiB预算，阅读同源去重、每文档至多16种图片源和每图约3MiB编码容载，原文回切恢复；不以图片失败替换整篇内容。
- 双链装饰绑定`source + documentKey + links`，出链更新后替换当前文档块，不重复包裹且不重置滚动/编辑草稿。阅读组件读/编辑状态分别验证。
- Markdown编辑：切分和导入保留不支持语法块的原文范围；块内结构不能表达时保护范围尽可能局部化，不可安全定位的原块继续整体保护并显式说明，不丢块或伪装成功。序列化只替换被修改块并保留边界/换行/BOM，冲突与自动保存契约不变。
- PDF仅针对可复现的PDF.js/分页Viewer/租约错误作局部修复。合成有效与损坏输入通过实际组件和PDF.js运行；后端安全租约、Windows真实Tauri/WebView2用户文件需分别验证。用户现场故障未能复现则记录未解决，不虚报修复。

## 修改边界

预期独占实现文件：`src/modules/knowledge/Reader.tsx`（CR112格式路由，不触碰CR111来源定位/实体回调）、`PagedDocumentPreview.tsx`、`MarkdownContent.tsx`、`markdown.worker.ts`、`markdownEditing.ts`、`MarkdownInlineEditor.tsx`、`OnlyOfficeDocument.tsx`、`KnowledgePlugins.tsx`、`OfficeConverterCard.tsx`及对应reader/document样式；Rust `src-tauri/src/commands/kb_preview.rs`、`kb_onlyoffice.rs`、`kb_office.rs`、`kb_edit.rs`、`kb_plugins.rs`和`src-tauri/src/lib.rs`命令注册；`scripts/prepare-office-runtime.mjs`退役。共享注册文件`src-tauri/src/lib.rs`、`commands/mod.rs`、`commands/knowledge.rs`逐行核对最新状态后仅用精确删除移除相关注册，不整文件覆盖/格式化。

专用文档/测试/证据：PRD/LLD、UI文档、STORY-014和FEAT-009增量、`docs/Test/cr112-*`、`docs/Test/evidence-cr112/`、唯一原型入口与知识库设计资源脚本/style。`docs/README.md`与`docs/需求汇总.md`最后由本执行上下文摘要集成；不得覆盖BUG-016及并行Feature条目。

明确不修改：`kb_entities.rs`、`kb_snapshot.rs`实体来源查询、knowledge实体API、实体图谱组件及专属资源。Reader为FEAT-028共享文件时，先逐段识别并保护图谱回调、引用定位、未提交改动；唯一公开入口和设计索引是本Feature共享写入点，串行整合只登记图谱独立设计资源。

## UI与滚动义务

采用[UI-CR049-v1规范](../UI/文档/UI-CR049-滚动条按需显示.md)，现行源SHA256 `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`，700ms停止隐藏。适用正文、Markdown编辑区、Office/PDF连续阅读区、标题/工作表目录、错误/长文区域；动态验证初始隐藏→滚动显示→连续重置→停止隐藏、嵌套隔离及编辑焦点/选区/草稿保持。ONLYOFFICE iframe按上方UI-CR112-v3内核适配方案实施，逐格式检查真实位置及成对动态截图，不能用父页DOM或截图宣称通过；无法证实时明确遗留。

## 验证与风险

- 复跑合成Markdown浏览器探针：真实MarkdownContent、真实Worker、真实markdownEditing；保留当前红结果，新增期望行为后执行red/green以及PNG。输入不读私人知识库。
- PDF探针已证明有效PDF组件基线通过；补损坏字节红测，并确保关闭/失败/取消释放、不得把合成测试当作Tauri源租约验收。
- ONLYOFFICE隔离IPC覆盖0/25MiB边界附近格式、实际受限错误、组件缺失/停止/重试、权限、保存回调和原件不变；不下载外部Office包、不调用真实桌面用户库。现有源码已有v15真实样本报告，只作为历史证据，不能替代改动后的集成回归。
- 先测试、后最小实现；运行`npm run build`、定向node探针、`cargo test --lib`相关过滤及`cargo check --lib`。Rust注册删改和模块收敛后确认crate编译。保留已知基线CSS Unexpected }（知识库样式相关，需核验是否真实构建错误）与大包警告，不静默覆盖/格式化。
- 不做自动用户数据迁移或删除已有目录。回退关闭新路由并恢复组件入口，用户安装目录不变。构建/真实Tauri/成对视觉/用户验收分别报告。

## 开发准入状态

授权存在，但只有UI设计稿资源及可操作场景实际查看、SHA-256、状态覆盖/AC映射和工作包清单全部登记后才进入软件改动。PDF现场失败尚未复现，不设置“PDF根因已确认”。
