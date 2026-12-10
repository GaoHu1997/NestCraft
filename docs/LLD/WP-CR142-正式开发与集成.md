# WP-CR142：知识库正式开发协调与恢复检查点

- `projectId=AI_Delelovelop`；本会话只协调 FEAT-009／FEAT-045、登记共享需求和集成验证，不继续此前混合会话里的软件写入。
- 2026-12-07 用户确认并明确「授权编码」：先自动抽取，纠错功能等反馈；Word、PPT、PDF、Excel 同样覆盖；等待从点击打开算起。随后两次「继续」继承该授权，不扩大范围。[范围与原话](../PRD/CR-142-知识库编辑器与Office打开四项修正.md)。只执行本地实现和隔离验证，不提交、推送、发布、替换便携程序或迁移真实库。
- 2026-12-07 17:23（Asia/Shanghai）恢复：`main@2cea63e877a9407a0317f4d313b1d8e1c0c96fb2`，有并行 CR-140／141／143 等未提交改动。前轮 CR-142 初稿待纠正，不视作通过或可发布。仅两个独立执行上下文写各自 Feature 文件；协调层持有共享需求、方案总览、公开设计入口及最终集成记录。

## 分包及义务

| 唯一执行上下文 | 需求验收 | 实现边界 | 前置与验证 |
| --- | --- | --- | --- |
| `cr142-feat009` | [STORY-178 AC-01～08](../Plan/Story/STORY-178-Markdown编辑器快捷输入.md#验收标准)、[STORY-180 AC-01～09](../Plan/Story/STORY-180-Office含嵌入对象文档降级打开.md#验收标准)、[STORY-181 AC-01～10](../Plan/Story/STORY-181-Office打开等待态合并与计时.md#验收标准) | 知识正文编辑器及必要依赖／锁；Office 受限包、离线阅读、保存校验；阅读器选档时间、原生 Office 及 PDF 预览。测试及独立工作包由此上下文维护。 | 继承 [UI-CR142-v1](../UI/文档/UI-CR142-知识库四项修正.md) MD、SC-BUG022、WAIT 场景；新增的 PDF／安全状态先设计再修改代码。DB 无新增。真实输入、保存重开、点击到首屏计时、取消/重试/换档、受限包与保存保护分别验证。真实内核和样件与合成结构回归分别记账。 |
| `cr142-feat045` | [STORY-179 AC-01～11](../Plan/Story/STORY-179-知识卡片自动生成与自动维护.md#验收标准) 及确认的格式范围 | `kb_cards.rs`／对应 API／卡片图和样式；可增加专属模块、数据库设计、内部设计资源及测试。前轮 IPC 注册已存在，若有变化交协调层 review 合并。 | 继承 [UI-CR137-v2](../UI/文档/UI-CR137-知识卡片星链与卡片浮层.md) 星图/详情与 [UI-CR142-v1](../UI/文档/UI-CR142-知识库四项修正.md) CG 场景；延期人工纠错。采用已发布有效切片，需验证三种 Office 和文本 PDF、零候选、未变/变更/删除、证据歧义、同库并发、50 篇边界、取消/重进、撤权与手写卡保护。新增持久态先登记 DB 数据约束与恢复。 |

**UI-SCROLL-001**：已重读 [规范 UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md) SHA-256 `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`、[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md) SHA-256 `16c9f4297ff0332051f4f754001c73e2fd90ae86aed98701725cc484e7c60c66`。编辑正文/目录、卡片详情及面板、PDF/Office 正文/长错误各按现有容器；不可滚动的单一等待内容无需滑块。不改滚动宽度、不禁用滚动，初始/悬停隐藏、实际滚动显示、最后滚动后 700 ms 隐藏、嵌套隔离和焦点/选区/草稿保持，按浅深/窄宽获取动态设计及软件证据；第三方内核不能用宿主截图代验。原 [设计稿](../UI/knowledge-cr142/index.html) SHA-256 `b327bceacd19622529e986686841927358cca5164f04f08e25df2b5f26f6992f`，旧 [设计验证](../Test/REPORT-CR142-知识库四项修正设计验证.md) 仅原稿。

## 恢复时已有变更、失败与风险

- FEAT-009：已有快捷输入和等待浮层初稿。需修复转换撤销事务、受保护结构和粘贴；等待计时不得以阅读组件挂载为起点，且不得在 PDF 元数据就绪时提前停止。OLE 初稿浅校验及全零占位没有安全或可用性证明；原始校验不得把占位当原件接受；不将 OLE 字节和活动对象关系交内核，不能安全验证保存恢复时原件必须保持不变。恢复时文件指纹：`MarkdownInlineEditor.tsx` `f020fcf3…`、`OnlyOfficeDocument.tsx` `ccedfaf3…`、`PagedDocumentPreview.tsx` `d09ef320…`、`kb_openxml_parts.rs` `03a7bbfe…`、`kb_preview.rs` `ac5fb93a…`、`kb_office_chart_links.rs` `60a58d3b…`。
- FEAT-045：已有自动整理/复核 IPC 与通知初稿。锚点不等于已处理标记；零候选文档、大库会导致反复处理。当前半成品也未保证卡片文件权威、歧义锚点不误绑定, 需回到事务/持久版本/scope 契约。恢复时 `kb_cards.rs` `6de592ce…`、`CardGraph.tsx` `f07bed94…`、共享 `lib.rs` `b935b8e6…`，均为 SHA-256 前缀。
- 前轮 `cargo test --lib --offline cr142 -- --test-threads=1` 编译通过后测试 exe 启动报 `0xc0000139 / STATUS_ENTRYPOINT_NOT_FOUND`，当时**没有执行用例**。本次 PE 导入诊断确认 `comctl32!TaskDialogIndirect` 需要 Common Controls v6；该 exe 未带清单。只将已编译程序复制到隔离目录、附带 v6 清单即可运行，未修改原 exe 或系统 DLL；仓库 `build.rs` 亦已有 `NESTCRAFT_TEST_MANIFEST=1` 测试构建选项。[可复现执行器](../../scripts/verify-cr142-test-runtime.py) 对冻结旧 exe（SHA-256 `78a5f29306f95fdc0d84945c84fee787bb1f5dde72ade1ba220a845459c1367d`）执行精确知识库过滤，**7 项实际运行：1 通过／6 失败**。[基线 JSON](../Test/evidence-cr142/baseline-red.json)／[原始日志](../Test/evidence-cr142/baseline-red.log)。此红测识别的是已编译半成品，记录中的当前文件指纹不冒充编译输入。共享目录有其他任务链接，后续统一编译、冻结后运行，不终止未知进程。依赖安装因共享 Rollup 文件占用失败，既有解包与手改 lock 为待核查临时状态；需核对两锁和正式构建。前轮 Vite 产物不是续修验收、没有替换用户程序。
- 后续：FEAT-009 内再按不重叠文件细分，`cr142-feat009` 负责 Markdown 与等待态前端，`cr142-ole009` 负责 STORY-180 Office 包/内核准备/保存的 Rust 模块与专属测试；二者仍唯一归属 FEAT-009，没有扩大业务 Feature。协调层统一维护共享需求/方案、Story状态与索引；执行者先补专属设计和技术契约再修改。
- 首次续修集成编译 `NESTCRAFT_TEST_MANIFEST=1 cargo test --locked --offline --manifest-path src-tauri/Cargo.toml --lib --no-run` 退出 101：本任务新通道参数 `Option<Channel<AutoRunSummary>>` 未满足 Tauri CommandArg（交 FEAT-045 修复），另有并行任务的 `ai_tools::validate_cli_ssh_approval` 缺定义。保留[完整日志](../tmp/cr142-integrated-test-build.log)，不将无关编译错误静默忽略或改写无关权限代码。
- 后续：三个执行上下文各自完成红绿回归，协调层复核并串行运行受检集成检查。真实用户问题文档、用户验收未执行；无实际证据时标未验证，不将隔离组件/样件测试写成全量通过。

## 2026-12-07 21:00 受检集成检查点

- 四项源码已实现，Story统一为**验证中**；完整AC缺项继续明确保留。现行[集成验证报告](../Test/REPORT-CR142-集成验证.md)集中链接三个专属报告、真实结果和交付边界。
- FEAT-009：裸三个反引号与带语言标识Enter原来实际红测，现在先更新MD-05可操作稿后最小修复；真实组件**78/78、页面异常0**，设计**129/129、异常0**。当前UI-CR142-v2资源hash `df7196695697a832f3bf4d6909f93a0b5eb5156dcc0950bd3ae28c5a51626adb`；此前 `3c44e426…` 是围栏修复前版本，旧证据保留。源码冻结，协调层最终npm构建已独立完成exit0。
- FEAT-045：组件**59/59、页面异常0**。生产Rust首轮21通过/8失败的实际原因已经修复，并保留历史；独立target物理复制约18.16GiB依赖缓存以免共享锁，未复制增量/主crate输出，无硬链接。最终审读发现CRLF作者卡来源段落截取偏移，最小修复后新增1用例，随后30项29/1实际红测进一步发现CRLF首行分隔符误判，已最小修复，保留原断言。最终**18新增+12旧=30/30通过、0失败、0忽略、exit0**；完成于21:55:02+08:00，五源productionStillEqual全true，[实际JSON](../Test/cr142-feat045/rust-frozen-host.json)及原始日志已复核。最终cards SHA `90bc25e70dd1a9c6a0cc58bf0fd4888caed4de6b93030d1dfdd092d47e8be688`，历史21/8和29/1均保留。
- OLE：生产定向29通过/0失败/3忽略、真实x2t三格式9次转换均成功；协调者另独立复跑定向通过。最后仅修注释及换行，已[逐源反向验证等价并冻结](../Test/evidence-cr142/ole180/final-source-freeze.json)。用户样件、真实编辑输入/签名回调/CAS、OS外联与完整视觉仍未验证；legacyDrawing及未知对象类明确保守拒绝，不承诺所有OLE文件可开。
- 集成差异review及最终限定`git diff --check`通过。裸围栏Enter冻结后的最终`npm run build`（tsc+Vite）由协调者独立执行exit0；[日志及受检源码SHA](../Test/evidence-cr142/integration-final/source-freeze.json)。主工作树`cargo check --locked --offline --manifest-path src-tauri/Cargo.toml --lib --tests`解除共享锁后**exit101**，并行SSH/审批缺三个定义及其调用点类型错误，[原始日志](../Test/evidence-cr142/integration-final/rust-check.log)。没有终止其他任务进程，不以卡片隔离宿主替代主工作树通过。
- 本地实现及检查授权仍有效；不发布、不替换便携版、不读取私人问题原件或迁移真实库。完整Reader/Tauri端到端、全图同数据视觉、全部UI-SCROLL-001和用户验收缺项不能因本轮大部分通过静默取消。

## 最终生产库与独立复验结算（2026-12-07）

- 协调者核五源SHA并独立复制卡片test exe复跑，**30/30、exit0**，原exe/源不变，[独立结果](../Test/evidence-cr142/cards-integrator-final.json)。
- 并行owner已补齐旧SSH缺失接口；最终当前正式主工作树`cargo check --locked --offline --manifest-path src-tauri/Cargo.toml --lib` **exit0**，[日志](../Test/evidence-cr142/integration-final/rust-lib-check-final.log)，不是临时chat消歧宿主。
- 同一工作树`--lib --tests`复验**exit101**，唯一错误在既有`model_routing_contract`独立测试未声明生产gateway新引用的`platform_agent`模块，[最新失败日志](../Test/evidence-cr142/integration-final/rust-check-rerun.log#L1402-L1418)。不越界改模型路由测试，也不声称全仓测试通过。
- 前端最终build0、78项编辑/等待、59项卡片组件、30项卡片Rust、29项OLE定向与三格式独立内核均已结算；源码已冻结。完整真实Tauri/原生视觉和实际用户OLE样件仍未验，Story保持验证中，不标用户验收或发布。

## 目标续行第1轮：补原生与完整视觉证据

- 继续既有明确编码及隔离验证授权，不扩功能、不替换便携版、不读取实际用户文档/真实库。lead重新读取当前集成报告、分域工作包与已有原生脚本，确认当前debug exe仍为17:49旧候选，不能覆盖最新CR-142源码。
- 三个原Feature执行上下文恢复：`cr142-feat009`补178完整编辑/181真实Reader点击至首屏、取消重开及动态滚动；`cr142-feat045`补真实解析发布快照/Tantivy→自动卡片和同六卡数据星图对照；`cr142-ole009`补三格式真实内嵌编辑、签名保存/严格恢复/重开与占位视觉，仍属FEAT-009。旧writer均已结束后才恢复，源发现需改回责任Feature，先设计后软件。
- UI基线仍UI-CR142-v2 `df719669…`、UI-CR142-FEAT045-v1 `920cbc93…`，UI-SCROLL-001/UI049-v1和CR049的原始义务不降级。各自补验脚本/报告先登记实际范围，源码未因续行自动改变。
- lead统一串行执行`npm run build`后`cargo build --locked --offline --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol --bin agent-workbench`，构建日志为`docs/tmp/cr142-native-round1-frontend.log`及`cr142-native-round1-build.log`；候选须复制冻结并核源码/前端/exe SHA后交分域测试，子代理不另起Cargo争锁。每套测试使用独立APPDATA/LOCALAPPDATA/TEMP/WebView2/合成源，实际runtime只读复制，不能污染用户程序或数据库。
- 本轮前端build与嵌入前端桌面候选构建均**exit0**，受检[候选记录](../Test/evidence-cr142/native-round1/candidate.json)：SHA256 `69719a465fc902061f95c0fee614a9e4329573976a82ea55b782a1aefba01ae5`，117,784,064字节，三位执行者已获相同只读冻结候选并独立复制测试。源码24项capture后相同，capture发生于编译中而非开始前，证据已标局限；不声称全部并行源完整冻结。新原生脚本及合成夹具已建立/准备，结果以实际检查另记；不将准备或构建成功当原生通过。

## 原生发现的两个必要缺陷与责任分包

1. FEAT-009／STORY-181相关PDF连续阅读：有效8页文档实际滚至第8页为空白、工具栏仍4/8。原生严格断言`page8.hasCanvas && 当前页8`已在旧候选真实失败，旧过弱PASS已作废。执行者先补UI-CR142-v2 PDF-READY-01/WAIT12可操作独立stage场景，最新设计hash `5e420730014308497ebec877f37959aaaa40c70966efa3508b78211742b322b2`，设计129/0、组件78/0、tsc0后仅修Reader wrapper和局部CSS。Reader SHA `498fc5b2428ad21e90322d60cde0e9dbc7c2fca1753c87585506f00d35a033c9`、CSS `1ceca1ab9ed343b7cdfa0124aace3f6973adf2534bef1c9335ce9c8dcc276c22`已冻结，协调者限定diff审查通过；等待新候选strict原生复验，不以组件绿放行。
2. 四格式自动卡片整链的XLSX上游缺陷：真实扫描/解析发布后只有4格式body和4张卡，XLSX的合法`/xl/worksheets/sheet1.xml`包根关系被parser误判外部绝对路径，coverage failed/仅metadata、auto失败，不是零候选。见[真实五格式报告](../Test/REPORT-CR142-FEAT045-五格式原生最小闭环.md)及[只读根因证据](../Test/cr142-feat045/native/2026-12-07T15-45-36-321Z/xlsx-failure-readonly.json)。此为满足用户Word/PPT/PDF/Excel范围所必需的既有解析缺陷，独立新执行上下文`cr142-parser008`唯一归FEAT-008／STORY-036-117-01/03/05，仅允许kb_parser/其测试及必要parser版本失效契约；不让卡片writer越界，不放宽外部/UNC/越界/宏安全。无UI/DB新增、不执行迁移真实库。方案→红测→最小修→反例矩阵→冻结后统一重建；尚未取得修复结果。
- 卡片新执行者`cr142-cards-native`已完成6/1原生：真实Tantivy发布、自动上图和右详情/画布宽保持通过，但五格式仍失败；旧writer已停止，无并发写源。责任分包不新增业务Feature或Story、不改变原始四项范围，复用FEAT-008已有规范正文AC跨域依赖。
- OLE已首次取得真实Word键盘输入→Tauri签名保存saved1→原OLE字节一致→重开全部通过，[实际运行](../Test/evidence-cr142/ole180/desktop/run-2026-12-07T15-44-17-539Z/native-result.json)。PPT未落输入、Excel驱动误改占位被严格拒绝的失败均保留；另定向修输入落点复测，不改生产恢复算法。仍未给全部Story验收结论。

## 修后关键原生结算与继续发现

- 修后`native-round1b`构建前26个关键源捕获/构建后核SHA一致，前端/内嵌desktop build均0，新candidate SHA `1a92f798248566b8e3ce98b0de38237dfa54e5b0e80966c90862286d368433ad`，旧包不覆盖。PDF严格第8页/内部滚动/首屏/损坏原生5/0，五格式自动卡片新库7/7和旧failed库同原字节重index7/7均通过，原4卡ID保留总5，[统一最新证据](../Test/REPORT-CR142-集成验证.md)。三格式OLE正常签名/原对象保持/重开和当前sid CAS/缺映射保稿另有真实通过。
- 继续维护小包产生新的真红：[原生维护结果](../Test/cr142-feat045/native/2026-12-07T16-44-17-853Z/result.json)。原句移动后从startByte24→153自动重定位且active通过；改写后索引discovering遇`.cards/.card-write-…pending`Windows共享冲突失败，非cards提取算法假错。DB137约束卡片不进入原文全文索引，snapshot/live scanner及watch未排.cards。独立FEAT-008上下文`cr142-parser008`继续处理该必要上游边界，仅snapshot/live目录/其测试，原parser修复两源冻结不变。先生产locked pending红测、按路径组件整树排除.cards、保安全/普通文件变动/取消及版本发布约束，不删除临时文件/不忽略错误掩盖、不让卡片writer越界；修后新候选复跑同维护原件。
- 设计pdfready旧stopped帧常显属于遗漏.scroll，FEAT-009按既定UI049最小修设计并重采四组5/0、设计129/0；最新设计hash `33fa5fd8ab8115f76e426c1aae2ab76e0bccf9b7bf45ac8094ab5fbfebd46fff`。lead独立图审design/software活动可见/停止透明，VIS-CR142-PDF-01局部动态缺口可关闭，不扩大正文版式/全壳一致。Word自然UI启动已取得681×100ms样本max1层、checking0/start0/preparing11/reading11～27/idle0，未超过30秒/未取消/未真实读屏，旧失败不补造。
- FEAT-008卡片命名空间隔离已完成4源最小修和生产纯路径11/11（root独立复跑亦11/11）：files统一完整组件helper/旧entries，snapshot整树walk，live list/watch，performance枚举与显式.cards父请求；取消/depth/普通相似名/目录变动/reparse门禁保持。原parser两源冻结不变，详[隔离报告](../Test/REPORT-CR142-FEAT008-卡片索引命名空间隔离.md)。没有把纯路径harness当DB发布/真实维护通过，等待新candidate同维护反例复验。
- FEAT-009横向反例通过同WebView非编辑PRE控制可滚而正式PRE重置0、isTrusted/wheel无prevent、mutation记录PRE被PM重建，确认真正产品路径而非泛环境限制。先补MD-10保持契约，再仅code_block NodeView沿Schema DOMSerializer公开渲染并忽略PRE展示scrollbar-active/空class变动，不吞正文/选区/其他attrs、不改全局scrollbar或Schema；新组件85/0及类型最终回归待结算，旧候选严格节点保持断言真实红。与FEAT008四源冻结后合入一次native-round1c，不重复同源并发构建。

## 并发写锁两处最小修与统一生产回归

- native1c已解除.cards扫描pending共享冲突，真实改写旧卡stale/新卡active通过，删除阶段另暴露两种锁点：新库Tantivy注册autocommit INSERT原250ms等待耗尽；旧库删除发布成功后cards projection同步需写发生锁竞争。原结果/旧有效代保留，不盲重放删除或假报通过。
- FEAT-008 `kb_tantivy.rs`仅单条新entity注册使用RAII读取原PRAGMA值、临时5000ms busy_timeout、Drop恢复原值，不重放目录/INSERT、不改变cleanup/seal/CAS。两conn正式子测试6/6，root独立6/6，UNIQUE/永久错/自定义123/早return/超过预算与517仍失败均测。冻结SHA3f75d65…、新测试043c39…；5秒等待期间非即时取消，未用本SQL测试冒称目录cleanup完整实跑。
- FEAT-045 `upsert_from_file`只在新权威fileHash需投影时BEGIN IMMEDIATE预约，只有extended5无副作用BEGIN失败最多4次/25ms，锁后重核权威字节/committed fileHash，一致零写，不冗余revision；提交前再次核文件字节，其他永久/文件/517错误不重试。原函数切片5/5，新增正式graph5测试已接模块；默认250ms单次下约1.1s，较长caller设置不擅自改变，报告不夸恒定墙钟。冻结cardsSHA df8b962…、test9a8c9b5…；原30与新5完整模块仍须主crate。
- root已构建前捕获[33个关键源](../Test/evidence-cr142/native-round1d/source-build-input.json)，串行job正在执行真实主crate35cards/6注册/namespace→npm→native1d，旧候选不覆盖。OLE生产六源暂未修改，静态样式/严格分支探针仅在独立合成目录准备，需本次构建冻结窗口结束后才写源；不注册依赖编译env或tmp文件的可选测试以破坏常规build。
- 自然12项与受控普通HTTP32秒15项Office取消/重试/计時已分别真实通过；virtualworker拦截失败仍留历史，不混自然耗时。有效设计SC06/07的编辑说明/保存状态细化仅准备中：先设计、后登记hasInertObjects只读字段（不扩DB/权限），保存说明并入唯一等待，不伪造未返回的细粒度恢复阶段。先行设计后续已完成bc4c…32状态与129全设计检查；当前只读SessionView/backend递归Plan判断与frontend小范围提示由各owner实施中，源/测试未冻结前不把方案或设计通过当代码完成。

## 最新冻结源码与native1e统一回归（2026-12-08）

- 原生六类规则反例：六原文全部done/正文真实存在但首chunk.heading为空，case为零候选、图仅5类，不能以owner造case放行。FEAT-045先原函数红6项4/2→绿6/6，最小canonical首ATX fallback仅缺元数据时用于case判断，其他5类topic/title字节保持；规则v3使旧零候选完成回执再次处理，不清DB/不改parser。cardsSHA d7f762…、原tests a8689…、新规则模块47fcde…冻结，完整主crate预计43由root统一执行；旧六原文samebytes/v2done库升级补case总6且保旧5IDs/snapshotepoch需原生复验。
- Word静态框独立审查3项已实证：小对象UI误拒/伪namespace书签/无关metric掩VMLstyle。恢复校验限98b5版本已独立只读复核关闭安全/兼容反例，非视觉验收；真实smallPDF又有末行裁剪，保原图后仅exact行高/尾空段落修为完整两行。最终OLE bc0cf3…普通39/4ignore、可选真实分支8、小对象3转换/三格式9转换全0，图审small文字完整不裁；原fragment/原96pt48pt尺寸与对象字节不变。只读字段onlyoffice6df4…/chart7cca…按§5.1派生，无新权限DB/请求；最后newReader签名/视觉仍待候选。
- 宿主SC06/07先行UI05d17…小对象36/129设计检查；前端最终OnlyOffice d217ff…/CSS30420…、42状态/85组件/tsc全0。独立保存时钟/显式retryinflight、同原iframe失败hidden/inert保草稿/成功恢复经过原inertfalse红→小effect修→green；没有重建或关闭失败draft来掩错误，后端锁内phase不可观测与真实读屏不作虚假通过。
- root构建前捕获[native1e当前关键源](../Test/evidence-cr142/native-round1e/source-build-input.json)，串行主libcards全部新43→preview全原guard/new静态框→SessionView→npm→nativecandidate执行。native1e在fullpreview旧断言/分类文案2项失败而停（43卡片已通过），未产候选；只修类型层旧分层测试和OLE具体类别包装后，native1f完整主crate43/43、preview59通过/4条件忽略、SessionView1均exit0，npm及内嵌desktop构建也0。新[冻结候选](../Test/evidence-cr142/native-round1f/candidate.json) SHA `5e3314f68cc8a26acebf740504ee37a03dd312c7c1dd97c9c1f0b6913111c768`，构建前受检关键源capture/冻结时逐SHA相同；旧1e失败日志/源码输入保原，不反写通过。
- 当前原生执行所有权：`cr142-cards-native`独立新smoke库先规则auto6及旧v2zero-done相同六原件升级，后visual；`cr142-ole009`第一owner独占既有合成`cr142-story180-desktop`运行目录，先新Wordregular/small/normalflag与静态框/签名恢复，`cr142-feat009`不同时启动/写同base。ole所有jobs收取、PID清理后由lead明确第二owner移交给feat009执行真实保存/独立clock/CAS同iframe提示。全部候选source已冻结、当前无Cargo；新native未取证时不把组件或技术PDF当完成。SC06/07新字段输入不扩DB/权限，签名和对象字节策略不因视觉改变放宽。

## native1f原生反例与native1g受检修复

- native1f规则六类型新库与原v2done旧库各2/2通过：旧库6原文bytehash不变、不重index，gen/epoch1不变、旧5cardID保留仅补case总6，6done全v3与6authority只读证据已存。
- native1f真实Wordread/edit hasInertObjectstrue及hint条件通过，但真实签名保存失败，当前sid两个output含正文键盘marker、两branch三段静态字完整/唯一bookmark/extent/0origin保持，原件SHA f121…不变，草稿输出SHA f2cf…保留。首拒是实际host保存新增{WPS}spPr无namespace bwMode=auto，另有正确父位置空ind/tcBorders、tblLook、无边框缺省值。不能用直接x2t恢复绿掩真实signed output误拒。
- FEAT009对实际签名输出先新9test8/1真实红，再只按expanded namespace/正确parent/已证固定值精确兼容，不全局放宽未知属性/关系/shape/边界/metrics。ole新SHA7c7204…，普通41/4ignore、实际输出分支9、serde与三format/small往返全0；独立reviewer只核新增兼容层。原bc0/5e真实失败、驱动及草稿证据保历史，不以harnessgreen宣新签名通过。
- FEAT045实际同数据桌浅/窄深详情发现工作区通用h2/p覆盖导致header80vs44/正文muted12/1.75，先记录有效设计后只局部提高cardgraph选择器优先级恢复原稿。CSS db044…、组件61/61（原59+2实际管理CSS冲突）/tsc0/diff0冻；old1fcorrecteddriver桌浅/窄深均3/3仅动作/700ms四帧绿，不放行新CSS视觉，实际新候选仍须图审。
- root构建前捕获[native1g新输入](../Test/evidence-cr142/native-round1g/source-build-input.json)，串行fullpreview新normalization→SessionView→npm→desktop正在执行，writer全停。cardsRust d7f/a868/47fc与1f同源43主crate已通过，不因仅OLE/CSS变重复全卡测试；新candidate冻结才分别给ole第一owner与cards各自独立数据目录原生复验。
- PPT/Excel占位有效设计新资源900702…已76新格式/滚动检查、原129/Word36继承检查通过，仅设计：PPT/Excel原静态LABEL-only的软件外观子项未实施。先可查看slide/grid/原位small说明/正常false对照与横滚契约，明确合成HTML不代x2t内核；ownedRust按下一batch准入前保持冻结，不混本次1g构建。

## 用户反馈后的单层等待与切换保存修复（2026-12-08）

- 用户指出Office打开时内部灰色加载画面与本应用等待叠加，并询问是否等全部内容、能否先显示前部。已按设计接入WAIT-13：读取阶段等待层不透明完全覆盖编辑器区域（保存阶段保留正文可辨识），不再同时显示ONLYOFFICE内部加载画面；等待仍以document-ready结束，后续页面由内核按需后台渲染，不等全部页面。宿主页面ready/error事件从一次性fetch改为有界重试，避免内容就绪而等待不消失。native1h构建含该前端/CSS与宿主事件改动；native1i另含保存命令重试。
- 实际验证：新候选真实阅读normal.docx的[等待截图](../Test/evidence-cr142/native-feat009/inert-host-native-2026-12-08T03-08-49-500Z/normal.docx-wait.png)只有单层等待、计算背景rgb(255,255,255)、0秒与取消可见；无ONLYOFFICE灰色内屏。
- 同时发现真实编辑后直接切换阅读的保存超时：强制保存命令可能先得到服务端“尚未同步修改”的返回4，原实现在30秒后才报超时并保留草稿。已对返回4做有界（12×250ms）重试后再等待签名回调；最新真实运行编辑→切换保存成功（saved=1、键盘marker入正文、OLE逐字保持），保存等待首样本0秒、单层无取消共144采样。旧候选仅验证Ctrl+S显式保存，不能替代本路径。
- CAS恢复输出保留检查因驱动按session id查找实际以workdir uuid命名的目录而失败，属驱动假设问题；需改为按真实工作目录查找后再验。候选1h/1i仅执行构建与定向原生，不冒充全量回归通过；PPT/Excel软件占位视觉仍未实施。






