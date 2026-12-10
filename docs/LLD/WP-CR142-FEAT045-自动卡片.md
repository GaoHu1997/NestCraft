# WP-CR142-FEAT045：STORY-179 自动知识卡片实现

- projectId=`AI_Delelovelop`；featureId=`FEAT-045`；执行者=`cr142-feat045`；2026-12-07。
- 工作层级：正式编码。授权：用户2026-12-07「先自动抽取，等用户反馈有不正确的在增加功能」「word/ppt/pdf/excle 也需要」「授权编码」。不提交、不发布、不更换便携版、不终止已有进程、不迁移真实库。
- 原文已核读：[AGENTS](../../AGENTS.md)、[导航](../README.md)、[CR-142](../PRD/CR-142-知识库编辑器与Office打开四项修正.md)、[LLD-CR142](LLD-CR142-知识库四项修正实现方案.md)、[Story179](../Plan/Story/STORY-179-知识卡片自动生成与自动维护.md)、[DB137](../DB/DB-CR137-知识卡片数据设计.md)、[UI142](../UI/文档/UI-CR142-知识库四项修正.md)、[UI049](../UI/文档/UI-CR049-滚动条按需显示.md)、[CR049](../PRD/CR-049-滚动条仅在滚动时显示.md)。
- HEAD `2cea63e877a9407a0317f4d313b1d8e1c0c96fb2`；接手4源码已有293行半成品差异，基线git blob：kb_cards `ac8e7ca2f2b670415fdf81cfe9bc9586a3238671`、API `3e385ec3a1e16dd7799db4c637f7751580e840d9`、CardGraph `10be721aa00f54d00a2d58c4cce7eebbebb8bde3`、CSS `3f480ea412d0ea8a9474054a9efd6cdd67ac4562`。其余大量未提交内容不归本包。
- 允许写：`src-tauri/src/commands/kb_cards.rs`、`src/api/knowledge-cards.ts`、`src/modules/knowledge/CardGraph.tsx`、`card-graph.css`、本包专属测试/设计/DB；Story/Feature/共享LLD/PRD/入口索引由lead写。

## 稳定义务与实现

|义务|原文/边界|实现与验证|
|---|---|---|
|O01 / AC01|无需点击，六类三维星点；文档格式含md/docx/pptx/xlsx/pdf|复用当前已发布快照成员/正文读取器，旧库兼容kb_chunk；真实生产函数定向测试|
|O02 / AC02|点开右侧详情，宽度/镜头不变|继承UI137-v2、UI142-v1；真组件Playwright鼠标/键盘/关闭|
|O03 / AC03|首图可交互，真实进度+秒计时|先读图，再异步spawn_blocking+IPC Channel；延迟夹具真组件|
|O04 / AC04|零候选也可靠完成；规则升级/文档修改重新抽|独立完成指纹含sourceHash+parseGeneration+规则版本，不以anchorHash代完成；定向实测|
|O05 / AC05|一轮50篇有界，余量明确|后端硬clamp50，前端只调用一轮；51/117文档及末轮测试|
|O06 / AC06|取消保留整篇已完成结果、失败隔离进入质量|取消检查在篇间/提交前；单篇原子文件写+事务，失败记录；继续新run|
|O07 / AC07|原文改删维护；四级唯一重定位|原位优先、同代唯一、新代唯一、歧义失效；按整卡聚合锚点，不互相覆盖；权威源坐标更新，stale仅投影|
|O08 / AC08|无模型外发|自动规则路径不接模型；本地无配置测试|
|O09 / AC09|手动模型仍候选，不上图检索|现有候选审阅不扩张；图/检索限制生效状态，回归|
|O10 / AC10|撤权不返回图/计数/进度|首次和篇提交/取消校验enabled+project grant；project可选owner入口；作用域run取消|
|O11 / AC11|切页无半写、owner资产/CAS保护|同库任务互斥、run作用域+句柄清理、文件字节CAS/原子rename；冲突拒绝，不覆owner|
|O12 / UI-SCROLL-001|UI-CR049-v1，详情/质量/动态管理弹层|透明固定10px轨道，实际scroll目标唤醒，700ms停后隐藏；焦点、选区、宽度不变；浅深/窄屏动态成对截图|
|O13 / 文件权威|DB137：stale不写卡文件，坐标须保存|原文件保存作者active状态，更新sources；投影丢失可重扫，失效锚点不得丢失|

