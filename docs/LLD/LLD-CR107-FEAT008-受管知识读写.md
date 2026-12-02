# LLD-CR107-FEAT008：受管知识读写

- 工作身份：`NestCraft@D:/work/NestCraft + FEAT-008`；执行上下文 `execute_feat008`，关联 STORY-009、STORY-036；开发授权为用户2026-11-27原话「可以，就这么干，授权你开发」，[CR-107](../PRD/CR-107-Agent能力闭环开发授权与范围.md)。本次状态开发中，未用户验收。
- 基线HEAD `232b00094bcb82e4574e42cada5d6eb89f810438`；保留其他Feature和既存CR106未提交改动。不修改其他Feature的业务实现，不运行私人库或真实模型。

## CR-125 集成候选（2026-12-02）

授权采用 BUG-021 的独立读、写、删。AI 无权授予或撤销权限。所有者的两个可信 IPC 入口写入同一授权记录。写权限控制受管 Markdown 的创建和更新，删权限控制逻辑回收，恢复需要写和删。两套写入接口都在修改原件前校验项目、对应授权和未决操作。受管操作保留请求标识、幂等记录与人工核对，原件读取继续通过统一网关核验。下文的读权联动和 AI 撤权只适用于旧版本。[现行范围](../PRD/CR-125-Agent能力补全与真实链路验收.md) · [授权数据设计](../DB/DB-CR107-FEAT008-知识写授权与操作事实.md#cr-125-集成候选采用的授权来源2026-12-02)

授权界面采用 UI-BUG021-v1 的独立复选框和管理页，核对列表继承 UI-CR107-FEAT008-v4 的待核对卡片和原操作。UI-SCROLL-001（UI-CR049-v1）覆盖授权项目清单、弹窗正文及内联管理父容器。候选在 Edge 合成 IPC 环境中通过浅色 1280×720 和深色 390×844 的弹窗项目清单及正文实滚测试，覆盖初始隐藏、连续计时、停止后隐藏、双向嵌套隔离、保宽、草稿和焦点。两组共保存 12 张动态图，页面异常为零，记录位于 `docs/tmp/CR111-resume-dec02/merge-kb-grants-outer/`。完整原生 IPC、内联管理与成对视觉仍待验。[独立权限设计](../UI/文档/UI-BUG021-知识库独立权限.md) · [核对列表设计](../UI/文档/UI-CR107-FEAT008-知识写权限.md) · [滚动基线](../UI/文档/UI-CR049-滚动条按需显示.md)

同一候选的知识库定向 Rust 测试共 45 项通过，覆盖独立权限 7 项、受管操作 14 项和核验读取 24 项。新增用例验证待核对操作也会阻止旧入口写入和删除，并核对原件未变。机器记录位于上述证据目录的 `knowledge-rust.json`。

## 方案与接口

复用知识原件文件、现有安全根、Markdown CAS、回收站与派生索引发布，不建立第二套文档存储。AI读统一复用原件核验网关，8KiB完整响应预算；给定库先校验过滤，再召回。写入仅受管目录库，首版不写个人记忆镜像，避免绕开记忆业务约束。新建/更新/逻辑回收/恢复分别要求显式项目write/recycle权限；旧read权限不提升。可信所有者负责新增/扩大授权；AI不能自授或扩权，仅允许撤销可信绑定项目已有库的read，并在同一事务清除write/recycle、递增grant revision。永久删除不暴露。

可信所有者命令`kb_grant_permissions_set`保存read/write/recycle三权，write或recycle要求read，撤read同事务清掉两写权并递增既有grant revision，使旧游标/选片失效。旧read setter保留兼容，不能隐式创建写权。授权列表只列启用库，不把停用库当可用。

操作以`projectId + libraryId + requestId`持久幂等，参数规范JSON的SHA-256绑定动作与payload。先持久`executing`，后写原件，最后记录文件与索引各自结果；跨崩溃遗留executing读为unknown，不自动重试。同键同参数返回原结果，不同参数拒绝。失败记录只保错误类型与对象定位，不存正文。索引失败时明确文件已保存/已回收，禁止提示重复创建；读网关始终核验原件，不因旧索引泄露回收/改动内容。更新和回收需读取返回的actual-byte hash做CAS；恢复不覆盖同名原件。

## 数据与文件白名单

数据库增量见[DB-CR107-FEAT008](../DB/DB-CR107-FEAT008-知识写授权与操作事实.md)。独立`kb_project_write_grant`默认无记录、`kb_ai_operation`保存幂等与结果。迁移可重复运行，旧授权默认false，无生产迁移执行。

允许源码：`knowledge.rs`、必要`kb_verified.rs`、新`kb_ai.rs`、`models.rs::LibraryGrant`、`src/api/index.ts`知识授权段、`KnowledgeHome.tsx::GrantDialog`及本模块CSS。文件原语尽量复用不改。其他源码注册由主协调指定串行执行；`ai_tools.rs`由FEAT023接线。

## 完整义务与验证

| 义务 | 源/关联AC | 实现与验证 |
| --- | --- | --- |
| K107-01 | STORY009-CR107-01 | 旧读权不提升；无写权/撤权/停库立即拒绝，隔离DB |
| K107-02 | STORY009-CR107-02 | AI核验读、库过滤、8KiB、外部改源拒绝，真实文件夹具 |
| K107-03 | STORY036-CR107-01 | create/update实际文件+索引状态分开；CAS冲突无覆盖 |
| K107-04 | STORY036-CR107-02 | 幂等同键复用/异参拒绝/unknown不重放 |
| K107-05 | STORY036-CR107-03 | recycle后旧索引无正文、restore不覆盖、恢复可读 |
| K107-06 | STORY009-CR107-03 | 可信UI读/写/回收、取消不保存、失败保草稿 |
| K107-07 | UI-SCROLL-001 / UI-CR049-v1 | 授权列表与modal-body初始/实际滚动/700ms停止/嵌套/hover与输入保持；设计与软件动态成对证据 |

UI准入：先完成[UI-CR107-FEAT008](../UI/文档/UI-CR107-FEAT008-知识写权限.md)、可操作资源与hash登记，再修改软件授权弹窗。复用旧Modal/项目行视觉，只追加三权控制。正文保存/索引状态以工具结果呈现，不新增其他界面。不得以类型检查替代视觉对照。

## 恢复与回退

新增能力可通过撤write/recycle停用；保留原read行为，迁移新表不删除旧数据。unknown操作由用户核对原件/回收站后新建请求，不自动重放。未取得真实外部运行证据的部分保持未验证；本地验证不等价完整CLI沙箱或全Story验收。

## 2026-11-27 续接：未知结果的可信核对

仅按 requestId 去重不能阻止模型换新请求标识重复未知操作。新增约束 K107-08：同项目／库存在 executing 或持久 unknown 时，新键写入一律拒绝；原键只返回旧事实。可信所有者在授权弹窗的「待核对操作」查看项目、动作、对象和原错误，核对原件／回收站后选择「已确认未发生」或「已核对实际结果」。核对只解除后续写入阻断，不把旧操作改成成功，也不重放旧请求；独立审计保留原结果。AI 不注册核对动作，模型传入 reviewRef 不构成授权。

白名单增加本包 pending/reconcile 服务、knowledge.rs 可信 wrapper、知识 API 和 GrantDialog。门禁覆盖平台／CLI；验证遗留 executing、unknown、换 requestId、错误项目／库、重复核对及原键不重跑。UI 采用 UI-CR107-FEAT008-v2，先更新可操作稿和场景，继承既有禁用的「所有项目开放」提示；按稿校准局部三权布局，不改变共享 Modal。

### K107-09：核对后拒绝原执行者迟到写入

续接身份 `close_feat008`，唯一 Feature FEAT-008；用户明确编码授权继续适用。关联 AC-STORY-036-CR107-02，修改限 `kb_ai.rs` 及本 Feature 技术和验证文档。原 claim 提交与实际文件操作之间，可信用户可能已核对该请求。两条路径共用 SQLite `BEGIN IMMEDIATE` 写锁：执行者在持锁下先检查该请求自身的核对记录，已核对就返回旧结果且不进入任何文件 I/O；核对先提交时，旧执行者不能覆盖操作账本。若原执行者已持锁进入文件阶段，核对须等它提交或回滚，并在获得锁后重新检查待核对版本。复用 `kb_ai_reconciliation`，无新迁移；不改界面或滚动区域，本修复不新增 UI-SCROLL-001 场景。用相同数据库两个连接，按“请求已认领→用户核对→原执行者继续”顺序执行真实后半段，验证文件及账本保持、旧请求仍不可重放，新键可正常写入。

实际结果：真实 crate 知识写入模块 9/9 通过，包含上述确定性交错及两种核对决定。授权组件已有 19 项功能与滚动检查通过，使用合成 IPC；完整视觉判读、真实应用 IPC／模型与用户验收未验证。详见 [FEAT-008 受管知识读写验证](../Test/REPORT-CR107-FEAT008-受管知识读写验证.md)。

### K107-10：所有者建库不重入数据库锁

续接身份 `finish_feat008_mutex`，唯一 Feature FEAT-008；继承本次正式编码授权。对应 STORY-036 受管原件场景，是验证 CR-107 项目授权所需的所有者建库前置路径，不扩展 AI 建库权限。隔离 Tauri／WebView2 冒烟中，`kb_create_library` 持有进程共享数据库锁再调用会重复取锁的 `kb_save_inner`，使建库及随后需要数据库的 IPC 卡住。两条入口复用显式接收现有 SQLite 连接和已校验目录的注册函数；创建入口保持已有锁并直接注册，已有目录登记入口仍独立取锁。保留名称校验、同名目录拒绝、受管根校验及入库字段；无需迁移、改动 UI 或新增滚动场景。

工作范围：`src-tauri/src/commands/knowledge.rs` 及本 Feature 方案／验证记录；不改变 IPC 签名。验证：实际 Rust 代码编译，并在独立 Tauri／WebView2 数据根调用建库、检查登记及复查数据库可调用；同时核对重名拒绝和原登记保留。真实模型及完整视觉验证仍按原边界处理。

实际结果：修复版桌面构建及隔离 Tauri／WebView2 冒烟通过。新库立即返回 ID，重名拒绝后仅保留原登记，随后复查全文、授权和回收等数据库相关 IPC 正常。详见[验证记录](../Test/REPORT-CR107-FEAT008-受管知识读写验证.md#k107-10隔离桌面建库与数据库锁)。

### K107-11：授权弹窗 v4 视觉与动态义务

续接身份 `finish_feat008_ui`，唯一 Feature FEAT-008，继承 2026-11-27 正式编码授权。关联 AC-STORY-009-CR107-01／03 与 AC-STORY-036-CR107-02。仅在 `KnowledgeHome.tsx::GrantDialog`、同模块 CSS 实施 [UI-CR107-FEAT008-v4](../UI/文档/UI-CR107-FEAT008-知识写权限.md) SC-01～05，保留现有项目分别保存、权限依赖、可信核对、共享 Modal 与原生滚动；不改数据库、IPC 契约、其他页面或授权业务范围。设计 SHA-256 `C83CB50D370BDF78AEB8E655D65E2B07853C573D5B17D35B51C402AE2ADFFF8F`，设计动态及状态已在 Edge 验证，入口在[设计总览](../UI/文档/设计资源索引.html#cr107-current-authorization-designs)登记。已知偏差包括内容错位、标题和页脚布局差异、窄屏旧稿横轨及场景遗漏。

K107-07 继承 [UI-SCROLL-001／UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)（规范 SHA-256 `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`）：`.kb-grant-list` 与 `.kb-grants-dialog .modal-body`，共享 `src/components/scrollbar.ts` 不改。浅深 1100×700、浅色 390×844 同条件用实际滚轮验证初始、悬停／聚焦、连续、停止 700ms、嵌套隔离、宽度／勾选／焦点保持，保存设计和软件帧。组件合成 IPC 要覆盖加载／重试、空列表、逐项目保存失败／再试、只读／停用、核对中／异常／成功、长标识与超量。实际隔离桌面 IPC 与完整正式窗口对照分别记录，不以组件环境替代整机。

### K107-12：AI 语义候选纳入原件核验网关（实施中）

续接身份 `feat008_verified_semantic_search`，唯一 `NestCraft@D:/work/NestCraft + FEAT-008`，执行树 `D:/work/NestCraft-cr107-integration`；继承用户「可以，就这么干，授权你开发」及 [CR-107](../PRD/CR-107-Agent能力闭环开发授权与范围.md) 的知识核验范围。对应 AC-STORY-009-CR107-02，消费 [CR-089](../PRD/CR-089-知识库图谱与本地语义.md) 已有模型能力，不改变其模型分发、UI、权限或其他 Feature。源码白名单为 `kb_verified.rs`、`kb_semantic.rs`、`knowledge.rs::publish_note` 的向量修订参数及本包针对性测试；业务与注册接线保持现有 `ai_tools -> kb_ai -> kb_verified`。基线 HEAD `232b00094bcb82e4574e42cada5d6eb89f810438`，开始指纹 `kb_verified=3E78588B03C27F344AE91469D049A5A8C961825D5D4323E7D3BD240523B3E82B`、`kb_semantic=1B457DF898D3A39C61985C6B037BF3E8F8F54B209B372C7C894CDDC012614DCB`。

| 义务 | 采用机制与实际验证计划 |
| --- | --- |
| K107-12a 授权先行 | 仅在 `search_scoped` 已授权且有活动索引的指定库内召回；显式未授权库整次拒绝，最终保留 grant revision／索引代际 fence，覆盖撤权与停库 |
| K107-12b 修订绑定 | 新向量以实际 UTF-8 原件字节 SHA-256 为 revision；后台重建用现有 SafeRoot/有界原件读取，旧 FNV／模型版本／错模型／错维度行不作为可信候选。无迁移表结构变动，复用 [kb_embed 派生设计](../DB/DB-CR089-知识库语义向量索引.md)，不变授权权威 |
| K107-12c 统一核验 | 向量仅贡献文档级排序身份；不发送其 preview、title 或路径正文。将候选 noteId + 路径 + SHA 绑定到活动快照或当前旧代 `ChunkView`；首版语义命中引用该文档的第一个规范片段，明确 `semanticScope=document`，不声称语义块就是规范块。输出片段从核验过的规范视图生成；hitRef 原件保护、SHA、代际、总响应 8KiB 与最终授权同关键词 |
| K107-12d 融合与降级 | 关键词与有效语义候选按文档 RRF(k=60) 去重，最多5条后仍校验完整预算。模型缺失、旧向量、无有效行或快照身份不兼容返回明确 semantic/degraded 状态；关键词已核验路径继续；源在核验阶段改变或删除仍拒绝旧正文 |
| K107-12e 证据 | 真实本地中文模型、临时文件/SQLite 验证仅语义命中→hitRef读取、改源/删源/撤权、旧修订/错模型/错路径、快照匹配与不兼容、预算。真实 MCP stdio 由协调方重建并执行，单测通过不自动算该项通过 |

不新增 UI 页面、状态或滚动区域，UI-SCROLL-001 本包不适用（已有授权 UI 义务不因此取消）。无需额外依赖或数据库迁移；回退可停用语义候选，既有核验关键词继续。此节先于源码修改登记，实际结果另入验证报告和持久交接，不预记完成。

针对性测试白名单包含 `kb_verified_semantic_tests.rs` 和 `kb_tantivy_tests.rs` 中本包真实语义快照测试；测试只用合成临时原件和本地模型，不引入另一 Feature 实现或共享宿主注册。

### K107-13：AI反链原件核验（2026-11-28，实施前方案）

关联STORY-009 AC-CR107-02／AC-10/11与FIND-KNOWLEDGE-LINKS-03；单Feature执行身份knowledge_links_guard_v1，沿CR107正式授权。修改kb_ai及知识私有核验模块，本域测试与文档；工具目录接线由FEAT023独占ai_tools.rs。旧反链服务直接发送kb_link派生snippet，改为知识gateway的knowledge.links，只读且不建表/重建索引。

可信项目授权内定位所选note；现行SHA-256完整原件核验及Windows受检普通文件句柄、来源/授权revision/活动代际保护复用到所选note和每个反链source。snippet在仍受保护的原件中重新按rawTarget/ordinal提取，sourceRevision必须与实际原件FNV一致；不返回旧索引snippet。输出明确sourceVerified与来源hash，派生链接解析不宣称全库目录发现完整；选定target及实际返回source保持当前，未枚举边/全库解析仅derived-index。

每方向最多20项、SQL候选有界、完整JSON≤8KiB；超出预算返回incomplete且不丢已返回来源，源读取沿现有1MiB普通Markdown上限，并施加请求合计源预算。最终材料化前在同一read事务复检全部Proof/Prepared及候选行，撤权/停库/换代/来源变化拒绝整次。改/删/回收原件、坏链接revision/注入snippet不能送出旧canary。

复用现行DB知识索引及kb_link派生行，没有迁移或新增权限。无UI变化，不新增UI-SCROLL-001场景；旧UI验证义务不因此豁免。验证使用临时本机原件/SQLite，不真实用户库/模型；Cargo由根与FEAT023调度。回退可禁用knowledge_links接线，原派生索引与原件不删除。此段先于代码，仅方案，不计通过。

K107-13 v4续接：`knowledge_links_guard_v4`已核半成源并补齐候选/原件实测。链接响应的sourceHash输出完整SHA-256（旧kb_link.sourceRevision仍按既有FNV仅用于派生修订匹配），sourceVerified只表示原件已受检，resolutionVerified保持false。请求总原件I/O预算4MiB同时计入完整SHA核验与重新提取两次读取；在verify前用冻结byte_size预留，缺完整容量身份失败关闭。Markdown仍单篇≤1MiB。派生索引文本只参与有限身份匹配，不作为正文/title来源。

v4私有测试采用临时真实Markdown与文件SQLite，经production gateway验证中文结构/旧snippet和title注入、选中/反链改删/物理回收、可信项目/撤权/停库/库过滤、hash中撤权和最终交付前撤权/换根/换代/候选变化、普通文件保持锁、完整UTF-8预算与总I/O容量。测试钩子仅cfg(test)，不注册产品后门。此刻测试已落盘尚待Cargo释放后实跑，未写通过。

K107-13 v4实际结果（2026-11-28）：可信knowledge.links实现已冻结。真实临时Markdown/文件SQLite、Windows受保护普通文件与完整SHA核验：新增12/12、旧核验读取5/5、知识写入9/9，0失败/0忽略；cargo +1.95 all-targets/no-run exit0，源码测试前后SHA不变。验证覆盖中文重提、索引正文/title伪造、等字节长度改源/删源/物理回收、可信project/撤权/停库/跨库同ID、坏revision/ordinal/raw/目标、hash中与最终fence撤权/换根/换代/候选变化、锁/完整响应与双读取总预算。详见[反链原件核验报告](../Test/REPORT-CR107-FEAT008-AI反链原件核验-v4.md)。

最终kb_ai SHA=A8093115CBED2DAF1BFBB1C101E84A1A927DD20A35A8025677AA13D3F4B25D93，kb_verified=C8A4B5C9296B0A411E8387AF546A7FE5FE376164F230AC44305E85592998234B；私有测试=67EB8F4117DFA6A5AC49E9FB11F9ECA1DB5DF9A41BC92FC50CE8B7E565F49B23。默认cargo工具链组件失效已显式记录，改用项目现有+1.95完成，不修改系统配置。网关接线由FEAT023执行者完成；真实MCP/同最终候选整库/独审和用户验收仍未在本域执行，不将单测当Feature完成。无UI/DB结构变化，本增量UI-SCROLL-001不适用。

### K107-14：AI图谱共享候选与完整响应预算（2026-11-28，实施前）

单Feature FEAT008，执行者knowledge_links_guard_v4，CR107开发授权；STORY009 AC-CR107-02与AC-11相关，FIND-KNOWLEDGE-GRAPH-04。白名单kb_tools图谱函数及知识私有模块/测试、本域文档。ai_tools保持既有可信project注入，不需改接线。不新增UI/DB/依赖；UI-SCROLL-001本增量不适用。

保留现行图谱的授权库中心/概览、深度1..3、incoming/outgoing邻域和unresolved虚拟点。候选按中心分别走现有source/target索引的有LIMIT查询，跨层共享最多256行/32KiB候选预算；所有字符串先在SQLite侧检查或裁剪材料化，身份不可裁剪，超长身份/边名跳过并incomplete，标题可UTF-8安全裁剪且incomplete，过长路径不伪装真实路径。节点≤50/边≤100之外再限制完整serialized JSON≤8KiB，预算不足不留下悬空边。响应source=derived-index/sourceVerified=false/resolutionVerified=false，不含snippet，不将索引标题/结构当成当前原件事实。

构图在只读SQLite事务中固定库enabled/root/revision、项目grant revision和当前索引代际。完成后提交读事务，在返回前新事务复查同一fence，撤权/停库/换根/换代拒绝；缺现行schema失败关闭，不建表或重建索引。候选读取上限跨层共享，不用每层重新给预算。真实SQLite测试正常图/incoming/depth/unresolved、长title/path/name、超多边共享读取限额、授权和最终fence，最终全crate check/no-run与本域回归。实际结果另报，不预记通过。

K107-14 v4实际结果：12项新图谱+6项旧tools=18/18，反链12/12、核验读5/5、知识写9/9，合计44/44通过；最终+1.95 all-targets/no-run0，私有新源rustfmt check0，限定diff check0，源前后SHA一致。中心incoming方向保持真实from/to；5000无关边仅读相关1候选、重复5000边受256共享行限制、32KiB跨层字节不重置，长metadata/JSON转义完整8KiB/无悬空边、返前撤权/停库/换root/revision/代际均通过。[图谱预算报告](../Test/REPORT-CR107-FEAT008-AI图谱预算-v4.md)记录完整证据与限制。私有实现kb_tools_graph最终3AE815DC...，kb_tools7BD2EF52...，testsA95816B9...；本writer源码停写，Cargo释放根。最终MCP/最新整库/独审/用户验收由根执行，本Feature仍验证中。

### K107-15：加载失败重试按钮按现行v4最小补修（2026-11-28，实施前登记）

责任FEAT-008，STORY-009/036、SC-CR107-KB-02、AC-STORY-009-CR107-03；单Feature writer `/root/feat008_retry_finish_v8` 接宿主错误停止的v6/v7。用户CR107正式编码授权及根18:00/18:16白名单准入有效。真实历史原生发现 `VIS-K107-NATIVE-RETRY-01`：软件retry 32px／13px行高，而有效设计33.75px／20.15px行高，令modal总高偏差1.5px，根与本域已核准确指标及同条件图。保持有效设计，不以软件反向覆盖。

采用[UI-CR107-FEAT008-v4](../UI/文档/UI-CR107-FEAT008-知识写权限.md)，可查看资源 `../UI/knowledge-ai-permissions/index.html` 原始SHA-256 `EAAE089AB57C54727BA95C801FFBFA30100364051F2476F6733741B7BBB8F0F2`；行尾归一与既登记C83...内容精确一致。唯一正式源码白名单为 `src/modules/knowledge/knowledge.css::.kb-grant-retry` 的font/line-height/padding/min-height必要属性：采用现有13px、1.55行高、6px 12px内边距，解除共享按钮零纵padding及13px固定行高的继承。保留现有按钮角色、文案、retry异步逻辑及所有数据/权限；不改共享.btn、TSX、后端、数据库、依赖或其它样式。无需数据迁移，回退仅此局部声明。

义务 `UI-SCROLL-001`：采用UI-CR049-v1，规范SHA `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`、CR049 SHA `FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`；受影响`.kb-grant-list`及`.kb-grants-dialog .modal-body`继承原生滚动，按钮高度改变须重验窄屏正文。验证浅深×1280/390 load-error/retry/loading/normal及全部九异常，真实两次scroll都位移且间隔<700ms，首>=700/末<700窗口仍显、末次后隐藏，hover/focus不唤醒、嵌套隔离、保宽/焦点/勾选/草稿；同数据同DPI设计/组件及最终新候选成对图逐张实际查看。先组件完整矩阵、tsc/build和停写指纹，根新候选GO后完整原生52图对/16动态和正常真实IPC流程，不用旧EXE签新CSS，不放宽<1px门槛。结果另记，当前不预记通过或验收。

### K107-16：v12原生收尾与精确证据继承（2026-11-28）

先前K107-15的局部retry最小修已纳入最终知识CSS `DE5F8F5C665D093D1D121E5EA0D6819B2C76AFB9EC0D3D01152EC65544ED0603`；本次不再写正式源码或有效UI。v12相对旧候选仅服务器两源四行事件通知，知识/Modal/滚动源及设计无漂移，故旧原生native03完整22检查/52图对的功能、组件静态05的44图对/88图、底部补证02的22检查/44图对/88图按精确域源继承；旧并发动态图与hover条件错误图不签视觉。新v12单独实际运行授权UI/unknown核对/重新扫描metadata回归与串行动态18检查/28图对/16动态/104图，不冒全52重新执行。

新候选应用 `F43933E2C1D0F64A21FB9118BD04474141A69958A26C573ABA49C791F8D2BDE1`，runner `1B81428E67B8CAB7AB17015D623BC4D52FBF1D0B459D94D6B90196441EF635B8`。完整[现行原生报告v13](../Test/REPORT-CR107-FEAT008-授权原生最终-v13.md)记录104新图、104raw与64组件动态图共272原图的62联系图全部真实查看，351源/设计pin及双bin无漂移。保存raw实际2.5倍CSS，104局部PNG与对应raw区域decoded像素逐个完全一致，排除物理/CSS坐标误裁。

UI-SCROLL-001继续原700ms、严格<1px、两次真实位移/计时重置、保宽/30勾选草稿/焦点/嵌套主序列检查；没有文本输入，选区颜色不适用。额外严核发现 `EVIDENCE-K008-SUBPIXEL-CHILD-01`：浅1280设计独立单次父70px滚动时，子列表另真实0→0.4px，故两条同时显示，与软件仅父移动不同；主双wheel的first/continuous/idle子无新位移且不活动。原图/trace保留为不同实际条件，不签成同条件；根在21:01独占lane实跑仅3裁图/3raw补证，真实wheel自然预热/回零后基线子0，父单次70时子保持0且不唤醒、raw末次576.4ms取得仍active、停止双隐藏。新增2联系图/6原件全实际看并逐raw像素核对，现总64联系/278唯一原件，条件已关闭。本批技术/视觉通过待用户验收，不改CSS、scrollTop、设计、产品、原门槛或重跑整个矩阵。补设计单次idle70与软件旧dual-idle115.2只核隐藏/focus，不伪作同内容位置几何对照。

新建/变更DB：无，本收尾复用既有授权和操作账本，无迁移、依赖或发布；只本域Test/tmp/方案/Story/Feature。真实外部环境与用户验收保持未验证，历史大Story/Feature范围状态不由该局部证据升级。

## CR111-K008-01：确定未写入的失败不阻塞整库（2026-11-30）

独立终审v29发现：claim后所有文件层错误统一unknown，正常CAS冲突／missing note／missing recycleId会留下partial，阻断同项目本库后续写。原件不覆盖是正确保护，但“确定无原件副作用的拒绝”须与“动作已可能发生”分开。本项属于原知识读写闭环的缺陷修复，沿用户既有正式开发授权，不新增AI权限或UI。

修复方案要求：保持同一MUTATION锁、数据库写事务与当前授权复检；在原件写/临时稿/备份/回收/目录建立开始前，以无副作用预检或类型化阶段结果确认拒绝。确定无I/O的参数／来源／CAS失败可持久终态failed，不加入待核对集合，新请求可继续；同requestId仍保参数hash冲突/同参幂等，旧unknown不能自动“修正”或重放。不得仅匹配中文错误字符串就把任意失败判成无副作用，不得以读后写CAS预检代替原子文件守护；原子操作仍独立复检，后置并发／失败可能有副作用时继续unknown。

责任FEAT-008／STORY-009、036；允许kb_ai.rs及其独立测试，确需增强knowledge_files.rs仅限本AI文件动作的类型化无副作用边界，不能改所有者UI/文件管理行为。复用原DB操作表，无迁移／无旧记录自动清理／不新增工具。验收：stale hash、missing note、missing recycleId返回确定失败且字节/回收原件不变，后续合法请求可继续；临时稿／备份／重命名后未知保留阻塞；撤权／幂等／索引失败分账及原有回收恢复保持。源码候选须独立审阅、当前组合编译实跑，UI-SCROLL-001本次无界面变更不适用。
## CR111-K008-02：长自然语言查询不得阻断语义通道（2026-12-01，已实现）

v53 预注册中文质量基准在正式 v16 首个原始问题即发现：`knowledge_search` 先调用全文分词，超过 `QUERY_MAX_TERMS=16` 时直接返回“查询词项过多”，因此混合检索的语义通道没有机会运行。当前实现的词项上限可保护 FTS 资源，但把正常的自然语言问题当成参数错误，和“模型不可用时关键词降级”的契约不一致。

修复设计：保留 `QUERY_MAX_SCALARS=128` 及资源上限；解析器在词项超过上限时返回结构化 `keyword_limited` 状态，关键词通道跳过或只使用有界候选并将 `KEYWORD_QUERY_LIMIT` 加入降级信息，随后仍运行已授权库的语义候选、原件 SHA／代际／权限核验和 8KiB 响应预算。不得静默截断自然语言后把不完整关键词命中标为完整结果；不得把错误当作空结果。短查询的原有 FTS 行为、路径校验、单字扫描和索引版本门禁保持不变。

实现约束：结构化状态只能在 `kb_index::ParsedQuery`／`kb_verified::search_scoped` 内传递；不新增授权、数据库表、UI 或旁路读取。对超过词项上限的查询，若语义模型不可用，应返回明确的 `SEMANTIC_MODEL_UNAVAILABLE` 与 `KEYWORD_QUERY_LIMIT`，而不是伪造健康语义结果。新增测试覆盖长中文自然问题仍获 `source=semantic/both`、模型缺失时显式降级、响应预算与权限不变；保留原 `parse_query` 资源限制测试但不再将可答的长问题整体失败。

## CR111-K008-03：回收时清理语义派生行（2026-12-01，已实现）

v53 全量实跑发现，回收文档后关键词／语义结果和重启后的授权检索均不返回该文档，但 `kb_embed` 仍保留其向量行。它没有越权输出（当前代原件核验会过滤），却造成失效派生数据和容量增长，也会让语义候选扫描包含已回收身份。

回收成功的同一数据库事务中调用现有 `semantic::delete_embeddings(libraryId,noteId)`，失败时保持未知／不重放合同；恢复时重新索引后只为当前原件建立向量。补充回收、恢复、重启和索引失败测试，分别检查文件、当前搜索、`kb_embed` 行数和回执状态。不能通过查询层简单隐藏来代替派生清理，不能删除原件哈希或回收回执。

实证：正式 v17 使用原预注册未裁剪规格，K008-02 的 36 个受限问题返回明确降级且语义继续，K008-03 的回收向量清理与重启检索均通过。见[同规格 v17 复跑](../Test/REPORT-CR111-FEAT008-v53语义质量与规模基准.md#v17-修复后严格复跑2026-12-01)。适用范围仍为文档级索引及明确授权的当前原件，不增加权限、数据库迁移或 UI。

## K008-04：语义健康状态独立于关键词预算（2026-12-01）

同正式 v17 的真实 ONNX 定向发现，关键词受限原因被并入语义健康判定，使成功的语义召回误报 degraded。实现按通道分别收集原因，semantic 仅依据语义自身的可用性／旧行／原件不匹配／推理错误判断；公共 degraded/incomplete 仍保留 KEYWORD_QUERY_LIMIT。拒绝／预算／原件检查不变，无 UI、DB 或权限变更。候选已审阅，新增缺模型长问题和部分旧向量回归，同一正式新组合需分别在有模型／缺模型进程验证，旧错误原件保留。
## 2026-12-02 授权操作者来源字段边界

当前 `project_library_grant.actor` 在 `kb_ai::set_grant_conn` 中固定写为 `owner`，可信 UI 与绑定项目 AI 撤权共用 setter；该列未在本方案定义为实际操作者或授权主体，也不参与权限判定。AI 撤权本身仍受绑定项目、禁止新增/扩权、撤读同步清理写/回收及 revision fence 约束。平台 Agent 操作账本覆盖其工具循环副作用回执，不证明所有者 UI、stdio 等其他入口的统一授权审计。

`actor` 的业务语义与是否补充通道来源审计保持待决；本轮只更正授权合同和记录当前事实，不改数据库字段、迁移与运行行为。当前事实和适用边界同时记录在本域 DB 方案与 STORY-009；未运行 Cargo 或真实用户库迁移。

## K008-05 后台向量与 AI 原件核验的修订一致性（2026-12-02）

执行身份 `NestCraft@D:/work/NestCraft + FEAT-008`，合入候选 `0972863 + 2f030c2`。沿用 CR-125 所登记的用户开发授权，关联 AC-STORY-009-CR107-02 和 AC-STORY-036-CR107-01/03。工作包限定语义后台 worker、其 Rust 回归及本域文档。当前后台任务把 `knowledge_note_index.contentHash` 的 FNV 指纹写入向量修订列，AI 核验仅接受原件 SHA-256，导致新向量被当作旧行剔除。原 80 篇语料脚本还沿用同步索引完成时机，后台版本另须等待队列处理。

| 义务 | 处理与验证 |
| --- | --- |
| K008-05a 更新可检索 | 创建、更新、恢复沿 `publish_note` 的 BUG-016 增量队列。登记行仍使用 FNV，向量完整性检查和发布使用同一份受检原件字节的 SHA-256。旧 FNV 向量逐篇重建。定向覆盖产出的行可以进入 AI 候选、旧行被拒并能重建，以及不变原件重复扫描零推理和零写入。 |
| K008-05b 源版本与并发 | 保留独立连接、有界分批和暂存。发布前重新核对两个指纹、库根、库代际和登记行。回收清除旧向量，工作任务不能恢复已回收版本。复测推理失败、取消、来源变化、回收及重启。 |
| K008-05c 真实检索链 | 同候选 stdio 用固定 80 篇原文和原题，在有界时间内等待所有当前向量完成。分别记录冷等待、热检索、原件换版与回收授权结果。原件及关键词先保存，语义排队与不可变快照重建分开。 |

复用 [DB-CR089](../DB/DB-CR089-知识库语义向量索引.md) 的派生向量表及现有版本列，无结构迁移。沿用 BUG-021 独立授权和现有网关源证明，回退可重新派生向量。界面和滚动区域未涉及，本包 UI-SCROLL-001 不适用。验证结果由集成端同版登记。

当前候选复现记录已保存。旧程序在 80 篇向量全部完成后执行原题，40 个可答问题均无语义命中，结果明确报告 `SEMANTIC_STALE_ROWS` 与 `SEMANTIC_INDEX_PENDING`。修复源码和目标回归已落盘，并通过 Rust 语法解析及变更空白检查。新程序的定向与原题验证仍由集成端执行。