## 设计准入（编码前）

- 继承 `UI-CR142-v1` CG01-08，原资源SHA256 `b327bceacd19622529e986686841927358cca5164f04f08e25df2b5f26f6992f`；UI137资源 `915ece5a5ce666b9cc0d3cd2cad07aab4f8ef1271a0c0903ea087eb965ff54b1`。
- UI049规范SHA256 `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`。
- 卡片独立补稿 [UI-CR142-FEAT045-v1](../UI/knowledge-cards-cr142/index.html)，现行SHA256 `920cbc93d11c12956c1a9dd6c5f3cc7c52847bf960dd855fb90090dd7e2ad837`：补完成/取消确认、失败质量统计、长详情与700ms滚动；人工纠正/重新定位选择延后（用户D9），已有模型候选审阅保持。2026-12-07先实际Edge浏览（页面异常0）后修改软件；后续纠正设计中method节点误用主张色并补公开入口state/theme参数，未反向改软件类型色。
- 本稿不改变共享四项原型；lead登记唯一入口及总览。
- 先完成并浏览该稿，再修改用户可见软件；同视口1440×900/390×844、浅深、同合成数据成对比较。详情／底部通知与700ms动态已完成同环境成对证据，完整图谱及原生整页未签一致。

## 数据与接口契约

- [专属DB增量](../DB/DB-CR142-FEAT045-自动整理完成指纹.md)。文件为权威，完成/失败指纹是可重建派生数据。无需全仓迁移。
- 复用已注册 `kb_cards_auto_run`，扩展可选 `runId`、`action='run'|'cancel'`、`projectId`，以及必填强类型 `channel: Channel<AutoRunSummary>`（取消同样传入Channel；Tauri不支持 `Option<Channel>`，首轮集成编译发现后已修）。run一次处理<=50篇；cancel必须匹配library+project+run并复核权限。Channel推送同AutoRunSummary计数，最终invoke返回结算；退出/断开在检查点终止。命令async包装spawn_blocking避免UI线程同步阻塞。
- `kb_card_recheck` 扩展可选projectId；前端仅未变修订十分钟节流，修订变化强制复核；整理始终依据后端指纹，不用autoStarted/sessionStorage阻断后续。
- 同库互斥任务防重复；取消不假报终态，等待后端确认后显示已取消。每篇提交后刷新图，已有视角保持。

## 测试与交付边界

- Rust定向回归直接放在生产模块 `kb_cards.rs` 与其 `kb_cards_cr142_tests.rs` 子模块中，无替身算法。主代理已定位并解决旧测试exe的 `0xc0000139`：Common-Controls v6 manifest缺失，隔离复制exe+旁置manifest可执行，仓库原有 `NESTCRAFT_TEST_MANIFEST=1` 门控可用于统一no-run。主仓集成受并行接口阻塞后，经lead授权采用冻结临时宿主及独立target；卡片／snapshot五源逐SHA一致，仅临时chat字符串消歧和Cargo rlib。最终30/0/0 exit0、productionStillEqual五项全true，结果与旧红测历史见专属报告。
- esbuild打包真实CardGraph + Playwright/Edge、随机端口临时服务；IPC为隔离合成夹具，不能代替桌面宿主端到端。
- 最终证据、AC逐项状态、未验项写专属报告。用户验收/正式发布均未完成。

## 最终验证结算

2026-12-07：生产模块30项（18新增+12既有）全通过，真实组件59项全通过、0页面异常；最终TypeScript与diff --check exit0。完整集成／原生WebView2／真实库与万卡性能未验，用户验收未完成。见[最终报告](../Test/REPORT-CR142-FEAT045-自动卡片验证.md)。

## 原生维护 graph 锁竞争局部修复（2026-12-08）

- lead已授权本Feature必要修复，范围只`kb_cards.rs::upsert_from_file`及生产子测试/专属验证；不改db全局250ms、parser/索引Writer注册。原生旧库删除后真实graph返回database locked，详见[原生报告](../Test/REPORT-CR142-FEAT045-五格式原生最小闭环.md)。
- 证据：graph→ensure_schema→list_cards→sync_files→upsert_from_file；schema既有DDL为no-op，未变fileHash路径只读，不能将所有graph称写库。权威file原子发布发生于producer投影事务commit之前，读新file/旧projection时DEFERRED upsert争writer；350ms holder超过250ms则BUSY。单纯sleep重试仍可能拿旧hash后等锁并冗余revision，SQL矩阵已否证，保留历史。
- 最小方案：仅需要更新projection时，尝试BEGIN IMMEDIATE；只对extended_code=SQLITE_BUSY(5)的预约失败有界重试，最多4次调用者既有单次等待+25ms间隔；knowledge_connection默认250ms时累计约1.1s，其他调用者较长单次等待保留而不擅自缩短，因此不对所有连接承诺固定1.1s，不重试BUSY_SNAPSHOT517/权限/永久SQL错误/整个graph。取得预约后先逐字复核当前权威文件仍与传入text相同，否则KB_CARD_FILE_CONFLICT；在锁内再次查询fileHash，若producer已提交一致投影则返回零写，不重复revision；确需写时按既有upsert事务原样执行，提交前再次核file字节，变化回滚，绝不写owner文件。
- 验证：真实生产函数两连接WAL红绿回归，producer600ms提交后返回且无冗余revision、owner字节相等；外部owner在等待期间变更必须拒绝且不改投影；超过预算明确busy且无半写；永久约束错误不重试；busy_timeout250保持不变。SQL seam仅定位，不能替代生产函数/native回归。无UI变化，设计版本/滚动义务不变。

## 规则首块案例标题遗漏修复（2026-12-08）

- 真实六类原生库只产5types，case.md coverage=text/body且标题在canonical正文，首chunk.heading为空；`kb_snapshot::StreamChunks::flush`先复制先前heading再扫描正文更新下一块，所以不是缺正文。来源原字节与quote不可重写，parser/索引契约不改。lead准入仅FEAT-045规则必要修复。
- 当chunk.heading非空时仍按原值。仅为空时从canonical text取得首个合法Markdown ATX标题用于**新增案例判断和命名**：行首0～3空格、1～6个#后空白、非空标题；忽略反引号/波浪号fenced code中的假标题、7#、4空格代码、普通句中嵌入关键词。其他5类topic/title仍采用原chunk.heading或文件名，避免改变assertionHash导致旧method等重复。
- 规则版本升级为cards-rule-v3，旧零候选done指纹失效后重新规则处理；这只改变派生处理回执，不清数据库或改owner/模型候选。新规则新增case卡，旧5卡assertionHash应保持并去重更新来源。
- 验证先原生产rule slice6项红（4通过/2失败）后同函数绿；新增生产子测试同条件及旧v2零候选回执重新处理一次，不改源。新候选需对同6个原文件字节的旧库重进/自动规则升级补case并保原5IDs，总6无重复。只测试通过不等原生视觉通过。

## VIS-F045-detail-01：原生卡片详情受管理正文通用样式覆盖

- 有效UI142-F045-v1 hash920cbc…不变，UI137-v2球体/314px详情为继承；原生同314×440数据对照实际标题区域约80px而设计44px，正文灰且12px/21px而设计12.5px/1.62 ink2。计算样式与匹配规则见native/2026-12-07T20-21-18-627Z/result.json#visual.computed。
- 赢家为`.knowledge-workspace .kw-tool-content h2`(2class)覆盖`.cg-sheet h2`(1class)，带margin24px0 12px；通用`.knowledge-workspace .kw-tool-content p`(2class)覆盖`.cg-body p`(1class)使muted/12px/1.75。不是需要改变设计，lead已准入局部CSS修复。
- 只提高`.card-graph`内详情/面板标题与正文及其meta/qualifier/anchor局部样式优先级，以有效原样式声明胜出；不用!important，不改全局knowledge/Markdown样式、canvas、滚动宽度。保持meta/来源muted、正文ink2、标题14px margin0和line1.4；代码/数据层不变。
- 必需回归真实CardGraph组件59/TS，再新候选native计算样式和同数据图审，scroll4帧/700ms/宽度/选区/父隔离不变；原型固定flat6点与生产球形布局差异仍未解决，不能把字体修复伪关全图一致。窄屏驱动需真实PaneToggle关闭覆盖层再鼠标命中，不以隐藏DOM测试样式操作。

