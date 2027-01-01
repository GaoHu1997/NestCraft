# 项目文档导航

> **2026-12-31 · CR-233 三套内建模板适配（用户已确认并授权编码 · 已实现 · 隔离级技术验证通过 · 待验收）**：FEAT-031／STORY-134。正向开发 `forward@2`、逆向整理 `reverse@9` 与重构前分析 `refactor-assessment@2` 已接入 BPMN 设计器；普通节点使用 `declared/model`，自动登记、设计资料、完整报告与评分节点使用 `host/host` 并发布独立不可变运行投影。类型化退回线使用橙色虚线保留责任节点、次数与继续语义；旧模板先预览差异，再在草稿中适配并通过 `updatedAt` 条件更新保存。[需求](PRD/CR-233-三套内建编排模板适配新设计器.md)／[Story AC-01～14](Plan/Story/STORY-134-画布编排与串并行分支汇聚.md#cr233)／[UI-CR233-v1 与唯一入口](UI/文档/UI-CR233-三模板适配新设计器.md)／[方案](LLD/LLD-CR233-三模板宿主投影与安全适配.md)／[实现与设计对照](Test/REPORT-CR233-实现与设计对照.md)。`npm run build`、三模板专项 **10/10**、正式组件隔离 IPC **12/12**、宿主投影 Rust **7/7**、模板 Rust **17/17**、条件路由 Rust **4/4**、重构报告 Rust **11/11**通过；真实 Tauri／WebView2、业务 SQLite、模型／CLI、系统文件选择与用户验收未执行，不能把隔离截图写成整链完成。

> **2026-12-31 · CR-232 流程设计器 v4＋v4.1（已授权实现，隔离级技术验证通过、待验收）**：FEAT-031／STORY-134。BPMN 画布、拖入与悬浮拖线、线上条件、整图显式保存、多输出、分层记忆、运行 I/O、条件路由和协作保护已接入正式源码。[需求](PRD/CR-232-流程设计器BPMN图形与显式保存.md)／[UI 和唯一入口](UI/文档/UI-CR232-流程设计器重设计.md)／[方案](LLD/LLD-CR232-节点输入输出与运行记忆设计.md)／[正式实现与设计对照](Test/REPORT-CR232-实现与设计对照.md)。前端构建、Rust 编译、18／18 定向测试、正式组件交互、4 组设计／软件配对和滚动动态证据通过；真实 Tauri／业务库／模型／定时／审批整链未验。[工作包](LLD/WP-CR232-流程设计器实现与验证.md)记录完成状态；用户验收与整个 FEAT-031 状态不变。



> **2026-12-31 · CR-231 多Agent可靠协作优化（已授权实现并集入，验证中）**：保留现有引擎，新增统一身份与幂等启动、不可变交接、聊天接入与恢复对账、受约束计划提案及受管写工作区。根复跑公共18项、聊天13项、编排25项、软件组件42项通过；真实IPC／CLI、桌面崩溃恢复、三组业务评测未验，未打包／发布／提交。[需求](PRD/CR-231-多Agent编排统一交接与可靠协作优化.md)／[方案与工作包](LLD/LLD-CR231-多Agent编排可靠协作方案.md)／[数据](DB/DB-CR231-协作关联与恢复对账数据设计.md)／[可操作设计](UI/文档/UI-CR231-可靠协作与计划提案设计.md)／[26项AC及实际结果](Test/REPORT-CR231-软件集成与验收.md)。

> **2026-12-31 · CR-230 业务流程重大问题报告与非阻断评分（已授权编码并实现，待集成／用户验收）**：新版@2先交完整九章受管Markdown，再给报告评分；低分、缺证、未评分及补充耗尽不扣留正文。文件失败可仅重试保存，最多两轮定向补充，@1存量不自动迁移。[需求](PRD/CR-230-重大问题分析聚焦业务流程与报告非阻断交付.md)／[Story AC-01～10](Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr230)／[完整报告模板](LLD/模板/TPL-CR230-业务流程重大问题评估报告.md)／[当前设计](UI/文档/UI-CR230-业务流程报告与非阻断评分设计.md)／[软件验证与未验矩阵](Test/REPORT-CR230-软件实现验证.md)。Rust核心7项、旧模板9项、清单129项及报告组件隔离检查通过；tsc／前端构建／cargo库与tests检查通过。完整库单测编译超900秒未运行；真实模型、桌面、停止恢复集成及用户验收未执行，未打包／发布／替换便携版。

> **2026-12-30 · CR-227 编排运行启动与详情加载优化、模板管理 `⋯` 固定显示（已授权先设计后编码并实现 · `UI-CR227-v1` · 设计验证 24/24、10 图 · 软件隔离验证 26/26、0 页面错误、8 图 · CR-220 软件回归 77/77 · `tsc`／`npm run build`／`cargo check --lib`／`--tests` exit 0 · 待验收；未构建 exe、未打包、未发布、未提交）**：用户反馈「运行加载时间过长、跳转后加载时间也过长；模板管理的 ... 操作按钮改为固定显示」，确认慢范围为「点击 ▶ 运行到进入详情」、优化「全部按推荐实施」后登记 [CR-227](PRD/CR-227-编排运行加载优化与模板管理操作按钮常显.md)／[STORY-170 AC-CR227-01～08](Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr227)／[UI-CR227-v1](UI/文档/UI-CR227-编排运行加载与模板管理操作按钮设计.md)／[LLD-CR227](LLD/LLD-CR227-编排运行加载优化与模板按钮常显实现方案.md)：① 运行详情轻量首屏（节点输出/输入/产物/评审为 null、events 为空）＋新增 `orchestration_run_node_get` 按节点尝试读取完整详情，`orchestration_run_get` 支持 `view:"light"` 且缺省保持完整；② `run_get`/`run_list`/`node_get`/`node_messages`/`tool_approvals` 改异步后台线程 + 只读连接池，写命令返回轻量详情；③ 前端启动响应 `initialRun` 直接首屏渲染、统一 `view:"light"`、节点详情缓存、隐藏暂停轮询、事件 300ms 合并；`RunNodePopover`/`NodeSession` 增加读取中/失败/重试三态；④ `scope::inventory` 哈希与 `scope::freeze` 复制有界并发（≤8）并缓存目录校验，保持冻结内容/顺序/`SOURCE_SCOPE_CHANGED` 语义；⑤ 模板管理 `.orch220-tpl-more` 默认固定显示并新增 `:focus-visible` 轮廓（任务行 `⋯` 悬浮规则不变）。验证：设计 24/24（10 图）；软件隔离 26/26、0 页面错误、8 图（run_get 延迟 900ms 时首屏仍即时、请求全为 light、节点读取/缓存/失败重试、隐藏暂停、模板常显与四项菜单）；CR-220 软件 77/77（D04/D05 受控适配）；`npx tsc --noEmit`、`npm run build`、`cargo check --lib --offline`、`cargo check --lib --tests --offline` exit 0。未执行：Rust 单测（本机测试二进制 `0xC0000139`）、真实 Tauri/WebView2、真实模型、真实旧库升级、真实冻结耗时与用户验收。见 [REPORT-CR227-设计验证](Test/REPORT-CR227-设计验证.md)／[软件实现验证](Test/REPORT-CR227-软件实现验证.md)。

> **2026-12-30 · BUG-079 删除任务后同名任务无法创建（已授权编码并实现 · 迁移原型通过 · 单测未执行 · 待验收；未构建 exe、未打包、未提交）**：`orchestration_flow` 表级 `UNIQUE(projectId,scope,name)` 覆盖软删除行，删除任务后同名无法新建/改名/复制；改为部分唯一索引 `orchestration_flow_active_name ... WHERE deletedAt IS NULL`，`SCHEMA_VERSION` 8 → 9 幂等重建表并重建 `orchestration_published_owner` 触发器，保留全部行/列/外键；`flow::save` 重名映射「已有同名任务，请更换任务名称。」，`unique_flow_name` 排除已删除行。迁移 SQL 在便携版库副本原型通过（16 行保持、`foreign_key_check` 空、已删除同名可再建、活动重名拒绝、触发器与子表 RESTRICT 生效）；Rust 单测已编写并通过 `cargo check --lib --tests` 编译，因本机测试二进制 `0xC0000139` 未执行；真实旧库升级与用户验收未执行。见 [BUG-079](PRD/BUG-079-删除任务后同名任务无法创建.md)／[DB-CR213 §6](DB/DB-CR213-任务模板数据设计.md#bug079)／[REPORT-CR227-软件实现验证](Test/REPORT-CR227-软件实现验证.md)。

> **2026-12-30 · BUG-082 Java 注解/外部依赖类 Ctrl+点击提示未找到定义（Windows verbatim 路径截断与 Java 插件能力修复 · 已实现，验证中/待验收；未提交、未打包、未发布）**：用户反馈「ctrl + 左键点击注解、SpringApplication 等，提示未找到定义（若为外部包内注解或工具类，请在「设置 → 插件」安装并配置对应语言插件）这里也需要参考 openidea 调整，插件系统不满足的也同步修改即可」。真实应用 + 真实 jdtls 复核根因：① 项目根 `\\?\D:\work\Trust.Service.Benefit` 与目录条目 `\\?\...\BenefitApplication.java` 的 Windows verbatim 路径被 `registry.rs::extension_of` 的 `split('?')` 当成 URI 查询截断，扩展名为空 → `lsp_status` 返回 `supported:false/unsupported`，`lsp_navigate` 提前返回且无 `lsp-navigation.jsonl`；② 对照 openidea 的插件缺口：Lombok 项目未自动注入 lombok agent、jdtls `initialize` 30s 超时短于冷导入实测约 30.8s、首次导航在未就绪/超时后不重试、失败提示笼统。修复：`extension_of` 保护 verbatim 路径（jdt/file URI 查询串保持）；`projects.rs`/`fs_performance.rs`/`fs.rs`/`fs_tree.rs` 对项目根与目录/搜索/目录树路径剥离 `\\?\`；Java 插件按 openidea 机制在项目使用 Lombok 时从受管目录/Maven 仓库/Gradle 缓存选择 JDK 兼容最新 `lombok-*.jar` 注入 `-javaagent`；Java `initialize` 240s、首次未就绪等待 30s 并在 `ServiceReady` 后重绑重试（含查询期间就绪）、未就绪且存活返回 `indexing`；`goto.ts` 按 `needs_config/indexing/degraded/uninstalled/unsupported/调用失败/已就绪未定位` 输出真实原因；`resolveAdditionalTextEditsSupport=true`。验证：真实 jdtls 探测（`@SpringBootApplication`/`@EnableApolloConfig`/`@PostConstruct`/`@Slf4j`/`SpringApplication` 各 1 个目标）；隔离真实应用（独立 data + 调试端口）路径/导航验证：`list_projects` 与目录分页路径干净、verbatim/干净路径 `lsp_status` 均 ready、`lsp_navigate` `@` 点击经备用锚点返回 1 个 `jdt` 目标并写诊断日志、jdtls 命令行包含 `-javaagent:...lombok-1.18.32.jar`；`npx tsc --noEmit` 与 `cargo check --lib --tests --offline` 通过。未验证：`cargo test` 运行受本机历史限制、正式释出包与真实桌面手工点按、用户验收。详见 [BUG-082](PRD/BUG-082-Java注解跳转verbatim路径截断与插件能力修复.md)／[STORY-111](Plan/Story/STORY-111-接口实现与父类型跳转.md#bug-082java-注解外部依赖类-ctrl点击未找到定义verbatim-路径与-java-插件能力修复2026-12-30)／[LLD-BUG082](LLD/LLD-BUG082-Java注解跳转verbatim路径与插件能力修复.md)／[REPORT-BUG082](Test/REPORT-BUG082-Java注解跳转verbatim路径与插件能力修复验证.md)。

> **2026-12-30 · CR-228 模板流程编辑与结果产物清单（已授权正式实现并集成 · 部分验证／待验收）**：用户收到设计后回复「授权编码」；完整流程独立草稿、显式保存／失败与dirty／busy项目切换保护、同会话内存恢复、交付声明及当前尝试结果清单已集成。editor clone按明确预设补缺省且保留显式[]，新forward／refactor起点补声明，不批量改历史；逆向宿主materialization仅保留身份绑定精简事实，文件／模型按真实引用展示，缺回执不伪报生成，不改存储／运行终态。保留CR-227模板 `⋯` 常显。[CR-228](PRD/CR-228-模板流程编辑与结果产物清单.md)／[Story逐AC](Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr228)／[UI-CR228-v1.1](UI/文档/UI-CR228-模板流程编辑与结果产物清单设计.md)／[设计历史53/53](Test/REPORT-CR228-设计验证.md)／[软件报告](Test/REPORT-CR228-软件实现验证.md)。真实组件＋模拟IPC最终 **114/114、0页面错误、79图**，pure **137/137**；TypeScript／`npm run build`（约74秒）／`cargo check --lib --tests`（最终约68秒、测试目标编译）通过。Rust定向测试编译约600秒超时、断言未运行；独立审查五类发现已静态闭环（含缓存有界性），但成对视觉V-CR228-01清单位置／间距与V-CR228-02字号／说明／焦点描边等尚未解决，不签精确视觉一致。真实Tauri／模型／业务库回执和用户验收未执行，不称全部AC完成；仅交代码，未打包／替换exe／提交／发布。

> **2026-12-30 · BUG-080 启动置顶遮挡修复（已编码，验证中）**：移除原生启动窗 TOPMOST；主窗已显示时不再重复 show，取消交接强制聚焦，保留正常启动／主动激活，不扩展成后台启动。FEAT-001／[STORY-099](Plan/Story/STORY-099-首启数据迁移不阻塞启动.md#bug080)；原生 2/2、设计／源码契约 7/7，cargo check 因共享构建锁未完成，完整 Tauri／视觉及用户验收未执行；未打包、未替换便携版。[需求](PRD/BUG-080-启动窗口置顶遮挡其他软件.md)／[验证](Test/REPORT-BUG080-启动窗口层级修复.md)。

> **2026-12-30 · BUG-081 reverse@8 模板漏登记执行版本门控导致重跑失败（已授权修复代码 · 未构建 · 回归未执行 · 待新构建复验）**：用户报告 `D:\devlop\NestCraft_portable` 任务 `flow-5c167d88db8c428cad629e784baa3522` 改配后重跑失败并授权「修复，但是不要构建」。部署库只读确认流程快照为 `reverse@8`，`scan` 成功产物 935 条路径中 918 unresolved、interaction 入口 0；`evidence-interaction` 5 次尝试均在调用模型前被严格 `shard_surface_ids` 以 `incomplete_facet_inventory` 拦截，运行级 CLI／模型覆盖已落库。根因是 `reverse@8` 仅扩展评分，后端扫描批次、冻结取证、读视图、自动登记与自动对账等版本门控仍只到 `6 | 7`。修复：`orchestration/types.rs` 统一 `reverse_template_version`／`uses_reverse_v6_contract`（`6 | 7 | 8`），`runtime.rs`／`run.rs`／`reverse_reconcile_store.rs` 统一使用并登记 8；旧合同与严格校验不变，无 UI／DB 变更。新增运行时与对账回归单测；`git diff --check` 干净，按用户要求未执行 Cargo 检查、构建、单测或真实重跑，未替换便携版／修改部署库。[BUG-081](PRD/BUG-081-reverse-8模板漏登记执行版本门控导致重跑失败.md)／[STORY-170 AC-STORY-170-BUG081-01～04](Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#bug081)／[LLD-CR221 §5](LLD/LLD-CR221-逆向评分扩展至史诗特性用户故事实现方案.md#bug081)。

> **2026-12-30 · CR-229 逆向模板三项优化（源码已实施，验证中，未全量验收）**：新版reverse@9增加写动作反查与逐动作处置、禁止占位实体名称、聚合正反例与保守无损审计、汇总E/F/S一二三级＋层级序号＋稳定ID；独立文件一级标题不变。两个独立Feature上下文已完成源码：质量/构树64项、事实11项、模板21项、最终内容/动态滚动隔离对照18项通过，Rust库及tests编译通过；全量TS受并行CR228大小写/导出冲突阻塞，完整全局模型语义映射、真实全仓发现率、SQLite登记链/桌面/用户验收未完成。旧模板/任务不自动覆盖，既有用户「模板管理→新建模板→逆向」获取9版。[需求与授权](PRD/CR-229-逆向模板行为补漏语义聚合与分级编号.md)／[Story结果](Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr229)／[方案](LLD/LLD-CR229-逆向模板覆盖聚合与编号方案.md)／[设计](UI/仿真原型UI.html?design=requirement-standard-cr229)／[集成证据与限制](Test/REPORT-CR229-集成验证.md)。未提交、未打包、未发布或替换便携版。

> **2026-12-30 · CR-226 设置导航名称与模型检测结果及历史记录调整（用户反馈并问答确认，选择「同时授权按设计修改正式软件」· 已编码实现 · `UI-CR226-v1` · 设计验证 68/68、23 图 · 软件隔离验证 42/42、0 页面异常、17 图 · CR-201 回归 软件 87/87、设计 71/71 · `tsc`／`npm run build` 通过 · `cargo check --lib --offline` 追加重新匹配前通过、后被并行未提交 `scope.rs:413` 阻断 · 待验收；未提交、未打包、未发布）**：按用户 2026-12-30 三点反馈「1. 名称调整：通用改为通用设置，插件改为插件管理；2. 模型检测结果名称过长省略但悬浮无全名、右侧查看全部 n 个候选模型不用；3. 历史记录恢复为近 20 次，点击记录回显到显示区，把有效样本 3 / 3 · 用时 58.6s 移到挑战 3 / 3 有效的位置、历史记录按钮放到它的位置」登记 [CR-226](PRD/CR-226-设置导航名称与模型检测结果及历史记录调整.md)（AC-CR226-01～17）／[STORY-023 CR-226](Plan/Story/STORY-023-设置中心弹框与菜单重组.md#cr226)／[STORY-247 CR-226](Plan/Story/STORY-247-模型检测三题整数指纹重设计.md#cr226)／[UI-CR226-v1](UI/文档/UI-CR226-设置导航名称与模型检测结果及历史记录设计.md)（原型 [probe-cr193](UI/仿真原型UI.html?design=probe-cr193)，`hist=open|empty|error|loading|view`、`hi=0..7`、`scene=longname`、`match=busy`）／[LLD-CR226](LLD/LLD-CR226-设置导航名称与模型检测结果及历史记录调整实现方案.md)／[DB-CR226](DB/DB-CR226-模型检测历史记录数据设计.md)：① 设置左栏「通用」→「通用设置」、「插件」→「插件管理」，页头同步，tab id/顺序/图标不变，引导文案统一「设置 → 插件管理」（知识库 ONLYOFFICE 缺失态、命令面板、编辑器跳转提示）；同步 `settings-cr168`、`settings-plugins-cr157`、`model-routing-cr174`、`abilities-cr164`、`settings-search-cr138` 原型标签。② 模型检测移除「查看全部 N 个候选」按钮与全部候选浮层；保留第一候选 + 第 2–5 名（最多 4 行）+ 其余汇总行（候选不足 5 个不补位、无剩余不显示汇总），结果卡 226px 定高不变；第一候选/候选行/家族与历史行名称加原生 `title` 全名。③ 「有效样本 X / 3」及 `· 用时 T`（complete/not_model）或 `· 仅排名` 移到三道挑战标题右侧（原「X / 3 有效」位置），指纹库候选标题行右侧改放「历史记录」按钮（待检测空态也渲染结果标题行与按钮，运行中禁用，回看态激活）。④ 历史记录持久保存到应用数据库 `model_detect_history`（复用 CR-193 v1 同名表结构，`SCHEMA_VERSION` 7→8 幂等补建；每次检测返回报告写入一条，仅保留最近 20 条；单题重试/更换第 N 题重测按同 runId 更新原记录）；历史浮层列出最近 20 条摘要（倒序/当前回看高亮/加载/空/失败可重试/锚定历史按钮附近/UI-SCROLL-001 700ms/不改卡片尺寸）；点击记录整次回显（三道挑战题面状态有效整数用时 + 第一候选/置信度或不可用/第 2–5 名/汇总/脚注 + 有效样本/用时），回看只读（隐藏重试/更换题/换词并重测动作），信息条含时间/目标与「退出回看」，「换一组提示词」/重新检测退出回看；⑦ 追加「重新匹配」按钮（用户「增加一个匹配按钮…初步想放到指纹库候选这里」，问答确认保留自动匹配 + 手动重算、指纹库候选标题行「历史记录」左侧、主导样阶段结束就可用、同时授权编码）：无报告显示「匹配」禁用，已有报告且主导样结束且 ≥1 道有效样本时「重新匹配」可用，取样中/单题重试中与回看态禁用；点击调用 `model_detect_match`（`lmfpd_detect::rematch_detect` 只读内存检测会话缓存样本重算 `rank_outputs`，不重新发送挑战、不改题面、不新增 run），匹配中显示「匹配中…」禁用、完成后按结果提示并写回同一历史记录（同 id/createdAt），失败保持原结果。验证：`node scripts/verify-cr226-design.mjs` **68/68、0 页面异常、23 图**（[REPORT-CR226-设计验证](Test/REPORT-CR226-设计验证.md)）；`node scripts/verify-cr226-software.mjs` **42/42、0 页面异常、17 图**（[REPORT-CR226-软件实现验证](Test/REPORT-CR226-软件实现验证.md)）；CR-201 回归 87/87 与 71/71。**未验证/阻塞**：`cargo check --lib --tests --offline` 被既有无关 `src/commands/fs_ops.rs:440/441` 类型错误阻断，`detect.rs` 新增 2 项历史单测未运行；`cargo check --lib --offline` 追加重新匹配后被并行未提交 `src/commands/orchestration/scope.rs:413` 类型错误阻断（未报本次新增代码错误），`rematch_detect` 未获独立 Rust 运行时验证；真实 SQLite v7→v8 迁移与重启持久化、真实 Tauri/WebView2 原生 `title` 悬浮外观、真实供应商与用户验收未执行；窄屏软件沿用既有顶部横向导航条。**未提交、未打包、未替换便携版。**

> **2026-12-30 15:15 便携版已按当前工作区（v0.0.21 请求时快照，不含并行新增 CR-226）重建并替换**：按用户指令「打包替换 D:\devlop\NestCraft_portable」，以当前工作区（HEAD `cf90cde` + 未提交改动；备份快照 143 项，构建前 91 修改／51 未跟踪／1 删除）执行 `npx tauri build --no-bundle`（exit 0，1660.8 秒）并替换 `D:\devlop\NestCraft_portable\NestCraft.exe`：170,207,232 字节、版本 0.0.21、SHA-256 `115316FA…2CC357FA`；被替换的 13:23 版 0.0.21（170,228,736 字节、`593DD7EA…8A4ECD18`）完整备份于 `D:\devlop\NestCraft_portable_backups\20261230-142922-867`。候选与替换后 exe 隔离 MCP 冒烟均 7/7 通过（initialize 版本 0.0.21、74 工具、无 stderr、退出码 0）；`data` 清单前后条目 250,131／文件 171,504／字节 14,256,739,084 及哈希 `65B598AE…2A6942` 完全一致，逐行 diff 0 条；旁置项仅 `NestCraft.exe` 变化，无暂存残留。构建期间并行会话在 14:34～15:05 新增 CR-226 文档与前端改动（工作区 143→155 项），发生在本次前端构建完成之后且 Rust 源码未变，未进入本次候选；真实桌面与用户验收未执行，本次不声称全量验收通过。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261230-1432-便携版0.0.21当前工作区构建与替换.md)。

> **2026-12-30 · BUG-078 编排三个默认全局模板未出现在模板管理（已授权修复代码 · `cargo check --lib --offline` 通过 · 按用户「不要重构exe,我后面自己重构」未构建／未替换 exe · 回归单测与真实库验证未执行 · 待验收）**：用户反馈「编排的三个模板没有了，需要放到模板管理中」。只读核查便携版库：`user_version=6`、`orchestration_template` 0 行、缺 `orchestration_template_meta`；代码 `db.rs` `SCHEMA_VERSION=6` 未随 CR-220／CR-222 新增表递增，`migrate()` 对既有 v6 库整段跳过，默认模板初始化命令 `orchestration_template_seed_defaults` 因缺表失败，三个全局模板从未写入；同一原因使 CR-222 的 `orchestration_run_node_executor` 在旧库缺失。已登记 [BUG-078](PRD/BUG-078-既有数据库跳过迁移导致模板管理缺少三个默认全局模板.md)／[STORY-170 AC-STORY-170-BUG078-01～05](Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#bug078)／[LLD-CR213 §8](LLD/LLD-CR213-任务编排模板管理与任务行操作实现方案.md#bug078)／[DB-CR213 §5](DB/DB-CR213-任务模板数据设计.md#bug078) 并修正 DB-CR222 迁移说明。实现：`src-tauri/src/db.rs` `SCHEMA_VERSION` 6 → 7 并新增回归单测 `bug078_schema_version_bump_creates_missing_orchestration_tables`；旧库下次启动执行一次幂等迁移建表，既有 `templateSeedDefaults` 流程写入「正向开发／逆向整理／重构前重大问题分析」三条 `scope='global'` 模板并刷新模板管理；设计沿用 `UI-CR220-v1`，无界面变更、无滚动容器变更。验证：`cargo check --lib --offline` exit 0（43.52s）、`git diff --check` 干净；`cargo test --lib bug078 --offline` 因既有无关 `fs_ops.rs:438-439` 测试编译错误未执行；未构建 exe、未执行前端构建／真实旧库升级／界面验证；需用户自行重构 exe 后首次启动旧库完成迁移与默认模板写入并验收。

> **2026-12-30 13:26 便携版已按当前工作区（v0.0.21 含 BUG-075/076/077、CR-225 等改动）重建并替换**：按用户指令「打包替换 D:\devlop\NestCraft_portable」，以当前工作区（HEAD `e55a17a` + 未提交改动 156 项，含 BUG-075/076/077 数据源管理首开优化／SQL 结果选字复制与常驻列导航／SQL 补全 ORDER BY、CR-225 编码区对齐、CR-224 模型检测 lmfpd 指纹引擎、CR-222 编排时长与重试配置等）执行 `npx tauri build --no-bundle`（exit 0，793.5 秒）并替换 `D:\devlop\NestCraft_portable\NestCraft.exe`：170,228,736 字节、版本 0.0.21、SHA-256 `593DD7EA…8A4ECD18`；被替换的 12 月 30 日 07:27 版 0.0.21（166,264,832 字节、`AB2364D3…AD96C8E`）完整备份于 `D:\devlop\NestCraft_portable_backups\20261230-130937-174`。候选与替换后 exe 隔离 MCP 冒烟均 7/7 通过（initialize 版本 0.0.21、74 工具、无 stderr、退出码 0）；`data` 清单前后条目 250,131／文件 171,504／字节 14,256,736,490 及哈希 `46BDFBDB…871A216C` 完全一致，逐行 diff 0 条；旁置项仅 `NestCraft.exe` 变化，无暂存残留。本次按打包维护处理，未自动启动应用，不声称全量验收或功能／视觉通过。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261230-1312-便携版0.0.21当前工作区构建与替换.md)。

> **2026-12-30 · BUG-075/076/077 数据源管理首开优化、SQL 结果选字复制与常驻列导航、SQL 补全 ORDER BY（用户授权修复正式软件 · 设计验证 18/18 · 隔离软件验证 36/36、0 页面异常 · 单测 6/6 · `tsc`/`npm run build` 通过 · 待真实桌面与用户验收；未提交、未打包、未发布）**：用户「在新的工作区处理一下问题」并列出三项，确认第③项为「自动补全列表里没有 ORDER BY」、第②项选择「加常驻的横向滚动控件（推荐）」、选择「授权修复正式软件」。已在独立 worktree 完成并登记 [BUG-075](PRD/BUG-075-数据源管理页首次打开耗时较长.md)（STORY-242 AC-13）、[BUG-076](PRD/BUG-076-SQL结果单元格无法选字复制与多列无横向滚动.md)（STORY-243 AC-28）、[BUG-077](PRD/BUG-077-SQL自动补全缺少ORDER-BY关键字.md)（STORY-243 AC-29）、[UI-CR184-v31](UI/文档/UI-CR184-数据库管理工作区设计.md)（原型 `docs/UI/database-cr184/v31/index.html`，SHA-256 `6C4B645FA6D1E0CCFB88FDB1995C1B6E607C6C1D054FEC0C56561052B1F45254`，开放入口 `仿真原型UI.html?design=database-cr184`，v30 历史入口 `?design=database-cr184-v30`；设计验证 `node scripts/verify-bug075-077-design.mjs` **18/18、0 页面异常、7 图**）、[WP-BUG075-077-FEAT070](LLD/WP-BUG075-077-FEAT070-数据库三项修复工作包.md) 与 [REPORT-BUG075-077-软件实现验证](Test/REPORT-BUG075-077-软件实现验证.md)。实现事实：① `src/App.tsx` 空闲预取数据库模块；`src/dbkit/ui/dbIcons.ts` 仅保留 7 种开放类型品牌图（vite 生产入口 JS 2,256,968 B → 1,306,726 B，−42.1%）；`src/dbkit/core/App.ts` 并行只读 IPC + `void datasourceSync.start()` 非阻塞；`src/dbkit-mount/DbKitPage.tsx` 挂载前显示「正在加载数据源…」轻量提示（加载期间骨架 visibility:hidden）。② `DataGrid` 新增 `textSelectable`（仅结果网格正文 td 可选字，表头/行号不可选）与 `columnNavigator`（结果区常驻 `‹ 列 a–b / 共 N 列 ›`，点击按约 0.8×可视宽度横向滚动、两端禁用、未溢出隐藏不占位）；`setupKeyboard` 在网格内存在非折叠原生文本选区时放行 Ctrl+C 原生复制，无选区保持既有整行 TSV 复制，右键复制菜单不变；`moveFocus` 方向键横向滚入可见区并修复 DataGrid 键盘监听改挂可聚焦根节点；`QueryResultPanel` 同步启用；原生滚动条继续 UI-SCROLL-001 700ms 按需显隐且宽度不变（截图 b075-05/06/07 动态三态）。③ `sqlCompletion.ts` 在 `ORDER`/`GROUP` 后高优先提示 `BY`，并在空条件/待选表名等分支补低优先级完整关键字候选（含 ORDER BY）；TiDB 已按 mysql 协议适配、高亮与查询创建工具排序正常，本次不改 TiDB 专属逻辑。验证：`node scripts/verify-bug075-077-software.mjs` **36/36 通过、0 页面异常、12 图**（隔离真实 dbkit + 宿主同源 tokens/base/scrollbar，合成 IPC：并行挂载 192.7 ms、加载提示、30 列列导航、拖选 `value-1`+Ctrl+C 一致、无选区整行 TSV、右键复制单元格 `value-1-2`、UI-SCROLL-001 三态、方向键横向滚入、TiDB 查询页补全顺序）；`node --test src/dbkit/core/sqlCompletion.test.mjs` 6/6；`npx tsc --noEmit`、`npm run build` 通过。**真实 Tauri/WebView2 桌面冷启动绝对耗时、真实系统剪贴板、真实数据库连接、软件深色主题与用户验收未执行；`verify-cr199-software.mjs` S01～S09 通过后停在 CR-211 已移除的关闭确认框等待（HEAD 既有脚本过期，与本次无关）；未发布、未替换便携版。**

> **2026-12-30 · CR-224 模型检测接入官方 lmfpd 指纹引擎与参考数据（已授权编码并实现 · 技术验证部分通过 · 待验收；`lmfpd 0.4.0` MIT · 前端未改）**：用户反馈「我在 https://lm.ikale.io/ 这个平台测试的指纹，跟在设置->模型检测中测试的结果完全不一样，实在不行，直接用他的接口，但是密钥不要给他，他的文档有写 https://lm.ikale.io/docs/web 你找一个合适的方式接入」。只读核对：本项目旧实现为自研 81 模型库（`model_bank.json`，`builtAt=2026-12-04`，`aw-shrunk-lda-v1`，自研 11 语言简化模板、强制旧库推理档位与输出上限、拒绝长度截断与负数）而 lm.ikale.io 当前公开数据为 `built_at=2026-12-27T08:59:18.383Z` 的 90 模型库 + `shared-detector-v2`（含重排/转移特征与匹配校准、官方 11 语言长模板、默认不发送推理档位/服务等级、宽松模式）。接入方式：**不走对方代理**，Rust 后端直接依赖官方 MIT SDK `lmfpd = "=0.4.0"`——① `generate_challenges(3)` 出官方三题（292–332 不重复，语言标签覆盖中/英/日/韩/法/俄/德/西/葡/意/越）；② `build_request` 生成官方请求体（Chat/Responses 不写输出上限、Messages 8192、不发送 `reasoning*/service_tier`），由本机 `apply_auth` 按已保存供应商端点/协议/密钥/自定义请求头**直接发往模型供应商**，密钥不进入参考数据请求、报告或日志；③ `Detector::load(ttl=0)` 从官方公开地址（及 SDK 镜像）下载 `bundle.json`+`shared_detector.bin` 到本机 SDK 缓存并过期刷新，无缓存且离线时返回明确中文错误、不回退旧 81 模型库；④ `lmfpd::parse_numbers` + 官方 `Detector::analyze(..., false)` 输出排名/库内概率/序列形态结论，报告字段与 `SettingsModelProbe.tsx` 契约不变；⑤ 官方宽松口径：有效门槛 `max(80,⌈0.55N⌉)`、写够 N 个取前 N 个计分（含截断）、自然结束 55%–N 个可计分、未写够 N 个被长度截断判失败、不再整段拒绝负数/小数/科学记数法；⑥ 保留 429/超时/取消/单题重试内存会话（≤8，不落库）；旧 20 针 `fingerprint` 模块与前端、DB 均未改。改动：`src-tauri/Cargo.toml`（+`lmfpd = "=0.4.0"`）、`Cargo.lock`（+`lmfpd 0.4.0`、`ruzstd 0.9.1`）、新增 `src-tauri/src/commands/model_probe/lmfpd_detect.rs`、`detect.rs` 四命令接线、`model_probe.rs` 模块声明、`fingerprint/mod.rs` 仅加 `#[allow(dead_code)]`。验证：`cargo fetch` 通过、`cargo check --lib --offline` **exit 0**（改动文件无新增告警）、`npx tsc --noEmit` **exit 0**、`rustfmt --check` 干净；官方 SDK 冒烟成功加载 `built_at=2026-12-27T08:59:18.383Z` 数据（18.17s）并生成 331/330/325 三题、Responses 请求体 `["input","model","store","stream"]`、`Detector::analyze` 返回 `shared-detector-v2`。**未验证/阻塞**：正式工作区 `cargo check --lib --tests` 因无关既有未提交 `src/commands/fs_ops.rs:438/439` 测试借用错误失败；临时副本中新增 `lmfpd_detect` 4 个单测编译通过（9m34s）但本机测试二进制启动 `0xC0000139` 未执行；真实供应商端到端/取消/单题重试、真实桌面缓存与断网提示、与 lm.ikale.io 同模型并排对照、构建发布与用户验收均未执行。详见 [CR-224](PRD/CR-224-模型检测接入官方lmfpd引擎与参考数据.md)／[STORY-247 CR-224](Plan/Story/STORY-247-模型检测三题整数指纹重设计.md#cr-224)／[LLD-CR224](LLD/LLD-CR224-模型检测接入官方lmfpd引擎实现方案.md)／[REPORT-CR224](Test/REPORT-CR224-模型检测接入官方lmfpd引擎验证.md)。未提交、未打包、未替换便携版。

> 2026-12-30 · [BUG-074 重构前重大问题分析模板被误判为默认逆向模板](PRD/BUG-074-重构前重大问题分析模板被误判为默认逆向模板.md)：运行「重构前重大问题分析」提示「缺少或无法识别默认逆向模板标记」；根因为 `reverse_default::validate_definition` 只看 `templateId` 是否存在即进入逆向 R01～R12 合同校验，`refactor-assessment@1` 被误命中。已改为仅 `reverse-default@` 前缀参与识别，新增 2 项回归单测（`reverse_default` 28/28、`flow` 重构分析 4/4、定向编排回归全通过）；待新构建复验，未提交、未打包。

> **2026-12-30 · CR-225 编码区对齐 openidea：文件/目录 SVG 图标、IntelliJ Islands 主题与语法配色、目录树操作、项目分组查找、语法覆盖（用户「授权先编码后落文档」· 实现完成 · 隔离组件验证 49/49、0 页面异常、10 图 · `npm run build`／`cargo check --lib`／`cargo check --lib --tests` exit 0 · 待验收；未提交、未打包、未发布）**：按用户要求「编码区左侧文件树、右侧代码展示区完全仿照 openidea（目录树操作、代码样式、插件、搜索代码、代码高亮、Ctrl+单击穿透）；文件类型图标按 openidea；先编码后落文档」登记 [CR-225](PRD/CR-225-编码区对齐openidea图标主题文件树与查找.md)／[STORY-253 AC-STORY-253-CR225-01～08](Plan/Story/STORY-253-编码区对齐openidea图标主题文件树与查找.md#验收标准)／[UI-CR225-v1](UI/文档/UI-CR225-编码区对齐openidea设计.md)／[LLD-CR225](LLD/LLD-CR225-编码区对齐openidea实现方案.md)：① **图标**——引入 openidea expui/openidea 830 个 SVG（许可与归属 `src/modules/editor/icons/THIRD_PARTY_LICENSES.md`），文件树/页签/跳转选择器统一按文件名/模式/扩展名映射，`_dark` 变体随主题切换，`.github`/源码根/测试根/资源根/包目录使用目录角色图标；② **目录树操作**——右键菜单与快捷键补齐在编辑器打开/剪切/复制/粘贴/复制绝对路径/相对路径/文件名/重命名/删除/在资源管理器中显示/从磁盘重新加载/全部折叠；复制粘贴重名自动「名称 - 副本」序号、目录不可粘贴到自身或子目录；后端新增 `fs_copy_path`（迭代递归复制、拒绝符号链接、5 万项上限、越界/自身子目录校验）与 `fs_reveal_path`（Windows `/select,`、macOS `open -R`、Linux `xdg-open`）；③ **代码样式**——IntelliJ Islands 浅/深两套配色（背景 `#ffffff`/`#191a1c`、当前行、选区、括号匹配、gutter、页签与文件树选中）、Lezer 语法标签→`--syn-*` 配色（关键字/字符串/注释/数字/函数/注解等）、缩进参考线、Ctrl+F/Ctrl+H 搜索面板样式；④ **项目查找**——按文件分组的 Find in Files（文件图标/相对目录/命中数、关键词高亮、状态统计），点击命中定位到对应行并高亮；⑤ **语法与插件**——语法覆盖扩展到 47 种语法模式（109 个后缀）（HTML/CSS 改用 `@codemirror/lang-html`/`lang-css`，新增 Ruby/Lua/Perl/R/Julia/Haskell/Clojure/Dart/ObjC/F#/OCaml/Groovy/Protobuf/Diff/HTTP/VB/Swift/Erlang/Sass/Stylus/CMake 等），既有 6 个轻量静态 LSP 插件（JDT.LS、csharp-ls、vtsls+Volar、basedpyright、vscode-langservers、clangd）与 Ctrl+单击语义导航入口保留、不启动项目、不新增插件/DB/依赖；⑥ **验证**——`node scripts/verify-cr225-editor.mjs` **49/49、0 页面异常、10 图**（[REPORT-CR225](Test/REPORT-CR225-编码区对齐openidea验证.md)／[结果 JSON](Test/cr225-software-results.json)／截图 `docs/Test/screenshots/cr225-software/`，含浅/深主题、图标映射、查找分组/定位行、右键菜单、复制粘贴/剪贴板/资源管理器定位模拟、UI-SCROLL-001 滚动三态动态证据）；`npx tsc --noEmit`、`npm run build`（1m2s）、`cargo check --lib --offline`（4m34s）、`cargo check --lib --tests --offline`（7m10s）exit 0。未验证：`cargo test --lib commands::fs::ops` 本机链接超 900s 未执行（单测已编译）；真实 Tauri/WebView2、Explorer/剪贴板原生行为、真实 LSP 点按、窄屏 390、逐像素对照与用户验收未执行。

> **2026-12-30 · CR-222 取消编排运行/节点时长上限、失败重试可改配模型与 CLI、文档/模型 JSON 容错（已授权编码并实现 · 不构建不部署 · `UI-CR222-v1` · 待验收）**：用户反馈 `flow-da934267380c41b1b199ddfe0ece24ab` 超时并指示「你不应该管他执行多久，有些任务就执行十个小时」，问答确认「全部修复，但是不要构建部署」、追加「运行失败的流程可以修改执行的模型和cli，如果之前选择的模型不可用了，又不能改，那不是白跑了」、单节点超时同样取消。只读核实部署库 v0.0.21：运行 07:42:42 开始、`maxRunMinutes=120` 于 09:42:42 到点终止续跑；四个文档节点首次失败系模型输出前言+合法 JSON 被严格整段解析拒绝（PRD/LLD/UI）及宿主 MCP `Transport closed`（DB）；显式继续/重试因 `call_cli` 仍用原始 `started_at` 截止而立即超时。登记 [CR-222](PRD/CR-222-取消运行时长限制与失败重试改配模型CLI.md)／[STORY-133 AC-CR222-01～07](Plan/Story/STORY-133-开始节点cron与运行策略.md#cr-222)／[LLD-CR222](LLD/LLD-CR222-取消运行时长限制与失败重试改配模型CLI实现方案.md)／[UI-CR222-v1](UI/文档/UI-CR222-取消超时配置与失败重试改配模型CLI设计.md)（原型 `?design=orchestration-cr143`）／[DB-CR222](DB/DB-CR222-运行节点执行器覆盖数据设计.md)：① 删除调度/运行时/扫描/冻结取证/模型重试中的运行总时长判定与「运行总时长超限」中止；② 节点、评审成员与外部执行器轮次均不设时长上限（内部远未来哨兵，手动停止/授权失效仍生效），执行账本租约不再按 `timeoutSec` 到期；③ 继续/重试不再受旧时间窗影响；④ 新表 `orchestration_run_node_executor`：失败续跑/节点重跑按节点覆盖 CLI/供应商/模型/思考等级/权限，`run::get` 按 `fromAttempt` 合并，只校验本次重新执行节点（旧模型不可用不阻断重试），改配须过 `executors::validate_selection`；⑤ 新增 `model_output_json::parse_model_json` 为文档/设计模型/需求回执/候选读取提供容错解析；⑥ 界面移除「最长运行（分钟）」「超时（分钟）」，新模板不再写 `maxRunMinutes`/`timeoutSec`，新增 `RunRetryDialog` 接失败提示条与节点浮层重试入口。验证：`cargo check --lib --offline` exit 0、`node_modules/typescript/bin/tsc --noEmit` exit 0、`node --check docs/UI/orchestration-cr143/app.js` exit 0；`cargo check --lib --tests` 与定向单测因另一会话占用构建锁/本机链接限制未能完成，保持未验证；真实桌面、真实模型/CLI、视觉对照与用户验收未执行；未构建、未打包、未替换便携版。见 [REPORT-CR222](Test/REPORT-CR222-取消运行时长限制与失败重试改配模型CLI实现验证.md)。


> **2026-12-30 · CR-220 任务编排与模板管理样式调整（已授权编码并实现 · `UI-CR220-v1` · 设计验证 102/102、32 图 · 正式组件隔离验证 77/77、0 页面错误、29 图 · `npm run build` exit 0 · 待验收；未提交、未打包、未发布）**：按用户 2026-12-30 对「项目 → 任务」两组反馈（编排 1.1～1.3、模板 2.1～2.2）及模板图标参考图登记 [CR-220](PRD/CR-220-任务编排与模板管理样式调整.md)／[STORY-170 AC-STORY-170-CR220-01～11](Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr220)／[UI-CR220-v1](UI/文档/UI-CR220-任务与模板管理样式调整设计.md)／[LLD-CR213 §7](LLD/LLD-CR213-任务编排模板管理与任务行操作实现方案.md#7-cr-220-增量任务与模板管理样式调整2026-12-30仅设计)：① 任务行选中底色由整行容器承载并覆盖 `⋯` 区域，`⋯` 在行内右侧默认隐藏、悬浮行显示（键盘聚焦/菜单展开保持可见，窄屏/`hover:none` 常显，显隐不改变行尺寸）；② 运行记录改为全部历史倒序列表（运行｜状态｜开始时间｜耗时｜节点进度｜操作·详情），点击「详情」进入既有运行流程图页展示到达节点（新增「← 返回运行记录」，移除旧下拉），新运行进入详情并排首位、空态保留；③ 顶部任务名称移除固定最小占位，按实际文本宽度+余量自适应（编辑/列表/详情一致、长名限宽），运行状态等标记紧随名称 8px；④ 模板图标替换为前层方框内嵌居中菱形、后层旋转方框露于右上的单色线框 SVG；⑤ 模板管理取消三组分栏与「内置起点」，改单一扁平列表四列（模板名称、模板类型标 项目/全局、模板描述、操作）；模板只有项目／全局两类，不存在内置类型或内置全局（用户 2026-12-30 澄清「没有普通全局和内置全局，之前是因为没有设计入口」），正向开发／逆向整理／重构前重大问题分析即全局模板、统一按全局模板管理；操作列 `⋯` 悬浮显示，菜单四项：查看模板（只读详情）、编辑模板、复制模板（预填副本、默认项目、复制节点连线不改原模板）、删除模板（二次确认与阻止规则）；新建下拉默认无模板、仅项目模板/全局模板分组。设计验证 `node scripts/verify-cr220-design.mjs` **102/102、0 页面错误、32 图**（含 UI-SCROLL-001 运行列表/模板列表动态三态与 1440/1100/390 浅深矩阵）；受控适配的 CR-214 设计回归 73/73（仅将原「内置模板」提示口径改为「全局模板」）。唯一入口 [仿真原型UI.html?design=orchestration](UI/仿真原型UI.html?design=orchestration)（`scene=run-list` 运行列表）。**已按用户「授权编码」落地正式前后端**：`src/modules/orchestration/{OrchestrationPanel.tsx,RunView.tsx,TemplateManager.tsx,cr220.css,types.ts,api.ts}` 与 `src-tauri/src/commands/orchestration/{template.rs,template_tests.rs,store.rs,mod.rs}`、`src-tauri/src/lib.rs`；新增一次性 `orchestration_template_seed_defaults` 与内部标记表 `orchestration_template_meta`（[DB-CR213 §4](DB/DB-CR213-任务模板数据设计.md#4-cr-220-增量默认全局模板初始化标记2026-12-30已授权编码并实现)），既有全局模板按普通 global 行统一管理、删除不恢复、同名不覆盖。正式组件隔离验证 `node scripts/verify-cr220-software.mjs` **77/77、0 页面错误、29 图**（[REPORT-CR220-软件实现验证](Test/REPORT-CR220-软件实现验证.md)／[结果 JSON](Test/cr220-software-results.json)）；CR-214 UI 入口临时适配回归 6/6；`cargo check --lib --tests --offline` 库目标通过、测试目标被既有无关 `fs_ops.rs:438-439` 类型错误阻断，Rust 单测未执行。真实 Tauri/WebView2、真实 SQLite 首启/旧库兼容、真实运行数据与用户验收未执行；未提交、未打包、未发布。

> **2026-12-29 · CR-219 会话输入内联 `!<cli>` 子智能体标识（纠正 CR-215 第 3 项 · 已授权编码并实现 · `UI-CR219-v1` · 设计验证 44/44、18 图 · 软件隔离验证 54/54、15 图、0 页面异常 · `npx tsc --noEmit`／`npx vite build`／`cargo check --lib --offline`／`cargo check --lib --tests --offline` exit 0 · CR-215 第 1、2 项回归 20/20 · 待验收；未提交、未打包、未发布）**：用户反馈原文「会话中!派发子智能体你做错了，我要的是会话输入时的一个标识，跟/类似，只是告诉ai我要使用什么。如果我没有告知也不影响。例如：测试!codex，修复!dsh，写报告。我这里给了三个任务，在一个消息中输入的，没有创建任务，只是加了标识，加了标识的你就按照要求派发子智能体干活，没有的就还是有ai判定需要派发那个子智能体干活」。据此登记 [CR-219](PRD/CR-219-会话输入内联CLI子智能体标识.md)／[STORY-129 AC-STORY-129-CR219-01～07](Plan/Story/STORY-129-平台主代理派发CLI子智能体.md#cr-219输入框内联-cli-子智能体标识2026-12-29仅需求与设计)／[UI-CR219-v1](UI/文档/UI-CR219-会话输入内联CLI子智能体标识设计.md)（唯一入口 [仿真原型UI.html?design=chat-composer-cr219](UI/仿真原型UI.html?design=chat-composer-cr219)）／[LLD-CR219](LLD/LLD-CR219-会话输入内联CLI子智能体标识实现方案.md)：① `!` 为消息输入框内联标识：任意光标位置（行首、空白后或文字后如「测试!」）键入打开单步「选择子智能体」浮层（仅已启用且已安装 CLI，id／名称前缀过滤，无匹配只显示「没有匹配项」，无可用 CLI 给配置入口，CLI 主会话只读说明，裸 `!` 或无匹配 Enter 发送原文），选中后把触发片段整段替换为纯文本 `!<cli>`（不自动加空格、无 chip、无任务、无任务 dock 标记、无指令块），一条消息可多个标识，字面感叹号保留；② 发送原文不变（含标识），不追加 `[任务执行 CLI 指定]` 或任何块；③ 平台主代理系统提示第 9 条改为识别消息正文内联 `!<cli>`：带标识任务按标识调用既有 `subagent` 派发独立子智能体（可并行、可不同 CLI），未带标识任务由 AI 按既有规则判定是否派发或直接处理，未知标识按普通文本、不可用 CLI 如实说明不替换不伪造，权限／展示／通知沿用既有实现；④ **撤销 CR-215 第 3 项**两步任务→CLI 浮层、任务级绑定状态、输入区任务 chip、任务 dock `.chat-todo-cli` 标记（STORY-048 CR-215 联动撤销）与 `[任务执行 CLI 指定]` 指令块；CR-215 第 1、2 项（`@`／`/` 空态与 `@` 递归检索）不受影响；DB 不适用，不改 `subagent` 协议／后端命令／依赖。设计验证 `node scripts/verify-cr219-design.mjs` **44/44、0 页面异常、18 图**（[REPORT-CR219-设计验证](Test/REPORT-CR219-设计验证.md)／[结果 JSON](Test/cr219-design-results.json)／截图 `docs/Test/screenshots/cr219-design/`）。**2026-12-29 用户回复「授权编码」后已按 LLD-CR219 落地：改 `Composer.tsx`／`ChatPanel.tsx`／`ChatDock.tsx`／`chat.css`／`chat-dock.css`／`overlay.tsx` 注释与 `platform_agent.rs` 第 9 条，移除 CR-215 第 3 项任务绑定产物与旧验证脚本 `scripts/verify-cr215-software-b.mjs`；新增 `scripts/verify-cr219-software.mjs`（真实组件隔离验证 **54/54、0 页面异常、15 图**：单步浮层／过滤／空态／无 CLI／CLI 主会话／插入纯文本／多标识／字面 `!`／两发送路径原文／平台提示与 `subagent` schema 断言／旧产物 0 残留／三档视口与深色／`UI-SCROLL-001` 三态）；`npx tsc --noEmit`、`npx vite build`、`cargo check --lib --offline`、`cargo check --lib --tests --offline` exit 0；`node scripts/verify-cr215-software-a.mjs` 回归 **20/20**；详见 [REPORT-CR219-软件实现验证](Test/REPORT-CR219-软件实现验证.md)／[结果 JSON](Test/cr219-software-results.json)／截图 `docs/Test/screenshots/cr219-software/`。设计与软件关键场景目视对照通过（差异：真实 `CliLogo` 图标替代原型缩写 Logo；`SdkState` 无名称字段故软件行只显示 id；原型发送后子智能体卡为设计演示）。真实 Tauri／WebView2、真实模型遵循度与真实子智能体派发、完整视觉验收与用户验收未执行，不声称通过。** 未提交、未打包、未发布。

> **2026-12-29 · v0.0.21 发布集成（CI 与 Windows 免安装构建均通过）**：按用户指令「版本号+1，推送到gjthub，需要通过ci检测，触发构建」，五处版本从 0.0.20 同步至 0.0.21，收录 v0.0.20 之后工作区现有正式成果（CR-213 任务编排模板管理与任务行操作已授权实现、CR-214 重构前重大问题分析编排模板软件实现、CR-217 需求树评分标记位置与点击悬浮详情及文档去评分、CR-208 相关同步及对应需求／设计／方案／原型／验证脚本），排除本地临时文件、参考资料与忽略证据。同步两处测试夹具：CR-111 工具目录预算固定清单 73→74、工具计数 89→90、`tools/list` 发布 88→89；重构分析只读校验夹具去掉已冻结的 `sourceScope` 并显式由通过用例补齐，不改产品逻辑与断言标准。本地 `npm run build`、`cargo check --offline --locked --all-targets`、`git diff --check` 与改动相关模块定向单测通过（含 CR-111 与重构分析模块）；首次提交 `dd805b7` 的 CI `52562929946` failure（4254 passed／1 failed，重构分析夹具），修复提交 `778209d` 的 CI `52583184865` **success**（Rust 单测 **4255 passed／0 failed／102 ignored／33 filtered out**，1 小时 3 分 19 秒）；标签 `v0.0.21`（指向 `778209d`）触发的 Release Windows Portable `52595339732` **success**，GitHub Release `v0.0.21` 四项免安装资产已发布（exe 166,264,832 字节、sha256 `ab2364d3…01ad96c8e`，清单与 `.sha256` 核对一致，`releases/latest` 指向 `v0.0.21`）。未替换本机便携程序，既有真实桌面／模型／数据库／视觉与用户验收边界不变。见 [发布集成记录](LLD/LLD-CR046-右上角软件更新入口实现.md#v0021-发布集成2026-12-29)。

> **2026-12-30 · CR-221 逆向评分扩展至史诗/特性/用户故事（已授权编码并实现 · 隔离级验证通过 · 待验收 · `UI-CR221-v1` · 设计验证 50/50、17 图 · 软件隔离验证 67/67、0 页面错误、27 图、设计/软件对照 23/23）**：按用户「调整一下模板，史诗/特性/用户故事都要评分，」及问答确认：覆盖本次及后续逆向自动登记/更新的 Epic／Feature／Story，历史不回溯（「历史的不管」）；同公式，Epic 聚合自身＋后代证据/后代 Story surface、Feature 沿用、Story 取自身 AC/证据/surface，语义模型按各层评分；新增 **reverse@8** 默认（保留 reverse@7 Feature-only 不迁移），评分合同 `reverse-requirement-score-v2`／`reverse-score-v2`，严格 JSON `entityId+kind+semantics+summary`；需求树＋导图全层评分标记（仅 AI 逆向来源，Vision/人工无标记）并一起实现 UI-CR218 胶囊缩小（树 18px/10px、导图 16px/9px），浮层总分 32px 不变；DB 无 schema 变更无迁移。归属拆分：FEAT-005／[STORY-142 CR-221](Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr221)、FEAT-031／[STORY-170 CR-221](Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr221)、FEAT-003／[STORY-010 CR-221](Plan/Story/STORY-010-需求树与详细文档预览.md#cr221)。[CR-221](PRD/CR-221-逆向评分扩展至史诗特性用户故事.md)／[UI-CR221-v1](UI/文档/UI-CR221-史诗特性用户故事全层评分设计.md)（唯一入口 [仿真原型UI.html?design=requirement-score-cr221](UI/仿真原型UI.html?design=requirement-score-cr221)）／[LLD-CR221](LLD/LLD-CR221-逆向评分扩展至史诗特性用户故事实现方案.md)／[DB-CR221](DB/DB-CR221-逆向评分台账多层级扩展.md)／[设计验证](Test/REPORT-CR221-设计验证.md)（`node scripts/verify-cr221-design.mjs` 50/50、17 图）。**已实现并验证：模板 reverse@8（8/8）、v7 回归（7/7）、执行器（9/9）、CR-189（36/36）、`npx tsc --noEmit` 与 `npm run build` exit 0；Rust `cargo check --offline --lib` 初测通过，Rust 单测/真实桌面/真实模型与台账/用户验收未执行；`verify-cr143-flow-edit.mjs` 因并行 CR-222 移除 timeoutSec 的旧断言失败（未改他人断言）；未提交、未打包、未发布（[REPORT-CR221-软件实现验证](Test/REPORT-CR221-软件实现验证.md)／[WP-CR221](LLD/WP-CR221-全层评分执行工作包.md)）。**
> **2026-12-29 · CR-218 评分标记胶囊尺寸缩小（已授权编码并随 CR-221 实现 · 隔离级验证通过 · 待验收 · `UI-CR218-v1` · 设计验证 46/46、15 图）**：按用户反馈「评分太大了看起来不协调，需要缩小一点」并确认缩小对象为评分标记胶囊：需求树评分胶囊 22px/12px → **18px/10px**（内边距 0 6px、间距 3px、圆点 5px、第二行 min-height 18px）；导图节点紧凑胶囊 18px/9.5px → **16px/9px**（内边距 0 5px、间距 2px、圆点 4px）；位置（第二行编码右侧）、文案/分档色/aria、点击悬浮详情（浮层总分 32px 不缩小）、文档去评分、UI-SCROLL-001 与其余 CR-217 规则不变。设计 [UI-CR218-v1](UI/文档/UI-CR218-评分标记胶囊缩小设计.md)／唯一入口 [仿真原型UI.html?design=requirement-score-cr218](UI/仿真原型UI.html?design=requirement-score-cr218)／[CR-218](PRD/CR-218-评分标记胶囊尺寸缩小.md)／[STORY-010 AC-STORY-010-CR218-01～03](Plan/Story/STORY-010-需求树与详细文档预览.md#cr218)／[LLD-CR208 §7.7](LLD/LLD-CR208-逆向特性评分节点与需求树评分标记实现方案.md#cr-218-评分标记胶囊尺寸缩小2026-12-29仅设计)／[设计验证](Test/REPORT-CR218-设计验证.md)（`node scripts/verify-cr218-design.mjs` 46/46、15 图）。**已随 CR-221 在 `projects.css` 对 Epic/Feature/Story 三层实现（树 18px/10px、导图 16px/9px、浮层总分 32px 保持）；软件隔离验证 67/67（0 页面错误、27 图、设计/软件对照 23/23）；真实桌面与用户验收待完成（[REPORT-CR221-软件实现验证](Test/REPORT-CR221-软件实现验证.md)）。**
> **2026-12-29 · CR-217 需求树评分标记位置、文档去评分与点击评分悬浮详情（已授权编码并实现 · `UI-CR217-v1` · 设计验证 45/45、15 图 · 软件隔离验证 59/59、0 页面错误、21 图 · `tsc`/`npm run build` exit 0、CR-189 36/36 · 待验收；未提交、未打包、未发布）**：按用户反馈「需求树上的评分调整位置，放到下面编码的旁边，不要放到标题上。另外文档中不要出现评分内容。评分详情点击评分悬浮显示」登记 [CR-217](PRD/CR-217-需求树评分位置调整与点击悬浮详情.md)／[STORY-010 AC-STORY-010-CR217-01～05](Plan/Story/STORY-010-需求树与详细文档预览.md#cr217)／[UI-CR217-v1](UI/文档/UI-CR217-需求树评分位置与悬浮详情设计.md)（唯一入口 [仿真原型UI.html?design=requirement-score-cr217](UI/仿真原型UI.html?design=requirement-score-cr217)）／[LLD-CR208 §7](LLD/LLD-CR208-逆向特性评分节点与需求树评分标记实现方案.md#7-cr-217-增量评分标记位置与悬浮详情2026-12-29仅设计)：① 需求树 Feature 行第一行仅类型标签＋标题，评分胶囊移到第二行实体编码右侧同一行（间距 6px、不占标题行/行尾）；② 文档模式阅读区、全文预览、导图右侧文档详情面板不出现任何评分块/评分内容，Markdown 不写评分；③ 点击或键盘激活需求树/导图评分标记，在标记旁悬浮显示只读评分详情（顶层、不切换文档、单浮层、再次点击/外点/Esc 关闭并回焦、无写操作按钮）；④ 浮层宽 min(360px,100vw−16px)、最大高度取所选方向可用高度并封顶 560px、视口边距 ≥8px、下方不足可上翻、内部滚动遵循 `UI-SCROLL-001` 700ms；1440×900／1100×700／390×844 与浅深主题无溢出。设计验证 `node scripts/verify-cr217-design.mjs` **45/45、0 页面错误、15 图**（[REPORT-CR217-设计验证](Test/REPORT-CR217-设计验证.md)／[结果 JSON](Test/cr217-design-results.json)）；DB 不适用（复用 DB-CR208），评分语义/台账/公式/阈值与历史 CR-208 实现记录不变。**2026-12-29 用户回复「授权编码」后已按 FEAT-003 落地正式前端**：改 `src/modules/projects/{ReverseScoreView.tsx,RequirementsReading.tsx,RequirementMindmapPane.tsx,projects.css}`，新增 `scripts/verify-cr217-software.mjs`；真实组件隔离验证 **59/59、0 页面错误、21 图**（[REPORT-CR217-软件实现验证](Test/REPORT-CR217-软件实现验证.md)／`docs/Test/screenshots/cr217-software/results.json`），设计/软件同条件结构对照 12/12、CR-189 回归 36/36、`npx tsc --noEmit` 与 `npm run build` exit 0（34.31s）。`verify-cr066-software.mjs` 因缺远程调试浏览器未执行；真实 Tauri/WebView2、真实 SQLite 台账、完整视觉验收与用户验收未执行。未改 Rust/DB/API/依赖/评分模板；未提交、未打包、未发布、未替换便携版。**


> **2026-12-29 · v0.0.20 发布集成（CI 与 Windows 免安装构建均通过）**：按用户指令「版本号+1，推送到gjthub，需要通过ci检测，触发构建」，五处版本从 0.0.19 同步至 0.0.20，收录 v0.0.19 之后工作区现有正式成果（CR-212 AI 会话框四项体验调整、CR-213 任务编排模板管理与任务行操作（设计中）、CR-214 重构前重大问题分析编排模板（合成设计）、CR-215 AI 会话引用空态递归与 `!` 指定任务 CLI、CR-216 数据库设计模型迁入数据库、BUG-071～073 修复及对应需求／设计／方案／原型／验证脚本），排除本地临时文件、参考资料与忽略证据。本地 `npm run build`、`cargo check --offline --locked --all-targets`、`git diff --check` 与改动相关模块定向单测 110/110 通过；提交 `df522b5` 的 GitHub CI `52509504562` **success**（npm 安装、前端构建、Rust 全目标检查通过，Rust 单测 **4246 passed／0 failed／102 ignored／33 filtered out**，1 小时 6 分 49 秒）；标签 `v0.0.20` 触发的 Release Windows Portable `52520690001` **success**，GitHub Release `v0.0.20` 四项免安装资产已发布（exe 167,411,200 字节、sha256 `991c43be…34c16657d`，清单与 `.sha256` 核对一致，`releases/latest` 指向 `v0.0.20`）。未替换本机便携程序，既有真实桌面／模型／数据库／视觉与用户验收边界不变。见 [发布集成记录](LLD/LLD-CR046-右上角软件更新入口实现.md#v0020-发布集成2026-12-29)。

> **2026-12-29 · CR-215 AI 输入框 @／/ 检索空态与递归、! 为任务指定 CLI 由平台主代理派发子智能体（已授权编码并实现 · `UI-CR215-v2` · 设计验证 40/40、软件隔离验证 第 1、2 项 20/20（13 图）、第 3 项 52/52（14 图），均 0 页面异常 · `npx tsc --noEmit` exit 0、`npx vite build` exit 0、`cargo check --lib --offline` exit 0 · 待验收；未提交、未打包、未发布）**：用户 2026-12-29 回复「授权编码」后按两个 Feature 执行上下文顺序落地（两者都改 `Composer.tsx`）：① **第 1、2 项（FEAT-010／STORY-020，主代理）**——`src/modules/chat/Composer.tsx` 的 `ReferencePopover`：`@`／`/` 加载完成且所有分组候选合计为 0 时只显示一行「没有匹配项」（`.chat-ref-empty`，`role="status"`），不渲染任何分组标题、不再堆叠「暂无匹配…」与「没有匹配，换个关键词。」；有候选时只显示含候选的分组标题；加载中只显示「加载中…」，失败只显示 `role="alert"`「加载失败：…」；`@` 文件候选用既有 `api.fsListTree(rootUri, 12)` 一次加载项目目录树并在客户端按关键词递归匹配文件名与相对路径（文件名命中优先、再按路径长度与字典序；展示上限 80 条并提示剩余），行显示文件名 + 相对目录，直接引用深层文件（`objectId` 保持后端路径、`display` 用相对路径）；空关键词有界列出全部文件；「进入目录」降为可选收窄（面包屑＋「‹ 返回全部目录」）；不新增后端接口，超预算按错误态提示不静默截断；`chat.css` 新增 `.chat-ref-empty`、`.chat-refpop-scope`。② **第 3 项（FEAT-025／STORY-129，独立子代理 `general-2` 执行、主代理复核并重跑）**——输入框行首或空白后键入 `!`（句末「完成了!」不触发）打开 `TaskCliPopover`（`[data-chat-overlay="!"]`、`role="dialog"`、`aria-label="为任务指定 CLI"`、与输入卡片同宽同左右边缘）：第一步按任务 dock 同序列出当前会话任务（任务1／任务2／任务3…，显示状态与已指定 CLI），第二步列出已启用且已安装的 CLI（`cliCands`：codex／claude／grok／mimo，未安装/已禁用不出现）与「不指定（由平台主代理决定）」、返回任务列表；每条任务独立绑定一个 CLI（可不同），输入区出现可移除 chip（`data-chip-task`／`data-chip-cli`），任务 dock 对应行显示只读 `! <cli>` 标记（`.chat-todo-cli`）；**不切换会话运行器**（`runner`／`cliId`、底部运行时芯片、模型与权限不变）；**消息发送后**由 `ChatPanel` 的 `withTaskCliDirective` 把仍待处理（pending）且已指定 CLI 的任务整理为 `[任务执行 CLI 指定]` 指令块（`- 任务N「任务文本」：由 <cli> 执行`）附加在用户消息末尾（`startSend` 与 `submitFirst` 两处统一接入，无指定不附加、已完成/已取消不写入、重复发送不重复追加），由**平台主代理**按实际情况用既有 `subagent` 工具（`cli`／`task`／`taskName`）把各任务分别派发到独立子智能体（`platform_agent.rs` 仅 `PLATFORM_SYSTEM_PROMPT` 第 9 条补充识别说明，`subagent` 工具 schema 与执行逻辑未改）；无任务、无可用 CLI（含「前往 CLI 配置管理」入口）、CLI 主会话（只读说明、不记录不派发）边界如实提示；不新增后端派发命令、不改 DB。用户澄清「如果列出了任务123，每个都可以指定cli，然后再不同的子智能体中去处理」，并提示参考 T3code／Orca，已只读核对两者机制并登记本地参考索引。设计与软件差异（原型工具栏 `!` 按钮仅演示、软件仅输入框 `!` 触发；CLI 行副标题为「版本 X · 已启用并已安装」；CLI 主会话提示无句末「。」；`.chat-taskclipop` 行高收紧 1.25～1.4 以完整显示第二步 5 行）登记于 [REPORT-CR215-软件实现验证](Test/REPORT-CR215-软件实现验证.md) §5。验证：设计 `node scripts/verify-cr215-design.mjs` **40/40、22 图**；软件 `node scripts/verify-cr215-software-a.mjs` **20/20、0 页面异常、13 图**、`node scripts/verify-cr215-software-b.mjs` **52/52、0 页面异常、14 图**（结果 `docs/Test/cr215-software-a-results.json`、`cr215-software-b-results.json`）；`npx tsc --noEmit` exit 0、`npx vite build` exit 0、`cargo check --lib --offline` exit 0。局部替代：UI-CR212「输入框浮层不增删菜单项」在新增 `!` 浮层处作注；任务 dock 行内新增只读 `! <cli>` 标记（投影规则不变）；不改 CR-114「底部运行时芯片为唯一 runtime 入口」。**未验证**：逐场景设计／软件视觉对照未由代理判读（设计 22 图 + 软件 27 图作同条件证据，待合格验证者／用户核对）；真实 Tauri／WebView2、真实平台模型对指令块的遵循度与真实 `subagent` 派发、真实 `fs_list_tree`／任务投影／CLI 配置、Rust 单测、既有回归脚本、`UI-SCROLL-001` 对 `/`／`!` 列表动态断言、深色软件截图与用户验收均未执行。状态：已实现 · 隔离验证通过 · 待验收；未提交、未打包、未发布。

> **2026-12-29 · CR-216 数据库设计模型迁入应用数据库（用户直接指令·已授权编码并实现·技术验证通过·待真实桌面与用户验收；未提交/未打包/未发布）**：需求侧「模型」由项目 `docs/DB/*.md` 文件改为应用 SQLite 设计模型库——**一个模型一定是一张数据表、挂在 Feature 下的模型也一定是一张表一个节点、模型名称为「中文名（表名）」**；新增/修改 `commands/design_model.rs`（`design_model`/`design_model_field`/`design_model_feature`、`design_model_list`、逆向单事务写库+回读、`SCHEMA_VERSION` 4→5）、`reverse_template.rs`/`runtime.rs`/`reverse_default.rs`/`templates.ts`（逆向 DB 节点输出结构化一表一模型合同，不再写文件/改 Feature 文档）、`requirementModels.ts`/`RequirementsReading.tsx`/`RequirementMindmapPane.tsx`/`requirementMindmap.ts`/`Workspace.tsx`/`api/index.ts`（导图、全文预览、设计页模型库均读数据库，不再解析 Feature 文档 DB 编号）、隔离夹具与原型。验证：Rust 定向 9/9＋旧提示词 1/1、隔离软件 9/9、原型 7/7、模型脚本 6/6＋4/4、CR-189 软件 36/36／原型 15/15、CR-066 根 45/45、`npm run build` 与 `cargo check --lib --tests --offline` 通过；真实桌面与用户验收未执行。详见 [CR-216](PRD/CR-216-数据库设计模型迁入数据库与一表一模型.md)／[DB-CR216](DB/DB-CR216-数据库设计模型存储设计.md)／[LLD-CR216](LLD/LLD-CR216-数据库设计模型迁移实现方案.md)／[UI-CR216-v1](UI/文档/UI-CR216-数据库设计模型库与需求导图设计.md)／[REPORT-CR216](Test/REPORT-CR216-数据库设计模型迁移验证.md)。

> 2026-12-29 · [BUG-073 逆向自动对账映射重复导致评分无目标](PRD/BUG-073-逆向自动对账映射重复导致评分无目标.md)：`flow-6564ab0f8bb047c6bd8e6d7cb5c1add4` 的 `score` 节点曾因 `reverse_reconcile_mapping_duplicate` 失去目标而未评分；已修复映射清理、自动对账回执保留与来源台账评分目标合并，并清理 broker 136 条过期映射；定向单测通过，便携版未替换，既有运行需新构建后重跑评分节点。

> 2026-12-29 · [CR-214 重构前重大问题分析](PRD/CR-214-重构前重大问题分析编排模板.md) · [STORY-170 AC-72～77](Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr214) · [UI-CR214-v1](UI/文档/UI-CR143-通用编排与节点会话.md#cr214) · [设计验证 73/73](Test/REPORT-CR214-设计验证.md) · [软件实现验证](Test/REPORT-CR214-软件实现验证.md) · [任务编排原型](UI/仿真原型UI.html?design=orchestration&scene=refactor-edit&fresh=1)。用户授权编码后，新建下拉内置模板 `refactor-assessment@1` 已实现，默认仍为「无模板」；只读分析重大设计问题与重大缺陷，输出重构设计输入。模板结构 9/9、正式组件 6 组、前端构建通过；真实编排运行、可运行环境的后端断言与用户验收待完成。

> **2026-12-29 · BUG-072 Java 注解与依赖类点击跳转修复（用户授权编码 · 已实现 · 技术验证与真实 jdtls 探测通过 · 待真实桌面与用户验收；未提交、未打包、未发布）**：用户再次反馈编码区 Java 点击注解不能跳转并给出可用的对照项目；只读调研 + 真实 jdtls 探测确认根因：① JDT.LS 对注解 `@` 与注解名的 `definition` 响应随文档是否绑定到导入完成的项目而反转，原实现一律把 `@` 偏移为注解名且不反向重试；② jdtls 首次点击才启动并立即 `didOpen` 查询，导入完成前打开的文档停留在 standalone 绑定且不会自动重绑，6 秒等待与 25 秒强制 ready 掩盖未就绪状态。修复：后端新增 `annotation_fallback_position` 双向备用锚点（原位置查询→空结果再查另一锚点，支持限定名），前端不再预偏移 LSP 位置；新增 `lsp_prewarm` 按构建标记后台预热与 `(root, plugin)` 启动单飞；`ServiceReady` 真实就绪后对导入前打开的文档 `didClose+didOpen` 重绑；未就绪有界等待 10 秒、仍空返回既有 `indexing` 状态；新增 `<data_root>/logs/lsp-navigation.jsonl` 阶段诊断；Java 设置补 `updateBuildConfiguration=automatic`、`referencedLibraries=["lib/**/*.jar"]`、`includeDecompiledSources`、`generatesMetadataFilesAtProjectRoot=false`（保持 Maven 离线与禁构建脚本）。不涉及新 UI 设计、无滚动容器改动（UI-SCROLL-001 不适用）、DB 不适用。详见 [BUG-072](PRD/BUG-072-Java注解与依赖类跳转位置及导入绑定修复.md)／[STORY-111 增量](Plan/Story/STORY-111-接口实现与父类型跳转.md#bug-072-java-注解跳转位置与导入绑定修复2026-12-29)／[LLD-BUG072](LLD/LLD-BUG072-Java注解跳转位置与导入绑定修复方案.md)／[验证报告](Test/REPORT-BUG072-Java注解跳转修复验证.md)。

> 2026-12-29 · [CR-213 任务编排模板管理与任务行操作](PRD/CR-213-任务编排模板管理与任务行操作.md) · [STORY-170 AC-64～71](Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr213) · [任务编排原型入口](UI/仿真原型UI.html?design=orchestration)。`CR-213-v1` 已授权实现：下拉默认无模板、任务双菜单、项目与全局模板、行操作、AI 预览确认制模；隔离验证 35/35、后端模板单测 5/5，待验收，见 [REPORT-CR213-软件实现验证](Test/REPORT-CR213-软件实现验证.md)。

> 2026-12-29 · [BUG-071 首发即时回显与连续计时](PRD/BUG-071-首发即时回显与连续计时.md) · [预填草稿演示](UI/仿真原型UI.html?design=chat-new-cr210&scene=restored-draft) · [UI-CR210-v1.2 与验证记录](UI/文档/UI-CR210-新会话临时项项目标识与空会话欢迎态设计.md)。设计检查 41/41；已授权编码并实现，隔离验证 30/30、CR-210 回归 25/25、CR-200 回归 44/44、草稿单测 19/19、`tsc` 与生产构建通过，**待验收**；D-071-01 预显期侧栏差异未解决，真实桌面/模型未验，未提交/打包/发布。见 [FEAT-010 工作包](LLD/WP-BUG071-FEAT010-首发即时回显与连续计时.md)／[验证报告](Test/REPORT-BUG071-软件实现验证.md)。

> **2026-12-29 · CR-212 AI 会话框四项界面体验调整（已授权编码并实现 · `UI-CR212-v1` · 设计 38/38、软件部分 A 14/14、部分 B 82/82、0 页面异常 · `npx vite build` 通过、`npx tsc --noEmit` 因他人未提交的 `ChatPanel.tsx:2406` 既有类型错误失败 · 待验收；未打包、未发布、未提交）**：用户回复「授权编码」后按两个 Feature 执行上下文落地：部分 A（FEAT-011／STORY-021，主代理）改 `src/modules/workspace/WorkspaceHome.tsx` 移除默认项目新建成功 toast；部分 B（FEAT-010／STORY-124，独立子代理 `general-1` 执行、主代理复核并重跑）改 `src/modules/chat/{chat.css, stats-bar.css, workspace-changes.css, WorkspaceChangesBar.tsx}`（底部预留窄档 52px／宽档 44px、窄档统计级联修正、摘要行内基线 0px、`+`／`@`／`/` 浮层锚定 `.chat-composer-input` 四档偏差 0px、`UI-SCROLL-001` 三态通过）。隔离验证 `node scripts/verify-cr212-software-a.mjs` **14/14、5 图**、`node scripts/verify-cr212-software-b.mjs` **82/82、17 图**，详见 [REPORT-CR212-软件实现验证](Test/REPORT-CR212-软件实现验证.md)；`npx vite build` exit 0。`npx tsc --noEmit` 仅 1 处 `ChatPanel.tsx(2406,81)` TS2322，属他人未提交改动（不在授权范围，未代改）；`npm run build` 因此未通过。观察项 OBS-CR212-B-01：372 窄档 106 文件摘要 + 工作树 + 分支同行时 `.chat-workspace` 内部 `scrollWidth` 超 2px（既有 `composer-hat.css` 行为，本次由 5px 降至 2px，文档／面板级溢出为 0）。逐场景设计／软件视觉对照未由代理判读（设计 23 图 + 软件 22 图作同条件证据）；真实 Tauri／WebView2 与用户验收未执行。**已实现 · 隔离验证通过 · 待验收；未提交、未打包、未发布、未替换便携版。** 以下为设计阶段记录：按用户四项反馈与问答确认口径登记 [CR-212](PRD/CR-212-AI会话框四项体验调整.md)，先完成需求、设计、方案与设计验证（默认工作边界：未获编码授权，`src/`、依赖、配置与构建产物均未改动）：① **新建 AI 会话不弹成功提醒**——工作区项目行 `+`（普通编码／办公／折叠项目）、默认项目行 `+`、项目 AI 工作台「会话历史」`+`、项目页 AI 侧栏 `+` 成功后均不调用 toast／成功浮层（替代 CR-201 默认项目新建提示与 UI-CR196 普通项目新建提示），仅以临时「新会话」行、选中高亮、草稿欢迎态与计数变化反馈；创建失败仍 `toast(..., "err")`，欢迎区「已恢复上次未发送草稿」徽标与其它非新建类提示保留。② **底部预留降低**——窄档（`<620px`，含 372px AI 侧栏与 390×844）统计槽 `58 → 44px` + 底部内边距 `10 → 8px`（卡片底到面板底 `68 → 52px`），窄档统计项压缩为 `min-height:20px / 10px` 两行内容高 `41px`（根因：原窄档规则与基础规则同特异性但写在前面被覆盖，实测两行 53px）；宽档保持 `36px` 槽 + `8px` 内边距 = `44px`；槽位空满同高、Composer 不移动。③ **变更摘要同一基线**——`N个文件已更改`、`+M`、`-N` 由三个并排 flex 子项改为按钮内单个行内汇总容器 `.chat-ws-changes-summary`（三段 `display:inline` 共享行盒基线；原 flex 盒居中致 `+M -N` 偏高约 4.2px，现偏差 `0px ≤ 0.5px`）；文案、`+` 绿 `-` 红无底色、无变更隐藏、点击展开清单与 Escape 回焦不变。④ **输入框浮层同宽**——`.chat-composer-input { position:relative }`，`.chat-refpop { left:0; right:0; width:auto; bottom:calc(100% + 6px) }`，`+`（`.chat-addpop`）／`@` 引用／`/` 能力与指令三者与输入卡片同宽同左右边缘（原锚定 `.chat-composer-wrap` 固定 12px 内缩，而 wrap 左右内边距随阅读列档位变化，372px 侧栏卡片 323px／浮层 347px；现偏差 `0px ≤ 1px`），开关不推动布局，Escape／外点关闭回焦、`aria-*` 完整。归属：部分 A → FEAT-011／[STORY-021 AC-CR212-01～03](Plan/Story/STORY-021-多会话历史与后台任务.md#cr-212新建-ai-会话不弹成功提醒2026-12-29仅需求设计)（[STORY-251 CR-212](Plan/Story/STORY-251-工作区多项目会话树.md#cr-212工作区新建会话入口去成功提醒联动2026-12-29仅需求设计) 引用同一 AC）；部分 B → FEAT-010／[STORY-124 AC-CR212-01～07](Plan/Story/STORY-124-AI会话布局与过程呈现优化.md#cr-212底部预留变更摘要基线与输入框浮层同宽2026-12-29仅需求设计)；DB 不适用。设计与方案：[UI-CR212-v1](UI/文档/UI-CR212-AI会话框四项体验调整设计.md)（唯一入口 [仿真原型UI.html?design=chat-composer-cr212](UI/仿真原型UI.html?design=chat-composer-cr212)，`view=workspace|workbench|sidebar`、`popover=plus|at|slash`、`theme=dark`、`stats=empty`、`state=clean`）／[LLD-CR212](LLD/LLD-CR212-AI会话框四项体验调整实现方案.md)；验证：`node scripts/verify-cr212-design.mjs` **38/38、0 页面异常、23 图**（[REPORT-CR212-设计验证](Test/REPORT-CR212-设计验证.md)／[结果 JSON](Test/cr212-design-results.json)），含 `UI-SCROLL-001` 动态三态（类名 + `scrollbar-color`）；旧稿 `chat-composer-cr182`／`chat-new-cr210`／`workspace-cr196` 不改保留历史 hash，受影响部分在 UI-CR182 §1.3、CR-182 PRD §3、UI-CR196 顶部、CR-201 PRD §2.1、STORY-124 旧 AC 加注替代。**本代理无视觉读图能力，23 张截图仅作为待合格验证者／用户目视核对的证据；逐场景视觉对照、正式软件实现、真实 Tauri/WebView2 与用户验收均未执行。** 状态：仅需求与可操作设计／待确认与编码授权。

> **2026-12-29 · v0.0.19 发布集成（CI 与 Windows 免安装构建均通过）**：按用户指令「版本号+1，推送到gjthub，需要通过ci检测，触发构建」，五处版本从 0.0.18 同步至 0.0.19，收录 v0.0.18 之后工作区现有正式成果（CR-208 逆向特性评分节点与需求树评分标记、CR-209 默认项目与办公项目新会话草稿、CR-210 新会话临时项与空会话欢迎态、CR-211 顶栏 Tab 直关释放与退出精简弹窗、BUG-067～070 修复及对应需求／设计／方案与验证脚本），排除本地临时文件、参考资料与忽略证据。本轮同时修复上一版 CI 的三项失败：补齐 CR-207 后 `reverse_v6_e2e_tests.rs` 夹具的合格且互不相同的 `storyTitle`／`epicTitle`／`featureTitle`／`logicalDesign` 与上下文 JSON 读取，未改产品逻辑与断言标准。本地 `npm run build`、`cargo check --offline --locked --all-targets` 与 `git diff --check` 通过，三项原失败用例定向运行全部通过；提交 `ebce7d8` 的 GitHub CI `52417639696` **success**（npm 安装、前端构建、Rust 全目标检查通过，Rust 单测 **4246 passed／0 failed／102 ignored／33 filtered out**，55 分 24 秒）；标签 `v0.0.19` 触发的 Release Windows Portable `52426122857` **success**，GitHub Release `v0.0.19` 四项免安装资产已发布（exe 166,419,456 字节、sha256 `d4995b18…255b3a0c`，清单与 `.sha256` 核对一致，`releases/latest` 指向 `v0.0.19`）。未替换本机便携程序，既有真实桌面／模型／数据库／视觉与用户验收边界不变。见 [发布集成记录](LLD/LLD-CR046-右上角软件更新入口实现.md#v0019-发布集成2026-12-29)。

> **2026-12-28 · BUG-070 逆向取证 logicalDesign 稳定性修复（用户授权修改代码 · 已实现 · `cargo check --lib --tests --offline` exit 0 · 隔离原生 Rust 68/68 + 真实便携版失败运行离线回放通过 · 待验收；未替换便携版）**：用户反馈 `flow-6728a23e8dbf44a485b7836657352458` 经常失败；修复 [BUG-070](PRD/BUG-070-逆向取证logicalDesign校验与长JSON组失败.md)／[STORY-142](Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr207)／[工作包](LLD/WP-BUG070-FEAT005-逆向取证logicalDesign稳定性修复工作包.md)：`reverse_facts.rs` 补齐 v6/v7 `logicalDesign` 六数组 JSON 骨架与引号约束并收敛每组上限 8 surface／56 KiB（v5 16／88 KiB 保持）；标准信封无损归一化具体标量逻辑项、`logicalDesign.unknowns` 归并、非标准 null 键清理及两字段错误对象带标签转文本，缺失 `dispositions` 仍拒绝不伪造 `covered`；`reverse_coverage.rs` 放行 2～3 字合法业务词并拦截数字序号/空泛词、错误附加键名/索引；JSON/字段错误带安全 UTF-8 行列、`<<<HERE>>>` 片段与 `facts[i]` 定位；`runtime.rs` 单组输出校验耗尽显式转 `unresolved` 不连坐成功组。验证：`cargo check --lib --tests --offline` exit 0（33.95s）；临时离线原生 Rust harness 68 passed／0 failed（1.37s），真实 `flowrun-2b1724139e8b4ad1b83713475efaed0e` 失败产物回放并端到端合成合法 v6 候选（34 Epic／38 Feature／39 Story／259 AC）；整 crate `NESTCRAFT_TEST_MANIFEST=1 cargo test --lib reverse_facts --offline` 本机链接超 540s 未完成，真实模型端到端复跑、便携版替换与用户验收未执行。详见 [REPORT-BUG070](Test/REPORT-BUG070-逆向取证logicalDesign稳定性修复验证.md)。

> **2026-12-28 · BUG-069 工作台点击打开未读会话后小圆点立即消失（已授权编码并实现 · 设计验证 23/23、软件隔离验证 44/44、0 页面错误 · 待验收；未打包、未发布）**：按用户反馈「工作台，已读的会话前面的小圆点提示，很久才会消失，需要在点击打开该会话后，立即消失」，只读定位根因并获用户回复「授权编码」。根因：`ChatPanel.markRead()` 与轮次清未读未派发 `notifyChatSessionsChanged`，工作区树独立快照只能等窗口 `focus` 才刷新；`WorkspaceHome` 渲染未排除当前选中态且 `ChatPanel.openSession()` 等消息分页与 `chatStatus` 完成后才 `markRead`；原型 `selectSession()` 也未清未读。先更新可操作设计 [UI-CR202-v1.1](UI/文档/UI-CR202-未读状态点设计.md)（`docs/UI/workspace-cr196/cr196.js`）并设计验证 `node scripts/verify-cr202-design.mjs` **23/23、0 页面错误、5 图**，再改正式前端：`sessionEvents.ts` 增加 `read`/`unread` 轻量同步字段；`WorkspaceHome.tsx` 点击未读会话同步清本地 `unread` 并立即 `chat_session_update({ unread: "" })`（失败回滚并广播），`onChatSessionsChanged` 轻量已读就地更新不整树重拉；`ChatPanel.tsx` `openSession()` 用户点击未读会话不等草稿/消息加载即乐观清除并广播 `read: true`（失败回滚广播），`markRead()` 与轮次清未读成功后同步广播，`onChatSessionsChanged` 轻量已读不重拉分页。验证：`npm run build`（`tsc --noEmit && vite build`）通过；`node scripts/verify-cr200-software.mjs` **44/44、0 页面错误**（含 BUG-069 8 项与 CR-200/202/209 既有回归，[结果 JSON](Test/cr200-software-results.json)）；详见 [BUG-069](PRD/BUG-069-工作台已读会话未读点延迟消失.md)／[STORY-251 AC-BUG069-01～05](Plan/Story/STORY-251-工作区多项目会话树.md#bug-069点击打开未读会话后小圆点立即消失2026-12-28授权编码)／[STORY-021 联动](Plan/Story/STORY-021-多会话历史与后台任务.md#bug-069点击打开未读会话后未读点立即消失2026-12-28已授权编码并实现)／[验证报告](Test/REPORT-BUG069-工作台已读会话未读点即时消失验证.md)。**真实 Tauri/WebView2、真实 SQLite 与用户验收未执行；未打包、未发布、未替换便携版、未提交。**

> **2026-12-28 · CR-211 顶栏对象 Tab 直关释放、软件退出精简弹窗与关闭项目后台 AI 续跑（已获同步设计及编码授权 · 设计 14/14、隔离软件 19/19、0 页面异常、`tsc`/`vite build` 通过 · 待真实桌面与用户验收；未打包、未发布）**：按用户三点指令与问答确认（仅顶栏对象 Tab／极简一句退出提示／同步设计并授权编码），先更新可操作设计 [UI-CR211-v1](UI/文档/UI-CR211-顶栏Tab直关释放与软件退出精简弹窗.md) 并通过 `node scripts/verify-cr211-design.mjs`（**14/14、5 图**），再按单 Feature 边界落地正式前端：① **FEAT-001**（[STORY-061 AC-20～24](Plan/Story/STORY-061-固定首页与独立窗口导航.md#cr-211顶栏对象-tab-直接关闭释放与软件退出精简弹窗2026-12-28)）：`src/store/app.tsx` 移除 Top 3 Warm 内存保活与 `trimColdClosedWindows`，`closeWindow` 直接移除并卸载对象窗口实例（保留 `server:`/`database:` 断连）；`src/App.tsx` 删除「关闭对象 Tab？」弹窗与 `closingTab`，顶栏及折叠下拉直接调用 `closeWindow`，软件退出弹窗精简为「退出栖造？」／「退出将结束所有运行中的任务。」／「取消」「退出」（编码／数据库／办公内部子 Tab 未保存与未提交事务保护保持不变）；② **FEAT-011**（[STORY-021 AC-CR211-01～04](Plan/Story/STORY-021-多会话历史与后台任务.md#cr-211关闭项目后执行中-ai-会话后台继续与重开接回2026-12-28)）：`src/modules/chat/ChatPanel.tsx` 卸载零 `chat_abort`，新增 `syncRunningStatuses` 在重开项目加载分页时批量接回全部运行中会话（含非首条），并加固后台会话结束时的终态消息／标题／统计／未读与跨入口同步。验证：`node scripts/verify-cr211-software.mjs` **19/19、0 页面异常、4 图**（与设计浅/深/390 成对核对一致），`npx tsc --noEmit` 与 `npx vite build` 通过；真实 Tauri/WebView2 与用户验收未执行，未重新打包便携版。详见 [CR-211](PRD/CR-211-顶栏Tab直关释放与软件退出精简弹窗及项目关闭AI续跑.md)／[LLD-CR211](LLD/LLD-CR211-顶栏Tab直关与关闭项目AI续跑实现方案.md)／[验证报告](Test/REPORT-CR211-顶栏Tab直关与关闭项目AI续跑验证.md)。

> **2026-12-28 · BUG-068 会话记录页面拖动改变宽度时下方会话框同步改变（仅需求与设计 · `UI-CR182-v1.3` · 设计验证 37/37、0 页面异常、7 图 · 未授权编码）**：按用户反馈「会话记录页面，拖动改变宽度时，下面的会话框也需要同步改变」只读定位根因并先行完成需求与设计闭环（[BUG-068](PRD/BUG-068-会话阅读列拖宽下方会话框未同步改变.md)／[STORY-124 AC-BUG068-01～05](Plan/Story/STORY-124-AI会话布局与过程呈现优化.md#bug-068会话记录页面拖动宽度时下方会话框同步改变2026-12-28仅需求设计)／[LLD-CR182 §1.3](LLD/LLD-CR182-AI会话区变更入口与底部布局稳定.md#13-bug-068拖动阅读列宽度时下方会话框同步改变2026-12-28仅需求与设计)，唯一归属 `FEAT-010`，DB 不适用）：① 正式软件 `composer-hat.css` 的 `.chat-panel .chat-composer-wrap:has(.chat-workspace)`（特异性 `0,3,0`）固定了 `max-width: 860px; padding-inline: 24px; align-self: center;`，覆盖了 `chat-reading-column.css` 的 `--chat-col-l/--chat-col-r`，导致拖动上方会话记录阅读列时下方会话框（含工作区/分支顶栏、输入卡片、队列/任务/审批条与底部统计槽）完全不动，且初始宽屏下也与上方 `780px` 阅读列错位 `16px`；② `ChatPanel.tsx` 草稿态与 `MessageList.tsx` 零消息空会话未挂载 `<ReadingColumnHandles />`；③ 列宽缩放引发原生纵向滚动条出现/消失时需即时重测 `--chat-scroll-gutter`。已升级可操作设计 [UI-CR182-v1.3](UI/文档/UI-CR182-AI会话变更入口与底部布局稳定.md#5-bug-068-增量阅读列拖动与下方会话框同步改变ui-cr182-v132026-12-28仅需求与设计)（唯一入口 [仿真原型UI.html?design=chat-composer-cr182](UI/仿真原型UI.html?design=chat-composer-cr182)），执行 `node scripts/verify-cr182-design.mjs` **37/37 通过、0 页面异常、7 图**（[REPORT-BUG068-设计验证](Test/REPORT-BUG068-设计验证.md)）。**本轮严格遵守默认工作边界，未修改正式软件源码、配置、依赖或构建产物；待用户确认设计并明确授权编码后修复正式软件。**

> **2026-12-28 · CR-210 新会话临时列表项、消息框全项目只读项目标识与空会话欢迎态（已授权编码并实现 · 隔离软件验证 25/25 + CR-200 回归 35/35、0 异常 · 待验收；未打包、未发布）**：按用户三点诉求、三项口径确认、移除快捷提示卡片修订（UI-CR210-v1.1）与「授权编码」指令，完成 [CR-210](PRD/CR-210-新会话临时项项目标识与空会话欢迎态.md) 正式前端落地（[WP-CR210](LLD/WP-CR210-新会话临时项项目标识与欢迎态工作包.md)）：① 工作区树（`WorkspaceHome.tsx`/`workspace.css`）与项目 AI 工作台/侧栏历史（`HistoryBody.tsx`/`Workbench.tsx`/`ChatPanel.tsx`/`chat.css`）在草稿态置顶之后非置顶第一即时渲染选中临时「新会话」行（轻草稿标、无灰点、无行菜单、不落库、不计数、搜索不插入、切走消失、首发原地转正式会话），同步修复跨项目新建冷挂载首帧假 `idle` 竞态与窄屏新建自动切会话视图；② 输入框顶栏（`ComposerHat.tsx`/`composer-hat.css`/`ChatPanel.tsx`/`App.tsx`/`WorkspaceHome.tsx`）全项目显示只读项目标识（编码 Git 紧邻「本地 / 工作树」，默认/办公/非 Git 同样渲染，超长单行省略、悬浮看路径）；③ 未开始会话区（新增 `ChatWelcome.tsx`，复用至 `ChatPanel.tsx` 与 `MessageList.tsx`）保持底部输入固定，中间居中展示青绿帆船轻标识 + 本地时段问候 + 单行项目上下文（恢复草稿附轻徽标）+ `/ @` 轻提示（无快捷提示卡片）。验证：`npx tsc --noEmit && npm run build` 通过（26.43s）、`node scripts/verify-cr210-software.mjs` **25/25、0 异常、9 图**、`node scripts/verify-cr200-software.mjs` **35/35、0 异常**、设计验证 **29/29、10 图**，已完成浅/深与窄屏设计/软件对照及 `UI-SCROLL-001` 真实滚轮三态验证（[REPORT-CR210-软件实现验证](Test/REPORT-CR210-软件实现验证.md)）。后端/DB 未改；真实 Tauri/WebView2、真实 SQLite 与用户验收未执行；未打包、未发布、未替换便携版。

> **2026-12-28 16:05 便携版已按当前工作区（v0.0.18 含 CR-207／CR-208／CR-209 等改动）重建并替换**：按用户指令「打包替换 D:\devlop\NestCraft_portable」，以当前工作区（HEAD `336b822` + 未提交改动 71 项，含 CR-209 默认项目与办公项目草稿修复、CR-208 逆向特性评分节点与需求树评分标记、CR-207 逆向需求统一格式等）执行 `npx tauri build --no-bundle`（exit 0，1086.3 秒）并替换 `D:\devlop\NestCraft_portable\NestCraft.exe`：168,345,600 字节、版本 0.0.18、SHA-256 `3E495661…2FA2D3B5`；被替换的 12 月 26 日 21:08 版 0.0.17（168,032,768 字节、`15BE7425…754781`）完整备份于 `D:\devlop\NestCraft_portable_backups\20261228-153559-481`。候选与替换后 exe 隔离 MCP 冒烟均 7/7 通过（initialize 版本 0.0.18、73 工具、无 stderr、退出码 0）；`data` 清单前后条目 239,057／文件 164,708／字节 13,644,271,469 及哈希 `C2E49EA4…912679` 完全一致，逐行 diff 0 条；旁置项仅 `NestCraft.exe` 变化，无暂存残留。本次按打包维护处理，未自动启动应用，不声称全量验收或功能／视觉通过。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261228-1545-便携版0.0.18当前工作区构建与替换.md)。

> **2026-12-28 · CR-209 默认项目与办公项目纳入未发送新会话草稿（确认修复并授权编码 · 已实现 · 隔离软件验证 35/35、0 页面异常、8 图 · 待验收；未打包、未发布）**：用户反馈工作区多次点击创建仍出现多个新会话；只读核查便携版 v0.0.17 数据库确认 2026-12-28 10:21 在 `default`（2 条）与 `proj-demo-brand`（2 条，`type=work`）产生 4 条 0 消息空「新会话」，根因是 `ChatPanel.ordinaryProjectDraft` 排除 `props.office`，CR-201 默认项目为 `type=work`、工作区将 `work` 传 `office=true`，这些项目点击「新会话」仍走旧 `createSession` 立即落库。用户回复「确认修复」后修订 [CR-209](PRD/CR-209-默认项目与办公项目纳入新会话草稿.md)／[STORY-021 AC-CR209-01～06](Plan/Story/STORY-021-多会话历史与后台任务.md#cr-209默认项目与办公项目纳入未发送新会话草稿2026-12-28确认修复)／[STORY-251 CR-209](Plan/Story/STORY-251-工作区多项目会话树.md#cr-209默认项目与办公项目纳入未发送新会话草稿2026-12-28确认修复)／[UI-CR200 补充](UI/文档/UI-CR200-新会话草稿与列表排序设计.md)（视觉与 hash 不变）／[LLD-CR200 §7](LLD/LLD-CR200-新会话草稿与列表排序实现方案.md#7-cr-209-增量默认项目与办公项目纳入草稿生命周期2026-12-28)／[DB-CR200 §6](DB/DB-CR200-项目新会话草稿数据设计.md#6-cr-209-增量适用范围与残余空白清理2026-12-28)：`ChatPanel.tsx` 草稿资格移除 `!props.office`，`WorkspaceHome.tsx` 修复跨项目草稿/新建切换选中与控制器竞态（显式目标会话守卫、`handleController` 项目身份守卫与 `controllerLiveRef`），`chat_cr200.rs` 迁移标记升级 `migration.cr200.v2`（v1 已完成仍清理默认/办公项目残余空白，先备份校验、幂等、可恢复），`chat_cr200_tests.rs` 更新/新增用例，`scripts/cr200-harness/mock-ipc.js` 与 `verify-cr200-software.mjs` 新增默认/办公项目夹具与 12 项断言及 4 图。验证：`npx tsc --noEmit` 通过、`npm run build` 通过（52.21s）、`cargo check --lib --offline` 通过、`node scripts/verify-cr200-software.mjs` **35/35、0 页面错误、8 图**（`2026-12-28T06:16:39.809Z`，[结果 JSON](Test/cr200-software-results.json)）；`cargo test --lib cr200_tests --offline` 因本机链接/启动 900s 超时未运行（仅编译检查通过）；真实 Tauri/WebView2、真实 SQLite 迁移/备份、真实发送与用户验收未执行；未打包/发布/替换便携版。见 [验证报告](Test/REPORT-CR209-默认项目办公项目草稿修复验证.md)。

> **2026-12-28 · CR-208 逆向特性评分节点与需求树评分标记（已授权编码并实现 · 隔离验证通过 · 待验收）**：用户「授权编码」后按 FEAT-005 → FEAT-031 → FEAT-003 三个独立执行会话落地：`reverse_score.rs`（`requirement_reverse_origin`/`requirement_reverse_score` 两表、`compose_total`、`reverse_requirement_score_upsert`/`reverse_requirement_scores_list`、来源台账接入自动对账与登记回执）、reverse@7（14 节点，join→score→end，`required:false`/`nonBlocking:true`）与 `runtime.rs` 非阻断评分节点、需求树/导图 Feature 评分标记与详情评分块（只读、无写入口）。验证：模板 7/7、软件组件隔离 **59/59、0 页面错误、20 图**、CR-189 36/36、`tsc`/`npm run build`/`cargo check --offline --lib`/`--lib --tests` exit 0；Rust 定向单测因本机 `0xC0000139` 未运行；真实桌面/DB/模型与用户验收未执行；遗留 D-208-02「已确认」附加标、D-208-04 导图紧凑标记设计稿缺口。见[CR-208](PRD/CR-208-逆向特性评分节点与需求树评分标记.md)／[软件实现验证](Test/REPORT-CR208-软件实现验证.md)／[设计验证](Test/REPORT-CR208-设计验证.md)。

> **2026-12-28 · CR-207 模板增量：生成文档去掉「验证结果」节，DB 模型正文强制字段表格（已改正式源码，定向测试未运行）**：按用户指令，逆向自动落盘的 Epic／Feature／Story 新文档不再生成固定 `## 验证结果` 节（「相关文档」经确认全部保留，仍为 Feature—模型挂接锚点）；DB 模型正文必须为 Markdown 字段表格，表头固定 `| 序号 | 字段名 | 中文名 | 类型 | 是否必填 | 备注 |`（每实体一表），宿主按表头强校验，缺表格或表头不一致阻断写入。实现见 [CR-207 变更记录](PRD/CR-207-逆向需求统一格式与逻辑设计.md#7-变更记录)：`reverse_reconcile_store.rs`／`reverse_template.rs`／`templates.ts`。`cargo check --lib --offline` 通过；定向 `cargo test --lib cr207_ --offline` 本机编译运行超时未完成（历史 0xC0000139／0xC0000006 阻断），真实模型运行未验证；已保存流程与既有产物不重写，未打包替换便携版。同日按用户追加指令：手动新建史诗／特性／用户故事时正文默认预填同构骨架（仅各节填写说明、无示例数据），`npx tsc --noEmit` 通过。

> **2026-12-28 · CR-208 逆向特性评分节点与需求树评分标记（仅需求与设计，未授权编码）**：按用户提议「增加一个评分节点，不阻断；需求树对 AI 逆向出来的特性标记评分」登记 [CR-208](PRD/CR-208-逆向特性评分节点与需求树评分标记.md)／[STORY-142 AC-41～45](Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr208)／[STORY-170 AC-60～63](Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr208)／[STORY-010 AC-51～55](Plan/Story/STORY-010-需求树与详细文档预览.md#cr208)。问答确认：评分与来源标记存 DB 台账（[DB-CR208](DB/DB-CR208-逆向特性评分台账数据设计.md)）、需求树只读展示（[UI-CR208-v1](UI/文档/UI-CR208-需求树逆向特性评分标记设计.md)／唯一入口 [仿真原型UI.html?design=requirement-score-cr208](UI/仿真原型UI.html?design=requirement-score-cr208)），仅 Feature 层级；reverse@7 新增非阻断评分节点，评分 `round(0.4×可证性+0.3×覆盖+0.3×语义)` 仅作观测，**不作覆盖/采纳/删除/验收授权**。设计验证 `node scripts/verify-cr208-design.mjs` **24/24、0 页面异常、8 图**（[REPORT-CR208-设计验证](Test/REPORT-CR208-设计验证.md)）。本轮仅需求与设计稿；正式软件、模板与数据库未修改。

> **2026-12-26 · v0.0.18 发布集成（本地检查通过，远端 CI／构建待执行）**：按用户指令将五处版本从 0.0.17 同步至 0.0.18，收录当前工作区正式成果；本地 `npm run build`、`cargo check --offline --locked --all-targets` 与 npm 锁文件 dry-run 通过。先推送 main 并确认同 SHA CI 成功，再推 `v0.0.18` 标签触发 Windows x64 免安装构建。未替换本机便携程序；CR-207 测试、真实模型与完整视觉等既有未验证项仍保持未验证。见[发布集成记录](LLD/LLD-CR046-右上角软件更新入口实现.md#v0018-发布集成2026-12-26)。

> **CR-207 · 逆向需求统一格式与 Story 逻辑设计（授权编码，不替换便携版）**：已记录 [标准与授权](PRD/CR-207-逆向需求统一格式与逻辑设计.md)／[Story AC-36～40](Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr207)／[方案](LLD/LLD-CR192-逆向模板补全设计资料实现方案.md#cr207)／[正文设计](UI/文档/UI-CR207-逆向需求标准正文.md)。标准名称分别为简短业务目标、完整能力、动作＋业务对象；Story逻辑设计含输入、输出、计算与规则、处理流程、分支异常、精度边界；新正文去源码证据，内部核验保留。已修改实际v6事实→合成→对账落盘路径及DB稳定编号/显式Feature挂接；现有broker等产物不删除不重写。类型与模板/模型解析回归已执行；Rust定向测试程序编译被本机 `0xC0000006 STATUS_IN_PAGE_ERROR` 阻断，测试未启动；完整软件视觉与真实模型未验证，不宣称验收通过。纳入v0.0.18发布提交，未替换便携版。最终正式库及测试类型检查exit0；[实际验证与未验范围](Test/REPORT-CR207-逆向需求标准化验证.md)。

> **2026-12-26 21:10 便携版已按当前工作区（含 BUG-066 Claude stdin 竞态修复）重建并替换**：按用户指令「打包替换」，以当前工作区（HEAD `a941d96` + 未提交改动 38 项，新增 `chat.rs`／`orchestration/runtime.rs` 的 BUG-066 修复等）执行 `npx tauri build --no-bundle`（exit 0，684.2 秒）并替换 `NestCraft.exe`：168,032,768 字节、版本 0.0.17、SHA-256 `15BE7425…754781`；被替换的 13:44 版 0.0.17（`0DEE499B…C4E83D`）完整备份于 `D:\devlop\NestCraft_portable_backups\20261226-205635-609`。候选与替换后 exe 隔离 MCP 冒烟均 7/7 通过；`data` 清单前后条目／文件／字节及哈希完全一致（0 行差异）。BUG-066 的真实界面「从失败节点续跑」复跑与用户验收未执行；未自动启动应用。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261226-2100-便携版含BUG066构建与替换.md)。

> **2026-12-26 · BUG-066 Claude 节点 stdin 竞态导致 PRD/LLD 随机失败（已定位并修复源码 · `cargo check` 通过 · 未重新打包便携版）**：用户反馈 flow `flow-58e8a2776c3e45ddb4bcb7fffb9a1bad` 重试仍报错。运行记录显示 `prd`／`lld` 三次尝试均在 5～6 秒以 `cli_exit_code=1` 失败且 0 token；隔离复现确认 Claude Code 2.1.357 在 Windows 读 stdin 管道存在竞态（约 3 秒后 `no stdin data received … Input must be provided` 退出 1），最小提示词也复发，与提示词内容无关；原 stderr 被折叠成通用 `exec_failed`。已改 `src-tauri/src/commands/chat.rs`（`CliLaunch` 增 `prompt_arg`，claude 用 `-p <prompt>` 传参并优先原生 `claude.exe` 规避 `.cmd` 8191 字符限制）与 `orchestration/runtime.rs`（非评审 claude 提示词 ≤28000 字符走参数、超长与评审保持 stdin）；`claude.exe -p` 隔离实测 5/5 成功。详见 [BUG-066](PRD/BUG-066-Claude节点提示词stdin竞态.md)／[验证报告](Test/REPORT-BUG066-节点CLI-stdin竞态定位与修复.md)。需重建替换便携版后在运行详情点「从失败节点续跑」；真实桌面复跑与用户验收未执行。

> **2026-12-26 13:44 便携版已按当前工作区（含 CR-187 模型关联修复）重建并替换**：按用户指令「打包替换 D:\devlop\NestCraft_portable」，以当前工作区（HEAD `a941d96` + 未提交改动 35 项，含 `requirementModels.ts`／`requirementMindmap.ts`／`RequirementMindmapPane.tsx` 模型关联解析修复及 CR-196／CR-206 等既有改动）执行 `npx tauri build --no-bundle`（exit 0，1072.7 秒）并替换 `NestCraft.exe`：167,941,632 字节、版本 0.0.17、SHA-256 `0DEE499B…C4E83D`；被替换的 11:38 版 0.0.17（`1608CEEF…7C83D8`）完整备份于 `D:\devlop\NestCraft_portable_backups\20261226-132431-356`。候选与替换后 exe 隔离 MCP 冒烟均 7/7 通过；`data` 清单前后条目／文件／字节一致，逐行 diff 仅 1 个目录条目约 3 毫秒时间差、0 个文件条目差异。真实桌面里打开导图核对模型灯笼与用户验收未执行；未自动启动应用。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261226-1325-便携版含模型关联修复构建与替换.md)。

> **2026-12-26 · CR-187 模型关联解析修复（用户指令「修复一下」后已实现 · 单元/回归通过 · 未重新打包便携版）**：用户反馈导图中模型没有挂在特性下。核实与反复执行流程无关，根因在只读解析：`declaredModelIds` 剥掉了 Markdown 链接目标，而本仓 Feature 多数把模型写成 `[DB](../../DB/DB-xxx.md)`；另有标题无冒号导致编号退化、同编号多文档互相覆盖、文件名与标题编号不一致三处缺口。已改 `requirementModels.ts`／`requirementMindmap.ts`／`RequirementMindmapPane.tsx`（链接目标编号算显式登记、标题支持空白/顿号/斜杠分隔、文件名编号作别名、重名编号 `编号#序号` 多文档各自悬挂），同步 PRD／STORY-010 AC-49／LLD §3.6／[修复报告](Test/REPORT-CR187-模型关联解析修复.md)。`tsc`、`npm run build` 通过；新增 `verify-requirement-model-links` 8/8，`verify-bug023-models` 6/6、`verify-cr066-project-root` 45/45、`verify-cr189-software` 36/36；本仓真实 docs 模拟 28 Feature／59 条灯笼／32 模型（修复前 13／14／10），未关联 55→33。真实桌面与用户验收未执行，便携版 exe 仍为 11:38 构建、不含本次修复。

> **2026-12-26 11:43 便携版已按当前工作区重建并替换**：按用户指令「打包替换 D:\devlop\NestCraft_portable」，以当前工作区（HEAD `a941d96` + 未提交改动 27 项，含编排 engine/run/scheduler、`App.tsx`、`workbench.css`、CR-196／CR-206 文档、cr205／cr206 测试等）执行 `npx tauri build --no-bundle`（exit 0，884.3 秒）并替换 `D:\devlop\NestCraft_portable\NestCraft.exe`：167,941,632 字节、版本 0.0.17、SHA-256 `1608CEEF…7C83D8`；被替换的上一版 0.0.17（08:05 构建，167,268,480 字节、`853BC75B…CB6F00`）完整备份于 `D:\devlop\NestCraft_portable_backups\20261226-112331-962`。候选与替换后 exe 的隔离 MCP 冒烟均 7/7 通过（initialize 版本 0.0.17、73 工具）；`data` 清单（序数排序）前后条目／文件／字节一致，逐行 diff 仅 3 个目录条目修改时间差约 3 毫秒、0 个文件条目差异（未做字节级校验）。本次按打包维护处理，未自动启动应用，不声称全量验收或功能／视觉通过。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261226-1125-便携版当前工作区构建与替换.md)。

> **2026-12-25 · v0.0.17 发布集成（CI 与 Windows 免安装构建均通过）**：按用户指令「版本号+1，提交代码到 github,需要通过 ci 检测，并触发构建」，五处版本从 0.0.16 同步至 0.0.17，收录当前正式成果及其需求／设计／方案／验证脚本，排除本地临时文件、参考资料与忽略证据。本地 `npm run build`、`cargo check --offline --locked --all-targets` 通过；修复 CR-201 测试夹具后 GitHub CI `51811659651` success（4194 passed／0 failed／102 ignored／33 filtered out），标签 `v0.0.17` 触发的 Windows Release `51820926626` success，四项免安装资产已发布。未替换本机便携程序，不改变既有功能待验收结论。见 [发布集成记录](LLD/LLD-CR046-右上角软件更新入口实现.md#v0017-发布集成2026-12-25)。

> **2026-12-25 · CR-205 AI 侧栏与工作区图标重绘（已授权编码并替换三处引用 · `tsc` 通过 · 未打包）**：图 1 → `aiSidebar`（项目页顶栏 AI 侧栏开关），图 2 → `workspace`（主菜单工作区与工作区页头）。sprite 与 `ICON_NAMES` 已增加这两枚符号；`aiBot`／`briefcase` 其它用途保留。设计入口 [仿真原型UI.html?design=icons-cr205](UI/仿真原型UI.html?design=icons-cr205)。详见 [CR-205](PRD/CR-205-AI侧栏与工作区图标重绘.md)。重启应用后可见；未重建便携版。

> **2026-12-25 · BUG-065 全局下拉被数据库搜索增强劫持与浮层样式失配（用户授权修复正式软件后已实现 · 隔离验证 12/12、CR-199 回归 15/15、0 页面异常 · 待真实桌面与用户验收；未发布、未替换便携版）**：用户先贴编排执行节点模型下拉截图并反馈「下拉框样式混乱」，随后确认「所有的下拉框都变成了这样，需要看是怎么导致的，整体修复」并选择「授权修复正式软件（推荐）」。根因：`src/dbkit/mount.ts` 调用 `installSearchableSelects()`／`installSearchableInputs()` 未传作用域而默认 `document`，`SearchableSelect` 以 `root.contains(target)` 接管全应用所有 `<select>`／`input[list]`；浮层追加到 `doc.body`（在 `.dbkit-root` 外），`searchable-select.css` 全部 `.dbkit-root` 限定规则不命中，只剩浏览器 `[popover]` 默认黑框、`<ul>` 圆点与裸搜索框；`dispose()` 未释放监听器。修复：`mount.ts`／`main.ts` 以 `.dbkit-root` 显式作用域安装并保存/释放清理句柄；`SearchableSelect.ts`／`SearchableInput.ts` 的 `root` 改为必填，浮层优先所属对话框、否则挂 `scopeRoot`／最近 `.dbkit-root`／`body`，`MutationObserver` 只观察 `root`；不改宿主全局样式、编排源码、dbkit 业务逻辑、Rust、数据库或依赖。验证：`node scripts/verify-bug065-software.mjs`（真实 `mountDbkit` + 真实 `NodeInspector` 同页，合成 dbkit IPC）**12/12 通过、0 页面异常**（2 图）；`node scripts/verify-cr199-software.mjs` **15/15 通过、0 页面异常**；`npx tsc --noEmit`、`npm run build` 通过。详见 [BUG-065](PRD/BUG-065-数据库搜索增强全局劫持所有下拉框.md)／[REPORT-BUG065](Test/REPORT-BUG065-软件实现验证.md)／[工作包](LLD/WP-BUG065-FEAT070-全局下拉作用域修复工作包.md)／[LLD §30](LLD/LLD-CR184-数据库管理实现方案.md)。**真实 Tauri／WebView2 桌面整窗、真实数据库连接/查询与用户验收未执行；未发布、未替换便携版、未提交。**

> **2026-12-25 · CR-201 工作区默认项目、模型检测单题重试、模型路由默认折叠与默认路由进入选择器（已授权编码并实现 · 隔离软件验证 FEAT-021 29/29、11 图；FEAT-014 86/86、0 页面异常、41 图 · 待验收；未发布/未打包）**：按用户三点指令完成需求 [CR-201](PRD/CR-201-工作区默认项目与模型交互调整.md)（AC-CR201-01～18）、[STORY-251](Plan/Story/STORY-251-工作区多项目会话树.md#cr-201默认项目2026-12-25仅需求设计)／[STORY-247](Plan/Story/STORY-247-模型检测三题整数指纹重设计.md#cr-201提示行移除与单题重试2026-12-25仅需求设计)／[STORY-128](Plan/Story/STORY-128-模型路由组与上下文保持.md#cr-201模型路由默认折叠与默认路由进入选择器2026-12-25仅需求设计) 增量、[LLD-CR201](LLD/LLD-CR201-默认项目与模型交互实现方案.md)／[DB-CR201](DB/DB-CR201-工作区默认项目数据设计.md) 与四份可操作设计：① 工作区 [UI-CR196-v1.5 §16](UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)（系统固定「默认项目」置顶、不在项目管理显示、仅「+ 新建会话」、与普通项目间距 12px、头部计数含默认项目；文件存入新存储分类 `data/default-project/`）；② 模型检测 [UI-CR193-v5](UI/文档/UI-CR193-模型检测三题指纹重设计.md)（移除检测目标卡底部常规状态提示行、保留配置读取失败告警；正常态 100/180·130/226/522、错误态 122/544；点击重试只重试该失败题同题面，其他两题不变；分布异常仅换该题重测）；③ 模型路由 [UI-CR174-v4](UI/文档/UI-CR174-模型路由精简与Auto默认组设计.md)（Auto 与自定义组默认全部折叠，圆角卡/状态徽标/可点主区/箭头/开关对齐供应商标识）与 [UI-CR201-v1](UI/文档/UI-CR201-模型选择器默认路由设计.md)（模型选择器始终列出「路由组」，首项为默认 `Auto`：可用/待配置模型/已停用/不适用当前 CLI 四态与顶部说明）。唯一原型入口分别 `?design=workspace-cr196`、`?design=probe-cr193`（新增 `scene=one-failed`）、`?design=model-routing-cr174`、`?design=model-picker-cr201`。设计验证 `node scripts/verify-cr201-design.mjs` **70/70、0 页面异常、29 图**。**用户 2026-12-25 回复「授权编码」后已按 FEAT 分两个独立执行会话实现：FEAT-021（后端 `default-project` 分类/固定 `project` 行/ensure/命令/守卫、工作区默认项目与归档映射）隔离软件验证 29/29、11 图；FEAT-014（检测单题重试/状态行移除、路由默认折叠、选择器默认 Auto 四态与只读 auto status）隔离软件验证 86/86、0 页面异常、41 图；`npx tsc --noEmit` 最终通过、`cargo check --lib --offline`、`cargo test --lib --offline --no-run` 通过；Rust 单测实际运行与最终 `npm run build` 未执行（收口指示「不要编译测试」）**。证据：[设计验证](Test/REPORT-CR201-设计验证.md)／[工作区软件验证](Test/REPORT-CR201-工作区软件实现验证.md)／[模型软件验证](Test/REPORT-CR201-模型软件实现验证.md)／[集成记录](Test/REPORT-CR201-软件实现集成记录.md)。**状态：已实现 · 隔离验证通过 · 待验收；未 commit/push、未打包或替换便携版；真实桌面、SQLite/目录迁移、真实 ChatPanel/供应商/路由网关、逐像素视觉与用户验收未执行；已知文案/展示差异见报告遗留。**

> **2026-12-25 · CR-202 已读会话不显示灰点，仅未读显示状态点（已授权编码并实现 · 设计验证 21/21、软件隔离验证 22/22（同批 CR-200，CR-202 相关 10 项）· 待验收；未打包、未发布）**：用户指令「授权编码，有个地方需要调整，已读的会话前面不要出现灰色的小圆点，只有未读的会话才需要」。新增 [CR-202](PRD/CR-202-已读会话不显示灰点仅未读显示状态点.md)／[STORY-251 AC-CR202-01～04](Plan/Story/STORY-251-工作区多项目会话树.md#cr-202已读不显示灰点仅未读显示状态点2026-12-25)／[UI-CR202-v1](UI/文档/UI-CR202-未读状态点设计.md)，并登记 [UI-CR196-v1.6 §17](UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)。规则：工作区树与项目 AI 工作台历史统一——运行中显示旋转标记（role=status）；未读显示绿/红/橙状态点（role=img、aria-label/title 可读）；已读不渲染可见状态点（无灰点）；选中仅背景高亮，进入会话清空 unread 后点消失。先更新 `docs/UI/workspace-cr196/` 原型并设计验证 `node scripts/verify-cr202-design.mjs` **21/21、0 页面异常、5 图**（[REPORT-CR202-设计验证](Test/REPORT-CR202-设计验证.md)），再改正式前端：`WorkspaceHome.tsx` 仅 running/unread 渲染 `.ws-mk`（已读不渲染；未读 dot-good/dot-bad/dot-warn）、`workspace.css` 增加语义色并移除默认灰点依赖；`HistoryBody.tsx` 已符合规则未改。隔离软件 `node scripts/verify-cr200-software.mjs` **22/22、0 页面异常**（[REPORT-CR202-软件验证](Test/REPORT-CR202-软件验证.md)／[cr200-software-results.json](Test/cr200-software-results.json)）。真实 Tauri/WebView2、真实未读写入/清除与用户验收未执行；未打包/未发布/未提交。

> **2026-12-25 · CR-200 未发送新会话草稿与列表置顶（已授权编码并实现 · 设计验证 54/54、软件隔离验证 22/22（含 CR-202）· 待验收；未打包、未发布）**：用户要求「ai创建新会话，如果没有发送消息产生任务，用户点击去了其他地方，这个会话不要保留。但是注意，如果输入了消息，再次创建这个项目的新会话是，这个消息还要再输入框中。新会话永远再消息列表第一个」。三项问答确认：① 未发送新会话（含已输入文字）均不进入历史、按项目保留草稿；② 置顶会话仍在前，新会话排非置顶第一；③ 升级前旧空白新会话自动清理（迁移前备份、不可逆需另行确认）。新增 [CR-200](PRD/CR-200-未发送新会话草稿生命周期与列表排序.md)／[STORY-021 CR-200 AC-01～10](Plan/Story/STORY-021-多会话历史与后台任务.md#cr-200未发送新会话草稿与列表置顶2026-12-25仅需求设计)／[UI-CR200-v1](UI/文档/UI-CR200-新会话草稿与列表排序设计.md)／[LLD-CR200](LLD/LLD-CR200-新会话草稿与列表排序实现方案.md)／[DB-CR200](DB/DB-CR200-项目新会话草稿数据设计.md) 与可操作原型 `docs/UI/chat-draft-cr200/`（唯一入口 [仿真原型UI.html?design=chat-draft-cr200](UI/仿真原型UI.html?design=chat-draft-cr200)）；设计验证 `node scripts/verify-cr200-design.mjs` **54/54 通过、0 页面异常、14 图**（[REPORT-CR200-设计验证](Test/REPORT-CR200-设计验证.md)／[cr200-design-results.json](Test/cr200-design-results.json)）。目标：普通项目新会话进入项目草稿态（不写 `session` 表、不显示历史/工作区树行、不计数）；空白草稿离开/重启丢弃；有内容草稿（正文/引用/附件/运行配置）按项目持久化并在再次新建时恢复、跨入口共享/跨项目隔离/重启恢复；首条消息发送持久化后才创建正式会话并排在置顶之后非置顶第一，计数 +1、草稿清除；旧空白/旧带草稿未发送会话迁移先备份再自动清理/迁移，幂等、失败中止、可按备份恢复。**2026-12-25 用户回复「授权编码…」后已实现**：后端 `src-tauri/src/commands/chat_cr200.rs`（草稿读写/清除、提升事务/CAS、旧空白/带草稿迁移备份与恢复）及命令注册、`db.rs` 桌面初始化调用迁移、`chat.rs` 移除旧普通项目空白复用；前端 `ChatPanel.tsx`（项目草稿态/正文/引用/附件/运行配置恢复/发送提升/**草稿不落历史**）、`api/index.ts`、`WorkspaceHome.tsx`（树不新增草稿行/不计数/不选中、提升后同步并排非置顶第一）；隔离软件 `node scripts/verify-cr200-software.mjs` **22/22、0 页面异常**（[REPORT-CR200-软件实现验证](Test/REPORT-CR200-软件实现验证.md)／[cr200-software-results.json](Test/cr200-software-results.json)）；`npx tsc --noEmit` 通过；后端 `cargo check --lib --offline` 通过，`NESTCRAFT_TEST_MANIFEST=1 cargo test --lib cr200_tests --offline` 首轮运行 10 项 9 通过、1 失败（并发提升用例夹具先 `VACUUM INTO` 后存草稿，已修正顺序，按用户「不再编译」收口指示未复跑）。真实 Tauri/WebView2、真实 SQLite 迁移/备份、真实模型发送与用户验收未执行；未打包/未发布/未提交，待用户验收。

> **2026-12-25 · CR-199 数据源以顶部对象标签页打开（已授权按设计编码实现 · 设计验证 29/29 · 软件隔离验证 15/15 · 待真实桌面与用户验收；未发布、未替换便携版）**：用户反馈「现在数据库管理，打开数据源后，没有跟项目管理/服务管理一样，打开一个标签页，而是直接在原地打开的，需要调整」。只读核查：宿主顶栏与 `src/store/app.tsx`、`src/App.tsx` 已有对象标签与 `database:<sourceId>` 路由支持，但 `DbKitPage` 不向宿主发起打开，dbkit `enterSource()` 只在同一实例内原地切换，故点卡片仍停留首页、无对象标签、不能保留多个数据源工作区。已登记 [CR-199](PRD/CR-199-数据源以对象标签页打开.md)／[STORY-242 AC-STORY-242-11](Plan/Story/STORY-242-数据库数据源管理与连接.md#验收标准)／[UI-CR184-v30](UI/文档/UI-CR184-数据库管理工作区设计.md#ui-cr184-v30数据源卡片以顶部对象标签页打开cr-1992026-12-25仅需求与设计) 与可操作原型 `docs/UI/database-cr184/v30/index.html`（SHA-256 `6D4F621007613D19331EDB94313AF5C2DC9832858FE5C8F4128A63237C0E0B43`；唯一入口 `仿真原型UI.html?design=database-cr184`，v29 历史入口 `?design=database-cr184-v29`），设计验证 `node scripts/verify-cr199-design.mjs` **29/29 通过、0 页面异常、10 图**（[REPORT-CR199-设计验证](Test/REPORT-CR199-设计验证.md)／[results.json](Test/screenshots/cr199-design/results.json)）。用户选择「**授权按设计编码实现**」「**移除返回按钮**」「**沿用现有确认框并断开连接**」后：原型先移除「← 数据源管理」返回按钮并复验 29/29；正式实现落于 `src/App.tsx`（`database` 路由 manager+onOpenSource→`openObject({ page:"database-source", sourceId, sourceName })`、`database-source` 路由 source+sourceId、关闭确认框对 database 标签追加断开数据源说明）、`src/dbkit-mount/DbKitPage.tsx`（`mode`/`sourceId`/`onOpenSource` → `initialSourceId`/`showSourceBack:false`/`onOpenSource`）、`src/dbkit/mount.ts`（透传 `AppMountOptions`）、`src/dbkit/core/App.ts`（`initialSourceId` 直接进入单源模式并复用 `enterSource` 自动选中展开、`showSourceBack:false` 不插入返回按钮、卡片点击 `openSourceFromManager` 回调宿主否则原地回退）；首页保持数据源管理卡片页，重复点击复用标签，多数据源独立实例切换仅隐藏不销毁，关闭/保活/LRU 与 `databaseSourceDisconnect` 复用 `src/store/app.tsx` 既有实现（本次未改 store/api/Rust/DB）。`npx tsc --noEmit`、`npm run build` 通过；`node scripts/verify-cr199-software.mjs`（esbuild 真实 App/DbKitPage/dbkit + 真实 CSS + 合成 IPC/合成数据源）**15/15 通过、0 页面异常、9 图**（[REPORT-CR199-软件实现验证](Test/REPORT-CR199-软件实现验证.md)／[results.json](Test/screenshots/cr199-software/results.json)／[工作包](LLD/WP-CR199-FEAT070-数据源对象标签页打开工作包.md)）。**真实 Tauri／WebView2 桌面整窗、真实数据库连接/查询、真实 `databaseSourceDisconnect` 断连、真实关闭守卫/保活回收、软件成对视觉与用户验收未执行；数据源改名后已开标签标题不自动刷新、数据源删除后沿用现有错误提示路径，列为遗留项；未发布、未替换便携版。**

> **2026-12-25 13:55 便携版已按当前工作区重建并替换**：按用户指令「打包替换 D:\devlop\NestCraft_portable」，以当前工作区（HEAD `a19c8b1` + 未提交改动 112 项，含 CR-196～198、CR-182 v1.2、CR-189～195、BUG-063 等）执行 `npx tauri build --no-bundle`（exit 0，约 889.8 秒）并替换 `D:\devlop\NestCraft_portable\NestCraft.exe`：167,488,000 字节、版本 0.0.16、SHA-256 `CCAD6841…E5DF33D4`；被替换的上一版 0.0.15（167,112,704 字节、`274EF8FE…A24904E2E`）完整备份于 `D:\devlop\NestCraft_portable_backups\20261225-133345-668`。候选与替换后 exe 的隔离 MCP 冒烟均 7/7 通过（initialize 版本 0.0.16、73 工具）；`data` 条目／文件／字节总量前后一致，清单哈希因临时脚本排序疑似不稳定而前后不同（重扫一致，未逐字节校验），见证据说明；替换中一次 `File.Replace` 参数顺序失误导致目标短暂缺失约 42 秒并已恢复。本次按打包维护处理，未自动启动应用，不声称全量验收或功能／视觉通过。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261225-1335-便携版当前工作区构建与替换.md)。

> **2026-12-25 · CR-198 首页默认为工作区（已授权编码并实现 · 前端隔离验证通过 · 待验收；未启动、未打包、未发布）**：用户指令「启动平台，首页默认为 工作区」。先登记 [CR-198](PRD/CR-198-首页默认为工作区.md)／[STORY-250 AC-CR198-01～05](Plan/Story/STORY-250-主菜单极窄与普通双形态.md#cr-198首页默认为工作区2026-12-25仅需求设计)／[UI-CR196-v1.4 §15](UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)／[LLD CR-198 增量](LLD/LLD-CR196-主菜单折叠工作区与会话归档实现方案.md)并完成设计验证 `node scripts/verify-cr198-design.mjs` **19/19、0 页面异常、6 图**（[REPORT-CR198-设计验证](Test/REPORT-CR198-设计验证.md)）；用户选择「**仅授权编码，暂不启动**」及默认页口径「**仅冷启动初始页（推荐）**」后已实现：`src/store/app.tsx` 初始 home 路由改为 `{ page: "workspace" }`；`src/App.tsx` `HomeWindow` 初始 `visited` 改为 `["workspace"]`，日程 section 仅在访问过 `workbench` 后挂载。冷启动默认首页为工作区、主菜单唯一活动项「工作区」；不记忆上次页面；顶栏「首页」页签与对象窗口返回、主菜单结构（CR-197 两组 16／2px）、命令面板、工作区内容、后端与 DB 不变。`npx tsc --noEmit`、`npm run build` 通过；新增隔离软件验证 `node scripts/verify-cr198-software.mjs` **18/18、0 页面异常、10 图**（真实 App 组件 + 真实 CSS + mock IPC，ChatPanel 替身）；既有 `node scripts/verify-cr196-software.mjs` 整包回归 **183/183、0 页面异常、109 图**（含主菜单专项 87/87），见 [REPORT-CR198-软件实现验证](Test/REPORT-CR198-软件实现验证.md)／[cr198-software-results.json](Test/cr198-software-results.json)。**未启动平台、未重建／替换便携版、未发布、未提交**（在运行便携版仍为 2026-12-24 09:34 既有构建）；真实 Tauri／WebView2 桌面冷启动、真实数据、ChatPanel 真实渲染、完整成对视觉与用户验收未完成。唯一原型 [仿真原型UI.html?design=workspace-cr196](UI/仿真原型UI.html?design=workspace-cr196) 默认场景即工作区（`scene=schedule`／`usage` 仍为显式入口）。

> **2026-12-23 · CR-182 v1.2 摘要文案与增删无底色（FEAT-010／STORY-124，当前工作区源码，验证通过／待验收，未打包）**：用户要求工作区变更改为 `N个文件已更改 +X -N`，增删需颜色标识但不要背景色。已先更新并验证设计 `UI-CR182-v1.2` **23/23**（内容哈希登记在 UI 设计），再同步 `WorkspaceChangesBar.tsx`／`workspace-changes.css`：摘要 `106个文件已更改 +13.1k -23`，摘要和展开文件行的新增仅绿字、删除仅红字，无底色；保留精确数字辅助名称及其它布局／Diff／Worktree／滚动语义。最终前端构建通过；隔离正式组件 **355 passed／0 failed／6 not-applicable、0 异常、170 图**，局部截图核对局部视觉一致；真实 Tauri／WebView2、全量视觉及用户验收未完成，**未重新打包或替换便携版**。[v1.2 验证记录](Test/REPORT-CR182-v12-摘要文案与无底色调整验证.md)／[UI 设计及版本](UI/文档/UI-CR182-AI会话变更入口与底部布局稳定.md)／[方案](LLD/LLD-CR182-AI会话区变更入口与底部布局稳定.md)／[原型入口](UI/仿真原型UI.html?design=chat-composer-cr182)。

> **2026-12-25 · CR-197 主菜单拆分与分组（已实现，待验收）**：复用 FEAT-001／STORY-250，概览拆为「用量统计」「日程」第一组，其余工作区／项目管理／知识库／服务器管理／数据库管理为第二组，组间16px空白、组内2px，普通／极窄保持。采用 [UI-CR196-v1.3](UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)；[范围与授权边界](PRD/CR-196-主菜单折叠工作区与会话归档.md#cr-197概览拆分为用量统计与日程主菜单两组间距2026-12-25仅需求设计)／[Story AC-04～06](Plan/Story/STORY-250-主菜单极窄与普通双形态.md#cr-197主菜单拆分与分组2026-12-25)／[唯一可操作原型](UI/仿真原型UI.html?design=workspace-cr196)／[设计验证](Test/REPORT-CR196-设计验证.md)。设计初版181项通过后用户选择「授权编码实现（推荐）」。已按 UI-CR196-v1.3 + 超矮修订 v1.3.1 调整正式前端，日程仍为默认页，正文复用原有组件。[主菜单专项87项通过、40对截图与5张软件状态](Test/REPORT-CR196-软件实现验证.md)；额外工作区新增项目回归超时，待真实桌面和用户验收。未发布、未替换便携版。
> **2026-12-24 · CR-196 主菜单极窄形态、工作区多项目会话树与会话归档（v1.1／v1.2 均已授权编码并实现 · 待验收；设计验证 146/146、37 图；软件隔离验证 90/90、23 图；待真实桌面/数据库与用户验收；未发布、未替换便携版）**：按用户三点指令新增 [CR-196](PRD/CR-196-主菜单折叠工作区与会话归档.md)／[STORY-250](Plan/Story/STORY-250-主菜单极窄与普通双形态.md)／[STORY-251](Plan/Story/STORY-251-工作区多项目会话树.md)／[STORY-252](Plan/Story/STORY-252-会话删除归档与归档会话页.md)。首轮 UI-CR196-v1（设计 119/119、32 图）；用户反馈「历史记录会话的缩进有问题」「归档会话列表默认不需要看会话记录，只看记录即可，需要可以搜索」后**先修订为 UI-CR196-v1.1**（缩进：状态点=文件夹图标中心=引导线、标题=项目名、查看更多对齐；归档页默认只显示可按标题/项目名搜索的记录列表，正文改为点击记录后按需打开的只读对话框），设计验证 **128/128、0 页面异常**、34 图；随后用户回复「以上修改完成后，授权编码，但是不要重复造轮子，该复用的复用」。**v1.2 第三轮反馈（2026-12-25 用户回复「授权编码」后已实现）**：用户反馈「工作区历史记录的操作按钮悬浮后出现，跟ai工作台的历史记录一样，操作按钮放到...里面，点击后下拉显示，工作台历史记录有的操作工作区也要有。加载很多的蓝色太亮了，换成浅灰色，执行中也不要下面的文字标识。归档会话可以按照项目(下拉框选择)，会话名称关键字搜索。列表默认收起，展开的会话记录也要懒加载，避免数据过多」→ 已先修订 **UI-CR196-v1.2**（工作区会话行改悬浮「…」更多按钮 + `role=menu` 下拉：复制会话 ID／分叉会话／置顶（取消置顶）／重命名／分隔线／归档会话／删除会话，运行中禁用分叉/归档/删除并提示、底部行菜单向上展开；查看更多/加载更多/更多按钮/加载中/运行中旋转标记改中性浅灰，运行中不显示下方文字；归档页项目下拉 + 仅标题关键字搜索、默认全部收起、展开懒加载每批 20 条 + 浅灰加载更多、收起再展开重载、恢复/删除保留展开并重载首批、徽标取归档汇总；AC-CR196-24～29），设计验证 `node scripts/verify-cr196-design.mjs` **146/146、0 页面异常、37 图**；已实现（含 v1.2）：主菜单普通 224px ↔ 极窄 64px（`src/App.tsx`、`workbench.css`，`ui.mainNav.mode` 偏好、旧 PaneToggle 移除、≤960 固定极窄）；工作区（`WorkspaceHome.tsx` + `workspace.css`，左 288px 项目→会话树、默认 5 条 + 运行中第 6 条显示 6 条、选中/搜索命中不折叠、搜索、添加/移除项目 Modal、移除确认含运行中不中断、中间复用真实 `ChatPanel`（意图同步修复跨项目选择竞态）、右侧复用 `ToolHome/FileManager/BrowserPane`）；归档（`session_archive` 表 + 3 条 Rust 命令 + 历史默认排除 + 删除清理；`SettingsArchive.tsx` 默认可搜索记录列表 + 按需只读 `MessageList` 详情 + 恢复/永久删除；工作区归档撤销/删除确认）。`npx tsc --noEmit`、`npm run build`、`cargo check --lib --offline`、`cargo check --lib --tests --offline` 通过；`cargo test --lib cr196_tests --offline` 链接超时，Rust 单测运行时未验；软件隔离 `node scripts/verify-cr196-software.mjs` **60/60、0 页面异常**（17 图；真实 App/WorkspaceHome/SettingsCenter/SettingsArchive/MessageList，mock `__ipc`，ChatPanel 契约替身）；真实 Tauri/WebView2、真实数据库迁移、真实 ChatPanel 并发、软件动态滚动三帧/深色/1100 逐项断言与用户验收未执行。v1.2 实现对照与边界见 [REPORT-CR196-软件实现验证](Test/REPORT-CR196-软件实现验证.md)（90/90、23 图）。**2026-12-25 增量**：去掉工作区项目行会话数（`.ws-proj-count`）与设置左栏「归档会话」数量徽标（其余计数保留）；软件隔离复跑 90/90、23 图。**新增项目入口增量（获用户「授权编码」后已实现 · 独立隔离验证 21/21、4 图 · 待验收）**：添加项目按钮仅图标并弹出「已有项目／新增项目」选项；已有项目只选未加入项目；新增项目复用项目管理新建流程并在项目管理同步出现、自动加入工作区；移除仅移出工作区，真正删除在项目管理。设计验证 192/192、58 图（[UI-CR196 §14](UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)）；软件独立隔离验证 `node scripts/verify-cr196-add-project-software.mjs` 21/21、0 页面异常、4 图（[REPORT-CR196-软件实现验证 §7](Test/REPORT-CR196-软件实现验证.md)、[cr196-add-project-software-results.json](Test/cr196-add-project-software-results.json)），`npx tsc --noEmit`、`npm run build` 通过；共享全量脚本因并行 CR-197 改造未作为本轮通过依据；真实桌面/数据库与用户验收未执行。**[PRD](PRD/CR-196-主菜单折叠工作区与会话归档.md)／[UI](UI/文档/UI-CR196-主菜单折叠与工作区会话管理设计.md)／[LLD](LLD/LLD-CR196-主菜单折叠工作区与会话归档实现方案.md)／[DB](DB/DB-CR196-会话归档与工作区成员数据设计.md)／[工作包](LLD/WP-CR196-FEAT021-主菜单折叠工作区与会话归档工作包.md)／[设计验证](Test/REPORT-CR196-设计验证.md)／[软件验证](Test/REPORT-CR196-软件实现验证.md)。**
> **2026-12-24 · CR-194 搜索接入 Keenable 引擎（已授权编码并实现；设计 49/49、软件组件 31/31、旧壳回归 39/39、前端构建与 `cargo check`/测试编译 exit 0；Rust 运行时单测受本机 `0xC0000139` 阻断未执行、真实网络/桌面未验证，待验收；未发布、未替换便携版）**：用户提出「增加搜索能力，比如 keenable……需要 ai 能够调用他进行搜索」，确认按推荐把 Keenable 作为新搜索引擎接入现有「能力管理 → 搜索」回退流水线（不新增 AI 工具名、首期不接 Fetch/MCP）。`ALL_ENGINES` 末位追加 `keenable`（新配置默认启用、已保存配置用户手动启用）；有 API Key 走 `POST {base}/v1/search` + `X-API-Key`，未配置 Key 走公共档 `POST {base}/v1/search/public` + `X-Keenable-Title: NestCraft`；`max_results`（1–50）、`timeRange → published_after`、`safeSearch → moderation`、失败分类/回退沿用；`web_search`/`advanced_search`/`multi_search` 的 `engine(s)` 枚举补 `keenable`；保存配置后清空本进程引擎冷却。设置页新增 Keenable 引擎卡（K 徽章、`API Key / 公共档` 徽标、`已启用 · 公共档`/`已启用`/`已停用`）与 Keenable 配置面板（API 地址默认 `https://api.keenable.ai` + API Key 密码框与公共档说明），Tavily 面板保持；验证中发现并修复停靠底栏保存闭包陈旧缺陷 CR194-V01（`saveRef` 取最新保存）。设计先行：原型升级 `UI-CR164-v5`（[UI-CR194](UI/文档/UI-CR194-FEAT027-搜索接入Keenable.md)，`docs/Test/cr194-design-results.json`、9 图）；软件验证 `node scripts/verify-cr194-software.mjs` **31/31**（`docs/Test/cr194-software-results.json`、6 图）；既有 `verify-cr175-software.mjs` 39/39 通过；旧 `verify-cr164-software.mjs`（CR-175 前布局）与 `verify-cr175-v4-design.mjs`（3 引擎 `2/3` 断言）为历史版本硬断言失败，保留不伪装。新增 Rust 单测 9 项编译通过但运行受本机 `0xC0000139` 阻断；真实 Keenable 网络/密钥文件、真实 Tauri/WebView2 与用户验收未执行。**[PRD](PRD/CR-194-搜索接入Keenable引擎.md)／[Story](Plan/Story/STORY-248-搜索接入Keenable引擎.md)／[LLD](LLD/LLD-CR194-搜索接入Keenable引擎实现方案.md)／[工作包](LLD/WP-CR194-FEAT027-搜索接入Keenable工作包.md)／[验证记录](Test/REPORT-CR194-搜索接入Keenable验证.md)。**

> **2026-12-24 · CR-195 AI 工作台侧栏文件管理（已授权编码并实现 · 隔离真实组件验证 73/73、0 页面异常 · 待真实桌面与用户验收；未发布、未替换便携版）**：用户提出「ai工作台侧栏增加功能，文件管理……打开侧栏，选择文件管理卡片后，进入文件管理，左侧有个文件目录树，点击文件后，在侧栏右部分打开文件显示。先给设计图截图给我看」后，先交付 [CR-195](PRD/CR-195-AI工作台侧栏文件管理.md)／[STORY-249](Plan/Story/STORY-249-AI工作台侧栏文件管理.md)／[UI-CR195-v1](UI/文档/UI-CR195-工作台侧栏文件管理设计.md) 与 17 张设计截图（设计验证 81/81）；用户回复「按照推荐执行，授权编码」后按稿实现正式软件：`src/modules/workbench/Workbench.tsx`、`FileManager.tsx`（新）、`workbench-files.css`（新）、`workbench.css`（窄屏兼容）、只读 API 与 Rust `src-tauri/src/commands/workbench_files.rs`（`workbench_list_files` 200 项截断/相对路径/跳过符号链接/越界拒绝；`workbench_read_file` 2 MB 上限/文本 UTF-8/位图魔数/不支持/空）。工具卡片页（360px：文件管理/浏览器两张 72px 卡片、只读声明）→ 文件管理（720px 默认、最大 792、外侧拖动与最大化/还原、248 可调目录树 + 预览、代码行号着色、Markdown 安全渲染与预览/源码、图片、PDF 不支持/过大/空/失败重试、复制路径、在编码中打开）；有效宽 <600 单栏树↔预览（返回/Esc），≤960 抽屉，390×844 可用；浅深主题；`UI-SCROLL-001`（UI-CR049-v1，700ms）在真实组件中用真实滚轮验证三态与嵌套隔离。验证：`npm run build`（含 `tsc --noEmit`）通过、`cargo check --lib --offline` 通过、`node scripts/verify-cr195-software.mjs` 真实 Workbench/FileManager 隔离组件 **73/73 通过、0 页面异常**（22 张软件截图，含设计/软件同条件对照与差异结论）；`cargo test --lib workbench_files --offline --no-run` 编译通过，本机测试进程 `0xC0000139` 未执行 6 项新单测断言；真实 Tauri/WebView2 整窗、真实磁盘/权限/位图解码与用户验收未执行。详见 [工作包](LLD/WP-CR195-FEAT021-AI工作台侧栏文件管理工作包.md)／[软件实现验证报告](Test/REPORT-CR195-软件实现验证.md)／[cr195-software-results.json](Test/cr195-software-results.json)／[软件截图](Test/screenshots/cr195-software/)／[可操作设计原型](UI/仿真原型UI.html?design=sidebar-files-cr195)。

> **2026-12-24 · v0.0.16 发布准备**：按用户指令「版本号+1，推送到gjthub，需要通过ci检测，触发构建」，五处版本从 0.0.15 同步为 0.0.16。本次提交现有 CR-189～193、BUG-063／064 与 BUG-061 启动 Logo 增量，以及上版发布核验记录；不新增业务功能，不替换本机便携版。本地 `npm run build`、`cargo check --offline --all-targets` 与 npm 锁文件一致性检查通过，Rust 定向 124/124、编排模板 38/38、执行器合同 8/8 通过。先推 main 确认对应提交 CI 通过，再推新标签触发 Windows x64 免安装构建；不移动旧标签。完整 CI、构建与资产核验结果待回填，既有逐功能未验项不因发布而自动通过。见 [发布集成记录](LLD/LLD-CR046-右上角软件更新入口实现.md#v0016发布集成2026-12-24)。

> **2026-12-24 · CR-193 模型检测改为三题整数取样与指纹库概率排序（已授权编码并实现 · 待验收；未发布、未替换便携版）**：用户要求不要 20 针、改成参考的三题并从指纹库列出概率高的模型，追加「客户端身份不要、三道挑战可刷新换提示词、卡片不因数据放大缩小」，随后「授权编码实现」，再追加「悬浮弹窗需要在点击位置附近」（升 UI-CR193-v3 并同步组件）。已按 UI-CR193-v4 落地：`SettingsModelProbe.tsx` 重写（进入即三道待发送题目、「换一组提示词」整组换题、逐题状态与重试、结果卡第一候选/第 2–5 名/提醒条/历史下拉、三段定高 122/180·130/226 内容 544；原题浮层与全部候选浮层按触发按钮锚定附近；v4 已移除历史记录按钮/下拉/回看与检测历史写入）、新增 `cr193-probe.css` 与 `src/api` `modelDetect*`；后端新增 `commands/model_probe/detect.rs`（`model_detect_challenges / model_detect_run / model_detect_cancel / model_detect_history_list`）与 `fingerprint::detect`（三题取样、逐题状态、复用内置 81 身份指纹库与温度校准输出全量候选与库内概率）及 `model_detect_history` 表（旧 20 针命令与历史表保留、不再展示）。验证：`tsc --noEmit` 0、`vite build` 通过、真实组件（esbuild+Playwright，模拟 IPC）**34/34**、设计稿 55/55（v4：历史记录已移除；浮层锚定点击按钮附近）、`cargo check --lib` 通过、新增 Rust 单测编译通过但本机测试二进制 0xC0000139 **未执行**；真实 Tauri/供应商三题取样、真实指纹库识别率与用户验收未完成。[需求](PRD/CR-193-模型检测改为三题整数指纹比对.md)／[UI 设计](UI/文档/UI-CR193-模型检测三题指纹重设计.md)／[LLD](LLD/LLD-CR193-模型检测三题整数指纹实现方案.md)／[DB](DB/DB-CR193-模型检测三题指纹历史数据设计.md)／[验证报告](Test/REPORT-CR193-模型检测三题指纹实现验证.md)／[可操作设计](UI/仿真原型UI.html?design=probe-cr193)。

> **2026-12-24 · BUG-063 数据源树展开数据库后同级节点对齐错位（用户「授权修复」后已实现；设计验证 26/26、软件隔离验证 29/29；待真实桌面与用户验收；未发布、未替换便携版）**：用户贴出 MySQL 数据源树截图并反馈「数据源中，打开某个数据库，整颗树的对齐存在问题」。只读隔离复现（真实 `src/dbkit` + 宿主 `src/theme/base.css`）确认根因：宿主全局空态样式 `.empty { padding:40px 16px; flex-direction:column; gap:8px; … }` 命中 dbkit 树的未展开箭头占位 `.tree-arrow.empty`，把设计 16px 占位撑成 32px 宽、80px 高，使所有未打开数据库行图标／标签右移 16px（icon.left 54 / label.left 80，设计应为 38 / 64）；数据库打开后该行移除 `empty` 回到 icon 38 / label 64，而其余同级数据库仍右移，与它的子分组（icon 52 / label 78）近似重合，形成整树错列。视觉对照另发现宿主全局 `.sidebar { padding:16px 10px 10px; gap:2px }` 渗入 dbkit 侧栏，使树整体内缩 10px、下移 16px。已新增 [BUG-063](PRD/BUG-063-数据源树展开数据库后同级节点对齐错位.md)、STORY-242 AC-10、[UI-CR184-v29](UI/文档/UI-CR184-数据库管理工作区设计.md#ui-cr184-v29数据源树展开数据库后的节点列对齐bug-0632026-12-24仅需求与设计) 可操作原型（`docs/UI/database-cr184/v29/index.html`，SHA-256 `5B3BE53054C623F4716638D28FECD5FC8ACF6436DC7C0FD8DAACE51063801300`；唯一入口 `仿真原型UI.html?design=database-cr184` 指向 v29，v28 历史入口 `?design=database-cr184-v28`；新增 `tree=closed|open` 场景）与 [REPORT-BUG063 根因复现与设计验证](Test/REPORT-BUG063-根因复现与设计验证.md)（设计验证 26/26）。**用户回复「授权修复」后已实施**：`src/dbkit/ui/TreePanel.ts`、`src/dbkit/ui/TableDesigner.ts`、`src/dbkit/ui/TableFilterControls.ts`、`src/dbkit/styles/base.css`、`src/dbkit/styles/table-designer.css`（dbkit 裸 `empty` 修饰类统一改 `is-empty`；`.dbkit-root .sidebar` 复位 `padding:0; gap:0`）；宿主 `src/theme/base.css` 未改。`npm run build` 通过，`node scripts/verify-bug063-design.mjs` **26/26**、`node scripts/verify-bug063-software.mjs`（真实 dbkit + 宿主 `src/theme/base.css`）**29/29 通过、0 页面异常**；软件截图与设计/软件树区域并排对照在 `docs/Test/screenshots/bug063-software/`，详见 [REPORT-BUG063 软件实现验证](Test/REPORT-BUG063-软件实现验证.md) 与 [工作包](LLD/WP-BUG063-FEAT070-数据源树节点对齐修复工作包.md)。**真实 Tauri／WebView2 桌面整窗、真实数据库连接/查询、`TableDesigner`／`TableFilterControls` 真实交互视觉回归与用户验收未执行；状态待验收，不宣称用户已验收、未发布、未替换便携版。**

> **2026-12-24 · CR-190 需求与任务加载提速及加载态美化（已授权编码，验证中／待验收，未发布）**：用户反馈需求页打开显示十几秒「读取需求源」、任务页也慢且 loading 简陋；用户选择「授权编码实现（推荐）」。已实施：需求源清单指纹缓存、目录级句柄钉扎快速读取（单趟读取实测 ~1.26 s → ~85–203 ms，仅指纹命中 ~27–69 ms）、`compile_feature_manifest` 结果缓存、8 个只读命令异步化（`spawn_blocking`）；任务列表与需求树等待解耦、移除重复能力查询；需求树/阅读区/任务列表/详情/编排懒加载回退统一为骨架屏 + 旋转指示 + 延迟 150 ms + `prefers-reduced-motion` 降级。`cargo check --lib --offline`、`npm run build` 通过；`node scripts/verify-cr190-loading.mjs` **17/17**（原型 + 软件隔离预览，浅/深色、700px 窄屏、reduced motion）。新增 Rust 单测因本机测试二进制 `0xC0000139` 未运行断言；真实 Tauri/WebView2 计时与用户验收未执行；未发布、未替换便携版。[PRD](PRD/CR-190-需求与任务加载提速及加载态美化.md)／[LLD](LLD/LLD-CR190-需求与任务加载提速实现方案.md)／[UI-CR190-v1](UI/文档/UI-CR190-需求与任务加载态设计.md)／[原型](UI/cr190-loading/index.html)／[验证记录](Test/REPORT-CR190-验证记录.md)。

> **2026-12-24 · CR-191 数据库管理工作区命令条右移与数据源树通栏对齐（已授权编码并实现，隔离验证通过；待真实桌面与用户验收）**：用户贴出数据库管理工作区截图并反馈「红框位置的功能区右移，左侧的侧栏上一，位置需要设计对齐一下」；经确认目标布局为「数据源树通栏到顶＋命令条只占右侧工作区上方」——左侧数据源树顶线与命令条顶线齐平、延伸至底部状态栏上缘（宽 264px），命令条右移到右侧工作区上方、左缘对齐工作区左缘（高 44px），标签条／内容区／信息栏顺延至命令条下方（查询工作区打开 292px 信息栏时命令条仍横跨主区+信息栏上方），状态栏保持通栏。已先更新需求、Story AC-09 与可操作设计 [UI-CR184-v28](UI/文档/UI-CR184-数据库管理工作区设计.md#ui-cr184-v28数据库管理工作区命令条右移与数据源树通栏到顶2026-12-24仅需求与设计)：唯一原型 `仿真原型UI.html?design=database-cr184` 指向 `docs/UI/database-cr184/v28/index.html`（SHA-256 `3F06C3E8C1CD74A884CABF5A06661399EF3C27B6FEF708333A5E909D21104F5B`；v20 旧稿保留 `?design=database-cr184-v20`）；`node scripts/verify-cr191-design.mjs` 设计验证 **28/28 通过、0 页面异常**（1440×900 空/查询工作区+信息栏、调整前对照、浅/深色、参考线、1100×700 窄屏；UI-SCROLL-001 700ms 数据源树与命令条按需滚动、连续滚动、停止隐藏与嵌套隔离）。**随后用户「授权编码实现」：已修改 `src/dbkit/embedded.css`（限定 `.app-shell.source-workspace-mode` 的网格与 UI-SCROLL-001 规则）与 `src/dbkit/core/App.ts`（仅分隔条语义类名），`npm run build`（含 `tsc --noEmit`）通过，`node scripts/verify-cr191-software.mjs` 隔离真实 dbkit 组件 **28/28 通过、0 页面异常**（1440×900 空工作区信息栏显示/隐藏、1100×700 窄屏、隐藏命令条/树/状态栏与恢复、树拖拽、UI-SCROLL-001 700ms 动态与嵌套隔离、数据源管理页回归）；真实 Tauri／WebView2 桌面整窗、真实数据库查询与用户验收未执行，状态待验收，未发布、未替换便携版。**[CR-191](PRD/CR-191-数据库管理工作区命令条与数据源树对齐调整.md)／[UI-CR184-v28](UI/文档/UI-CR184-数据库管理工作区设计.md#ui-cr184-v28数据库管理工作区命令条右移与数据源树通栏到顶2026-12-24仅需求与设计)／[设计验证报告](Test/REPORT-CR191-设计验证.md)／[软件实现验证报告](Test/REPORT-CR191-软件实现验证.md)／[工作包](LLD/WP-CR191-FEAT070-数据库工作区命令条与数据源树对齐工作包.md)。

> **2026-12-24 10:35 · CR-189 模型灯笼悬挂与未关联模型折叠网格（已实现，验证中／待验收）**：用户 2026-12-24 对已实现结果进一步反馈——模型要像挂灯笼一样竖着挂在特性下面，而不是和用户故事一样成为下级节点；未关联模型不要直接展示，在上方增加未关联模型按钮点击展开，底部模型整齐排列美观。已按同一 STORY-010 授权范围先更新原型（设计验证 **15/15**，3 张截图）再同步正式前端：① 模型附属节点从 Story 列移出，沿 Feature 中心线竖向悬挂在 Feature 正下方（宽 `min(Feature宽,220)`、高 34px、首项距 22px、间距 12px、按 Feature 文档显式 DB 顺序纵向堆叠；Feature 底边中心到灯笼顶边中心竖向虚线；顶部圆形挂环+虚线圆角卡片；布局预留纵向空间不重叠；折叠 Feature 时其灯笼一并隐藏、展开恢复；仍不参与需求父子层级/编号/计数）；② 未关联模型默认不渲染，工具栏新增带数量的「未关联模型」按钮，点击后底部展开等宽等高 Grid 面板（`auto-fill minmax(180px,1fr)`、gap 8px、卡片高 38px、标题省略、最多 160px 高度内部滚动），再次点击收起并清除未关联选中/详情；无未关联模型时不显示按钮。`npm run build`（含 `tsc --noEmit`）通过；隔离生产预览软件验证 **36/36**（含 CR-187/188 详情/共享模型/折叠定位/UI-SCROLL-001/窄屏回归）；`verify-cr066-project-root` 45/45、`verify-bug023-models` 6/6。**真实 Tauri／WebView2、真实项目源异常态与用户验收未执行，保持验证中／待验收；未发布、未替换便携版。** 证据：[CR-189 验证报告](Test/REPORT-CR189-灯笼悬挂与未关联折叠验证.md)／[设计截图](Test/screenshots/cr189-design/)／[软件截图](Test/screenshots/cr189-software/)；需求／设计：[PRD-189](PRD/CR-189-导图模型灯笼悬挂与未关联模型折叠.md)／[Story AC-47～48、修订 AC-42／43](Plan/Story/STORY-010-需求树与详细文档预览.md#cr-189模型灯笼纵向悬挂与未关联模型折叠展开2026-12-24)／[UI-CR066-v3.2 §9](UI/文档/UI-CR066-需求思维导图与阅读视图.md#9-cr-189模型灯笼纵向悬挂与未关联模型折叠展开2026-12-24)／[LLD §3.5](LLD/LLD-CR066-需求思维导图与阅读视图实现.md#35-cr-189灯笼悬挂与未关联模型折叠网格2026-12-24)。

> **2026-12-23 · BUG-061 双击启动原生白屏过渡（修复已实现，隔离验证通过，待验收）**：FEAT-001／STORY-099 按用户授权修复初始空白并在启动层移除中英文名称、换平台帆船 Logo。新增原生启动窗先预绘制再显示，React 提交并确认绘制后双信号交接；未改迁移、数据库或业务页面，**未替换用户在用便携版**（哈希核对不变）。最终本地候选隔离实测已采集原生稳定帧、交接后即时首页与 React 完成帧；错误注入、减少动态／深色和用户验收未完成。**2026-12-24 追加**：原生帆船 Logo 改为预乘 Lanczos3 重采样并缓存，隔离新版渲染与前后放大对照通过；只交付代码，未重新打包或替换外部便携版。[构建与验证边界](Test/REPORT-BUG061-双击启动原生过渡验证.md#2026-12-24-追加原生-logo-抗锯齿质量修正ui-cr181-001-v121)。见[缺陷与 AC](PRD/BUG-061-双击启动原生白屏过渡.md)／[验证报告](Test/REPORT-BUG061-双击启动原生过渡验证.md)／[UI v1.2](UI/文档/UI-CR140-FEAT001-启动首屏.md#ui-cr181-001-v12平台-logo-精简启动层2026-12-23)。

> **2026-12-24 · v0.0.15 发布验证（CI 与免安装构建均通过）**：最终提交 `f2ed501` 的 CI（run 51418608534）success，`npm ci`、前端构建、`cargo check --all-targets` 通过，`cargo test --lib` **4137 passed / 0 failed / 102 ignored / 33 filtered out**；Release Windows Portable（run 51418659152）success，Release `v0.0.15` 资产更新为该构建：exe 167,112,704 字节、SHA-256 `274ef8fee640f0863c54940396378222a0797532be51bf9bf0a1342a24904e2e`，实际下载 exe 与清单、`.sha256`、asset digest 四方一致，VersionInfo 0.0.15／栖造，`releases/latest` 指向 v0.0.15；zip 仅核对 digest 与大小（代理过慢未解包）；GUI 启动未执行，待用户验收。详见 [REPORT 终验](Test/REPORT-CR184-数据库管理验证记录.md)／[LLD-CR046](LLD/LLD-CR046-右上角软件更新入口实现.md)。

> **2026-12-24 · v0.0.15 流水线修复：Tauri 版本锁定与 bson 3 替换**：首轮 Release 因 `@tauri-apps/api` 2.13.0／`plugin-dialog` 2.9.0 与 Rust 侧 2.12.5／2.8.4 错配失败，已在 `package.json` 精确锁定并重新生成 lock 后成功发布 v0.0.15；首轮完整 CI（4121 passed / 16 failed）暴露 `mongodb` 默认 `bson 2.15` 无条件启用 `serde_json/preserve_order`，改变全应用 JSON 键序与 cr107／receipt／policy 哈希契约，已改用 mongodb `bson-3` + `compat-3-3-0` 与直接依赖 bson 3.1（`serde_json-1`），适配 5 处 bson 3 API，`preserve_order` 归零，本地定向 93 项通过、`cargo check --all-targets` 通过。终版 CI 与 Release 资产以修复提交流水线为准。[CR-184 LLD](LLD/LLD-CR184-数据库管理实现方案.md)／[REPORT Round 31 续](Test/REPORT-CR184-数据库管理验证记录.md)／[LLD-CR046](LLD/LLD-CR046-右上角软件更新入口实现.md)。

> **2026-12-23 · v0.0.15 发布启动（版本号 0.0.14 → 0.0.15，CI／构建结果待回填）**：按用户指令「版本号+1，推送到github，需要通过ci检测，触发构建」，五处版本同步为 0.0.15 并提交当前工作区：CR-184 数据库管理改为复制参考项目 dbkit 工作台（后端 265 个 Rust 文件 + 3 个 Java 支持文件、前端 149 个文件，数据源仅保留 MySQL/Oracle/SqlService/TiDB/PgSQL/达梦/人大金仓，默认卡片式数据源管理页 + 单数据源工作区 + 顶部融合 + 工具入口），同时修复 main 上一提交 `a9b18df` 失败的 4 项 Rust 单测（生图提示改为仅在工具可用时注入、cr115 夹具窗口、受限评审断言空格）并适配 dbkit 9 项单测（子进程夹具路径加 `dbkit::` 前缀、sqlite 改为断言 `KIND_UNSUPPORTED`、补齐两份协议模拟脚本），`package-lock.json` 重新生成同步新增前端依赖。本地：`npm run build` 通过、`cargo check --offline --all-targets` 通过、原 4 项失败用例通过、dbkit 受影响四组 16 项通过；完整单测与 Release 资产核验随流水线补记。发布说明 [LLD-CR046](LLD/LLD-CR046-右上角软件更新入口实现.md)、[CR-184 LLD](LLD/LLD-CR184-数据库管理实现方案.md)、[验证记录 Round 31](Test/REPORT-CR184-数据库管理验证记录.md)。

> **2026-12-23 · BUG-062 子智能体运行租约与协议帧失败（已实现，定向隔离回归通过，待验收）**：只读排查便携会话 `user-69b8c9fd2acb43448b8ca6aa47cc5747`：8 次派发均获受理，非委派门禁误拒。修复子代理外部租约误用数据上级目录导致 MiMo `managedFilesystemError`，并为子代理单独设定 16 MiB 有界入站协议预算（仍保留 800/20,000 字符输出截断、完整结束帧及权限/取消门禁）；ACP 拒绝保留请求方法与数字 RPC 码而不外泄上游正文。`cargo check --lib --offline` 与含 detached 夹具修复的最终 `cargo test --lib --offline --no-run` 均通过；3 项新增回归、2 项输出/帧回归、2 项权限/续接回归通过；驱动全集 **13/13**（孤儿子进程夹具在 Windows 下以 `detached: true` 运行，仍受外层 Job 回收）。未调用真实供应商、未替换便携版、未改原会话数据。详见 [BUG-062](PRD/BUG-062-平台子智能体运行租约与协议帧失败.md)／[验证报告](Test/REPORT-BUG-062-子智能体调用失败修复验证.md)。

> **2026-12-23 · CR-182 v1.1 AI 会话区布局补全（历史；摘要与颜色已由 v1.2 覆盖）**：用户「授权你补全一下」后按既有 UI-CR182-v1.1 补齐 12-22 未落地的三项：分支左侧紧凑变更摘要及向上覆盖清单、AI 阅读列 88px 灰色渐隐把手、初始统计固定 36／58px 槽位；保留绿色新增／红色删除、Diff／Worktree 语义与共享 `UI-SCROLL-001`（700ms）。最终前端构建通过；隔离真实组件 **349 passed／0 failed／6 not-applicable、0 页面异常、170 图**，宽／中／窄浅深矩阵、键盘／外点／Escape、合成 Diff／合并、连续滚动与嵌套隔离已测，代表帧人工对照局部一致。真实 Tauri／WebView2、完整 ChatPanel 端到端、全量视觉与用户验收未完成；**未重建或替换便携版 exe，不能把源码完成当成用户目录已更新**。[正式验证记录](Test/REPORT-CR182-AI会话区补全实现验证.md)／[方案与义务账](LLD/LLD-CR182-AI会话区变更入口与底部布局稳定.md)／[UI 设计](UI/文档/UI-CR182-AI会话变更入口与底部布局稳定.md)／[唯一原型](UI/仿真原型UI.html?design=chat-composer-cr182)。

> **2026-12-23 · BUG-056 第三层：Codex 讨论轮调用内置 MCP 资源盘点工具致评审零读取（源码修复已交付；未构建／未部署）**：用户报 `flow-0798478111504290b0619bd7cbe7bc59` 仍失败。运行 `flowrun-e151c12d9d0d49e09da33db8d8ff03fa` 的上游 5 节点与 `requirements-review` 的 Claude 成员均正常读完 54/54，但 Codex 讨论轮（`attempt-4df68214…`，仅 28 秒）改为调用 `list_mcp_resources` 等内置工具，网关回 `REVIEW_METHOD_DENIED`，`listedEntries=0、requiredArtifactsRead=0/54`，该成员缺席后 `all_pass` 判 `incomplete`，节点失败、下游全 blocked。离线探针证实 Codex 0.179 在受限评审参数下始终向模型暴露 3 个资源盘点工具且无配置开关可隐藏。修复：评审网关对 `resources/list`／`resources/templates/list`／`prompts/list` 返回空目录（不报错、不计入已读）；受限提示与 Codex `developer_instructions` 明确每轮独立重读且禁止资源盘点；工具描述同步说明；`apply_review_gate_result` 保留成员原有失败原因不再被 `review_incomplete` 覆盖；必读门槛未放宽。`cargo check --lib` exit 0、rustfmt／`git diff --check` 通过；单测 runner 仍受本机 `0xC0000139` 阻断未执行断言。按用户决定**仅交付源码修复**，未重建或替换 `D:\devlop\NestCraft_portable\NestCraft.exe`（应用仍在运行 PID 11328），未复跑真实 flow、未验收；需以本次源码重建部署后复跑。[缺陷 §10](PRD/BUG-056-augment评审输入封存误判.md#10-2026-12-23-第三次复跑定位codex-讨论轮调用-mcp-资源盘点工具)／[方案 §6](LLD/LLD-BUG056-augment评审输入封存误判.md#6-2026-12-23-增量codex-资源盘点工具与讨论轮独立重读)／[验证记录](Test/REPORT-BUG056-20261223-评审资源盘点与轮次重读修复.md)。

> **2026-12-23 15:59 · CR-188／CR-187 需求导图四项已授权实现（验证中／待验收）**：用户先反馈四项——收起根节点未自动定位致画布空白、模型节点未挂到特性下、点击节点右侧仍为元数据、导图不需要目录；核实第 2、3 项是 [CR-187](PRD/CR-187-需求导图节点详情与模型特性关联.md) 复报（此前仅需求／设计、未获编码授权），本轮新增 [CR-188](PRD/CR-188-需求导图折叠自动定位与去除目录.md)（AC-45 折叠／展开自动定位与残余平移清理、隐藏选中后代关闭详情；AC-46 去除导图目录、画布全宽）并更新可操作原型（设计验证 27/27）。随后用户在授权询问中选择“**授权编码实现四项（推荐）**”，正式前端已落地并同步文档：导图无目录栏且画布全宽；折叠/展开后自动定位被操作节点（含根节点）并清零平移、隐藏选中后代清详情；需求节点右侧展示同源源正文与 Story/Bug 验收条目，默认只读、点「编辑」进表单；模型节点展示源 Markdown 正文及实际表字段（无表明确提示、宽表局部横滚），按 Feature 源文档显式列出的 DB 编号挂为 Feature 右侧与 Story 并列的虚线附属关联，多 Feature 共享同一模型源，未关联模型进入独立区域。`npm run build`（含 `tsc --noEmit`）通过；隔离生产预览软件验证 **29/29**（1440×900 浅色截图与设计对照、700px 窄屏、UI-SCROLL-001 700ms 三态与嵌套隔离），`verify-cr066-project-root` 45/45、`verify-bug023-models` 6/6 回归通过；**真实 Tauri／WebView2、真实项目源异常态与用户验收未执行，保持验证中／待验收；未发布、未替换便携版**。证据：[软件实现验证](Test/REPORT-CR187-CR188-软件实现验证.md)／[设计验证](Test/REPORT-CR187-CR188-设计验证.md)／[软件截图](Test/screenshots/cr187-cr188-software/)／[设计截图](Test/screenshots/cr187-cr188-design/)。需求／设计：[PRD-188](PRD/CR-188-需求导图折叠自动定位与去除目录.md)／[Story AC-45～46](Plan/Story/STORY-010-需求树与详细文档预览.md#cr-188需求导图折叠自动定位与去除目录2026-12-23)／[UI-CR066-v3.1 §8](UI/文档/UI-CR066-需求思维导图与阅读视图.md#8-cr-188折叠自动定位与去除导图目录2026-12-23仅需求设计)／[LLD §3.4](LLD/LLD-CR066-需求思维导图与阅读视图实现.md#34-cr-188折叠自动定位与去除导图目录2026-12-23实现验证中)。

> **2026-12-23 13:51 便携版已按当前工作区重建并替换**：按用户指令「打包替换 D:\devlop\NestCraft_portable」，以当前工作区（HEAD `a34348d` + 未提交改动，含 CR-184 数据库模块、CR-185/186、BUG-054～060 等）重新构建并替换 `D:\devlop\NestCraft_portable\NestCraft.exe`：96,892,416 字节、SHA-256 `D5E03C2B…D1F898DF`、版本 0.0.14；被替换的上一版 0.0.14 备份于 `D:\devlop\NestCraft_portable_backups\20261223-133500-423`（本轮开始时原备份目录已不存在，已重建并备份旧 exe）。候选与替换后 exe 的隔离 MCP 冒烟均 7/7 通过，`data` 元数据清单前后一致（228,099 条目／157,373 文件），旁置文件与便携标记保留。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261223-1335-便携版当前工作区构建与替换.md)。本次按打包维护处理，未自动启动应用，不声称全量验收或功能/视觉通过。

> **2026-12-23 01:50 · FEAT-011／STORY-176 DSH 当前结果**：最新稳定源码定向回归与真实 300 秒审批过期测试通过；官方 DSH `0.2.0-rc.1` 经正式 workbench broker 的隔离允许/拒绝/停止上游计数为 **1/0/0**。测试仍替代 AppHandle resolver，生产凭据/完整配置、桌面审批 UI、close 后代及绑定恢复未完整验收，**普通会话继续关闭、未发布/替换便携版**。下方早期“未实跑/待回归”为历史检查点，见[最终报告](Test/REPORT-CR139-v3-npm与平台配置验证.md#最终稳定源码复验2026-12-23-01300150当前结论)／[Story](Plan/Story/STORY-176-新增执行器普通会话适配.md)。

> **2026-12-22 · CR-187 需求导图节点详情与模型特性关联（需求／设计已确认；2026-12-23 已获授权实现，见顶部最新记录）**：节点点选应展示同源需求正文/Story 验收条目，而非仅元数据；数据库模型展示实际源文档表结构，并作为 Feature 下方与 Story 并列的虚线附属关联，允许多个 Feature 指向同一模型源。用户已确认 Feature Markdown 显式列出的 DB 模型编号为唯一关联来源；正式软件未改、未授权编码，设计渲染/动态与软件视觉均未验证。[需求与边界](PRD/CR-187-需求导图节点详情与模型特性关联.md)／[Story 与 AC](Plan/Story/STORY-010-需求树与详细文档预览.md#cr-187需求导图节点详情与模型特性关联2026-12-22)／[UI-CR066-v3](UI/文档/UI-CR066-需求思维导图与阅读视图.md#7-cr-187节点正文与模型特性附属关联2026-12-22仅需求设计)／[唯一原型入口](UI/仿真原型UI.html)。

> **2026-12-23 · CR-139 MiMo 候选刷新与 DSH MCP 安全门禁（broker 已实现；最新源码回归与真实 broker 发行测试未完成，普通会话保持关闭）**：成功 SDK 检测现在通知已挂载会话重载候选，读取错误保留上次成功候选；`sdk_detect_one` 成功通知／失败不通知／只读查询不通知 **3/3**。DSH transport gate、工具/schema、宿主审批和 `platform_operation` journal 已实现；历史快照曾通过 gate **4/4**、broker **4/4**、host **2/2**、approval **17/17** 和 `cargo check`。另真实锁定 `0.2.0-rc.1` 无 MCP 两轮/恢复合同 **1/1**，0 工具/0 付费；它不验证 MCP。最新 gated OAuth refresh、CAS 与正式 workbench broker 测试源码尚未完成全量稳定版回归；真实 broker allow/deny/stop 未实跑，门禁不旁路开放；未替换便携版、未发布。[PRD 与边界](PRD/CR-139-新增CLI执行器与会话适配方案.md#2026-12-22普通会话候选刷新与-dsh-mcp-执行前安全门禁)／[Story 与 AC](Plan/Story/STORY-176-新增执行器普通会话适配.md#验收标准)／[LLD 方案](LLD/LLD-CR139-执行器目录与会话适配方案.md#2026-12-22-增量mimo-候选刷新与-dsh-mcp-执行前门禁)／[验证报告](Test/REPORT-CR139-v3-npm与平台配置验证.md#2026-12-23-dsh-broker-执行前门禁定向验证)。

> **2026-12-22 · CR-186 知识库卡片三列紧凑布局（已授权并实现，验证中）**：按用户要求桌面每行 3 张、卡片宽度较旧双列约减少三分之一；保持卡片高度与内容/操作。原型独立 Chrome 浅色画面核查通过，`npm run build` 与 `git diff --check` 通过；自动断点几何、正式软件成对截图及 `UI-SCROLL-001` 动态验证未执行。[UI-CR159-v1.1](UI/文档/UI-CR159-知识库与服务器管理差异化特色设计.md#6-ui-cr159-v11知识库卡片三列紧凑布局cr-1862026-12-22)／[STORY-138](Plan/Story/STORY-138-知识库卡片布局与快捷进入.md#cr-186知识库卡片每行三张与宽度收敛2026-12-22)／[原型入口](UI/仿真原型UI.html?design=knowledge-cr159)。

> **2026-12-22 · BUG-060 需求导图平移与缩放（已修复，部分验证／待验收）**：修正画布未溢出时拖动不生效、Ctrl 滚轮只改虚拟画布尺寸未缩放图形；使用图形 transform 平移／缩放及非被动 wheel 监听。Chrome 159 隔离夹具定向验证 15 项通过，UI-SCROLL-001 动态三态通过，`npm run build` 通过；真实 Tauri/WebView2、深色／窄屏、编辑面板嵌套与同数据成对视觉未验。[缺陷与验收](PRD/BUG-060-需求导图平移与Ctrl滚轮缩放不可用.md)／[Story](Plan/Story/STORY-096-项目管理与需求工作区界面修正.md#bug-060需求导图平移与-ctrl-滚轮缩放不可用2026-12-22)／[验证记录与截图](Test/REPORT-BUG060-需求导图平移缩放修复验证.md)。

> **2026-12-22 · CR-185 新建项目可填写项目标识（编码已授权，验证中）**：新建时可填写 1～64 位 ASCII safe slug，空值自动生成；编辑已有 ID 仍只读。`npm run build` 与 `cargo check --lib` 通过；Rust定向单测编译完成，但测试进程受本机 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND` 阻断；正式软件视觉对照待执行。[需求](PRD/CR-185-新建项目可填写项目标识.md)／[Story 与验证状态](Plan/Story/STORY-246-新建项目可填写项目标识.md)／[UI 原型](UI/仿真原型UI.html?design=projects-cr158)／[验证报告](Test/REPORT-CR185-项目标识验证.md)。

> **2026-12-22 · CR-184 数据库管理（首期切片与 SQL 工作区增量已实现，整体开发中）**：按用户明确的七种数据源范围新增数据库管理菜单/数据源管理、ODBC 连接骨架与数据源工作区；含对象树、SQL 执行、只读数据预览、字段结构及 UI-CR184-v2～v20 多 SQL 标签、选区优先执行、已加载结果本地筛选/排序、当前视图 TSV 复制、SQL 轻量格式化、查询历史、SQL 本地补全、事务控制、多结果集结果切换、结果视图 CSV 导出、已加载结果本地分页及 CSV 导入本地预览（仅预览不写库）、表结构只读主键元数据（PK N 徽标）及表数据按主键单行更新（含 NULL 改写；草稿/撤销）、按主键删除单行（确认保护）、表数据预览 CSV 导出及驱动版本/ODBC 级别只读诊断。数据库模块定向测试最新 **55/55**；STORY-245 已新增只读本机驱动清单后端/API 与数据源表单检测按钮（UI-CR184-v7；尚无独立管理页），Rust 最新复跑与共享编译失败记录见验证报告；原 v5 验证、`npm run build` 与 Rust `cargo check --lib` 通过；定向 Rust 数据库测试在 `NESTCRAFT_TEST_MANIFEST=1` 下 **14 passed / 1 ignored**。七类厂商驱动、剩余参考功能、真实数据库与正式桌面成对视觉/动态滚动仍未完成；不称为功能与参考项目整体一致。原型与场景见 UI-CR184-v20，软件动态滚动及同条件视觉仍未验证。[CR-184](PRD/CR-184-数据库管理模块.md)／[Epic、Feature、Story 索引](需求汇总.md#cr-184数据库管理模块2026-12-22)／[唯一原型入口](UI/仿真原型UI.html?design=database-cr184)／[验证记录](Test/REPORT-CR184-数据库管理验证记录.md)。
> **2026-12-23 · CR-184 数据库管理第二批（表数据分页/新增行/原子保存、CSV 真实导入、查询构造器）**：按用户「参考项目基本照搬、加速交付、只保留七种数据源」要求在 FEAT-070 内补齐日常读写闭环：表数据预览服务端分页（50/100/200/500 行每页，按方言 LIMIT/OFFSET 或 OFFSET/FETCH）、待新增行草稿、更新草稿改为单事务原子批量保存（`database_apply_row_edits`，任一失败全部回滚；手动事务进行中并入）、CSV 导入真实写入（目标表与列映射，`database_insert_rows` 参数化批量插入并单事务提交）、查询构造器（四类方言、字段白名单、写入当前 SQL 标签不执行）；修复「导入 CSV」按钮未渲染对话框与预览导出按钮重复。验证：数据库前端定向测试 **72/72**、Rust 数据库测试 **18 passed / 1 ignored**、`tsc --noEmit`、`npm run build`、`cargo check --lib` 通过。未验证：真实七类数据库分页方言/写入回滚/IDENTITY 列、Tauri/WebView2 交互、正式桌面成对视觉与 UI-SCROLL-001 动态序列；UI-CR184-v21～v23 仅登记设计说明，原型可视页未同步；参考项目仍缺表设计器、对象例程、ER/数据字典、用户/监控/调度、导入导出向导、备份同步、驱动管理与原生协议连接（本机仅有 SQL Server ODBC 驱动，无法连接本机 MySQL）。[CR-184](PRD/CR-184-数据库管理模块.md)／[LLD](LLD/LLD-CR184-数据库管理实现方案.md)／[验证记录](Test/REPORT-CR184-数据库管理验证记录.md)。
> **2026-12-23 · CR-184 数据库管理改为直接复制参考项目工作台 NavKit（当前生效）**：按用户「不要自己重新写，直接复制参考项目……授权先编码再回写文档」，后端复制 265 个 Rust 文件到 `src-tauri/src/dbkit`（注册 189 个命令、dialog/fs 插件、调度 host，移除冲突的 updater 命令），前端复制 149 个文件到 `src/dbkit`（CSS 统一 `.dbkit-root` 作用域、浮层挂载、`DbKitPage` 挂载到栖造数据库管理路由），数据源仅保留 MySQL/Oracle/SqlService/TiDB/PgSQL/达梦/人大金仓（前端过滤+空分类隐藏+后端 `ensure_allowed_kind`），修复新建连接默认值被校验拦截（参考项目对话框默认 MySQL/localhost/3306/root 可直接保存）。验证：`cargo check --lib`、`tsc --noEmit`、`npm run build`、`cargo build`（dev 17m11s）通过；实际运行 dev 应用打开数据库管理页面完整渲染，并以默认值成功保存 MySQL 连接。未验证：release 便携版重建与替换、真实数据库连接/查询、其余类型运行时命令与旧数据源迁移。旧自写 `src/modules/database` 与 `commands/database.rs` 保留但不再挂载。[CR-184](PRD/CR-184-数据库管理模块.md)／[LLD](LLD/LLD-CR184-数据库管理实现方案.md)／[验证记录](Test/REPORT-CR184-数据库管理验证记录.md)。
> **2026-12-23 · CR-184 数据库管理优化：数据源管理卡片页与单数据源工作区**：按用户要求新增「数据源管理」默认页（卡片式数据源，右上角/空态「＋ 新建数据源」），点击卡片进入数据源；进入后左侧树只显示当前数据源连接与对象，左上角「← 数据源管理」返回；工作区内命令条移除「连接」、空态去掉新建/打开按钮、文件与右键菜单隐藏新建连接/新建组/复制连接、快捷键提示回管理页，标签条只显示当前数据源标签，其他工作台功能不变。`npx tsc --noEmit`、`npm run build` 通过；dev 实机验证卡片页/进入/返回/管理页新建入口（截图 `docs/screenshots/cr184-dbkit/05～07`）；真实库凭据与 release 便携版未验证。[CR-184](PRD/CR-184-数据库管理模块.md)／[LLD §29](LLD/LLD-CR184-数据库管理实现方案.md)／[REPORT Round 28](Test/REPORT-CR184-数据库管理验证记录.md)。
> **2026-12-23 · CR-184 数据库管理顶部融合**：隐藏嵌入工作台自带「数据库管理」标题栏与 文件/编辑/查看/工具/设置 菜单栏，栖造顶栏下直接接命令条或数据源管理页内容。`npx tsc --noEmit`、`npm run build` 通过，dev 实机验证见截图 `docs/screenshots/cr184-dbkit/08～09`（UI-CR184-v26）。
> **2026-12-23 · CR-184 工具入口恢复（顶部融合配套）**：工作台命令条右端与数据源管理页右上角新增「工具 ▾」下拉，包含打开 SQL 文件、导入/导出/SQL 转储/数据传输、数据同步/数据生成/数据字典、驱动管理/数据库监控/历史日志；数据源管理页可直接打开数据同步等工具。`npx tsc --noEmit`、`npm run build` 通过；dev 实机确认管理页按钮可见（`docs/screenshots/cr184-dbkit/10-管理页工具入口.png`）；下拉实机点击与各工具运行态未逐项验证（UI-CR184-v27 / LLD §29 增量 / REPORT Round 30）。

> **2026-12-22 · 插件主配置与路径规范化（FEAT-013／STORY-023，已实现，验证中）**：修复 Windows verbatim 路径上屏；Java 以 JDK + Maven settings.xml 为主，仓库等移入高级覆盖，扫描不重复填派生仓库、不覆盖非空草稿，更换 settings 清旧覆盖草稿；其它七插件已审查，不新增冗余必填项。前端定向检查通过，Rust 全工程验证受编排模块既有/并行错误阻断，完整桌面与视觉仍未验，未发布。[工作包及验证](LLD/WP-STORY023-插件主配置与路径规范化.md)／[UI 设计](UI/文档/UI-CR160-编码区LSP导航与语言插件设计.md#插件配置增量ui-cr160-v3-config2026-12-22)。

> **2026-12-22 · CR-174 模型路由卡片折叠设计增量（UI-CR174-v3 · 仅设计）**：响应用户「模型路由需要折叠，点击展开，减少页面过大与低关注信息」，Auto 与自定义组默认展示紧凑摘要，点击单卡展开原详情；设计原型验证 53/53、0 页面异常，默认/展开截图已复核。**正式软件未修改，v3 尚未在软件落地**。[UI 设计与场景](UI/文档/UI-CR174-模型路由精简与Auto默认组设计.md)／[可操作原型](UI/仿真原型UI.html?design=model-routing-cr174)／[设计验证报告](Test/REPORT-CR174-模型路由精简设计验证.md)。

> **2026-12-22 · BUG-059 平台子智能体显式委派意图误拒绝（实现完成，运行时待验收）**：目标会话中“调用四个不同的 cli 各自选择生成……”触发 5 次宿主拒绝而未生成子代理。唯一归属 FEAT-025／STORY-129；扩展泛称 CLI + 多路分工 + 任务动作的本轮原文识别，补充说明性询问、普通图片请求与否定表达反例。`cargo check --lib` 通过；目标 Rust 测试二进制因 `0xC0000139` 未能运行，格式检查有工作区级差异。CLI/权限/审批执行合同不改；[工作包与证据](LLD/WP-BUG059-FEAT025-显式委派意图误拒绝修复.md)／[缺陷与 AC](PRD/BUG-059-平台子智能体显式委派意图误拒绝.md)／[Story](Plan/Story/STORY-129-平台主代理派发CLI子智能体.md#bug-059泛称多个-cli-的明确委派意图漏识别2026-12-22已授权修复)。

> **2026-12-22 · CR-183 知识库 Office 正文底部空白收敛（宿主 CSS 已实现，真实内核／桌面验收待执行）**：仅将 OnlyOffice host 与 iframe 从 viewport 定高及大 `min-height` 改为父正文槽位 flex fill；未改 Reader、Office IPC、保存或格式能力。设计检查 7/7；最终集成隔离组件11/11、0页面错误，真实Reader层级旧规则156px空白修复为0px，首开不依赖PDF CSS；前一轮构建曾因并行数据库模块错误失败，12:33最新前端构建复跑通过，DOCX/PPTX/XLSX、short/empty 合成 iframe 槽位与 1440×900／900×700／390×844 几何、missing/error 状态有覆盖。跨源 iframe 内真实 Office 页面比例／滚动（UI-SCROLL-001 700ms）、Tauri/WebView2 与完整同条件视觉对照未验证；未发布／替换便携版。[需求与 AC](PRD/CR-183-知识库Office正文底部空白收敛.md)／[Story](Plan/Story/STORY-014-服务器列表与知识库三栏阅读.md#cr-183-知识库-office-正文底部空白收敛2026-12-22实现与隔离验证)／[UI 设计](UI/文档/UI-CR048-文档自动保存与预览内编辑.md#v152-知识库-office-正文底部空白收敛2026-12-22仅需求与设计)／[工作包](LLD/WP-CR183-FEAT009-Office正文底部空白修复工作包.md)／[正式验证与限制](Test/REPORT-CR183-知识库Office正文底部空白验证.md)／[软件隔离截图](Test/screenshots/cr183-software/)／[唯一原型](UI/仿真原型UI.html?design=knowledge-inline-markdown)。

> **2026-12-22 · CR-182 AI 会话区变更入口与底部布局稳定（已授权编码，验证中）**：在原有设计基础上，按用户「工作区变更的 + - 需要有颜色标识」「授权便编码调整」新增 `+新增` 绿色、`−删除` 红色语义色；摘要与展开文件行统一使用 diff 颜色令牌并补可访问标签。UI-CR182-v1.1 原型 **20/20、0 页面错误**；`verify-cr173-software.mjs` 真实 React 组件 **21/21**，`npm run build` 通过。正式 Tauri/WebView2 与用户验收未执行。[需求](PRD/CR-182-AI会话区变更入口与底部布局稳定.md)／[Story](Plan/Story/STORY-124-AI会话布局与过程呈现优化.md#cr-182-ai-会话区变更入口与底部布局稳定2026-12-22仅需求与设计)／[UI](UI/文档/UI-CR182-AI会话变更入口与底部布局稳定.md)／[原型](UI/仿真原型UI.html?design=chat-composer-cr182)／[方案](LLD/LLD-CR182-AI会话区变更入口与底部布局稳定.md)／[验证](Test/REPORT-CR182-AI会话区变更入口与底部布局稳定设计验证.md)。

> **2026-12-22 · BUG-058 Java 注解/依赖类 Ctrl+左键 跳转复发（已授权并实施导航快照版本修复，验证中）**：用户再次报告 CR-170 后项目内 Java 注解及依赖类仍不能跳转。现行代码有 LSP `definition`、启动期有限重试、外部只读 URI 处理和语法索引回退，但本次根因不能仅凭旧隔离测试推定；待按点击坐标、项目导入/classpath、LSP 返回、URI 白名单与只读打开分阶段取证。要求区分依赖缺失/导入失败与索引中状态，不联网下载依赖、不执行 Maven/Gradle/wrapper 或用户代码；若需改变 UI 提示先补 UI 设计。用户 2026-12-22 明确「授权编码」；已修复导航时固定 LSP document version `1` 被后端当作过旧版本忽略、导致未保存编辑缓冲区未同步的问题。[BUG-058 与 AC](PRD/BUG-058-Java注解与依赖类符号跳转复发排查.md)／[STORY-111 增量](Plan/Story/STORY-111-接口实现与父类型跳转.md#bug-058java-注解与依赖类符号跳转复发排查2026-12-22)／[技术方案增量](LLD/LLD-CR170-Java注解工具类跳转修复与插件显式配置方案.md#3-bug-058cr-170-后复发排查方案2026-12-22)。版本状态回归 2/2、前端类型/构建通过；Rust 测试二进制因本机 `0xC0000139` 未运行。用户项目、真实 JDT.LS 与桌面端 E2E 仍待验证，当前修复不代表依赖 classpath 根因已整体关闭。

> **2026-12-22 · CR-181 启动等待与加载过渡优化（已授权编码，开发中）**：用户明确「不需要截图了，直接开发把」。复用 FEAT-001／STORY-099；已改 `index.html`／`src/main.tsx` 实现品牌加载层、真实 React commit 后的一次性交接及失败重试状态。软件测试、构建、截图、发布和真实启动计时未执行；未做视觉对照，不作启动提速结论。[需求与AC](PRD/CR-181-启动等待与加载过渡优化.md)／[Story](Plan/Story/STORY-099-首启数据迁移不阻塞启动.md#cr-181启动等待与加载过渡2026-12-22已授权编码开发中)／[UI](UI/文档/UI-CR140-FEAT001-启动首屏.md#ui-cr181-001-v1启动过渡2026-12-22)／[方案](LLD/LLD-CR181-FEAT001-启动等待与加载过渡.md)。

> **2026-12-22 09:09 便携版已替换为最新工作区候选构建**：按用户指令「打包替换 D:\devlop\NestCraft_portable」，复用当前工作区（HEAD `a34348d` + 未提交改动，含 CR-176～180、BUG-054～057 等）在 08:01 完成的最新 release 候选（源码此后未再改动，未重复构建），已替换 `D:\devlop\NestCraft_portable\NestCraft.exe`：94,442,496 字节、SHA-256 `60E2797F…27268712`、版本 0.0.14；被替换的上一版 0.0.14 备份于 `D:\devlop\NestCraft_portable_backups\20261222-090928-561`。候选与替换后 exe 的隔离 MCP 冒烟均 7/7 通过，`data` 元数据清单前后一致（227,892 条目／157,205 文件），旁置文件与便携标记保留。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261222-0909-便携版应用最新工作区候选构建替换.md)。本次按打包维护处理，未自动启动应用，不声称全量验收或功能/视觉通过。

> **2026-12-22 · BUG-057 知识库保存后原件与引用内容未同步（已授权编码 · 已实现，编译通过；单测运行时因本机 0xC0000139 未执行，待验收）**：用户确认是 md 文件、从本地目录复制发送并授权编码修复。只读核查便携版数据库副本：库「测试」的 `事故分析报告-2026-12-21-精简版.md` 于 19:29:02 写入，磁盘原件、P0 索引和最终 active 的第 96 代快照（19:35:41 发布）指纹一致；但保存后约 6 分 40 秒内活动快照仍是第 85 代，期间 8 次自动构建因连续保存的 `SOURCE_CHANGED`／`database is locked` 失败，用户 19:34 反馈时第 96 代仍在构建。另发现示例库源目录指向 AppData 而非便携目录。已修复：单篇保存事务退休旧活动快照（网关回退刚发布的 P0 并继续原件 SHA-256 核验）；构建基线变化不再指数退避，1 秒后按最新基线重排。新增 3 项 Rust 测试并编译通过（测试二进制启动即 0xC0000139，运行时未执行）；未改 UI、未发布、未替换便携版。[缺陷](PRD/BUG-057-知识库保存后原件与引用内容未同步.md)。

> **2026-12-21～22 · CR-178/179 与 CR-180 v2（CR-180 修正开发中）**：CR-178/179 保持既有实现与验证结论。CR-180 原型 UI-CR180-v2 验证 26/26、隔离组件验证 15/15、`cargo check --lib` 通过：设置左侧只显示「记忆」，右侧唯一开启/关闭状态；关闭停止所有 scope 的 AI 读取、注入、写入与自动抽取，已有记录保留且 Owner 手动管理仍可用。此前 Rust check 一次通过；复跑在线模式遇 crates.io 超时、离线模式受既有 `database.rs` trait 导入错误阻断；Rust 单测 runner 因 `0xC0000139` 无法启动。TS/Vite 全项目检查受既有 `src/App.tsx` 类型错误与缺失 `src/modules/database` 阻断。正式桌面与便携版替换未完成；不得沿用旧 `session` 保留语义。[CR-180 PRD](PRD/CR-180-会话记忆注入开关.md)／[Story](Plan/Story/STORY-241-会话记忆注入开关.md)／[UI-CR180-v2](UI/文档/UI-CR180-会话记忆注入开关.md)／[工作包](LLD/WP-CR180-FEAT026-会话记忆注入开关工作包.md)。

> **2026-12-21～22 · CR-177 思考过程子智能体直跳与行距统一（已实现，定向通过，完整桌面/用户验收仍待）**：用户21:39「授权编码」后按UI-CR177-v1只实现单行子智能体直跳既有只读页和统一10px过程净距，启动失败短原因脱敏、失效记录不跳空页。聊天67/67、组件130项/0异常/67图、类型/build通过；局部视觉和五区域700ms动态证据已核。真实ChatPanel/Composer、WebView2、CLI与用户验收未执行，未发布/替换便携版。[正式验证](Test/REPORT-CR177-思考过程两项正式实现验证.md)／[工作包](LLD/WP-CR177-FEAT010-思考过程两项局部调整.md)／[设计](UI/文档/UI-CR177-思考过程子智能体直跳与行距统一.md)。

> **2026-12-21 · BUG-056 augment-existing 编排评审被结构型祖先误判为「未封存输入」（已授权编码 · 已修复，编译通过、运行验证未完成）**：用户报「流程 flow-0798478111504290b0619bd7cbe7bc59 为什么失败」，定位评审节点 `requirements-review` 于 14:53:14 报 `REVIEW_AUGMENTATION_UNSEALED_INPUT`——`inputMode=ancestors` 会把无 artifact 的 `start`（输出 `{}`）并入评审输入，而 augment 封存校验要求每个输入都带 handoff，评审因此在启动前失败、下游全部 blocked；界面上的 `timeout：运行总时长超限` 是 20:30 重试被取消后的二次结果，非原始原因。修复：`run::node_sources` 在输入 record 标注 `nodeType`，`review_artifacts::freeze_with_augmentation` 对 `start/branch/join/end` 结构型输入豁免 handoff 强制（产物型输入约束不变），并补回归单测。`cargo test --lib`（debug）与 `cargo test --release --lib` 构建阶段均 exit 0；本机测试二进制启动即 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`（既有环境问题，历史日志有同类记录），单测受本机 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND` 阻断；12-22 重新部署后的复跑已越过原封存错误并进入评审，但 54 个强制 artifacts 中 Codex 未 list/read、Claude 仅涉及 16 个，双成员均 `review_incomplete/absent`，因此仍被 `all_pass` 阻断，完整复跑结论见缺陷记录 §8。本轮又新增冻结正文缓存、manifest list/read 完整覆盖审计、失败重试不 sticky、在途响应 drain barrier、256 KiB 页与 JSONL 帧容量协调、受限 reviewer deadline/WAIT_ENV 注入及分区期限约束；必读门槛未放宽。`cargo test --lib --no-run` 最终 exit 0、测试 executable 已生成；定向 Rust runner 启动即 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`，因此断言未执行。Rustfmt 文件级检查与 `git diff --check` 通过；真实 flow 复跑、CLI stderr 与便携版部署仍未完成，不能标通过。[缺陷](PRD/BUG-056-augment评审输入封存误判.md)／[方案](LLD/LLD-BUG056-augment评审输入封存误判.md)。

> **2026-12-21 · BUG-055 知识库 Markdown 内部链接未切换文档（FEAT-009／STORY-014，已实现、定向验证通过，待桌面／用户验收）**：先补UI-BUG055-v1并查看修订，再让双链与候选走真实文档选择，普通相对链接按来源目录精确解析、沿受检文件树分页取得稳定身份；支持章节与编辑草稿定位、来源滚动保留及迟到取消。Reader/Worker/编辑器矩阵 **36/36**、路径单测 **35/35**、CR-172 **20/20**、最终前端构建通过；完整视觉与原生场景未验，旧CR-055脚本的历史设计版本硬断言失败如实保留。不发布、不替换便携版。[缺陷](PRD/BUG-055-知识库Markdown内部链接未切换文档.md)／[工作包](LLD/LLD-CR088-知识库链接与反链实现.md#8-bug-055库内链接导航修复2026-12-21)／[验证报告](Test/REPORT-BUG055-知识库Markdown内部链接导航验证.md)。

> **2026-12-21 · BUG-054 知识库 Package（Ole10Native）嵌入对象 docx 打开修复（FEAT-009／STORY-180 · 已实现，定向验证通过，待用户验收）**：用户反馈「知识库仍然存在打不开docx」及 `UNSUPPORTED_RESTRICTED: 嵌入对象受限：OLE对象类型未知或不唯一（word/embeddings/oleObject1.bin）`。定位知识库中 `产品部术语字典修订.docx` 的 OLE 为 Package（根 CLSID `0003000C-…`，`\x01Ole10Native` 封装 PDF，无 Word/Excel 流），原 `validate_ole` 仅分类 Word/Excel。`kb_openxml_parts.rs` 新增受检 Package 分支与 `\x01Ole10Native` 有界校验（flags=2、长度/字符串/临时路径/数据边界；拒绝链接、未知流、宏/ActiveX/活动链接），复用 `prepare`/`restore` 静态占位与逐字恢复，不改 UI/DB/IPC。`bug054` 合成回归 **2 passed / 0 failed / 2 ignored**、`embedded_tests` **35 passed / 0 failed / 6 ignored**、`knowledge::preview` **64 passed / 0 failed / 6 ignored**；用户真实 docx `check→prepare→restore` 通过、原件 SHA-256 不变；隔离 x2t `open→save→restore→reopen` exit 0。真实 Tauri/WebView2 桌面验收、占位视觉对照、全量测试、便携版重建与发布未执行。[BUG-054](PRD/BUG-054-知识库Package嵌入对象docx打开受限.md)／[方案](LLD/LLD-CR142-知识库四项修正实现方案.md#52-bug-054packageole10native惰性对象)／[工作包](LLD/WP-FEAT009-BUG054-知识库Package嵌入对象降级打开.md)／[验证报告](Test/REPORT-BUG054-FEAT009-知识库Package嵌入对象降级打开验证.md)。

> **2026-12-21 · CR-176 平台子代理开放所有已启用 CLI（实现完成，定向验证通过，待验收）**：用户指出平台主代理会话在六款内置 CLI、五款已启用的情况下说「只支持 3 个 CLI」，并授权「授权修复，启用了就都能使用，不要限制」。归属 FEAT-025／STORY-129，唯一父项不变；`subagent` 的 `cli` 枚举现在按内置、已启用且已检测实例动态生成，参数校验接受全部内置执行器，新三款 `mimo/kimi/dsh` 接入既有 ACP 驱动、平台模型注入、子代理工具/审批、停止与原生续接；旧的 `claude/codex/grok` 路径保留，普通会话与编排入口策略不改。无界面、数据库或依赖变更；最终测试编译 exit 0，定向回归 subagent **55/55**、catalog **4/4**、executor_capabilities **6/6**、catalog budget **5/5** 等通过，真实新 CLI 端到端与用户验收未执行，未发布。[验证记录](Test/REPORT-CR176-平台子代理开放所有已启用CLI验证.md)／[工作包](LLD/WP-CR176-FEAT025-平台子代理开放所有已启用CLI.md)／[需求](PRD/CR-176-平台子代理开放所有已启用CLI.md)。

> **2026-12-21 14:26 便携版已按最新工作区重建并再次替换**：按用户指令「打包替换 D:\devlop\NestCraft_portable」，以当前工作区（HEAD `a34348d` + 未提交改动，含 CR-166 回退、CR-175、BUG-053）构建，已把回退中的 0.0.13 重新替换为 0.0.14：`D:\devlop\NestCraft_portable\NestCraft.exe`，94,364,160 字节、SHA-256 `C65C5B5F…D62AD7`；被替换的 0.0.13 备份于 `D:\devlop\NestCraft_portable_backups\20261221-141125-944`。候选与替换后 exe 的隔离 MCP 冒烟均 7/7 通过，`data` 元数据清单前后一致（204,019 条目／141,735 文件），旁置文件与便携标记保留。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261221-1411-便携版当前工作区再次构建与替换.md)。本次按打包维护处理，未自动启动应用，不声称全量验收或功能/视觉通过。

> **2026-12-21 · CR-175 设置 → 能力管理：页签与搜索/筛选分行（已授权编码 · 已实现，待验收）**：依次响应用户「搜索/筛选…不要放到一个区」「操作栏统一放到右侧，不要有分割线」「tab 栏需要有分割线」三轮反馈，按 [UI-CR164-v4](UI/文档/UI-CR164-设置能力管理统一重设计.md) 设计正式实现：2026-12-21 13:02 用户「授权编码」后，`src/modules/settings/index.tsx` 的 `.cap-toolbar` 只留四页签、独立 `.cap-filterbar` 位于其下且右对齐（搜索页状态摘要同处）；`cr164-abilities.css` 保留 tab 栏底部 1px 分割线、操作栏本行无上下分割线，并移除 `.cr099-ability-tabs` 遗留 14px 下边距。`node scripts/verify-cr175-software.mjs` **39/39、pageErrors=0、9 张软件截图**；`tsc --noEmit`、`npm run build` exit 0；UI-CR164-v4 设计验证 93/93。[工作包](LLD/WP-CR175-能力管理页签与操作栏正式实现工作包.md)／[软件实现验证](Test/REPORT-CR175-软件实现验证.md)／[需求](PRD/CR-175-能力管理页签与搜索筛选分行.md)。真实 Tauri/WebView2、完整发布与用户验收未执行；未提交/推送/发布。

> **2026-12-21 · 用户判定 CR-166「子智能体与思考UI优化」为负优化，已回退便携版与代码**：便携版 `NestCraft.exe` 已从 0.0.14 回退为备份的 0.0.13（91,222,016 字节、SHA-256 `77566731…694B`），0.0.14 exe 备存于 `D:\devlop\NestCraft_portable_backups\20261221-1115-rollback-v14`；随后按用户纠正「不是回退exe 而是回退代码」，已将 CR-166（FEAT-010/FEAT-025）源码回退到 a3e0734 基线语义（前端聊天/Composer/子智能体/样式/API 类型、Rust `subagent`/`dispatch`/`ai_tools`/`search_tools`/`image_artifacts` 等、CR-166 专用测试与脚本），保留同批提交中其他 CR（CR-165/167/171/173/174 等）的改动。回退后 `tsc --noEmit`、`npm run build`、聊天单测 **45/45**、`cr101-stats-view`、`cargo check --lib`、`cargo test --lib --no-run` 均通过；未跑完整 Rust 测试与真实桌面验证。文档/设计/历史证据保留只作回退前记录，其他 CR 的未提交改动未动。[便携版回退记录](Test/REPORT-RELEASE-20261221-便携版回退至0.0.13.md)／[代码回退记录](Test/REPORT-RELEASE-20261221-CR166代码回退.md)。下方 12-21 的 0.0.14 构建替换记录保留为历史事实。

> **2026-12-21 · BUG-053 设置→通用页顶部与分组条滚动穿透回归（FEAT-013 · 已实现，隔离组件验证通过，待用户验收）**：用户反馈「设置->通用，又出现了菜单栏上面和顶部的穿透」。CR-168 后置规则把可见通用页 `.set-scroll` 顶内边距写回 `18px`、覆盖 CR-140 的 `0px`；本次撤销该覆盖，保留 CR-168 统一壳与其它页 18/24/28。设计 [UI-CR140-013-v2](UI/文档/UI-CR140-FEAT013-通用滚动边界.md)（视觉未改）；`verify-cr140-regression` **192/192**（6 组浅深×1440/1100/390、scrollTop 140/480/900/底、编辑选区/切页/真实滚轮 700ms）、`verify-cr168-software` **33/33**、`npm run build` exit 0；真实桌面 WebView2、完整发布回归、便携版重建未执行，10:20 已替换的便携版不含本修复。[BUG-053](PRD/BUG-053-设置通用页顶部与分组条滚动穿透回归.md)／[验证报告](Test/REPORT-BUG053-FEAT013-通用页滚动边界回归验证.md)。

> **2026-12-21 便携版已按当前工作区重建并替换**：按用户指令「打包替换 D:\devlop\NestCraft_portable」，以当前工作区（HEAD `a34348d` + 未提交改动）构建，已替换 `D:\devlop\NestCraft_portable\NestCraft.exe`，96,265,728 字节、SHA-256 `31D9A6FB…C6239F`、版本 0.0.14；被替换的 0.0.13 备份于 `D:\devlop\NestCraft_portable_backups\20261221-102012-716`。候选与替换后 exe 的隔离 MCP 冒烟均 7/7 通过，data 元数据清单前后一致，旁置文件与便携标记保留。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261221-便携版当前工作区构建与替换.md)。本次按打包维护处理，不声称全量验收或功能/视觉通过。

> **2026-12-19～20 正式版复验：不放行。** 用户已授权验收及发现问题直接编码；本轮按独立 Feature 工作包修复编排用户 MCP 权限旁路与原生配置继承缺口，维护 CR-137／146／153／157／166 回归脚本，保留真实失败与未验项。已有 GitHub `v0.0.14` 和 HEAD 的 CI 成功不代表本轮未提交修复已发布，也不替代逐 AC 验收。完整编排能力 `BUG-STORY170-03 / AC-52、56`、本机 worker 超时及部分视觉／原生场景仍未关闭。最新事实以[正式版验收报告](Test/REPORT-RELEASE-20261219-正式版验收与安全修复.md)为准；下方带日期记录保留当时结果，不作为本轮全部通过结论。

> 2026-12-20 · **CR-174 设置 → 模型路由精简重构（已授权编码 · 已实现，待验收）**：按用户确认「1.权重也要，2.多个模型，3.按推荐来。授权编码」在 `EPIC-007 / FEAT-014 / STORY-128` 正式落地前后端——① **系统内置默认 `Auto` 组**（固定 `route-auto` 置顶不可删/改名，仅配低/中/高三档多模型与自动向上顺延单开关，后台沿用离线轻量本地判定，前后端彻底移除全部测试/试算入口、`model_routing_simulate`、条件覆写规则/小数阈值/小模型裁判/防抖调参）；② **自定义纯模型路由组**（无模式切换、无试算，按顺序优先 / 流速优先 / 轮流均衡 / 权重分流选首位模型，第 1 个失败自动换下一个、全不可用再报错，完整保留 CR-118/122 上下文与首输出安全边界及 `v1/v2 → v3` 无损内存升格）。`UI-CR174-v2` 设计 **50/50**、`cargo check --lib`、Rust 契约 **41 通过 / 1 忽略**、`tsc --noEmit`、`vite build` 与正式软件组件 **35/35**（13 张软件截图与设计成对目视核验＋`UI-SCROLL-001` 700ms 动态滚轮三帧及嵌套隔离）全部通过；真实桌面端、用户库、外部供应商及用户验收待执行，未发布或替换便携版。[需求与 AC](PRD/CR-174-模型路由精简与默认Auto分层重构.md)／[Story](Plan/Story/STORY-128-模型路由组与上下文保持.md#cr-174-模型路由精简与默认-auto-分组重构2026-12-20待确认)／[技术方案](LLD/LLD-CR174-模型路由精简与Auto默认组技术方案.md)／[数据设计](DB/DB-CR174-模型路由精简配置设计.md)／[UI 设计 UI-CR174-v2](UI/文档/UI-CR174-模型路由精简与Auto默认组设计.md)／[可操作原型](UI/仿真原型UI.html?design=model-routing-cr174)／[正式实现验证报告](Test/REPORT-CR174-模型路由精简正式实现验证.md)。

> 2026-12-18 · **CR-173 全项目性能架构、人机交互协同、RepoMap 智能编排与性能棘轮全景升级（已授权先编码后落文档 · 已实现，待验收）**：按用户「整体对项目进行优化，不限于性能、交互逻辑等。可以看我们和github同类工具的差距提出优化方案」→「都做一下，授权先编码后写文档」跨四大支柱全量落地——① **性能与并发底座**：新增 `http_pool::shared_agent` 进程级 Keep-Alive / TLS 连接池（强制 `redirects(0)`）、`db::with_read_conn` 只读池扩展至 30 处、`SCHEMA_VERSION=3` 新增 `usage_message_parsed` 免 JSON 解析物化用量索引、知识库语义检索新增落盘库连续扁平 `i8` 向量矩阵缓存＋4 路展开点积、AI 长会话新增 `chat_messages_page` 游标分页＋超大工具输出按需拉取＋`mergeSubagentCalls` $O(N)$ `Map` 索引＋离屏 Turn 渐进挂载、编码区 20+ 语言包零静态依赖动态 `import()` 拆为 `0.67～37 kB` 微包、Git 2000 条提交历史与万行 `DiffView` 视口虚拟化、多窗口 `Active / Warm(Top 3 LRU) / Cold` 分级内存回收与显式「释放内存并关闭」；② **高频交互与跨模块协同**：重构 `Ctrl+K` / `Ctrl+P` 为跨 6 类实体（项目/需求/知识库全文/当前项目代码文件名/服务器/会话＋`>` 快捷命令模式）统一秒搜面板（`CommandPalette` + `global_search`）、顶栏铃铛升级为全局 `ActivityCenter` 通知抽屉、AI 会话新增零索引污染 Git Turn Checkpoints（一键回退对话与代码并自动留存保护快照）、输入框上方 `WorkspaceChangesBar` 变更审阅条＋着色 Diff 弹窗＋独立 Worktree 三方预检一键合并回主目录、编码区 `Ctrl+L` / 需求页 / 服务器终端选中日志一键投喂 AI、按模型真实 `vision` 模态动态放开图片输入，并修复 `base.css` `*::-webkit-scrollbar*` 确保嵌套子滚动容器严守 `UI-SCROLL-001`；③ **RepoMap 智能编排与浏览器提速**：纯 Rust 实现多语言跨文件符号依赖图＋前后端 Tauri `invoke` 语义桥接＋20 轮阻尼 PageRank＋有界凝聚聚类（`repomap.rs`），赋能逆向批次高内聚排序与正向代码节点 `.nestcraft/orchestration-runs/<runId>/repo-map.md` 自动注入，扩充侧栏浏览器紧凑快照非密码控件值摘要与批量微动作导航键；④ **防退化治理**：新增 `verify-performance-ratchet.mjs` 14 项性能棘轮门禁。`tsc --noEmit`、`vite build`（`App` 壳 `168.20 kB`）、`cargo test --lib --no-run`、**72 项 Rust 九域单测**、`MessageList` 保序单测 **18/18**、性能棘轮 **14/14** 与 Playwright 原型＋软件端到端 **18/18**（6 张浅/深截图目视核验＋`UI-SCROLL-001` 700ms 动态显隐）全部 0 错误通过；真实桌面端实操与用户验收待执行。[需求与 AC](PRD/CR-173-全项目性能架构交互体验与智能编排全景升级.md)／[技术方案](LLD/LLD-CR173-全项目性能架构交互体验与智能编排技术方案.md)／[数据设计](DB/DB-CR173-用量物化索引与会话检查点数据设计.md)／[UI 设计 UI-CR173-v1](UI/文档/UI-CR173-全局命令面板与会话检查点交互设计.md)／[可操作原型](UI/仿真原型UI.html?design=global-ux-cr173)／[验证报告](Test/REPORT-CR173-全项目性能架构与交互升级验证.md)。

> 2026-12-18 · **CR-172 知识库 Markdown 流程图、数学公式与常见扩展语法解析补齐（已授权编码 · 已实现，待验收）**：响应用户「我发现知识库中 md 文档有的流程图没有解析为图，而是代码，你需要修复，同时看看其他的有没有漏解析的，比如公式等」，归属 `EPIC-005 / FEAT-009 / STORY-238`。全链路只读审计现行 `markdown.worker.ts` + `MarkdownContent.tsx` + `linkRender.ts`，共定位 **8 类漏解析/错乱语法**并制定纯本地离线安全方案与 `UI-CR172-v1` 原型——① **Mermaid 多图种离线渲染**（`flowchart/graph`、`sequenceDiagram`、`classDiagram`、`stateDiagram-v2`、`erDiagram`、`gantt`、`mindmap` 等及 `mmd`/兼容围栏；解决无 `mermaid` 引擎与 `DOMPurify` 一刀切禁 `svg` 问题，提供图形/源码切换、矢量缩放灯箱、浅深主题同步及单图语法错误局部降级）；② **LaTeX 行内与块级公式**（`$...$` / `$$...$$` / ```` ```math ````；前置词法提取根除公式下标 `_` 被 `marked` 误拆成 `<em>` 斜体，本地离线 KaTeX 排版、防 `$100` 货币误判、宽公式块内按需横滚、单公式错误局部提示）；③ **其余 6 类漏解析同批补齐**：YAML Frontmatter 顶部属性胶囊栏（根除闭合 `---` 误变 `<h2>` 及污染右侧 TOC）、Callout / GitHub Alerts `> [!TYPE][+-]` 语义提示与折叠卡、Obsidian `![[内嵌图片|尺寸]]` 与 `[[#本页章节]]` 自锚点跳转、GFM `[^1]` 脚注双向跳转、复用工作台已有 CodeMirror 词法器的围栏代码着色与一键复制、`==高亮==` 及只读任务复选框。`UI-CR172-v1` 设计验证 **26/26（0 错误）**、13 张浅/深/宽/窄截图目视核验及 `UI-SCROLL-001`（700ms）动态显隐与嵌套隔离全部通过；用户 2026-12-18「授权编码」后已正式实现：`tsc --noEmit`、`vite build` 与 `node scripts/verify-cr172-software.mjs` 20/20（7 张软件截图、0 页面异常）通过。[正式实现验证报告](Test/REPORT-CR172-知识库Markdown扩展语法正式实现验证.md)。[需求与排查清单](PRD/CR-172-知识库Markdown流程图公式与扩展语法解析补齐.md)／[Story 与 AC](Plan/Story/STORY-238-知识库Markdown流程图公式与扩展语法解析.md)／[技术方案](LLD/LLD-CR172-知识库Markdown流程图公式与扩展语法渲染方案.md)／[UI 设计](UI/文档/UI-CR172-知识库Markdown扩展语法渲染设计.md)／[可操作原型](UI/仿真原型UI.html?design=knowledge-markdown-cr172)／[设计验证报告](Test/REPORT-CR172-知识库Markdown扩展语法设计验证.md)。

> 2026-12-18 · **CR-170 Java 插件注解/工具类跳转修复与语言插件显式参数配置（已授权先编码后落文档 · 已实现，待验收）**：按用户「安装了 java 插件，ctrl + 左键 点击注解/工具类 提示未找到定义，同时插件有些参数比如 maven/jdk 现在都是默认的，如果插件需要配置，需要增加一个配置操作，不要默认，就比如我的 maven 就不在.m2」在 `FEAT-007 / STORY-111` 与 `FEAT-013 / STORY-023` 双归属正式落地——① **跳转修复**（`src-tauri/src/commands/lsp/{config.rs,mod.rs,installer.rs,registry.rs,transport.rs,external.rs}`、`src/modules/editor/navigation/*`）：修复 Eclipse JDT.LS 单斜杠 `file:/d:/...` 与 `\\?\` verbatim 路径解析、`workspace/configuration` 按 section 返回配置数组并主动推送 `didChangeConfiguration`、开启 JDT 内存静态 Classpath 索引（保持 Maven/Gradle 全离线且禁 wrapper、零构建脚本执行）并注入 `-Dfile.encoding=UTF-8` 与 `-Dmaven.repo.local`、接入 `language/status` `ServiceReady` 有界等待重试与 `typeDefinition` 兜底、点击 `@Annotation` 自动对齐 `@` 偏移、语法索引深度 12→20 并补齐 Java 点分 `import` 与 `Qualifier.method()` 限定调用；② **显式配置**（`src/modules/settings/{pluginStore.ts,SettingsPlugins.tsx,plugins-cr157.css}`、`src/App.tsx`、`src/modules/editor/index.tsx`）：为需要外部路径的插件新增卡片/抽屉「配置」入口与「插件参数配置」面板（JDK 17+ 必填并真实校验主版本、自定义 Maven 本地仓库 / `settings.xml`、原生选择目录与文件、按需「扫描本机候选填入草稿」仅在主动点击时填表单），`lsp-java` 未配置时明确标记「待配置」并**绝不静默默认 `~/.m2`**，保存后桥接 `nestcraft-maven-settings.xml` + `-Dmaven.repo.local` 并自动清理旧索引缓存，编码区底部琥珀色状态条可一键「配置插件」直达。`tsc --noEmit`、`vite build`、`cargo check --all-targets`、Rust `commands::lsp` 单测 **16/16**、设计 `verify-cr160-design.mjs` **26/26**、既有 `verify-cr160-software.mjs` **15/15** 与 CR-170 端到端 `verify-cr170-software.mjs` **18/18（0 错误）** 全部通过（含 5 张浅/深截图目视审查与 `UI-SCROLL-001` 700ms 动态显隐）；真实 Tauri 桌面宿主、本机真实 `jdtls` 手工点按、便携版替换与用户验收待执行。[需求与 AC](PRD/CR-170-Java插件注解工具类跳转修复与语言插件显式参数配置.md)／[技术方案](LLD/LLD-CR170-Java注解工具类跳转修复与插件显式配置方案.md)／[UI 设计 UI-CR160-v2](UI/文档/UI-CR160-编码区LSP导航与语言插件设计.md#cr-170--ui-cr160-v2-增量插件显式参数配置与待配置联动2026-12-18)／[可操作原型](UI/仿真原型UI.html?design=editor-lsp&scene=needs-config)／[验证报告](Test/REPORT-CR170-Java注解工具类跳转与插件显式配置验证.md)。

> 2026-12-18 · **CR-169 知识库知识图谱全自动零按钮界面、多格式隐藏 Markdown 中转与自动关系连线优化（已授权编码 · 已实现，待验收）**：按用户「授权你把以上所有都处理完成」在 `FEAT-045 / STORY-179 · STORY-172` 单特性工作包正式落地——① **零运维按钮全自动画布**（`CardGraph.tsx` / `card-graph.css` / `Reader.tsx`）：工作区与管理菜单统一命名为「知识图谱」，彻底移除顶栏 6 按钮与搜索框、右下新建卡片及弹窗、底部常驻横幅按钮与浮层人工审批/删卡/成员管理按钮，50+ 篇大库后台空闲自动分批续跑，仅同步进行中于右上角显示无按钮静默脉冲胶囊、完即自动淡出；② **隐藏 `.ai-md/<noteId>.ai.md` 多格式翻译中转与 100% 原件溯源**（新增 `kb_ai_markdown.rs` + `knowledge_files.rs` 命名空间守卫）：纯本地离线将图片（Windows `Windows.Media.Ocr` 系统级离线 OCR）、Excel/XLS/CSV（`calamine`/`csv` 标准 GFM 表格）、PPTX（空间坐标排序+表格+演讲者备注）、DOCX（标题层级+GFM 表格）、PDF/HTML/SVG/脑图/流程图翻译为带块级 `@prov` 原件坐标的隐藏 Markdown，目录树、文件监听、快照编目与知识图谱四重隐身零暴露，原件更新自动重译、原件删除物理级联清理 `.ai-md`，所有卡片锚点与点击证据 100% 指向原格式文件；③ **跨格式四维零成本自动连线**（`kb_cards.rs` `sync_auto_links`）：同篇结构论证、`[[双链]]`/嵌图/文件名引用、跨格式方法/概念枢纽与共享核心术语星簇直接产出 `status='asserted'` 生效连线，悬停/点选节点高亮一度邻域连线并轻绘零碰撞谓词微标。`tsc --noEmit`、`vite build`（`CardGraph` 按需子包 `29.41 → 20.95 kB`，-28.8%）、`cargo check --all-targets`、**70 项 Rust 单测**（`ai_markdown` 3/3、`cards` 44/44、`links` 5/5、`files` 5/5、`performance` 13/13）、设计 31/31 与正式软件组件 21/21（14 张成对截图对照 + `UI-SCROLL-001` 700ms 动态滚动）全部 0 错误通过；真实桌面端实操与用户验收待执行。[需求与 AC](PRD/CR-169-知识库知识图谱全自动零按钮界面与自动关系连线.md)／[技术方案](LLD/LLD-CR169-知识库知识图谱全自动零按钮与自动连线方案.md)／[工作包](LLD/WP-CR169-FEAT045-知识图谱全自动与多格式中转工作包.md)／[UI 设计](UI/文档/UI-CR169-知识图谱零按钮全自动星链设计.md)／[可操作原型](UI/仿真原型UI.html?design=knowledge-graph-cr169)／[验证报告](Test/REPORT-CR169-知识图谱全自动零按钮与多格式中转验证.md)。

> **2026-12-18 便携版已按当前工作区重建并替换**：按用户指令「打包替换 D:\devlop\NestCraft_portable」，经确认以当前工作区（HEAD `8b1cfd6` + 未提交改动）为构建源，已替换 `D:\devlop\NestCraft_portable\NestCraft.exe`，91,222,016 字节、SHA-256 `77566731…694B`、版本 0.0.13；被替换的 0.0.13 发布版（87,796,224 字节，`4928AFF9…7512`）备份于 `D:\devlop\NestCraft_portable_backups\20261218-114211-744`。首轮构建因 `codex_child_dispatch.rs` 未提交改动中 JSON 变量遮蔽 Channel 导致 E0308 失败，做仅改名的最小修复后构建 exit 0；候选与替换后 exe 的隔离 MCP initialize／ping／73 工具目录均通过，退出码 0、stderr 为空。替换前后 data 均为 199,975 个条目、139,132 个文件、12,798,487,533 字节且清单差异 0；旁置文件、便携标记与说明保留。已按确认重启（窗口「栖造 NestCraft」，`setup_ready_ms=4482`）。完整 GUI 功能、成对视觉对照、真实 CLI／供应商、完整 `cargo test` 及用户验收未执行。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261218-便携版当前工作区构建与替换.md)。

> 2026-12-18 · **CR-168 设置中心统一、模型检测重构、模型视觉回填与 Office 打开修复（已授权编码 · 已实现，待验收）**：用户同条提出四项——① 设置七页统一同一 `1040×700` 弹窗（去掉路由 760 特判等 `:has` 变高）＋统一 68px 页头 / 18-24-28 正文 / 42px 二级页签，并整页重构**模型检测**为「配置卡→六格结果→20 针两列清单」；② 修复自动获取思考等级丢 `input` 模态（`deepseek-v4.1-flash`、`gpt-6.1-sol` 视觉未勾选），`think_kb::Entry` 新增 `vision`、`resolve_efforts` 按 vendor→knowledge 回填；③ 修复 `check_xml` 把 `word/_rels/settings.xml.rels` 的 `attachedTemplate` 关系类型误当外部更新字段、并放行 `hyperlink` 外部关系；④ 所有关闭按钮 `title` 精简为「关闭」。[需求与 AC](PRD/CR-168-设置中心统一与模型视觉及Office打开修复.md)／[技术方案](LLD/LLD-CR168-设置中心统一与模型视觉及Office打开修复方案.md)／[UI 设计](UI/文档/UI-CR168-设置中心统一与模型检测重构.md)／[可操作设计](UI/仿真原型UI.html?design=settings-cr168)／[验证报告](Test/REPORT-CR168-设置中心统一与模型视觉及Office修复验证.md)。

> **CR-166 当前：已授权编码，开发中（2026-12-18）**。用户明确「授权编码开发，都按照推荐的执行」，`cr166-backend`（FEAT-025：S166-01～07 加固与定向单测 **22/22**，`cargo check --lib` exit 0；共享 `lib test` 待并行编排未跟踪测试文件 `E0603` 收敛后复跑）与 `cr166-frontend`（FEAT-010：`tsc`、`vite build`、聊天单测 **48/48**、统计回归 **27/27**、第八轮正式组件及 6 区域动态滚动 **316/316 通过 / 156 图**）已完成本轮返工；经逐张图审 V166-01～04 及核心过程层级已修复，因跨特性 `StatsBar` 底栏差异 `V166-R1` 及真实 Tauri/CLI 未执行，整体保持开发中，不标记视觉通过或待验收。[工作包](LLD/WP-CR166-正式实现与集成.md)／[集成验证报告](Test/REPORT-CR166-能力传递与思考界面集成验证.md)。下方 CR-166“仅设计/未授权”段保留为授权前历史记录。

> 2026-12-18 · **CR-165 编排（正逆向）、知识库（图谱与文件打开）、服务器与全局底座深度优化（已授权先编码后落文档 · 已实现，待验收）**：按用户明确编码与次序授权完成四大域深度优化——**编排**（`FEAT-031 / FEAT-005`）：修复 `reverse@6` 跨运行续扫漏配、核心业务目录与入口权重优先切窗、扩充多语言路由/IPC/SQL 静态锚点（24/文件）与取证上下文窗口、模型 JSON 围栏/对称索引容错、跨槽语义归一化合成抑制碎片 Epic/Feature、可读 Markdown 对账与单坏档隔离，补齐正向 `requirements-context.json` 与 `memory/index.json` 摘要注入、自定义 `headers_json` 全链路透传、普通正向节点已启用 MCP 挂载、`Notify` 毫秒级即时调度、锁外源码盘点及 `run::list` 单次聚合；**知识库**（`FEAT-045 / FEAT-009`）：知识卡片星图按库 SWR 内存缓存＋550ms 空闲预取＋隐藏保活＋Canvas $O(N)$ 绘制＋后端 `.cards` 指纹跳过与 `hydrate` 单卡索引实现 0ms 瞬显，`Reader` 拆出 7 个按需 `lazy` 子包（**`1,824.52 → 259.06 kB`，-85.8%**），同版本文件缓存瞬开、小文件单次 `kb_read_file` 直读、反向引用延迟单程补全、PDF 256KB Range＋16 并发大纲＋SHA 缓存、OnlyOffice 延迟后台预热＋固定优先端口激活静态缓存＋原件 SHA 缓存；**服务器**（`FEAT-016 / FEAT-017`）：已信任主机单次 SSH 握手直连（省去前置 `probe` 双重握手）、切页签保活 `TerminalPane` 不重开 PTY、原生 SSH `window_change` 与 `eof/close` 根除 `stty` 注入与僵尸 shell、按键零 SQLite 查询与有序微批、长驻 `SftpSession` 复用与流式限流防 OOM、部署日志 8 路并发读取、真实瞬时 `ΔCPU` 采样（修复单核列偏移 Bug）与工作台磁盘容量展示；**全局底座**（`FEAT-001 / FEAT-013 / FEAT-007 / FEAT-011`）：新增 WAL 只读连接池 `db::with_read_conn` 与 `message` 时间索引（`SCHEMA_VERSION=2`），剥离 `weather`/`skill_list`/`providers`/`fs*` 锁内阻塞 IO 并异步化，旧 `%APPDATA%` 迁移指纹跳过与 41MB 模型迁移入后台，切断拖拽 `aiWidth` 60fps 全应用重渲染，设置一级页按需挂载，编码区防抖内延后 `doc.toString()`，AI 聊天流式 Markdown 节流与隐藏粒子动画休眠。`tsc --noEmit`、`vite build`、`cargo check --all-targets`、**846 项 Rust 单测**（含编排 466/466、服务器 153/153、卡片 43/43、预览 61/61）与 **334 项前端/Playwright 组件检查**全部 0 错误通过；真实桌面端与用户验收待执行。[需求与 AC](PRD/CR-165-编排知识库服务器与全局底座深度优化.md)／[技术方案](LLD/LLD-CR165-编排知识库服务器与全局底座深度优化方案.md)／[验证报告](Test/REPORT-CR165-编排知识库服务器与全局底座深度优化验证.md)。

> 2026-12-18 · **CR-166 AI 会话子智能体能力传递、侧栏效率与思考过程界面优化（待确认 · 仅需求与可操作设计，未授权编码）**：分双轨道复用既有 Feature——轨道 A（`FEAT-025 / STORY-129`）解决 Skill 仅 Claude 挂载且泄露停用项、单点未授权 HTTP MCP 阻断启动、只读子智能体全量加载写工具及 `session_id=None` 丢失 Worktree/会话搜索授权目录四大缺陷，补齐 `<nestcraft_capabilities>`、按需裁剪与实时 `activity` / 能力快照；轨道 B（`FEAT-010 / STORY-124` + `STORY-080`）取消思考区内联展开子智能体会话内容，改为紧凑「他在干嘛」实时活动跳转卡（点击直达 `SubagentPanel`），统一过程单轴时间线与宽距圆角，侧栏头部弹性防碰撞、360px 宽度回收、新增输入框「当前能力」状态浮层及详情页已传能力条＋兄弟切换。`UI-CR166-v1` 设计验证 26/26（0 异常）、11 张浅深宽窄截图目视审查与 `UI-SCROLL-001`（700ms）动态/嵌套隔离通过；正式源码未修改。[需求与 AC](PRD/CR-166-子智能体能力传递与AI思考过程界面优化.md)／[技术方案](LLD/LLD-CR166-子智能体能力传递与AI思考界面方案.md)／[UI 设计](UI/文档/UI-CR166-AI思考过程与子智能体侧栏优化.md)／[可操作原型](UI/仿真原型UI.html?design=chat-thinking-cr166)／[设计验证](Test/cr166-design-results.json)。

> **CR-155 当前为部分修复、开发中，未发布。** 编排独立品牌名单已移除，候选／模型／权限同源、共享CLI驱动和真实节点文件审批已接线，前端构建及模板37项／候选8项／审批helper5项通过；正式组件候选92项、审批28项局部验证通过；真实 Grok 1.0.100＋production工具策略网关三场景通过，编排回归 461/461（含新增平台只读工具拒绝写用例）。**普通ACP执行已接入只读工作台工具，但仍缺已启用MCP、原生终端／构建与平台写审批（BUG-STORY170-03）**，Kimi/MiMo真实链、真实IPC／文件提交与完整桌面验收未闭环，不能声称“彻底修复”。[最新验证与缺口](Test/REPORT-CR155-编排复用会话执行能力验证.md#4-最新集成状态2026-12-17)／[Story](Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr155)。

> 2026-12-18 · **CR-167 AI 会话三层记忆架构与知识库个人记忆去污优化（已授权先编码后文档 · 已实现，待验收）**：响应用户「现在什么都往知识库的个人记忆里面写，不太合适，需要区分会话的临时记忆，什么值得整个项目记忆，什么值得抽取为全局的个人记忆……包括界面」诉求，归属 `FEAT-026 / STORY-105·106·108·109`。建立 **会话临时记忆（`session:<id>`，单次对话便签、随会话删除自动清理）**、**项目长期记忆（`project:<id>`，项目架构与规范隔离共享）** 与 **全局个人记忆（`global`，高重要度 `≥3` 且 `trust='own'` 硬门禁，唯一同步写入「个人记忆」知识库 Markdown）** 三层分流架构；5 个 `memory_*` 工具扩展 `session|project|personal` 且默认写向低层收敛，新增跨层晋升/降级、手动新增、会话清空与三层实时概览命令；知识库「记忆」页升级为三层记忆治理中心（三列层级卡、二级项目/会话目标栏、一键提炼到项目/升为个人/降级移出知识库、画像摘要编辑），AI 会话顶栏新增三层记忆快捷浮层与临时记忆角标（`UI-FEAT-026-v3`）。`cargo check --lib`、Rust 记忆单测 28/28、工具目录预算 `cr111_catalog_budget` 5/5、`tsc --noEmit`、`vite build` 全部通过；真实 Tauri 桌面窗口成对截图与用户验收待执行。[需求与 AC](PRD/CR-167-AI会话三层记忆架构与知识库去污优化.md)／[技术方案](LLD/LLD-CR167-AI会话三层记忆架构与界面治理方案.md)／[UI 设计](UI/文档/UI-FEAT-026-记忆管理界面.md#cr-167--ui-feat-026-v3三层记忆治理中心与会话记忆浮层2026-12-18)／[可操作原型](UI/仿真原型UI.html?design=memory-scopes)／[验证报告](Test/REPORT-CR167-AI会话三层记忆架构与界面优化验证.md)。

> 2026-12-17 · **CR-164 设置 → 能力管理页面布局统一重设计（已授权编码 · 已实现，待验收）**：响应用户「skill/mcp/tool/search 感觉不太协调、有点 low」反馈，归属 `FEAT-013 / STORY-078`（搜索页跨域关联 `FEAT-027 / STORY-177`）。统一能力工作台双层头部（固定标题＋上下文主次操作、带图标与实时计数的四页签子导航＋右侧搜索/筛选）；统一 32×18 开关与 10px 卡片；Skill 双列定高技能卡＋内嵌右侧滑出抽屉（编辑/文件夹识别/跨 Agent 扫描）；MCP 双列结构化连接卡（STDIO/HTTP 协议徽章、等宽命令条、连接健康与 HTTP 认证分离）；Tools 分域折叠卡组＋总开关告警＋风险筛选＋三列对齐工具行；搜索编号回退流水线、引擎徽章、就近内联测试结果、2×3 参数栅格、可折叠安全条与规范停靠底栏。`UI-CR164-v1` 设计验证 70/70（0 异常）、18 张浅深宽窄截图图审及 `UI-SCROLL-001` 动态显隐与嵌套隔离通过；2026-12-17 用户「授权编码」后已按 UI-CR164-v1 在 `src/modules/settings/` 正式落地：`tsc`、`vite build`、软件组件验证 29/29（0 页面异常，8 张截图）通过，真实 Tauri 桌面窗口与用户验收未执行。[软件验证](Test/cr164-software-results.json)。

> 2026-12-17 · **CR-163 全项目性能优化与代码复用（核心项已实施，待验收）**：针对启动慢、需求加载慢、代码冗余与问题写法，前后端审计后按 5 个工作包推进，本轮实施 WP-1／WP-2／WP-3 核心项。SQLite 增加 `synchronous=NORMAL` 并用 `PRAGMA user_version` 门控结构迁移（热启动不再重跑数百条 DDL 与全表回填，含中断回收语义的迁移仍每次执行）；`list_projects` 由 `2N` 次 `COUNT(*)` 改为单次聚合并补覆盖索引、兼容中文「已完成」；需求扫描拆为「枚举取指纹 + 按需读取解析」，指纹未变时零读取零写库，前端新增项目级共享加载；全文预览改微批发布并跳过预览模式的全 DOM 标题扫描；导图改 O(N) 邻接表；项目快照层层直传消除 3 次 `list_projects` 瀑布流；`git_status` 由 5 个 `git.exe` 合并为 2 个；设置中心与编码区/编排画布按需加载；`ipc_goal_temp` 等含硬编码开发机路径的临时入口改为仅 debug 构建。构建产物 `App` 393.6→161.89 kB、`Workspace` 1,550.38→466.08 kB；`cargo check --all-targets`、`tsc`、`vite build` 与新增 6 项测试及需求/项目/util/git 定向回归通过。保守策略继续有效（Native Office 不删、旧逆向只读、关闭窗口保留实例）；真实冷启动计时、真实 GUI 动态行为与成对视觉对照未执行。[需求与 AC](PRD/CR-163-全项目性能优化与冗余代码收敛.md)／[技术方案](LLD/LLD-CR163-全项目性能优化与代码复用重构方案.md)／[实施验证](Test/REPORT-CR163-性能优化实施验证.md)。

> 2026-12-17 · **CR-162 设置 → SDK 与 CLI 三新执行器统一全局 npm 安装、界面对齐与路径规范化（已授权编码，已实现，验证中）**：响应用户反馈 MiMo / DSH / Kimi 在设置 → SDK 与 CLI 中多出「可执行文件路径」「工具来源」等割裂字段、未装在全局 Node 且路径带 `//?/` / `\\?\` 前缀的问题，归属 `FEAT-015 / STORY-174`。按用户确认「权限参考 ccgui 的逐 CLI 权限选项、DSH 不区分稳定/预览、其他按推荐」正式落地：6 款执行器统一全局 `npm install -g` / `npm uninstall -g` 装卸与检测，删除 CLI 管理 4 块冗余区域，全链路剥离 Windows verbatim `\\?\` / `//?/` 路径前缀，权限按 ccgui 逐 CLI（Claude/Codex 5 档，Grok/Kimi/DSH/MiMo 3 档），保留 `engines.node` 预检与旧 `sdk-managed` 兼容。`tsc`、`cargo check --lib` 与 `sdk` 27 项 / `executor_capabilities` 6 项 / `external_config` 9 项测试通过；`UI-CR162-v1` 设计验证 27/27；真实全局 npm 安装与桌面视觉未验证。[需求与 AC](PRD/CR-162-SDK与CLI新执行器统一全局安装与界面对齐.md)／[技术方案](LLD/LLD-CR162-SDK与CLI新执行器统一全局安装与路径规范化.md)／[UI 设计](UI/文档/UI-CR162-SDK与CLI六执行器统一管理设计.md)／[可操作原型](UI/仿真原型UI.html?design=sdk-cli-cr162)／[验证报告](Test/REPORT-CR162-SDK与CLI新执行器统一全局安装与路径规范化验证.md)。

> 2026-12-17 · **CR-161 设置 → 模型路由规则与高/中/低难度分层（已授权编码，正式实现与集成验证中）**：响应用户优化「设置 → 模型路由」界面与功能、支持按任务难度（高/中/低）负载模型的诉求，结合开源路由项目机制调研，归属 `FEAT-014 / STORY-128`。新增双模式路由组（**难度分层路由**高/中/低三档独立池 + 顺序/轮流/流速/权重分流 + 思考建议 + 跨档顺延；**基础负载组**无损兼容 CR-118 并可一键升格）、声明式条件覆写规则（长度/图片/工具/工具连错/关键词/正则）、本地毫秒级 8 维评分器（省流/均衡/质量三预设 + 防抖保持轮次 + 可选低置信度小模型裁判）与**离线路由试算器（Dry-Run）**，保持 CR-118/122 全部上下文与首输出安全边界。`UI-CR161-v1` 可操作原型先行验证 35/35，2026-12-17 用户「授权编码」后已接入正式路由内核、网关与设置组件；TypeScript/Vite 检查通过，最终 Rust **42通过/1忽略**，新增真实试算回执 **43通过/1忽略**（正式 `simulate_with_candidates` 的 4 条八维回执），真实设置组件 **78/78通过**（14 组成对截图，1440/900/390 各自浅深、列表与抽屉，试算由真实 Rust 回执驱动）；整体仍验证中，继承壳视觉差异、原生 Tauri 命令层/用户 DB 与外部供应商未闭，390 第三子页签需横向滚动（CR161-V04）。详见 [正式验证报告](Test/REPORT-CR161-模型路由分层实现验证.md)。未发布、未替换便携版、未用户验收。

> 2026-12-17 · **CR-159 知识库与服务器管理页面差异化特色重设计（已实现，待验收）**：按用户「授权编码」由 `FEAT-008` 与 `FEAT-016` 独立单特性工作包正式落地 `UI-CR159-v1`：在保证同页卡片宽高严格统一的前提下，建立与项目管理截然不同的领域视觉母题——**知识库**（FEAT-008 / STORY-138）采用「典藏书册与档案卷宗」风（2～3 列宽幅定高 `172px` 书册卡、左侧彩色装帧书脊与书页叠影、右上票据式「篇数 / 索引 vX」藏书章、中段盾牌 AI 授权带，保留 CR-123/129 双击与正面按钮契约）；**服务器管理**（FEAT-016 / STORY-035）采用「机架刀片与硬件遥测台」风（3～4 列定高 `212px` 机架卡、顶部状态导轨、纯白官方 OS 铭牌与采样指示灯、`user@ip:port` 终端端点胶囊、三联 CPU/内存/磁盘阈值变色水位仪表舱，保留 CR-075 无连接开关与自动连接规则）。`tsc`、`vite build`、设计 29/29 与正式生产包 25/25（含 12 组同视口成对截图与 `UI-SCROLL-001` 动态滚动）通过；真实桌面端、真实本地库/远端 SSH 与用户验收未执行，便携版未替换。[需求与 AC](PRD/CR-159-知识库与服务器管理差异化特色重设计.md)／[FEAT-008 工作包](LLD/WP-CR159-FEAT008-知识库典藏书册重设计.md)／[FEAT-016 工作包](LLD/WP-CR159-FEAT016-服务器机架遥测重设计.md)／[UI 设计](UI/文档/UI-CR159-知识库与服务器管理差异化特色设计.md)／[知识库原型](UI/仿真原型UI.html?design=knowledge-cr159)／[服务器原型](UI/仿真原型UI.html?design=servers-cr159)／[验证报告](Test/REPORT-CR159-知识库与服务器差异化重设计验证.md)。

> 2026-12-17 · **CR-160 编码区多语言 LSP 语义导航与包内类只读跳转（方案 C · 已实现，待验收）**：按用户「授权编码实现」完成正式落地：Rust 通用静态只读 LSP 宿主（覆盖 Java / .NET C# / Python / TS-JS / Vue / HTML-CSS / C-C++，严格禁止自动构建与运行用户代码）、外部依赖与 `jdt://` / `csharp-meta://` / `jar:` 受控只读通道与反编译只读页签（支持链式跳转与 `Alt+←` 返回）、方法级实现跳转、Ctrl 悬停签名浮层、语法索引平滑降级，以及「设置 → 插件」新增 6 大代码语言分析插件与分类筛选。`cargo check --lib`、Rust LSP 单测 9/9、`tsc`、`vite build`、既有编码阅读回归 40/40、设计验证 26/26 与真实软件组件验证 15/15（含 3 场景图审修复与 `UI-SCROLL-001` 动态显隐）全部通过；真实桌面端、实网下载语言服务器与用户验收未执行，未发布。[需求与 AC](PRD/CR-160-编码区多语言LSP语义导航与包内类只读跳转.md)／[技术方案](LLD/LLD-CR160-编码区多语言LSP语义导航与包内类只读跳转.md)／[UI 设计](UI/文档/UI-CR160-编码区LSP导航与语言插件设计.md)／[软件验证](Test/cr160-software-results.json)。

> 2026-12-17 · **CR-158 项目管理页面重设计与卡片宽高统一（已实现，待验收）**：按用户「授权编码调整」正式落地 `UI-CR158-v1`：重设计为一体化筛选搜索工具栏、响应式等宽列栅格（2560px 5 列 / 1920px 4 列 / 1440px 3 列 / 1100px 2 列 / ≤720px 1 列，筛选剩 1～2 项仍保持单列轨道宽）及定高 `196px` 四段水平线对齐卡片（头部 / 中段槽 / 内嵌需求进度槽 / 两端底栏），缩写 37 位长 `proj-<hex>` 编号并完整保留 CR-070/073 图标浮层、编辑弹窗与 CR-144 空描述保护。`tsc`、`vite build`、设计 31/31 与正式生产包 23/23（含 4 档视口浅深 10 组成对截图与 `UI-SCROLL-001` 动态滚动）通过；真实桌面端与用户验收未执行，便携版未替换。[需求与 AC](PRD/CR-158-项目管理页面重设计与卡片宽高统一.md)／[方案](LLD/LLD-CR158-项目管理页面重设计与宽高统一实现.md)／[UI 设计](UI/文档/UI-CR158-项目管理页面重设计与宽高统一.md)／[可操作原型](UI/仿真原型UI.html?design=projects-cr158)／[验证报告](Test/REPORT-CR158-项目管理重设计与宽高统一验证.md)。

> 2026-12-17 · **CR-157 插件统一迁入设置中心管理（已实现，待验收）**：按用户「授权编码」正式落地：知识库左侧活动栏移除「插件」，设置弹窗新增「插件」一级分类，支持「已安装 / 未安装 / 全部」Tab、重设计卡片与内嵌详情抽屉、官方 Logo、软件更新同源 GitHub 加速及进度/线路透传、知识库缺失态直达设置插件页。`tsc`、`vite build`、`cargo check --lib`、设计 37/37 与真实组件 34/34（含成对截图与 UI-SCROLL-001 动态显隐）通过；真实桌面端、实网下载与用户验收未执行，未发布。[需求与 AC](PRD/CR-157-插件统一迁入设置中心管理.md)／[UI 设计](UI/文档/UI-CR157-设置插件统一管理.md)／[可操作原型](UI/仿真原型UI.html?design=settings-plugins)／[软件验证](Test/cr157-software-results.json)。

> 2026-12-17 · [FEAT-045](Plan/Feature/FEAT-045-知识卡片层.md)／[STORY-179 AC-12～15](Plan/Story/STORY-179-知识卡片自动生成与自动维护.md) 星图节点按 [UI-CR137-v3](UI/文档/UI-CR137-知识卡片星链与卡片浮层.md#3-节点尺寸与-点选范围v3) 补做正式实现：普通 4px／枢纽 7px 单色实心微星，景深 88%～112%，悬停／选中 3px 外沿细环，命中鼠标 11px／触控 22px。组件专项 42/42、构建 exit 0、既有组件回归 61/61；真实桌面端与真实知识库未验证，未发布，待验收。[工作包](LLD/WP-CR137-FEAT045-微星节点.md)／[验证](Test/REPORT-CR137-FEAT045-微星节点验证.md)。

> 2026-12-17 · CR-155 已获用户「授权编码，彻底修复此类问题」。FEAT-031/STORY-170 正式编码中，按已发送 AI 会话可用执行器同源构造编排候选；外部 CLI 通过真实发行版本与会话驱动资格检查。受限评审继续绑定 run/attempt 冻结材料。可视设计与展示核验先行，发布、便携替换和真实付费全仓任务未授权。[需求与 AC](PRD/CR-155-编排复用会话执行能力与选择一致.md)／[工作包](LLD/LLD-CR143-通用编排与需求入口方案.md#cr155)。

> 2026-12-17 · [CR-156 工作区三项界面修正](PRD/CR-156-工作区三项界面修正.md)：设计页左轨「文／界／案／库」文字恢复为 UI-CR073 的图标；编码区资源管理与 Git 管理左侧栏共用同一宽度（默认 351px，拖动后切换菜单不变）；服务器工作台切换窗口页签不再断开、断开后切回不自动重连并显示「重新连接」按钮。源码、类型检查与前端生产构建通过；视觉、真实端到端与用户验收未执行。[方案](LLD/LLD-CR156-工作区三项界面修正.md)／[UI](UI/文档/UI-CR156-工作区三项界面修正.md)／[验证](Test/REPORT-CR156-工作区三项界面修正验证.md)。

> 2026-12-17 · [CR-155 编排复用会话执行能力](PRD/CR-155-编排复用会话执行能力与选择一致.md)：已定位 Codex 受限评审 Claude-only 门禁和 Grok 评审名单禁用；现行目标是会话／编排执行器、模型与驱动同源，保留指定材料权限边界。本轮仅定位与需求／技术方案，未修改软件。[AC-51～56](Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#cr155)／[方案与验证边界](LLD/LLD-CR143-通用编排与需求入口方案.md#cr155)。

> 2026-12-17，FEAT-025／STORY-129 的 BUG-STORY129-01 局部修复待验收：失败本地安全技术诊断、启动早退统一收尾、permission 省略继承指引已补；57项子代理回归与1项schema合同通过。原始Claude启动原因仍未知，未验证真实供应商、未部署、未用户验收。[实际修改、失败命令与结果](Test/REPORT-CR115-接续验证.md#bug-story129-012026-12-17-局部修复与验证)。

> **2026-12-16 便携版 0.0.12 已从已提交版本重建并替换**：按用户明确要求仅基于已提交 HEAD `5f305b0` 构建，已替换 `D:\devlop\NestCraft_portable\NestCraft.exe`，91,636,736 字节、SHA-256 `B4820342…`；被替换的 0.0.10（81,307,648 字节，`DAB708E2…`）备份于 `D:\devlop\NestCraft_portable_backups\20261216-143432-935`。干净 detached worktree 构建 exit 0，前端与 Rust release 构建通过；候选及替换后 exe 的隔离 MCP initialize／ping／73 工具目录均通过，退出码 0、stderr 为空。替换前后 data 均为 115,213 个文件、9,893,784,571 字节，路径／类型／大小／修改时间清单一致；旁置文件、portable 标记与说明保留。桌面 GUI 冒烟、完整功能／视觉、真实 CLI／供应商及用户验收未执行。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261216-便携版0.0.12已提交版本构建与替换.md)。

> **2026-12-16 · CR-151 reverse@6 自动完成与韧性要求已明确，正式实现及回归以本轮报告为准。** 用户要求运行后不再人工审核／确认，可信宿主自动校验并写入可确定的 Epic／Feature／Story，随后从需求页查看；429 等暂态模型故障有限退避，只重跑失败范围，单范围失败不阻塞独立成果。歧义、冲突、认证错误及未核范围记录原因并保护本地内容；`reverse@1～5` 已保存流程不迁移。当前需求、AC、方案、工作包与可查看 UI-CR151-v3 设计见[需求](PRD/CR-151-多轮逆向与逐项差异确认.md#reverse6-当前自动完成要求)／[Story-142/143/170](Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr151)／[方案](LLD/LLD-CR151-多轮逆向与逐项差异确认.md#7-reverse6-自动落树与模型失败恢复2026-12-16)／[工作包](LLD/WP-CR151-多轮逆向逐项接纳工作包.md)／[UI-CR151-v3](UI/仿真原型UI.html?design=orchestration&scene=reverse-v6&fresh=1)。正式实现、单范围恢复、需求树回读、真实逆向语义质量和 UI-SCROLL-001 动态对照均以本轮验证报告逐项判定，不以原型或历史运行代替。

> **2026-12-14 reverse@5 历史 A/B 实测：完整自动链路失败，随后完成人工补充项目与内容对照草稿。** A 为 28 Epic／67 Feature／228 Story，其中原产品对照范围 10／31／156；22 处类型大小写规范化未改业务正文。纯代码 B 为 617 文件；最新完整模板运行读取 111 个完整文件、9 个部分文件及 2,610,997 字节，随后三个取证节点在模型调用前被状态检查误取消，无自动需求候选。按已封存的 237 个源码入口独立整理并写入另一个平台项目：15 Epic／79 Feature／237 Story，729 条源码引用已核验；312 点内容审阅的机器草稿为全样本加权召回 16.5%，可比较产品项 18.5%，均非自动模板得分或人工验收。原纯代码项目及失败运行保留；运行器缺陷 BUG-CR151-AB-01 尚未修复。[续测与结果](Test/REPORT-CR151-纯代码与文档正文对照.md)／[方案与证据](Test/TEST-CR151-纯代码与文档正文对照.md)／[修复方案](LLD/LLD-CR151-多轮逆向与逐项差异确认.md#68-完整模板首次取证启动顺序缺陷方案未实施)。

> **2026-12-15 · CR-151 已完成一次全仓真实候选生成和小型多版本复测，语义质量与真实接纳仍待验收。** [打开审核设计](UI/仿真原型UI.html?design=orchestration&scene=reverse-reconcile&fresh=1) 覆盖从零、保留本地、逐项决定和同事改码；[打开模板与续扫设计](UI/仿真原型UI.html?design=orchestration&scene=reverse-v5&fresh=1) 覆盖新建 `reverse@5`、源码范围和部分结果恢复。[需求](PRD/CR-151-多轮逆向与逐项差异确认.md) · [实现方案](LLD/LLD-CR151-多轮逆向与逐项差异确认.md) · [工作包](LLD/WP-CR151-多轮逆向逐项接纳工作包.md) · [效果验证报告](Test/REPORT-CR151-逆向效果验证.md)。全仓冻结 793 个源码文件、17,189,220 字节，36 个文件完整核验、4 个文件部分读取、757 个文件未核验，确认读取 688,263 字节；生成 24 Epic、64 Feature、65 Story、484 AC 的 partial 候选，未写回需求树。小型预约夹具 v1→v2→同源码复查→v3 均成功，源码和本地需求指纹保持不变；同源码复查的标题与验收条件仍有模型波动。完整语义评分、逐项接纳、正式桌面端到端与动态视觉仍未验证。下方旧增补试验和独立的 [IPC-v4 纯源码对照](Test/REPORT-IPC-v4-20261213-正文语义对照.md) 保留各自结果。

> **2026-12-13 最新终态：entry-map三仓均失败，首因未知**。末轮候选构建exit0，entry-map离线35项通过；实际新v4 CLI协议stage核为entry-map副本，但三仓scan均initial+2修正后无有效完成帧、sealed0。原生stderr/DB未保留退出码与CLI输出，不能判定fixture协议还是进程原因；**相似度不可计算（不是0%）**，未评分。剩余最后槽暂不盲跑，须先有可验证诊断／修复；Origin、A197、r001602及slot1/2失败保留，不新Origin、不自动第四次。[原终态与准入决策](Test/REPORT-CR136-覆盖驱动六步优化-20261211.md#914-slot2终态与末轮修正2026-12-13)。

> **2026-12-13 最新：末轮候选构建中**。已按指定group/gpt-6.1-sol真实执行slot2，新模型生成正常，但scan只2/8域封存而超时、C空；T0/T1原60条未变，不能算新增。公开run_now漏baseline已修并通过真实入口回归；轻量入口地图／pathUpdates／只读导航已先设计后实现，定向25／核心301／check、模板21／tsc通过。新候选正在构建，随后同版本原生验证，合格后才剩余最后1槽；旧Origin/slot1/2不重置，当前仍无新相似度。[真实终态与末轮修正](Test/REPORT-CR136-覆盖驱动六步优化-20261211.md#914-slot2终态与末轮修正2026-12-13)。下方带日期阶段记录保留历史，不作为当前running状态。

> **2026-12-12 按用户指定直接改用group/gpt-6.1-sol，资格HTTP200**：用户明确要求换模型，已执行一次指定模型实际请求成功（有assistant回复、无重试），不再要求先恢复旧free-model账户。生成／relay／provider／评分的精确绑定正在收尾，待新隔离候选准入后续增补；旧Origin与已用1/3槽不改。此资格不是最终相似度，未产生新候选评分。[模型切换与实际证据](Test/REPORT-CR136-覆盖驱动六步优化-20261211.md#913-按用户指定切换groupgpt-61-sol2026-12-12实施中)。下方旧401及登录建议仅作历史，不是新模型前置条件。

> **2026-12-12 最新：真实全仓被上游登录撤销阻塞**。v4增补／域级流程已实现并经root311项／3guard/check与同候选原生34/33/39验证；第一真实run736da19b的8域收到WorkBuddy账户refresh token revoked的401，无候选，**新相似度不可计算（不是0%）**。请在magpie的Providers→WorkBuddy→对应账户Sign in again恢复登录后续测；不是缺编码授权。新槽1/3、剩2未启，relay已关闭，无后台full，未发评分，不盲重试。[原始401、终态及恢复条件](Test/REPORT-CR136-覆盖驱动六步优化-20261211.md#912-第一槽终态上游账户登录撤销阻塞2026-12-12)。

> **2026-12-12 域级扫描＋增补集成已受检，进入候选原生验证**：root独立283编排／2基础guard及check通过，运行writer广义309项通过（过滤差异不混）；前后端21项／tsc／前端build通过。已冻结正式602路径／13.87MB源码，独立字节／生产补集／CRLF校验通过；候选Tauri构建已exit0，129,392,640字节／SHA a1541c01…；同版本三仓首轮scan失败后，域scratch资料遗漏（BUG-CR136-20261212-01）已修，r001不可变602源独立通过，root最后311／3／check及凭证通道假上游ABI通过。修复候选1d8d…／129,411,584字节构建已exit0，新原生三仓已启动重验。尚未放行新full/评分、槽仍0，不能用技术通过冒新相似度。新默认reverse@4保旧版本，已有基线／reuse-create-needs_review保护原件。[最新实际过程与失败](Test/REPORT-CR136-覆盖驱动六步优化-20261211.md#99-主代理集成正式生产源及原生候选2026-12-12验证进行中)。

> **2026-12-12 新授权正式实现中：域级扫描＋已有需求查漏增补**。用户已明确“授权你编码等，我只要结果”并批准实现／新有界试验／最终评分计划；本次正式实现而非设计交付。默认增补模式保旧条目，reuse/create/needs_review分开；128KiB读取窗口与域级CLI调用分层，保全路径及原校验门。新独立批次最多3run、旧3槽失败不改；当前代码开发中，尚未集成／启动本批full或生成新分数。[授权及接口](LLD/LLD-CR136-默认逆向模板与项目适配.md#107-域级扫描与已有需求增补正式实施2026-12-12)／[本轮实际记录](Test/REPORT-CR136-覆盖驱动六步优化-20261211.md#98-域级扫描已有需求增补与最终评分新正式授权实施中)。下方仅设计及旧终态保留为历史，不否定本次明确编码授权。

> **2026-12-12 扫描分批调整，仅需求／设计**：用户「授权你调整」后已补scan-batch-v1可操作检查点、工具契约与可恢复分批方案；正式源码／构建／模型未动，不新增全仓预算。10种设计状态及恢复演示已核，1440浅宽／390深窄局部图审；完整动态滚动和软件对照未验，新设计未放行正式开发。[可查看原型](UI/仿真原型UI.html?design=orchestration&scene=reverse-scan-batches&fresh=1)／[方案§10.6](LLD/LLD-CR136-默认逆向模板与项目适配.md#106-scan-batch-v1工具契约与可恢复有界扫描2026-12-12仅需求设计)／[设计版本](UI/文档/UI-CR143-通用编排与节点会话.md#103-scan-batch-v1有界扫描检查点仅设计2026-12-12)。原3槽耗尽及相似度不可计算不变。

> **2026-12-12 新相似度实测终态**：最后slot3真实run `flowrun-5059806f09114cf89c9e8c38817d1c1b` 已failed，scan第1次执行约1796.8秒后超时、16个后继blocked，`candidates=[]`。**新相似度不可计算（不是0%），未发评分请求，全文主分未执行**。同fe307候选三类小仓确定性宿主后验34／33／39项及根编排256／256、smoke2／2通过，不能代替全仓真实模型质量。3槽全部耗用，不重置、不自动第4次；本增量验证未通过、未用户验收。[终态、失败与证据](Test/REPORT-CR136-覆盖驱动六步优化-20261211.md#96-最后slot3终态与新相似度结论2026-12-12)。

> **覆盖驱动六步v3本轮局部受检结果**：18节点模板与强合同／受限读取已实现，最终主代理独立编排256项、smoke2项通过；同fe307候选三类小仓确定性协议夹具完整闭环通过。实装Claude2.1.345限定双工具探针通过；Codex0.177.1额外暴露资源工具，不放行新受限模式，旧模式不改。最后全仓模型执行失败、无新相似度；局部通过不代替真实质量、完整动态视觉或用户验收。先前套件键序／命令名误判与ready绑定失败已修并保留原记录。[实际检查与全部失败](Test/REPORT-CR136-覆盖驱动六步优化-20261211.md)。

> **2026-12-11 覆盖驱动六步v3历史实施阶段（非当前状态）**：用户已批准正式优化、隔离试验与GitHub参考，并明确不开新会话、允许子代理（本任务流程例外）。18节点设计已先行登记局部准入；完整入口／能力分页／E/F/S/AC强合同独立22项通过，主代理复跑前端模板17项和评分脚本离线34项通过；受限评审网关正进行安全修正与组合验证。实装Claude在合成受限MCP完成双工具读取，但目录失败须宿主挡；Codex0.177.1仍额外暴露资源工具，不满足双工具门槛，未放行新模式。尚未发全仓模型请求、没有新相似度；不将局部通过当原生闭环／用户验收。[授权与方案](LLD/LLD-CR136-默认逆向模板与项目适配.md#10-覆盖驱动六步-v3-正式实施2026-12-11已授权实施中)／[EFS标准](Plan/Story/STORY-142-纯源码语义需求候选生成.md#2026-12-11-覆盖驱动六步-v3正式授权开发中)／[编排与安全标准](Plan/Story/STORY-170-统一正逆向编排与AI草稿.md#2026-12-11-覆盖驱动六步-v3-与受限材料评审正式授权开发中)／[现行设计](UI/仿真原型UI.html?design=orchestration&scene=reverse&fresh=1)。

> **2026-12-11 整合新版逆向试跑前历史复核（当时阻塞、未启动）**：当时默认仍为六步 `templateVersion=2`，未实现“六步＋旧分片／双向验收＋受限路径评审”的整合新版；上一轮助手只改旧模板版本常量，已仅撤销该行误改恢复 `@3`，保留其他既有改动。路径式输入与无工具隔离评审仍不兼容，不能冒称新版已运行。离线复核历史结果：旧模板加权召回／F1 为 65.7%／56.4%，六步记忆版 35.3%／41.7%；Story 9.6% 是召回，B 被匹配覆盖率为 29.4%。历史脚本主要比较标题及父域，不是全文 AC 盲评。整合方案现为设计稿，正式实现／新实测未执行。[核验与真实边界](Test/REPORT-IPC-v3-20261210-正向补全与编排逆向模板内容对照.md#10-新整合模板试跑前复核2026-12-11未启动)／[整合提案 R4-DRAFT](LLD/LLD-CR136-默认逆向模板与项目适配.md#9-新旧模板整合提案-r4-draft2026-12-11设计稿未实现未实跑)。

> **2026-12-11 SDK安装与操作记录角标修复（源码已修复，待验收）**：Grok默认安装源与版本查询同源，Kimi／DSH按精确发行版Node范围预检，npm失败显示脱敏原因。按钮去掉历史条数，仅为活动安装显示角标。三款指定版本真实隔离安装／卸载、27项SDK合同、51项UI与最终构建／Rust检查通过；应用私有Node24.22.3已准备，便携EXE未替换，新版会话开放范围不变。[实际报告](Test/REPORT-CR139-SDK安装修复-20261211.md)／[工作包](LLD/WP-CR139-SDK安装修复-20261211.md)。

> **2026-12-11 IPC-v3 正向补全／平台编排六步逆向模板内容对照（内容映射，非条数）**：A 项目（`proj-092e3380…`，本仓库）补全 175 份 docs/Plan front matter 并修复 `STORY-140` 重号（改为 `STORY-231`），需求树由 148 增至 **323 节点**，产品 `EPIC-001～010` 子树 10 Epic／31 Feature／156 Story 可见。B 项目（`proj-4db3205d…`，纯代码 688 文件）使用平台编排 `reverse-default@3` 六步模板：流程 `flow-166b95ac…`、运行 `flowrun-1f5d7c98…`，`r03`～`r07` 成功并产出 **12 Epic／50 Feature／91 Story／94 AC／111 条源码证据**；`r08` 因 `capabilityIds` 引用未知编号 `r04-C35` 失败。已按用户授权修复 r08：未知能力按**同分片 + 证据路径/行区间重叠**归位，归位不了才失败并列出 Feature 与未知引用（`reverse_default` 26/26、编排 203/203 通过）。同一流程重跑 `flowrun-c0ba7b1c…`：`r08`、`r09`、`r10` 成功，`r11_accept` 因 `auditComplete=false` 失败（`acceptance_incomplete`），`r11`/`r12` 阻塞；消耗 35.26M tokens。宿主登记已接通（`flow.rs` 放行登记动作、`runtime.rs` 调用 `materialize_checked`、所有逆向流程冻结源码）；首轮候选已人工登记，B 需求树 153 条。内容对照（首轮 12/50/91）：Epic 召回 100%／Feature 83.9%／Story 37.2%，加权召回 **63.8%**、精确率 47.4%、F1 **54.4%**。重跑候选（17/40/68）：Epic 100%／Feature 83.9%／Story 41.0%，加权召回 **65.7%**、精确率 49.4%、F1 **56.4%**。用户新模板（`templateVersion=2`，流程 `flow-7c4035d2…`、运行 `flowrun-4234ca9c…`）：`scan`/`extract` 成功并登记 3 Epic／8 Feature／9 Story（B 需求树 153→173），需求评审退回后第三次 `extract` schema 失败终止；内容对照 Epic 60.0%／Feature 35.5%／Story 1.3%，加权召回 **23.3%**、精确率 37.6%、F1 **28.8%**。分层记忆/路径传递改造后（`run_memory` + 评审只传路径）：`extract` 一次成功并登记 6 Epic／20 Feature／34 Story（B 需求树 153→233），token 5.35M（较 18.26M 降约 71%）；但需求评审因“禁止读取外部文件/工具”拒绝路径输入，`verdict=fail`。内容对照 Epic 80.0%／Feature 48.4%／Story 9.6%，加权召回 **35.3%**、精确率 50.9%、F1 **41.7%**。旧模板内容还原仍最高；新模板需在“评审只读记忆工具”与“评审继续内联”之间做取舍。未改 UI/依赖。[报告](Test/REPORT-IPC-v3-20261210-正向补全与编排逆向模板内容对照.md)／[方案](Test/TEST-IPC-v3-20261210-正向补全与编排逆向模板验证方案.md)／[证据目录](Test/ipc-v3-20261210/orchestration/meta.json)。

> **2026-12-10 IPC-v2 正向建模／纯源码逆向一致性复测（不合格，0%，词法上限 0.42%）**：A 项目（`proj-1bafce8a…`，指向本仓库）经平台全部新建 EPIC-023～028、FEAT-058～069、STORY-207～230、72 条 AC 与 4 份基线设计，需求视图 42/42 可见；B 项目（`proj-156697425e…`，仅源码 1832 文件）由平台 `reverse_generate` 产出 1 Epic／1 Feature／32 个符号级 Story／34 份草稿，需求视图 0。快照 425 文件中 `scripts/` 占 339、`src-tauri/` 0 文件，预算在 `src/` 中途耗尽；语义映射 0/42，词法上限 0.42%，低于 90% 合格线，不合格。根因：快照预算与字母序、缺架构/语义阶段、草稿不进需求视图、模型驱动逆向未暴露给 IPC。未修改正式软件、未接纳候选。[报告](Test/REPORT-IPC-v2-20261210-正逆向一致性验证.md)／[证据目录](Test/ipc-v2-20261210/)／[技术基线](LLD/IPC-v2-20261210-正向基线技术方案.md)。

> **2026-12-10 IPC 正向建模／纯源码逆向一致性验证（上一轮，不合格，0%）**：A 项目按当前 docs 与源码新建 6 Epic／12 Feature／24 Story／72 AC／4 份设计；B 项目仅源码副本，平台逆向产出 1 Epic／1 Feature／32 个符号级 Story 草稿，需求视图仍为 0。严格语义映射 0/42，标题词法辅助仅 0.8%，低于 90% 合格线；根因是脚本目录耗尽文件/事实预算、缺少架构层与语义阶段、草稿未登记需求视图。未修改正式软件，未接纳逆向候选。[报告](Test/REPORT-IPC-20261210-正逆向一致性验证.md)／[证据目录](Test/ipc-20261210/)。

2026-12-17，CR-153 需求／设计调整：需求工作区选中史诗、特性或用户故事时，正文区域直接呈现对应 Markdown 正文，不额外显示类型、编号、状态、源路径、修订、字段表或重复标题；树、页签、目录与外部操作保留。已更新 [CR-153](PRD/CR-153-需求实体正文直接呈现.md)、[STORY-096 AC-13](Plan/Story/STORY-096-项目管理与需求工作区界面修正.md#验收标准)、[UI-CR073 §4](UI/文档/UI-CR073-项目管理与需求工作区修正.md#4-cr-153-需求实体正文直接呈现仅需求设计) 与可操作设计资源。用户已明确授权编码并要求当前会话实施；误开会话已停止、未写文件。用户选择本次允许先改源码、后补视觉核验；正式需求阅读组件已实现，定向检查60/60通过，project接口冲突由对应会话补齐，临时目录Vite生产打包通过。默认输出目录EPERM未清理；设计/软件成对视觉、实际浏览器交互与动态滚动未验证。

2026-12-16，FEAT-009／STORY-182 的 CR-152 路由已恢复：知识库所有 Office 格式统一使用 OnlyOffice，内置 Office 不再由知识库路由调用；PDF 继续现有独立阅读器。前端源码调整及生产构建通过；原生桌面、真实文件往返、视觉对照与用户验收仍未完成。CR-150 内置方案的实现和验证仅作为历史。[需求与 AC](PRD/CR-150-知识库内置Office编辑器.md)／[STORY-182](Plan/Story/STORY-182-知识库内置Office打开与编辑.md)／[当前 OnlyOffice 设计基线](UI/文档/UI-CR048-文档自动保存与预览内编辑.md#v151-onlyoffice-原生导航2026-11-29)／[方案](LLD/LLD-CR150-知识库内置Office实现方案.md)／[CR-150 历史验证报告](Test/REPORT-CR150-内置Office读写与性能验证.md)。

- [RESEARCH-036｜知识库本地文档首屏实测](调研/RESEARCH-036-知识库本地文档首屏实测.md)：独立工作区的四格式只读打开对照与替代边界，不变更正式阅读路由。

2026-12-10，FEAT-007编码阅读与高亮覆盖已实现、验证中：主流图标、无需预先悬停的Ctrl点击（含Java类和方法定义）、类型实现入口、多目标、精度提示，以及YAML/XML等常见格式的语法着色。高亮核心与组件177项及截图、阅读核心40项/组件24项、CR132回归41项与类型/构建均通过。原生/全量视觉和用户验收开放。[方案](LLD/WP-FEAT007-20261210-编码阅读完善.md)／[实际验证](Test/REPORT-FEAT007-20261210-编码阅读完善.md)／[阅读设计](UI/仿真原型UI.html?design=editor-reading)／[高亮设计](UI/仿真原型UI.html?design=editor-syntax)。

2026-12-10，RESEARCH-035 已在独立工作区完成首次 GenOffice 验证：DOCX 3359 项通过；PPTX 类型检查与选定核心样例通过，但全量 182 项受 Windows 缺少 `xmllint` 阻塞；XLSX gateway 539 项通过、1 项默认高迭代哈希超时；Docs／Slides 构建及 Rust XLSX sidecar 检查通过。未运行桌面 UI、未做 ONLYOFFICE 同样本速度比较，不得据此宣布更快或可替换。[验证记录](Test/REPORT-RESEARCH035-GenOffice独立工作区验证.md)

2026-12-09，知识库内嵌 Office 代码复用调研已交付、方案待评审：主体代码可按许可移植，企业目录与第三方 MPL 部分单独处理；建议 PPTX 先验证，再评估 DOCX／XLSX。同样本速度与保存兼容性未测，正式软件未改。[源码依据与接入方案](调研/RESEARCH-035-内嵌Office引擎复用与性能可行性.md)／[调研追踪](Plan/Story/STORY-118-知识库编辑与绘图技术调研.md)。

2026-12-09，CR-149 后台语义会话标题源码已实现，验证中。即时本地回退＋独立模型请求，人工改名／首条输入hash保护，失败保留回退。Rust定向26/26、库及测试目标编译、前端构建通过；组件四组最终通过，原生／真实模型／用户验收待完成。[实现与验证](Test/REPORT-CR149-后台语义会话标题.md)／[需求](PRD/CR-149-后台语义会话标题.md)。

2026-12-10，CR-148 核心修复技术验证通过，完整视觉与用户验收开放。仅使用子代理完成发送移稿／恢复、新稿保护、CLI Logo-only／权限图标＋名称及MCP初始化修复。发送19项、选择器22项／类型通过；最终候选`bacbec58…`真实启动Codex、Claude、Grok并收回三项结果，续聊实际调用workbench，重复／停用反例六组通过（本地确定性上游，不代签真实供应商质量）。图片判读能力不足，设计／软件像素与动态滚动未验；便携EXE未替换。[范围](PRD/CR-148-CLI工具派发与输入交互修复.md)／[真实结果](Test/REPORT-CR148-修复与隔离验证.md)／[执行](LLD/WP-CR148-工具派发与输入修复.md)／[设计](UI/文档/UI-CR148-会话输入与工具失败.md)。

2026-12-09，代码质量与性能维护：网页搜索去重、Office 草稿保存、隐藏面板轮询与知识库反链重建等 7 项检查。[工作包](LLD/MAINT-20261209-代码质量与性能检查.md) · [验证与性能对照](Test/REPORT-MAINT-20261209-代码质量与性能检查.md)。

2026-12-09，会话名称生成机制只读调研：对照 Codex、ZCode、DSH 的 fallback／模型侧车／人工改名 CAS，与本项目现行规则摘要、marker 和 `turnAccepted` 接入，建议先统一标题服务（P0），再按确认范围增加可选模型侧车（P1）。[调研与方案](调研/RESEARCH-034-会话名称生成机制对照与改造方案.md)。

2026-12-09，CR-147 已实现。AI 会话顶部在已确认启动数量为 0 时隐藏，数量大于 0 时显示「N 个子智能体」。派发状态及明细在下拉框查看。原型、组件与前端构建通过，原生桌面待验证。[设计](UI/文档/UI-BUG041-CLI会话实时统计.md#ui-cr147-v2--顶部子智能体数量) · [验证](Test/REPORT-CR147-顶部子智能体验证.md)

2026-12-09，FEAT-011 的首条消息标题与旧占位补齐已实现。已保存首条用户消息即写入标题，启动后台分批处理符合资格的旧会话。隔离验证与安装边界见 [REPORT-BUG047-首发标题与历史补齐.md](Test/REPORT-BUG047-首发标题与历史补齐.md)。

> **2026-12-09 CR-146-v1.2 已实现，验证中。** 左上是本地／工作树，工作目录可在左侧弹层查看。右上显示 Git 分支或分离 HEAD。下方是独立的会话、Token 和上下文统计，窄栏按组换行。[原型](UI/仿真原型UI.html?design=chat-worktree)／[设计说明](UI/文档/UI-CR146-输入框与工作区信息重排.md)／[实现验证](Test/REPORT-CR146-会话工作区实现验证.md)。

> **2026-12-09 CR-139-v3 当前状态**。撤下 ZCode，用户已取消 Antigravity。Kimi、MiMo、DSH 统一通过官方 npm 安装并使用官方标识。Kimi 2.9.1 和 MiMo 0.1.18 通过本机平台模型及 MCP 会话验证，按实测版本开放。DSH 0.2.2-rc.5 的模型、MCP 回传和续聊通过，工具清单与审批失败，继续仅开放安装和配置。整体仍在验证，未验收未发布。[计划](LLD/WP-CR139-v3-Kimi与Antigravity-CLI.md)／[设计](UI/文档/UI-CR139-新增执行器与会话设计.md)／[验证](Test/REPORT-CR139-v3-npm与平台配置验证.md)。


> **2026-12-09 CR-145：普通 AI 会话 Worktree 已实现，验证中。** 本地编码项目勾选后首发创建独立 Git 工作树，重开续聊复用原路径；临时真实 Git、原生 IPC 与工作树目录写入／重启／失效等 5 组、定向 Rust 6 项通过。外部实装 CLI、完整原生视觉与用户验收仍开放。 [需求](PRD/CR-145-AI会话独立Worktree.md)／[工作包](LLD/LLD-CR145-AI会话独立Worktree.md)／[验证](Test/REPORT-CR145-AI会话独立Worktree验证.md)。

> **2026-12-09 CR-139-v2：用户已授权编码，安装／配置／普通会话分包开发中。** 修正三新执行器与Codex流程不一致，统一应用内安装→模型／思考／权限配置→真实运行。设置设计48/48、30张截图，正式软件及真实模型未验；MiMo官方入口隔离版本探针成功，DSH安装首轮超时、ZCode受管提取待核。[执行包](LLD/WP-CR139-v2-统一安装配置与运行.md)／[实际验证](Test/REPORT-CR139-v2-统一安装配置与运行验证.md)。


> **2026-12-09 六步逆向模板已正式实现，验证中；登记接通前不可执行。** 新建逆向模板改为 PRD／LLD／DB／UI 四路并行，两阶段各最多三轮、耗尽携问题继续；删除 Test 生成节点。用户授权直接调整正式模板并同意视觉对照后置；默认 IPC 也已切换，`legacy:true` 保留旧预设。前端构建、模板结构及编辑检查12／12、回补与登记阻断隔离21／21通过；Rust编译检查通过；默认IPC结构测试1／1、旧预设回归27／27通过；全量测试、真实CLI、需求页整链回读、视觉与动态滚动仍未验证。登记未接通时草稿可保存，运行／启用定时明确阻断，不伪造需求页结果。[实际结果与恢复检查点](Test/REPORT-CR143-六步逆向模板调整.md)／[可操作设计](UI/仿真原型UI.html?design=orchestration&scene=reverse&fresh=1)。

> **2026-12-08 BUG-052：CLI会话保序与最终正文源码已修复，验证中。** 按用户要求仅当前会话及子智能体执行；五类可操作设计先行，回执原位、明确final、Claude持久卡、Grok分块、Codex代次及跨轮配对已实现。前端53项、后端实际函数15项、ChatPanel函数9项、组件纯投影13项及新／旧平台实际publish各9项通过，TypeScript／Vite通过，真实Claude样本父／子parser回放通过。完整Rust受并行审批接口缺失阻塞；Codex／Grok真实工具闭环、原生桌面／真实点击／动态滚动／视觉及用户验收未齐，未替换便携版。[最终验证与失败边界](Test/REPORT-BUG052-CLI会话保序与最终正文修复验证.md)／[工作包](LLD/WP-BUG052-CLI会话保序与最终交付修复.md)／[设计](UI/仿真原型UI.html?design=chat-review&scenario=bug052-receipts)。

> **2026-12-09 CR-144：原生界面 7/7，启动验收尚未通过。** 同候选的项目空描述／可读路径与两个额外入口已实测；显式完全访问普通操作无审批，受限对照仍需审批。实装 Codex 继承保存权限并通过 stdio／只读 HTTP MCP 回原父轮。空库同步初始化仍需修复，2026-12-09 17:10 便携版已替换为 `DAB708E2…`（含当前工作区源码），本项启动验收仍未通过，替换不代表该项通过。[集成验证](Test/REPORT-CR144-集成验证.md)／[范围与授权](PRD/CR-144-启动项目显示与AI子智能体反馈.md)。

> **CR-144 Grok 模型注入已修复并技术验证。** 普通供应商模型按保存格式生成精确声明，MCP 重写保持、本轮切换清旧声明。生产函数 7/7，库与测试目标检查通过；实装 Grok 1.0.100 已复现无声明 `unknown model id`，并验证生产配置的 Chat／Responses／路由虚拟 ID 正文成功。完整桌面／真实供应商待验；2026-12-09 17:10 重建的便携版已包含本修复，未因此追加验收结论。[修复与实测](Test/REPORT-CR144-Grok模型注入诊断.md#正式修复与复验2026-12-09)。

> **初次定位历史：2026-12-08 CR-144：五项现场反馈已登记，需求／只读诊断交付，正式软件未修改。** 覆盖启动白屏、空描述与路径前缀、撤回下拉“派发详情”及会话常驻“操作对账”、CLI权限与平台工具继承。已确认卡片回退地址和工具schema旧默认说明；原生启动、实际审批来源和子CLI工具往返仍待现场验证，受影响可视设计待补。当前便携exe已不同于12/7记录，不以旧报告代验。[范围、责任Story与实际证据](PRD/CR-144-启动项目显示与AI子智能体反馈.md)。

> **2026-12-09 便携版 0.0.10 已按当前工作区再次重建并替换**：按用户指令构建 Windows x64 单文件免安装 exe，已替换 `D:\devlop\NestCraft_portable\NestCraft.exe`，81,307,648 字节、SHA-256 `DAB708E2…`、内置工具 73 个。被替换的 0.0.10（`33B391E7…`，81,308,672 字节）备份于 `D:\devlop\NestCraft_portable_backups\20261209-170911`；替换窗口内 data 108,792 个文件的路径／大小／修改时间统一排序比较零差异，便携标记与说明保留。构建在内容一致的冻结源码快照中进行（工作区 564 项未提交改动，其中代码／配置 217 项）；TypeScript／Vite／Rust release 构建通过，隔离 MCP 初始化／ping／73 项工具目录、隔离桌面冒烟（标题、数据目录、关闭令牌、零页面错误）及替换后目标 exe 复跑通过。首次尝试因目标程序运行而中止且未强制结束进程，用户自行关闭后完成替换；替换后新版未启动，GUI 与完整功能／视觉未验收。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261209-便携版0.0.10再次重建与替换.md)。

> **2026-12-07 CR-143：通用任务编排14项正式实现已按FEAT-031／FEAT-018受检清单集入，最后技术验证通过、待验收，未用户验收。** 统一任务与三个可编辑模板、自动保存和单操作运行、节点级配置、可视定时、评审判断与受限退回、运行图和整页会话、需求当前范围生成直达均已有正式实现。最新前端构建通过；正式后端编排185／185、需求26／26通过，最终组合状态14／14、历史10／10与六组会话双返回通过。采用UI-CR143-v1.3，包含来源／阻断、存量运行策略与节点恢复，其余布局继承v1；104项设计检查和54张设计截图作为历史设计证据保留，不能代替软件验收。[现行需求](PRD/CR-143-通用任务编排与流程模板精简.md)／[执行与计划](LLD/WP-CR143-正式实现与集成.md)／[当前设计](UI/仿真原型UI.html?design=orchestration)／[UI版本](UI/文档/UI-CR143-通用编排与节点会话.md)／[正式集成结果](Test/REPORT-CR143-正式实现与集成验证.md)。 最后冻结候选UI37／37、状态14／14、历史10／10，本次14项逐条已核；[逐项核对](Test/REPORT-CR143-原始14项核对.md)／[最后组合](Test/REPORT-CR143-最后组合验证.md)。

> **2026-12-07 BUG-051 模型检测采样 429，已实现，验证中。** 检测按供应商保存的 API 格式与所选模型配置执行，区分配额和临时限流。53 项 Rust 隔离回归和 52 项设计／组件预览检查通过，真实供应商及完整桌面验收未执行，便携版未替换。[实际验证](Test/REPORT-BUG051-模型检测选路与预算验证.md)

> **2026-12-07 CR-142：知识库四项修正，已授权编码，源码已实现、分域验证中。** 处理 Markdown 快捷输入、自动增量抽卡与证据维护、Office 含嵌入对象的安全降级、Word／PPT／PDF／Excel 单一等待提示从点击计时。编辑/等待组件最新85项、卡片组件61项、主crate卡片43项/预览61项（4项条件忽略）通过；真实Reader编辑/保存重开/PDF八页及横滚、五格式自动六类型与旧完成库补case、51篇上限/取消/项目权限、自然取消与受控30秒等待均有原生证据。最新native1g候选7f60…已冻结，但前序native1f真实Word签名保存暴露合法静态规范化误拒、精确修复后定向恢复9/9尚待新候选原生，卡片详情样式修复待原生图审；PPT/Excel有效设计已备但正式占位视觉尚未实施。旧独立目录扫描并发风险、真实读屏/IME及用户样件未验。历史全测试目标夹具错误保持原时点，不能以旧结果宣布现行整仓通过。未发布或替换便携版，详见[集成结果与限制](Test/REPORT-CR142-集成验证.md)。[需求](PRD/CR-142-知识库编辑器与Office打开四项修正.md)／[正式执行与集成](LLD/WP-CR142-正式开发与集成.md)／[设计](UI/文档/UI-CR142-知识库四项修正.md)／[编辑与计时验证](Test/REPORT-CR142-FEAT009-前端实现验证.md)／[自动卡片验证](Test/REPORT-CR142-FEAT045-自动卡片验证.md)／[OLE验证及兼容限制](Test/REPORT-CR142-STORY180-OLE惰性恢复.md)。

> **2026-12-08 CR-141：AI会话五项反馈已正式修复并冻结，隔离技术验证通过。** 模型菜单只显示模型和思考选择，后台恢复各模型上次手选等级，首次用配置默认；人工审批在来源会话输入区，原调用等待实际结果。平台CLI／工具／权限、主会话最终答复、任务摘要标题及创建即目标Logo均已实现。正式新Rust130/130、最后桌面6/6、取消回执四条件148/148及实际图审通过；模型默认／记忆跨真实进程重启、允许／拒绝／停止、精确任务标题、Grok创建Logo／同代待审和父最终落盘均已验证。旧候选专项77／11／14／9与菜单68、正式保存回调36、身份278及待审306项保留各自版本边界。最终候选SHA-256为420c9be3…；原5/6及其任务标签失败保留，已修后通过。本轮未替换便携版、改写真实会话、连接实际SSH／供应商或付费重放，未代签全应用视觉或用户验收。[现行范围](PRD/CR-141-AI会话审批与子智能体结果反馈.md)／[工作包](LLD/WP-CR141-正式修复与集成.md)／[逐项证据与候选](Test/REPORT-CR141-集成验证.md)／[最后原生](Test/REPORT-CR141-原生最终验证.md)。

> **2026-12-07 CR-140：启动首屏与设置体验修正，已授权编码，设计中。** 用户本次明确「授权编码」，覆盖启动空白、通用页穿透、模型检测工具栏、SDK 顶部操作、搜索布局和测试卡顿。按 FEAT-001／013／014／015／027 独立设计与执行，尚未形成软件验证结果；不包含便携版替换。[范围与归属](PRD/CR-140-启动首屏与设置体验修正.md)／[工作包与实际进度](Test/WORK-CR140-启动与设置修正协调.md)。

> **2026-12-07 便携版 0.0.10 已按当前工作区重建并替换**：按用户指令构建 Windows x64 单文件免安装 exe，已替换 `D:\devlop\NestCraft_portable\NestCraft.exe`，74,861,056 字节、SHA-256 `EB4CA222…`、内置工具 73 个。被替换的 0.0.10（`73B1414F…`，76,823,552 字节）备份于 `D:\devlop\NestCraft_portable_backups\20261207-093659`；原 data 86,824 个文件的路径／大小／修改时间统一排序比较零差异，便携标记与说明保留。构建前修复本地 `node_modules` 缺少 `.bin` 与 `@codemirror` 包（按锁文件版本补齐，未改依赖声明与锁文件）；TypeScript／Vite／Rust release 构建通过，隔离 MCP 初始化／ping／73 项工具目录及替换后目标 exe 复跑通过；新版未启动，GUI 与完整功能／视觉未验收。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261207-便携版0.0.10重建与替换.md)。

## CR-139：新增执行器目录与会话适配（2026-12-04；后端与设置页接线已实现，验证中）

独立分支 `codex/provider-integration-research` 已完成 MiMo Code／ZCode／DSH 的目录、安装检测、能力配置、普通会话后端与设置页接线；TypeScript、Vite、`cargo check`、53 项定向与 103 项串行回归通过，正式界面视觉、真实执行器端到端与用户验收仍待完成。首期仅覆盖 SDK／CLI 与普通 AI 会话，子代理、任务、编排、无工具评审不随目录自动开放。编号由工作区原 CR-138 迁移为 CR-139，以避开 main 已使用的 CR-138 联网搜索。

[调研与固定证据](调研/RESEARCH-032-新增执行器集成机制与项目差距.md)／[需求](PRD/CR-139-新增CLI执行器与会话适配方案.md)／[详细方案](LLD/LLD-CR139-执行器目录与会话适配方案.md)／[多子智能体评审](调研/REVIEW-CR139-多子智能体方案评审.md)。

> **2026-12-06 修正后的全仓相似度复测，被供应商余额阻断。** 同源 528 份冻结源码、真实指定模型与软件默认模板实跑。入口盘点 77 项，服务／集成取证完成；交互分片首次超时，原生续跑被余额不足拒绝，无统一候选，未产生新分数。[本次复测](Test/REPORT-CR136-修正后正反场景复测-20261206.md)

> **2026-12-06 CR-136 验收产物修正与返工：原生夹具闭环已验证。** 默认模板在隔离桌面宿主运行，首轮 JSON 错误同节点修复后，两条问题一次返工，候选修订 2 经第二轮复验通过，停在人工确认。另验两次修正耗尽立即结算不完整；编排回归 123 项通过。模型应答为合成夹具，正式运行详情新交互及全仓相似度仍待验证。[原生闭环验证](Test/REPORT-CR136-报告修正与原生返工闭环.md) · [流程方案](LLD/LLD-CR136-验收产物修正与交互恢复.md)

> **2026-12-06 默认逆向 v3，原生复测未达标。** 第 5 次入库候选有 10 个史诗、62 个特性、87 条故事。独立复核 106 项主要场景，41 项完整清楚（38.68%），47 项部分覆盖，18 项缺失。首轮源码验收因报告语法及证据行号错误用尽技术重试，平台记为不完整，没有派发自动返工。[验收循环与复测报告](Test/REPORT-CR136-验收循环实现与复测-20261206.md) · [实施工作包](LLD/WP-CR136-整轮源码验收与有限返工.md)

> **2026-12-05 默认逆向模板，验证中。** `reverse-default@2` 由本地 runtime 分配 CLI 和取证任务，从 CLI 写出的文件归并并保存候选。全仓原生 IPC 回读 12 个史诗、69 个特性、149 个故事和 28 份设计草稿。用户确认按场景允许拆分和合并。人工盘点 106 个主要场景，58 个完整清楚、37 个部分、11 个缺失，全量源码可证分母待核。全仓自动评审分区待实现。[方案](LLD/LLD-CR136-默认逆向模板与项目适配.md)／[可查看原型与覆盖](UI/文档/UI-CR136-默认逆向模板与项目适配.md)／[原生复测](Test/REPORT-CR136-默认逆向模板原生IPC复测-20261205.md)／[场景对照](Test/REPORT-CR136-逆向功能场景对照-20261205.md)。

> **2026-12-05 软件自身逆向重做／修复差异诊断**：原生AI产出前端4/17/26、后端13/70/70候选但未合并；自带预设产出18能力/10场景，非E/F/S树，两条评审均fail。旧81.25%来自自定义流程、GLM与24故事基线，不能与本轮直接作回归分数对比。已确认最终答复引用未摄取后端完整产物、合并任务误配review、必需业务出口无完成校验；只记录方案，未改软件。[实际产物与结果](Test/REPORT-CR032-EFS重做-软件自身逆向-20261205.md)／[修复前后根因及方案](Test/REPORT-CR032-修复前后逆向差异根因-20261205.md)。

> **2026-12-05 IPC 逆向对照（未达标；09:25 真实 IPC 复核）**：固定 `main@138495a` 隔离构建和真实 IPC，原仓库编码项目已登记并回读独立编号的 225 个测试节点与 16 份补充设计，保留原有资料；隔离 A 冻结回读 10 Epic／31 Feature／184 Story（147 原条目＋37 源码抽查）、503 设计资料；B 无 docs／Markdown 文档。产品内置预设走到人工门但只交付调研摘要，后续在 120 分钟总时限到期失败；AI 草案和参照流程各两分片超时。此次复核 486 份文件回读、11 份交接哈希一致，B 需求索引仍 0。90%／95%／98% 均未达到；正式语义相似度不可评分。严格生产源码隔离仍有测试脚本输入／OS 拒读未核，不把运行成功或评审通过当质量通过。未修正式源码或接纳候选。[详细结果、31 特性差异、根因与证据](Test/REPORT-CR032-IPC正向与纯源码逆向对照-20261205.md)。

> **2026-12-04 工作台侧栏浏览器提速（FEAT-030，已实现，验证中）**：平台增加受限 `browser_batch`，同页1～6步一次审批，中间只回执、最后按需观察；精简快照、条件等待、取消/接管/跨会话/权限撤销护栏。目标始终为工作台内置WebView2。隔离浏览器单测与原生填表、安全分支已核，真实供应商/多站点性能与完整集成未验；既有注册缺项和平台轮次保存失败记录保留。用户安装版未替换。[范围与验收状态](Plan/Story/STORY-131-会话浏览器搜索与验证闭环.md#sidebar-batch) · [方案与实际边界](LLD/LLD-FEAT-030-会话浏览器实施方案.md#sidebar-batch-design) · [本地验证](Test/REPORT-CR119-会话浏览器提速验证.md)。

> **2026-12-04 AI 搜索工具完善（已授权开发；已实现后端与设置页，待验收）**：用户提出「设置中提供了搜索工具给 AI 使用，看是否只能借鉴 dsh-union-search 这个项目」。结论：该项目是最贴合的主参考（同为给 AI 用的搜索工具面、MIT、机制成熟），但它是 DSH 插件，provider 接管／设置桥／多版本兼容等外壳不适用于本项目；另需补 SearXNG 的聚合排序口径与官方 API 结果契约。现状差距不在引擎数量，而在**无缓存、无失败分类与冷却、无时间过滤、无多源合并、抓取缺字符集与挑战页识别、结果无可信度信号**。已按 P0+P1+P2 全量实现：后端 `search_web` 模块（引擎注册/失败冷却/缓存/时间过滤/多源合并/抓取增强/平台/视频）、4 个新工具（advanced/multi/platform/video）、设置页按 [UI-CR138-v1](UI/文档/UI-CR138-搜索设置与引擎管理.md) 重写、系统提示补充。[验证](Test/REPORT-CR138-AI联网搜索工具完善验证.md)：`cargo check` 通过、前端本改动 0 类型错误；**运行时/真实联网/正式设置页视觉未在本机验证**（`cargo test` 因本机 0xc0000139、前端整体 tsc 因既有 @codemirror 缺失而无法完成）。[调研与方案](调研/RESEARCH-033-AI搜索工具完善对照与分期方案.md) · [需求 CR-138](PRD/CR-138-AI联网搜索工具完善.md) · 现状 [CR-093](PRD/CR-093-AI本地与联网搜索工具.md)／[LLD-CR093](LLD/LLD-CR093-AI搜索工具.md)

> **2026-12-04 BUG-046 设置「获取模型」报 `database is locked`（已实现，技术验证部分通过，待用户验收）**：用户报「获取模型 → 切到供应商配置 → 切回 → 再次获取模型」失败。根因：`discover()` 每次点击先 `persist()` 写库，`provider_save` 用 DEFERRED 事务且**事务内先读后写**；知识库后台走 `db::knowledge_connection()` 独立连接（绕过共享锁）执行 `kb_snapshot::publish()` 的 IMMEDIATE 长写事务，并发提交后前台写升级返回 `SQLITE_BUSY_SNAPSHOT`，**不经过 busy handler**；共享主连接又从未设 `busy_timeout`。隔离对照已证「只补 busy_timeout 无效」。**已修复**：主连接 `busy_timeout=5000`；`save_provider_inner`／`provider_delete`／`reorder_inner` 改 `Immediate`；并发错误归一为可重试文案；新增 4 个定向用例。`cargo check`／`cargo test --no-run` 均 exit 0；**运行级结果未取得**（本机 `0xc0000139` 使测试二进制无法启动，任何用例未执行），改用独立 SQLite 脚本作等价验证（等待成功／超时识别／零部分写入）。真实桌面重放、R5 密钥落盘顺序、其余约 144 处 DEFERRED 事务未完成。 [缺陷](PRD/BUG-046-设置获取模型报数据库锁定.md) / [方案](LLD/LLD-BUG046-供应商保存与知识库后台并发写锁.md) / [Story 增量](Plan/Story/STORY-076-模型配置评审调整.md#bug-046-增量) / 既有审计背景 [RESEARCH-021](调研/RESEARCH-021-全项目性能审计与优化方案.md) RS-01／RS-11。

> **2026-12-04 CR-136 正逆向统一编排交接方案 v2.0（最终建议版，待评审／未实施）**。正逆向先共用平台 `preflight`，固定代码基线，再按需使用索引或同基线直读。平台会话折叠、产物交接、上游返工和 IPC 盲测纳入同一工作包。90%／95%／98% 门槛沿用用户要求；新增原文完整度、语义复核、返工写入对账和完整／源码可证双分母，建议逐层最低精度／召回定级，评分规则待确认，主线全仓待复测。 [LLD-CR136-统一编排交接与逆向质量方案.md](LLD/LLD-CR136-统一编排交接与逆向质量方案.md) · [RESEARCH-032-编排交接与逆向评估机制对照.md](调研/RESEARCH-032-编排交接与逆向评估机制对照.md)

> **2026-12-04 CR-136 v3 运行详情会话（已实现，技术补验与视觉待完成）**：用户回复「授权直接按a开发」，确认方案 A。运行详情保留运行/节点/尝试导航，节点内新增「概览／会话／上下文」；会话只读复用 `MessageList`，不嵌入完整聊天页。新增 `orchestration_node_message` 只追加消息表，保存用户提示、CLI 答复与工具调用/结果；旧尝试无消息时只显示最终答复并标注未记录中间过程。Rust `cargo check` 通过；测试二进制编译完成但本机 `0xc0000139` 未执行；前端改动文件类型检查无错误，`vite build` 受既有 `@codemirror/view` 缺失阻塞；真实宿主、滚动动态与视觉未验证。[需求](PRD/CR-136-AI编排草稿与提示词规范.md)／[方案](LLD/LLD-CR136-AI编排草稿与统一执行.md#10-v3运行详情会话与上下文2026-12-04)／[验证](Test/REPORT-CR136-v3-运行详情会话.md)。

> **2026-12-04 统一编排＋真实 CLI 逆向复测 D（路径跑通，质量未达 90%）**：按用户要求由平台统一编排、每个执行节点启动真实 Codex CLI，完成 7 步逆向（仓库地图→Epic→Feature→Story→AC→PRD/LLD/DB/UI→结构化合并），运行 5521.7 秒、约 4829.9 万 token，9/9 节点 `succeeded`，每个节点均有真实 `executionTaskId`／`executionAttemptId`。A 基线 6 Epic／12 Feature／24 Story／96 AC／4 设计；B 产物 8 Epic／33 Feature／62 Story／248 AC／33 设计记录，父链完整、证据落地 99.59%。但 7 个执行节点 `artifactJson` 全为空，平台没有把 JSON 导入 `requirement_index`；人工语义召回 Epic 91.67%、Feature 83.33%、Story 68.75%，E/F/S 等权 **81.25%**，7 个 Story 完全漏项（附件草稿、设计资料、Office/PDF/Markdown 预览、主题密度、数据目录、更新、日志诊断），AC 组内词法覆盖 10.05%、6 故事抽样意图覆盖 66.67%，设计深度仅 38.67%。根因是 CLI 多条 `agent_message` 被全部拼接（node2 出现 28 个标题仅 8 个唯一编号）、内置逆向模板无结构化导入、无平台侧覆盖账本、无 AC／设计深度门槛、自审计不可信。结论：统一编排＋CLI 路径成立，但质量未达 90%；旧 `reverse_analysis_*` 的 11 次 0 提案只适用于旧链路。本轮未修改正式源码、未接纳候选。[详细报告与证据](Test/REPORT-CR032-统一编排CLI逆向复测-20261204D.md)／[根因、GitHub／论文调研与改进方案 E](Test/REPORT-CR032-逆向未达标根因与改进方案-20261204E.md)（10 篇论文已核验存在且数字一致，3 个失效 GitHub 仓库已替换为可访问仓库）／[旧链路报告](Test/REPORT-CR032-IPC正向与纯源码逆向对照-20261204C.md)。

> **2026-12-03 CR-137 知识卡片层（方案待评审，无编码授权）**：用户提出把知识库图谱拆成「卡片盒 + 语义网络」的点线面三层。已产出需求、实现方案与数据结构草案：卡片以库内 `.cards/` 文件为权威、SQLite 为投影；锚点为逐字引文，按「位置→内容」四级重定位，避免解析器升级误伤；同文档卡片可直接连边，跨文档边必须经枢纽卡（`contradicts`/`rebuts` 例外）；检索枢纽优先，未命中回退现有切片检索；失效而非删除，悬挂边保留。同时完成论文与开源实现的机制对照。用户已确认 10 项决策：不跨库、内置+自定义 subtype、面仍用星链三维图（每卡一点、按类型着色、点击右侧浮层）、显式拆卡、进回收站不进原文索引。设计稿 `UI-CR137-v2` 已出（48 项验证通过）。新增 FEAT-045 与 STORY-171～173。**P0–P2（非模型部分）已在独立工作区实现**（卡片模型、锚点、枢纽约束、卡片图、审阅队列、规则抽取、检索/质量/面数据），cargo check 与前端构建通过，Rust 测试受本机 `0xc0000139` 未执行；未迁移真实库、未验收。[需求](PRD/CR-137-知识卡片层与卡片盒语义网络.md)／[方案](LLD/LLD-CR137-知识卡片层实现方案.md)／[数据](DB/DB-CR137-知识卡片数据设计.md)／[设计](UI/文档/UI-CR137-知识卡片星链与卡片浮层.md)／[可操作稿](UI/knowledge-cards-cr137/index.html)／[开源对照](调研/RESEARCH-031-卡片块级知识模型开源对照.md)。

> **2026-12-03 CR-136 AI 编排草稿与统一执行（v1 已实现、技术验证通过、待验收；v2 设计待确认、未实现）**：用户「授权执行」后，正向与逆向收敛到同一编排器、节点编辑、确认语义和运行账本；AI 只生成未保存草稿，不保存、不发布、不运行。计划确认与源码发送分离，服务端复核计划 hash、源码同意和内容范围 hash；修改后确认失效，逆向禁 cron、整体重跑须重新确认。执行节点提供本地确定性「规范提示词」，原稿逐字保留、原稿／候选对照、可采用／保留／再整理／撤销。画布改为纵向 DAG，默认保持 100% 可读比例，并行分片标注；旧逆向界面仅保留历史运行查看。Rust 定向 60 项、软件静态 22 项、真实 Tauri/WebView2 28 项通过，`npm run build` 通过；真实规划模型、真实源码发送、真实 CLI 端到端与用户验收未完成。同日后续按通用审批流参考形成 UI-CR136-v2：单列纵向节点、连线「＋」、统一配置抽屉，设计 17 项通过，但仅设计、未授权编码。[需求](PRD/CR-136-AI编排草稿与提示词规范.md)／[设计](UI/文档/UI-CR136-AI编排草稿与提示词规范.md)／[方案](LLD/LLD-CR136-AI编排草稿与统一执行.md)／[验证](Test/REPORT-CR136-AI编排草稿与统一执行.md)。

> **2026-12-03 IPC 正向基线／纯源码逆向复测（未通过，语义零提案）**：在隔离宿主创建 A 正向基线（42 节点：6 Epic／12 Feature／24 Story、96 AC、4 份设计）、B 纯代码项目（796 文件、26.2MB、无 docs）及 C／D／E 三个缩小正对照。词法逆向产出 1 Epic／1 Feature／32 Story，但实体 F1 为 0、设计产物 0/4，五项综合约 11.2%；语义逆向 8 次运行（OpenAI 与 Anthropic、427 文件至 5 行源码）均为 0 提案，主要失败为提案输出契约／4096 输出上限、字节当 token 的上下文估算、覆盖与分阶段编排缺失、运行态 stale。结论：未达 90% 合格线，不能计算为高相似度；需先修 P0 再做 A′／B′ 复测。本轮未修改正式源码、未接纳候选。[详细报告与证据](Test/REPORT-CR032-IPC正向与纯源码逆向对照-20261203B.md)。

> **2026-12-03 BUG-045 Office 打开性能已实施，验收未完成。** 标准优化版隔离 IPC 中指定 PPT 首次约25秒、缓存重开1.78–2.03秒，加载期间列表IPC P95 8–11ms；25项Rust定向回归、20次取消及实际签名保存通过。秒开目标和完整视觉仍未达到，安装版尚未替换。[验证结果](Test/REPORT-BUG045-Office打开性能验证.md)。

> **2026-12-03 BUG-044 Grok 会话模型选择未生效（源码已修复，待验收）**：用户反馈 Grok 会话 `sess-e5cd2f46460f4d39ade202c72a5dda91` 选择 `tierflow` 却实际请求内置 `grok-4.6`，上游 404。根因是 ACP `session/new` 后直接发送 prompt，仅依赖启动参数 `--model`，模型目录冷启动时首轮回退默认模型。现已改为显式 `session/set_config_option`（无配置项兼容 `session/set_model`）、确认 `currentValue` 后才发送 prompt，并在目录未就绪时有限重试、最终失败关闭。7 项定向单测与真实 Grok CLI 1.0.100 的 ACP 合成探针通过；`cargo check` 交接阶段通过，最终复跑被工作区其他未提交改动的 `E0603` 阻断。未替换便携版，真实 TierFlow 端到端未复验。另一会话 `sess-c567...` 属 Codex 的 TierFlow reasoning 参数问题，独立未修。[需求](PRD/BUG-044-Grok会话模型选择未生效.md)／[方案](LLD/LLD-BUG044-Grok-ACP模型协商.md)／[验证](Test/REPORT-BUG044-Grok模型协商验证.md)。

> **2026-12-03 CR-135 供应商拖动落点反馈与列表顶部留白（已实现，待验收）**：用户反馈供应商拖动排序没有落点提示、列表太靠近顶部，随后确认样式但要求移除全部文字提示，并回复「授权开发」。正式软件已按 UI-CR135-v2 实现：首卡留白（桌面 32px／窄屏 24px）；拖动时来源卡降噪、目标卡主色浅底、3px 插入线与圆点，不显示浮层或名称、前后文字；无有效落点清除旧目标，松手／取消／Escape 全部清理。模型列表同源。设计 8 项、软件隔离预览 7 项通过，0 页面异常；`vite build` 通过，`tsc` 被既有无关错误阻断；真实 Tauri／WebView2 未验。[需求](PRD/CR-135-供应商排序落点提示与顶部留白.md)／[设计](UI/文档/UI-CR135-供应商排序落点提示与顶部留白.md)／[方案](LLD/LLD-CR135-供应商排序落点提示与顶部留白.md)／[验证报告](Test/REPORT-CR135-供应商排序落点提示设计验证.md)／[软件证据](Test/cr135-software.json)／[截图](Test/screenshots/cr135-software/)。

> **2026-12-03 本地 PPT 加载与卡顿（调研完成，方案待评审）**：按用户要求核对六类 GitHub 实现的固定提交源码，比较文档版本缓存、后台转换、原生预览、渐进显示及其限制。建议保留现行 Office 内核，优先修正全局锁范围、重复准备、缓存身份和取消生命周期；分钟级等待尚无完整现场耗时分布，性能目标未实测达成。未修改正式源码或便携安装版。[调研证据、推荐方案与验收建议](调研/RESEARCH-029-本地PPT加载与界面卡顿开源机制对照.md)。

> **2026-12-03 CR-133 正逆向任务编排与 AI 过程归档（源码已实现，验证中）**。编码前已补查六个 GitHub 项目。正向与源码逆向先核对编排，再依各自授权启动。派发按来源和执行尝试查看，普通聊天查询由宿主按归属隔离。 [调研](调研/RESEARCH-027-正逆向任务编排与AI过程归档.md) · [需求](PRD/CR-133-正逆向编排与任务会话归档.md) · [设计](UI/文档/UI-CR133-正逆向编排与任务会话归档.md) · [验证](Test/REPORT-CR133-正逆向任务编排集成验证.md)。

> **2026-12-03 AI 发送前草稿整理（调研，待评审）**：核对 Typeless 的 Windows 听写和文本编辑、Codex 插件目录和提交钩子，以及本项目共用的聊天输入。建议首期给出可编辑的整理稿，用户采用后沿用现有发送。包含对照样例、数据边界及后续评估方法。[调研报告](调研/RESEARCH-026-Typeless与AI发送前草稿整理.md)。

> **2026-12-03 BUG-043 设计资料目录与超大文本（已实现，技术验证中，待用户验收）**：用户授权修复后，设计页不再递归读取整个 `docs`，四分类各自按当前目录分页；单层超过 32 MiB 时宿主流式分片、外部排序并转磁盘游标。超过旧全文接口 1 MiB 的设计文档直接进入只读窗口，按 64 KiB 源字节读取，最近 32 段有界缓存支持上一段／下一段，第 33 段仍保留绝对段序，失败保留当前内容。设计 35 项、软件组件 53 项、目录会话 16 项、宿主定向 12＋2 项通过，生产构建与 Rust 检查通过；组件动态与宿主定向测试不能替代真实 Tauri 整链路，用户原机资料域重放与最终验收未完成，未替换安装版。[Story](Plan/Story/STORY-016-局部导航与项目设计工作区.md#bug-043-设计资料目录超限)／[设计](UI/文档/UI-BUG043-设计资料目录分页.md)／[方案](LLD/LLD-CR027-设计资料与按需工具契约.md#bug-043-设计资料目录超限)／[机制调研](调研/RESEARCH-025-超大文本与目录打开机制对照.md)／[验证报告](Test/REPORT-BUG043-设计资料目录分页验证.md)。

> **2026-12-03 逆向源码实时读取修复（验证中）**：新原生逆向改为运行时按页打开项目文件，支持按路径定位十万行文件，取消模型读取的 200 行固定拒绝，普通工具错误单独回传。Codebase Memory 暂缓，历史冻结结果仍兼容。[LLD-CR032-双向变更与高保真逆向.md](LLD/LLD-CR032-双向变更与高保真逆向.md#live-source-repair)

> **2026-12-03 Codebase Memory 通用项目索引（待评审）**。普通对话和开发按会话权限检索当前工作树。纯源码逆向检索本轮固定的脱敏快照。公共索引负责定位，按需读取正文。启用策略、实际收益、维护代价与测量计划见通用方案。原 IPC 读取修复与语义复测仍按逆向方案单独跟踪。[LLD-CR093-AI搜索工具.md](LLD/LLD-CR093-AI搜索工具.md#codebase-memory) · [LLD-CR032-双向变更与高保真逆向.md](LLD/LLD-CR032-双向变更与高保真逆向.md#source-memory-design)

> **2026-12-03 源码读取机制扩展调研（方案，未实施）**：核对ZCode、Codex、DSH、pi、omp、MiMo-Code，并另列PI-Desktop；区分模型工具接口、rg／原生搜索后端与Shell。建议先修隐藏200行拒绝、EOF和逐调用错误恢复，再用已有regex搜索内存冻结源码；不为4MiB快照另落盘调用rg。未修正式源码、未模型复测、相似度仍不可计算。[调研与源码证据](调研/RESEARCH-024-源码读取机制对照与逆向调整方案.md)／[现行调整方案](LLD/LLD-CR032-双向变更与高保真逆向.md#source-read-v2)。

> **2026-12-03 平台日志补核与读取范围根因（已复现，未修源码）**：第三轮三次模型调用均成功，时间换算纠正为07:35～07:40。第四轮同快照取证捕获读取1934行文件第1～400行，被未向模型声明的200行分页上限直接终止；后续合法读取也未执行。调用参数、触发顺序、平台耗时与修复建议均有证据，相似度仍不可计算。[根因报告](Test/REPORT-CR032-平台调用日志与读取范围根因-20261203.md)。

> **2026-12-03 07:40 本地MiniMax逆向复测（未通过）**：按用户指定3425服务及模型再跑一次，目录同模型全名为`magpie-2/group/minimax-m3.1-flash`。同一生产源码快照下3次模型请求成功，读取1文件29行后因`ANALYSIS_SOURCE_RANGE`终止，319.822秒、无有效提案，相似度不可计算。本轮未修正式源码。[本轮报告与证据](Test/REPORT-CR032-本地MiniMax逆向复测-20261203.md)。

> **2026-12-03 侧栏浏览器 AI 操作性能调研（只读，未改源码）**：对照 MiMo Desktop／MiMoCode 与 Playwright CLI，定位本项目慢因——每步读整棵 AX 树（合成页实测 2.77 MB／405 ms）、动作后强制全量快照（500 条载荷 61 KB）、CDP 全经 UI 主线程、默认权限下每个浏览器工具需审批、8 轮工具上限。给出快照裁剪／缓存、事件等待、工具分级、layout 节流与架构级分阶段建议。[调研报告](调研/RESEARCH-023-侧栏浏览器AI操作性能调研.md)。

> **2026-12-03 ego lite 调研与浏览器提速方案汇总（方案，未实施）**：ego lite 快在「一段脚本跑多步、一次模型往返」＋三档快照＋跨轮 ref＋动作只回回执＋事件驱动等待（官方基准 398s／93.5%／$1.64，对比 playwright-cli 648s／71%／$3.42）。其「任意 JS 执行」与本项目安全边界冲突，改为**受约束动作批次 `browser_batch`**；汇总三阶段方案（基线打点 → 协议层 → 权限与上下文 → 架构），逐项对应 RESEARCH-023 慢因。[调研与方案](调研/RESEARCH-030-ego-lite调研与浏览器提速方案.md)。

> **2026-12-03 IPC 正向／纯源码逆向对照（测试未通过）**：已在隔离宿主创建两个编码项目并运行本地草稿及两轮真实模型。A完整源184份、原生结构索引仅21项且设计页超8MiB；B两轮分别因源码范围／上下文预算失败，无有效语义提案，无法计算相似度，不达90%合格门槛。用户指定95%为好、98%优秀；未修改正式业务源码、未接纳候选，FEAT-005继续验证中。[详细报告与证据](Test/REPORT-CR032-IPC正向与纯源码逆向对照-20261203.md)。

> **2026-12-03 Git 主线整合**：按用户指令保存当前工作区成果并合入 GitHub 主线，保留双方历史和未完成验收状态。分支盘点仅有 main；含未提交内容的独立工作树继续保留。[范围、冲突处理和实际验证](LLD/INTEGRATION-20261203-主线与工作区成果整合.md)。

> **2026-12-02 知识库本地目录树调研（只读，未修复）**：核查目录盘点／SQLite发布／500ms任务轮询链路，定位繁忙直接失败、中断状态不自愈、单条异常阻断目录与根目录自动分页条件缺陷；对照本地文件自动通知、缓存与对账机制。尚未复现用户本次具体错误，未改正式源码或设计。[调研与源码证据](调研/RESEARCH-022-知识库本地目录树加载与自动更新差距.md)。

> **2026-12-02 CR-132（源码已实现，验证中）**：用户「授权编码」后，编辑器已移除常驻已保存文字、更多按钮与独立面包屑；右键页签提供六种关闭操作，保存未决整批保留，未保存确认与原有预览/取消修改/显示树入口保持。设计53项、正式组件41项与前端构建通过；完整桌面视觉和原生文件异常未验，便携EXE未替换。[Story](Plan/Story/STORY-231-编码区页签操作菜单与顶部精简.md)／[正式验证](Test/REPORT-CR132-编码区页签菜单正式验证.md)／[执行包](LLD/WP-FEAT007-CR132.md)。

> **2026-12-02 BUG-042 SSH 工具调用异常已修复，待验收**：平台 SSH 工具改用应用现有异步运行时，CLI stdio 持有常驻运行时，失效连接状态与受管凭据路径同步修正。22 项不同测试及 Rust 全目标检查通过；未替换部署 EXE，实际服务器未重放。[方案](LLD/LLD-CR105-服务器连接工具.md#bug-042平台会话-ssh-工具执行异常)／[实际验证](Test/REPORT-BUG042-SSH工具运行时修复验证.md)。

> **2026-12-02 BUG-041 · CLI 会话实时统计（已实现，验证中）**。用户「授权编码」后接入顶部派发、运行耗时与已上报用量，底部受理轮次与可核实生成步／计时。20项真实组件和9项Rust核心检查、最终前端构建／cargo check通过；完整宿主测试启动错误、真实CLI和部署未验。[实现报告](Test/REPORT-BUG041-CLI实时统计实现验证.md)。

> **2026-12-02 CR-129（验证中）**：知识库已移除自动同步和编纂审阅入口。三维图谱随主题切换，节点按关联数分级，标签随缩放出现，点击节点打开可关闭的详情。同步标识只在运行时显示。授权后的自动发布独立验收。[需求](PRD/CR-129-知识库管理与三维图谱精简.md)／[设计](UI/文档/UI-CR129-三维知识图谱与管理入口.md)／[软件验证](Test/REPORT-CR129-知识库软件集成验证.md)。

> **CR-130 AI 新会话默认值（源码已实现，验证中）**。用户授权编码后，模型和思考等级已跨项目记忆，新会话默认平台运行时。平台权限取通用设置，外部 CLI 取各自设置。真实桌面已验证保存、重启及跨项目读取；平台目录与执行权限已接线。[需求](PRD/CR-130-AI新会话默认值.md)／[正式验证](Test/REPORT-CR130-AI新会话默认值实现验证.md)／[设计](UI/文档/UI-CR130-AI新会话默认值.md)

> **2026-12-02 CR-131 · Codex 派发、答复与耗时（已实现，验证中）**。指定会话实为三个 Codex 原生子线程，主轮有 114.703 秒原始记录。普通 Codex 会话已接入按轮授权的跨 CLI 派发。显式询问才启用工具盘点，整轮耗时按运行终态结算，按实际执行器显示 Logo。部署程序保留原样。原型 17 项通过。[需求](PRD/CR-131-Codex跨CLI派发与会话过程可信呈现.md)／[工作包](LLD/LLD-CR131-Codex派发与过程可信修复.md)／[原型](UI/仿真原型UI.html?design=codex-dispatch-integrity)／[证据](Test/REPORT-CR131-Codex派发与耗时设计验证.md)。／[真实三 CLI 验证](Test/REPORT-CR131-Codex派发与会话修复验证.md)。

> **2026-12-02 便携版 0.0.9 已按最新工作区再次重建并替换**：按用户指令构建 Windows x64 单文件免安装 exe（含工作区未提交改动），已替换 `D:\devlop\NestCraft_portable\NestCraft.exe`，60,638,720 字节、SHA-256 `046D34EB…`、内置工具 45 个。被替换的 0.0.9（`A08F2349…`，60,407,808 字节）备份于 `D:\devlop\NestCraft_portable_backups\20261202-160143`；原 data 82,363 个文件的路径／大小／修改时间统一排序比较零差异，Office 保存修复版、旧版备份、说明文件、便携标记均保留。TypeScript／Vite／Rust release 构建通过，隔离 MCP 初始化／ping／工具目录通过；新版未启动，GUI 与完整功能／视觉未验收。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261202-2-便携版0.0.9再次重建与替换.md)。

> **2026-12-02 CR-128：顶部窗口标签页移至 Logo 旁、移除面包屑与折叠按钮（已实现，验证中，待用户验收）**：按用户诉求将窗口标签页移至 56px 顶栏品牌 Logo 右侧，删除原顶栏面包屑与下方独立 40px 窗口页签行；首页常驻显示小房子 +「首页」文字（不可关闭），后续对象标签依次展开（页签无灰底、彼此贴合，相邻 1px 竖线分隔；所有相邻竖线保留，选中页签用主色文字 + 2px 下划线）。标签区定义一条固定「收起边界」：全部标签放得下时**折叠按钮不出现也不占位**；标签排到该边界溢出后，超出项折叠、折叠按钮固定贴在标签区右端边界，点击仅列出被折叠隐藏的标签页（支持点选切换与行内关闭，超高滚动遵守 `UI-SCROLL-001`）。用户「授权编码」后已落地正式软件：`tsc`／`npm run build` 通过、隔离预览 **13/13**；设计 23/23。真实 Tauri 原生窗口与软件侧折叠下拉超高滚动动态未验，待用户验收。[需求](PRD/CR-128-顶部窗口标签页内嵌与折叠导航.md)／[方案](LLD/LLD-CR128-顶部窗口标签页与折叠实现方案.md)／[UI-CR128-v7](UI/文档/UI-CR128-顶部窗口标签页与折叠下拉.md)／[唯一原型（折叠演示）](UI/仿真原型UI.html?design=top-tabs-overflow)／[设计验证与软件验证](Test/REPORT-CR128-顶部窗口标签页设计验证.md)。

> **2026-12-02 BUG-036：AI 对话框权限与 CLI 管理同源（已实现，验证中）**：对话框权限弹窗此前仍用 `ModelPicker.tsx` 自带的旧表（自动审核／完全访问固定禁用、Grok 三档全灰），与 CR-099 已改好的「SDK 与 CLI」不一致。现已删除第二份表，两处共用 `cliCapabilities`：Claude／Codex 五档、Grok 三档，全部可选、不出现「未核验」灰项；切换 CLI 后失效档位回落首档并持久化，发送前复核档位属于当前 CLI。设计 3 项、软件 4 项断言与 `tsc`／`npm run build` 通过；真实 Tauri 视觉与真实 CLI 的 auto／full 行为未验。[需求](PRD/BUG-036-对话框权限档位与CLI管理不同源.md)／[方案](LLD/LLD-BUG036-对话框权限按CLI同源修复.md)／[UI](UI/文档/UI-BUG036-对话框权限按CLI同源.md)／[验证](Test/REPORT-BUG036-对话框权限按CLI同源验证.md)。

> **2026-12-02 BUG-033：会话错误提示闪逝与 Windows 沙盒（已实现并部署，验证中）**：目标会话 `sess-25ff08ab0fa347168a20e770ab0efec1` 的失败消息原本已落库，但 error 事件缺 `turnId`、本地与持久化 ID 不一致，快照刷新和迟到过程块使错误被覆盖或埋入过程区。现已统一稳定 ID、快照补缺和本轮末位提升；Windows Codex 增加 `features.prefer_mxc=true` 并保留 elevated 回退。替换后的便携版中 15/15 项界面断言通过：错误唯一且本轮末位、切换重开、深色、390px、滚动按需显隐与返回稳定；`tsc`、Vite 与 Rust release 构建通过。Rust 定向测试等待并行构建锁未取得结果；未重放真实工具，MXC 运行效果未验；上游 `invalid_request_error` 仍独立未关闭。便携版只替换 exe，备份和 data 顶层比较见报告。[需求](PRD/BUG-033-会话错误提示闪逝与Windows沙盒初始化.md)／[方案](LLD/LLD-BUG033-会话错误提示闪逝与Windows沙盒初始化.md)／[UI](UI/文档/UI-BUG033-会话终态错误稳定呈现.md)／[验证与截图](Test/REPORT-BUG033-会话错误提示闪逝与Windows沙盒初始化验证.md)。

> **2026-12-02 BUG-034／035：原生子代理与 CLI 持续运行（已修复，验证中）**：按用户「授权编码修复」，补接 Codex `collab_tool_call` 到现有顶部计数、过程卡与工具历史；去掉普通 CLI 30分钟和平台子代理默认5分钟的宿主执行上限。长时／无输出只提醒观察，停止继续由用户决定。设计9项、软件组件11项、会话后端最终15项、平台子代理真实进程11项通过；真实Codex协议链、最终前端／Rust release与隔离MCP3项通过，独立修复包已生成，未验范围见[实际报告](Test/REPORT-BUG034-原生子代理与CLI持续运行修复.md)。[方案](LLD/LLD-BUG034-Codex原生子代理计数与派发记录缺失.md#7-实际实现与验证)／[平台执行包](LLD/WP-FEAT025-BUG035.md)／[设计](UI/文档/UI-BUG034-原生子代理与CLI运行观察.md)。本轮未回填旧会话、未替换部署程序。

> **2026-12-02 CR-127：会话最终失败提示改为中性状态条（已实现，验证中）**：按用户选择的 C 与「授权编码」，失败态只保留短图标、标题、原因和无边框 `>`；重试按钮已移除，`>` 可展开原始错误、HTTP、类型、请求路径与 request id。设计 24/24、组件挂载 44 项断言、TypeScript／CR-102／CR-127／`cargo check`／Vite 通过；Rust 定向测试因本机链接挂起未取得结果。真实 Tauri WebView2、真实上游失败、系统输入法与安装包更新未验，未用户验收。[需求](PRD/CR-127-会话最终失败提示样式.md)／[LLD](LLD/LLD-CR127-会话最终失败提示中性状态条.md)／[UI-v2](UI/文档/UI-CR127-失败提示样式评审.md)／[唯一原型](UI/仿真原型UI.html?design=chat-error-style)／[验证与截图](Test/REPORT-CR127-最终失败提示中性状态条实现验证.md)。

> **2026-12-02 BUG-032 思考流式摘要，源码已修复，验证中**：按用户截图与「授权修复」，流式思考摘要改为从思考开头显示、固定单行、只在行尾省略，折叠箭头固定在同行右侧；删除手工「…」+ 末尾 90 字截取与右缘 mask，基础样式同步补齐单行约束。设计浅/深与等效样式 W1–W4 截图通过，`tsc` 的 chat 模块 0 错误；全量构建受本机依赖缺失阻断，真实 Tauri 会话视觉未验，待用户验收。[需求](PRD/BUG-032-思考流式摘要省略方向与折行.md)／[方案](LLD/LLD-BUG032-思考流式摘要单行修复.md)／[设计](UI/文档/UI-BUG032-思考流式摘要单行与省略方向.md)／[验证](Test/REPORT-BUG032-思考流式摘要单行修复验证.md)。

> **2026-12-02 BUG-031，子智能体工具注入与主会话回报（已修复，验证中）**：按用户「授权修复」，补齐三种 CLI 的 workbench MCP 配置和平台终态保存。子任务回报在主会话直接显示，模型总结失败时仍能回读。Rust 定向 4/4、组件 24/24、候选包 MCP 与工具停用验证通过；原生 IPC 超时，真实 CLI 生图和完整视觉仍待验。未替换运行中的便携版，未修改旧会话。[方案](LLD/LLD-BUG031-子智能体工具缺失与主会话无结论诊断.md)／[验证](Test/REPORT-BUG031-子智能体工具与主会话回报验证.md)。

> **2026-12-02 CR-126：任务两菜单已修源码，验证中**。用户「授权修复」后，只保留派发／编排，树与详情直接联动，同步记录页内展开，草稿保活。17项正式组件隔离检查／类型／前端构建通过，浅深菜单成对视觉已查；完整宿主及全页存量差异未验，便携EXE未替换。[正式结果](Test/REPORT-CR126-两菜单正式修复验证.md)／[UI](UI/文档/UI-CR126-派发与编排两菜单.md)／[派发编排结合建议（待确认）](LLD/LLD-CR126-派发编排一体化建议.md)。

> **2026-12-02 便携版 0.0.9 已按当前工作区重建并替换**：按用户指令构建 Windows x64 单文件免安装 exe（含工作区未提交改动），已替换 `D:\devlop\NestCraft_portable\NestCraft.exe`，60,044,800 字节、SHA-256 `D5169C52…`、内置工具 45 个。被替换的 0.0.8（`C74DD173…`，58,202,112 字节）备份于 `D:\devlop\NestCraft_portable_backups\20261202-094307`；原 data 68,326 个文件的路径／大小／修改时间统一排序比较零差异，`NestCraft-Office修复版.exe`、便携标记及说明保留。TypeScript／Vite／Rust release 构建通过，隔离 MCP 初始化／ping／工具目录通过；新版未启动，GUI 与完整功能／视觉未验收。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261202-1-便携版0.0.9重建与替换.md)。

> CR-125 合入候选（2026-12-02）。当前工作树的知识、服务器、需求及 Agent 定向回归已更新。在线权限开关的受管原件读取超时、正式模型盲评及其余桌面验收仍开放。以[当前候选结果](Test/REPORT-CR125-合入候选验收.md)为准，下面各批次保留其版本范围。

> CR-125 当前（2026-12-02）。逆向冻源误排业务代码已修复，两条生产冻结路径均保留四套语料的 16 份源码。会话恢复后显式发送 WebView2 23/23，跨特性封存原件读取与错误恢复 58/58。服务器标题八场景定向通过。正式模型盲评、剩余桌面验收及合入主线仍开放。 [现行集成记录 §20.37](Test/REPORT-CR111-正式集成与剩余能力-v3.md#cr111-current-20261202-20-37)

> 以下各批记录保留对应版本的当时事实。

> CR-125 当前（2026-12-02）。修复 Agent 中断时未提示原工具结果待核实的问题，四配置 WebView2 验证通过。真实桌面 IPC 完成 262,192 字节原件分页和重组核验。逆向需求预检发现生产源码误被归类为测试，正式模型盲评及主线合入仍开放。见[现行集成记录 §20.36](Test/REPORT-CR111-正式集成与剩余能力-v3.md#cr111-current-20261202-20-36)。

> CR-125 当前（2026-12-02）。受管只读 worker 已通过真实封存原件读取、宿主强退和两个独立进程恢复验证。同一先前 Rust 测试程序分组结果为 1,246 通过、15 忽略。正式模型盲评、当前原生界面及其余整体验收条件仍开放。见[集成报告 §20.35](Test/REPORT-CR111-正式集成与剩余能力-v3.md#cr111-current-20261202-20-35)。

> CR-125 当前（2026-12-02）：同一 Rust 测试程序的 1,261 项已完成分组对账，1,246 项通过，15 项忽略。并行失败的部署项逐项在串行复跑中通过。新加的只读 worker 强退组合验收、主机标题及原件视图对照、正式模型盲评仍推进中。详见[集成报告 §20.34](Test/REPORT-CR111-正式集成与剩余能力-v3.md#cr111-current-20261202-20-34)。

> FEAT-025 最新核验：同进程中断清理、会话分叉和生命周期回归已落；最终相关组合 **80/80 通过**，包括一项受管 started 硬退出恢复。该用例尚不具备生产worker lease；请见[集成报告 §20.31](Test/REPORT-CR111-正式集成与剩余能力-v3.md#cr111-current-20261202-20-31)的精确限制。

> 2026-12-02追加：FEAT-025正式Rust源码分析适配器定向18/18通过，证据[§20.32](Test/REPORT-CR111-正式集成与剩余能力-v3.md#cr111-current-20261202-20-32)；localhost合成协议不等于真实模型语义质量。FEAT-016服务器标题/系统图标发现两项未解决视觉差异，见[最终原生报告§6](Test/REPORT-CR107-FEAT016-最终原生收尾-v15.md#6-2026-12-02标题范围复核与未解决差异)，正按设计先行补齐。FEAT-005正式handler尚无本轮真实模型调用，AC-08/09未关闭；路由事实见[通道核查](tmp/CR111-resume-dec02/feat005-formal-model-route-result.md)。41项知识库、需求与服务器工具定向组可复跑，worker lease 的真实平台read/restart组合仍待验；新一轮Lib范围复验与原件视觉差异见[§20.33](Test/REPORT-CR111-正式集成与剩余能力-v3.md#cr111-current-20261202-20-33)。整批仍验证中，未验收／发布。

> 2026-12-02当前：FEAT-025生命周期/分叉/上下文组合80/80通过，正式源码分析transport/adapter另18/18通过；managed-started仍未与生产worker lease交叉。FEAT-016标题视觉已另立设计先行修复上下文，完成前不签整体视觉。FEAT-005 AC-08/09缺正式handler上的真实模型质量验收。历史测试库留存且不扩张，新夹具改为系统临时目录RAII；不构建安装包。外部模型/SSH、跨批业务闭环、全范围WebView2、独审与用户验收仍开放；全库当前版本回归的中间结果/范围见[§20.33](Test/REPORT-CR111-正式集成与剩余能力-v3.md#cr111-current-20261202-20-33)。


> 2026-12-01 §20.15：v21 同源全库 1231／0／15；工具完整矩阵376对、948图及行对图审已结束，剩余元数据采集／消息分组和结果尺寸继续修正。消费完整40次App中34通过6驱动失败，窄屏纠错补跑；发布已执行持久读取，后段驱动尺寸／路径错误正在修复。整批仍验证中，未验收或发布。详[现行结果](Test/REPORT-CR111-正式集成与剩余能力-v3.md#2015-完整工具矩阵结束消费与发布驱动纠错2026-12-01)。


> §20.14 最新：v21 正式桌面构建通过，492＋462 输入无漂移；同一 Rust 源全库 **1231 通过／0 失败／15 忽略**。取消终态四配置界面、消费真实 IPC 与工具窄屏诊断补验已通过；其余完整界面矩阵及实际图审继续，未用户验收或发布。详[最新结果§20.14](Test/REPORT-CR111-正式集成与剩余能力-v3.md#2014-v21构建与1231项全库完成终态和消费链补验2026-12-01)。

> §20.13 最新：9个受检修复目标已合入正式源码，新v21桌面构建中；重启只读对账、Story状态与AI路由5项新增定向均通过。完整全库、新App原生矩阵与实际图审继续，不把代码应用等同完成。详[真实结果§20.13](Test/REPORT-CR111-正式集成与剩余能力-v3.md#2013-真实缺陷修复进入正式源码新增回归通过2026-12-01)。

> 2026-12-01续接：[最新集成与验证§20.12](Test/REPORT-CR111-正式集成与剩余能力-v3.md#2012-原生窄屏与逆向分页复跑通过剩余链继续2026-12-01)。v19构建及正式全库1228／0／15通过，492＋461输入逐hash匹配；窄屏原生46项／16动态零失败，逆向分页原生20项／32动态／四配置零错误。部署、发布消费及工具目录继续真实链路与成对图审，完整视觉尚未通过，整批未完成。

> 历史v18阶段记录（后续进度以上方§20.12为准）：唯一集成树 `D:/work/NestCraft-cr107-integration`。[当前实际结果与剩余清单 §20.9](Test/REPORT-CR111-正式集成与剩余能力-v3.md#209-v17严格基准v18正式构建与新发现缺陷2026-12-01)。最新正式 Rust 全量 v18 **1223 通过／0 失败／15 忽略**，源码无漂移。v17 原1215／1／15的长路径失败及同二进制短临时路径复跑通过记录保留。v18 正式前端与 Tauri 构建通过且源码无漂移，已含窄屏修复、知识语义状态修复、主机统一变更通知和回执恢复增量。知识真实 ONNX 同题基准40/40命中，156次热查询零错。逆向证据末页越界与行号重复、跨回复 started 调用恢复仍在修复；各域剩余原生链路和成对动态视觉继续验证。未发布、未用户验收。

## CR-125：已授权能力补全（2026-11-29，分项集成与验证中）

[当前范围与逐项剩余工作](PRD/CR-125-Agent能力补全与真实链路验收.md#46-已应用增量组合复验与剩余能力)。已落地与仅通过固定副本验证的范围见[组合回归报告](Test/REPORT-CR111-组合编译与定向回归-v2.md)；960/0/11 是旧固定组合证据，不能覆盖其后的新增部署、发布及工具源。

发布／消费、场景、知识库AI读写、四项逆向工具和部署审批工具已经落源。v17/v18的准确版本与结果见[现行报告§20.9](Test/REPORT-CR111-正式集成与剩余能力-v3.md#209-v17严格基准v18正式构建与新发现缺陷2026-12-01)，不再用旧全绿覆盖新版本。真实Codex固定宿主消费、停止／撤权与归档读取已有隔离实证。v16逆向普通功能11／11、异常恢复14／14、MCP6／6通过，见[本域验收矩阵](Test/REPORT-CR111-FEAT005-正式v16实跑与验收矩阵.md)，新发现的末页读取缺陷未由这些测试覆盖。[知识 v16 语义与重启](Test/REPORT-CR111-FEAT008-正式v16语义与升级重启验证.md)已证 stdio14／14、平台9／9、隔离升级重启14／14；[严格语义基准追加结果](Test/REPORT-CR111-FEAT008-v53语义质量与规模基准.md)记录v17真实模型40题与热查询。[部署 v16 子链](Test/REPORT-CR111-FEAT016-v16单次部署对账子链.md)已证单击只读核查2056ms同run收敛。[窄屏软件组件报告](Test/REPORT-CR111-FEAT001-窄屏侧栏正式组件实现与验证.md)已证42项及16组组件动态，原生仍待。旧失败保留，不冒称整体完成。

工具目录v5已补58个内置工具和明确合成MCP边界的可操作设计，设计责任图审及根准入已完成。v12提案保留全部目录说明、组内顺序、布局与工具头修复，并补总闸／单项pending的局部禁用透明度；已独审、签发本次源准入并精确应用。下一步为新候选全库与原生矩阵，不能用组件或设计检查代签；既有CR-107已证范围保留其原证据，用户验收及发布未发生。

## CR-109：知识库即开预览与精简阅读（2026-11-27，已授权开发）

[打开唯一原型 → CR-109 阅读稿](UI/仿真原型UI.html?design=cr109-reader)：移除用户红框三层冗余头部，仅保留 48px 阅读栏；下载／信息收进更多，侧栏打开才点亮；Excel／CSV 展示真实表格。已实现后台提前准备和本机持久复用，Word／PPT 隔离实测重开和新进程重开不再转换。**无缓存冷开未达到一秒，原生计时与视觉矩阵仍未完成。**

[需求与来源](PRD/CR-109-知识库即开预览与精简阅读头部.md)／[STORY-114 AC-13～23](Plan/Story/STORY-114-知识库阅读与文件交互修正.md#cr-109即开预览与精简阅读增量)／[UI版本与状态](UI/文档/UI-CR109-即开预览与精简头部.md)／[缓存与性能方案](LLD/LLD-CR109-知识库持久预览与紧凑阅读.md)／[软件验证](Test/REPORT-CR109-知识库即开预览软件验证.md)／[设计验证](Test/REPORT-CR109-知识库即开预览设计验证.md)。状态仍为开发中，采用 UI-CR109-v1，未验收或发布。

## CR-108：设置路径、拖动排序与检测身份（2026-11-27，已实现，验证中）

安装与免安装版均从实际应用位置派生数据、知识库、日志目录，创建中保留路径；模型管理修复供应商和模型列表手柄排序（BUG-007）；模型检测复用已保存的「模拟客户端身份」，整轮保持一致。用户随后明确「授权开发」，FEAT-013／014 分别在独立执行上下文实施；保留现有工作区其他改动，不提交、推送或发布。

同轮追加：自动获取思考等级同时补齐模态（含生图），上游缺项回退模态库，逐字段显示来源；可操作设计更新至 UI-CR108-v2。

[唯一原型 → 设置](UI/仿真原型UI.html?settings=general)／[需求](PRD/CR-108-设置路径排序与检测身份.md)／[设计版本、场景及演示入口](UI/文档/UI-CR108-设置路径排序与检测身份.md)／[分特性工作包](LLD/LLD-CR108-设置路径排序与检测身份.md)／[实现与验证](Test/REPORT-CR108-设置修正实现与验证.md)。

## CR-107：Agent 能力闭环开发（2026-11-27，用户已授权，实施与集成验证中）

[当前集成核对与交付状态§21.18](LLD/LLD-CR107-集成核对与交付状态.md#2118-审批闭合工具目录设计准入与能力补全授权2026-11-29)：v15完整构建／桌面smoke、五组正式MCP与生产验证器8组已经通过。知识、主机、阶段、D1、审批及[聊天最终原生](Test/REPORT-CR107-FEAT010-原生摘要最终-v15.md)完成规定责任图实际查看，本批相应范围通过待用户验收。工具目录完整四配置及352图全看后保留文案、行布局和工具头分隔三类差异，v4双授权设计已检查及登记，待精确软件修复。原PRD十Feature最终独审及共享状态末核仍待；[技术报告v13](Test/REPORT-CR107-技术交付总报告-v13.md)保留该旧候选实际身份，以现行增量解释后续变化。新增能力范围按[CR-125](PRD/CR-125-Agent能力补全与真实链路验收.md)推进，尚不计完成。

[授权与范围](PRD/CR-107-Agent能力闭环开发授权与范围.md)记录授权、必做与暂缓项、单 Feature 责任和验收边界。[研究与能力差距](调研/RESEARCH-013-项目能力核查与补足范围评审.md)保留开发前的固定源码调研。知识库已覆盖显式授权下的Markdown创建、CAS修改、回收／恢复、原件核验检索与撤权；需求支持完整源、稳定场景与代码证据待审草稿；同批同Feature生产者到消费者的真实本机文件消费和生产命令验证器限制已有隔离证据。真实外部模型／MCP服务／SSH、生产部署、跨批或跨Feature产物消费与用户验收保持未验证，不扩大本地隔离结果。

## RESEARCH-013：项目能力核查与补足范围评审（2026-11-27）

[完整报告](调研/RESEARCH-013-项目能力核查与补足范围评审.md)：先核对 DSH／DSH Desktop／ZCode／Codex 固定源码快照，再检查知识库、服务器、需求场景／逆向与 Agent 交互。四名子智能体只读审计和范围评审，列出 16 项具体断点、做与不做的影响、必需／可选能力及分 Feature 工作包建议。本轮仅新增调研记录并更新导航与本地参考索引，不覆盖已有 CR-106 源码改动，不把历史测试、方案或 queued 状态当作现状验收。当前 HEAD 为 `232b000`；真实模型／主机／部署与软件测试未执行。

## RESEARCH-012：后续四项能力调研（2026-11-27，只读调研，无编码授权）

[完整报告](调研/RESEARCH-012-后续四项能力调研.md)：知识库 AI 写入、SSH 主机信任/审批/部署、需求全源清单/场景门禁/逆向草稿、Agent 会话恢复/MCP 错误保真/重试。结论与优先级见报告；本轮未改源码、依赖或运行配置。

## 主线已有变更记录

> **2026-12-02 全项目性能审计与优化方案（只读，未改源码）**：覆盖前端 12 项、后端 20 项，逐点给出证据（文件:行）与判定；结论主线为「后端 DB 全局单连接串行 + 396 命令全同步占用主线程 + 多全量路径 + 前端 4.68MB 单包无代码分割 + 聊天长会话无虚拟化」。含 GitHub 参考对照、P0/P1/P2 分期、防回退治理与验证口径，并列出已达标项避免重复投入。**未修改源码，不构成编码授权**。[方案](调研/RESEARCH-021-全项目性能审计与优化方案.md)。

> **2026-12-02 CR122路由组展示纠正，源码已修复，验证中**：同组在模型切换中只显示一个原名称，内部保留实际协议与旧选择；上游偏好保持。UI-CR118-v4先行14/14；软件18/18、真实桌面三CLI34/34、路由34项通过。Rust/独立Vite通过，本次隔离基线完整TypeScript/Vite通过，共享整包仍有并行改动验证边界，既有浮层差异保留，未替换便携EXE。[完整结果](Test/REPORT-CR122-路由组单项显示验证.md)。[工作包与进度](Test/WORK-CR122-路由组单项显示.md)／[Story与AC](Plan/Story/STORY-128-模型路由组与上下文保持.md)。

## CR-127：编码区布局与目录加载（2026-12-01，已授权编码，开发中）

用户明确「左右侧栏照现在的0.9直接编码」，现行默认左目录351px、右项目AI468px；保留手动宽度，移除路径整行并保留操作、模型与发送右对齐、目录缓存／请求合并／局部限并发刷新。UI-CR125-v2先行设计66项通过、0异常，三个Feature独立实现中；实际软件功能、性能及成对视觉待验证，不预填提速或验收。原v1设计60项保持历史。[唯一原型](UI/仿真原型UI.html?design=code-review)／[需求与授权](PRD/CR-127-编码区布局与目录加载优化.md)／[UI-v2](UI/文档/UI-CR125-编码区与模型对齐.md)／[方案](LLD/LLD-CR127-编码目录加载与布局调整.md)／[正式执行与证据](Test/WORK-CR125-正式开发与验证.md)。

> **2026-12-01 便携版 0.0.8 已按最新工作区再次重建并替换**：按用户指令构建 Windows x64 单文件免安装 exe（含工作区未提交改动），已替换 `D:\devlop\NestCraft_portable\NestCraft.exe`，58,202,112 字节、SHA-256 `C74DD173…`、内置工具 45 个。被替换的上一版（`EEDDE56E…`，51,389,952 字节）备份于 `D:\devlop\NestCraft_portable_backups\20261201-215029`；旧程序经正常关闭后退出，未强制结束。原 data 68,324 个文件的路径／大小／修改时间统一排序比较零差异，便携标记及说明保持不变。TypeScript／Vite／Rust release 构建通过，隔离 MCP 初始化／ping／工具目录通过；新版未启动，GUI 与完整功能／视觉未验收。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261201-4-便携版再次重建与替换.md)。

> **CR-119 浏览器视觉重做（2026-12-01，已实现，待视觉评审）**：按本轮评审先完成参考源码／官方图对照，UI-v3改为紧凑页签与图标导航、圆角地址、更多菜单，设计41项、最终原生33/33及隔离构建通过；真实菜单、400栏、接管与图片回传已验。原v2功能结果保留历史。[当前设计](UI/仿真原型UI.html?design=session-browser)／[视觉工作包](Test/WORK-CR119-浏览器视觉重做.md)／[最终报告与实图](Test/REPORT-CR119-浏览器视觉重做验证.md)。

> **CR-120模型指纹自研替换，验证中（2026-12-04）**：按用户要求删除第三方检测器二进制、旧样本银行、编码器和改编运行代码，改为本项目275维数字画像与81×275收缩线性判别；可读银行含81身份、3,444条有效参考画像，原始回答不随包。公开来源仍标C、consistency保持unknown；分层五折Top-1为68.67%，只作回归参考，不冒充独立或库外准确率。正式P20隔离模块14项通过；真实供应商、未知模型拒判、完整宿主与安装版尚未验。[开发与未验项](Test/REPORT-CR120-模型指纹开发验证.md)／[现行实施方案](LLD/LLD-CR120-模型指纹基准与归因改造方案.md#11-r7自研实现2026-12-04)。

> 2026-12-01 CR-124：用户“授权编码”后，FEAT-011／STORY-021、032草稿复用、失败持久化及MCP事件已修复并通过功能验证；指定会话已备份并补7条记录。**验证中**：完整视觉差异CR124-V01和真实供应商参数CR124-T01未关闭，未替换安装exe，未用户验收。[编码及恢复报告](Test/REPORT-CR124-编码验证与历史恢复.md)。原历史验收保留。

> **2026-12-01 CR-122：十项正式代码已实现，核心验证通过，保留验证中**。三种真实CLI到本地假上游20/20、前端35/35、原生保活/宽度4/4、嵌套滚动18/18及最终构建通过。Anthropic现场端点已配置；用户随后纠正空密钥协议应通用，旧版认可继承限制的结论已撤销。v2已修复空值通用，单密钥真实链29/29、路由33项和供应商23项通过，[纠正验证](Test/REPORT-CR122-通用密钥纠正验证.md)及[工作包](Test/WORK-CR122-通用密钥纠正.md)。22组设计/软件局部截图已核对部分场景，视觉差异及原生剪贴板内容读回/触摸IME等未验项未豁免；便携EXE未替换。[需求](PRD/CR-122-便携版子智能体与会话展示反馈.md)／[实现方案](LLD/LLD-CR122-子智能体路由与会话展示修正方案.md)／[唯一原型](UI/仿真原型UI.html?design=chat-review)／[19AC与正式验证](Test/REPORT-CR122-正式开发与集成验证.md)／[执行记录](Test/WORK-CR122-正式开发与集成.md)。

> **CR-119 会话浏览器（2026-12-01，已实现，验证中）**：完成GitHub源码调研、方案和设计后，实现Windows原生WebView2、7个浏览器工具、MCP共用宿主与图片回填。最终独立原生27/27、定向Rust去重6项、设计23项通过；新增工具区浅／深及关键状态同条件对照。真实供应商识图、厂商CLI组合、完整权限／取消／多DPI矩阵仍未验；无用户验收、未替换安装版。[需求](PRD/CR-119-会话浏览器与网页验证.md)／[方案](LLD/LLD-FEAT-030-会话浏览器实施方案.md)／[最终报告](Test/REPORT-CR119-会话浏览器验证.md)／[唯一原型](UI/仿真原型UI.html?design=session-browser)。

## CR-134 知识库本地目录与 Markdown 响应（2026-12-03，已实现，验证中）

左树移除刷新、计数和行尾维护标识。目录浏览按需访问本地文件，外部变化自动对账。Markdown 方案把全文工作移出输入路径，切回阅读复用同版本结果。隔离 Windows 桌面稳定轮 13 项通过。最终普通目录冷／热展开 p95 75.8／13.3 ms，真实索引并发冷展开 83.9 ms；约 100 KB Markdown 输入／热切／改稿 p95 17.1／14.2／30.8 ms。独立 30 文件首改、中文组合输入与草稿重开已验证，千项根续页通过。完整负载与成对视觉继续验证。[需求](PRD/CR-134-知识库本地目录与Markdown响应.md)／[技术方案](LLD/LLD-CR134-本地目录与Markdown交互路径.md)／[设计](UI/文档/UI-CR134-知识库本地目录与Markdown响应.md)／[桌面验证](Test/REPORT-CR134-知识库本地目录与Markdown桌面验证.md)。

## CR-123：知识库卡片与目录树精简（2026-12-01，已授权编码，待验收）

用户要求移除管理卡片正面图标按钮、固定“授权”文案、把重新扫描／删除收进更多菜单，缩短卡片并支持双击进入；左侧刷新目录改图标且不再在文件夹下方显示文字状态；Markdown 右侧目录删除顶部标题与关闭按钮并改为可折叠缩进树。已按用户同日“授权编码”实现；设计 33/33、软件隔离预览 46/46、构建通过，未改持久化结构、未操作真实知识库、未替换安装版；真实多页目录、Office／PDF 目录与 390 宽阅读器未验。[需求](PRD/CR-123-知识库卡片与目录树精简.md)／[方案](LLD/LLD-CR123-知识库卡片与目录导航.md)／[UI](UI/文档/UI-CR123-知识库卡片与目录树.md)／[STORY-138](Plan/Story/STORY-138-知识库卡片布局与快捷进入.md)／[STORY-139](Plan/Story/STORY-139-知识库目录树精简.md)／[验证](Test/REPORT-CR123-知识库卡片与目录树验证.md)。

> **2026-12-01 模型管理第三轮，已修复，核心验证通过，待验收**：按用户「授权编码」，UI-CR099-v2 与正式软件均已移除模型管理顶部「N 个在用供应商」统计。供应商与模型拖动按缺陷处理，已在 `src-tauri/tauri.conf.json` 设置 `dragDropEnabled: false` 恢复 WebView2 HTML5 拖放；真实 Tauri／WebView2 中两处鼠标拖动、页面重载回读、恢复原序与键盘排序 **8 项通过、0 页面异常**，构建和既有设置页 16 项隔离预览通过。生图模型排序、系统文件拖入消息输入区、知识树内部拖放未验证；插入指示线与进程级重启回读未独立验证。未发布或替换安装版。[缺陷与AC](PRD/BUG-025-模型管理拖动排序不可用.md)／[修复方案](LLD/LLD-BUG025-模型管理拖动排序不可用.md)／[验证记录](Test/REPORT-BUG025-模型管理拖动排序修复验证.md)／[设计版本](UI/文档/UI-CR099-设置评审二轮与能力管理.md)。

> **2026-12-01 便携版 0.0.8 已按当前工作区再次重建并替换**：按用户指令构建 Windows x64 单文件免安装 exe（含工作区未提交改动），已替换 `D:\devlop\NestCraft_portable\NestCraft.exe`，51,389,952 字节、SHA-256 `EEDDE56E…`、内置工具 45 个。被替换的上一版（`FC3AE3B5…`，45,856,256 字节）备份于 `D:\devlop\NestCraft_portable_backups\20261201-145036`；原 data 60,467 个文件的路径／大小／修改时间统一排序比较零差异，便携标记及说明保持不变。目录中另两个修复版 exe 于 14:54 被移入回收站（早于本次 15:11 替换，非本次命令删除）。TypeScript／Vite／Rust release 构建通过，隔离 MCP 初始化／ping／工具目录 3 项通过；GUI 启动与完整功能／视觉未执行。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261201-3-便携版再次重建与替换.md)。

> **2026-12-01 模型指纹改造方案（历史方案记录，已被R7自研实现替代）**：FEAT-014／[STORY-075](Plan/Story/STORY-075-设置模型检测十九针探针.md#cr-120指纹基准与归因改造方案2026-12-01)。当时定位12组人工未校准先验、64整数／6维统计／固定阈值，以及请求失败也显示“库外”的问题；两站点和五条GitHub路线已核查。[调研与证据](调研/RESEARCH-018-模型指纹失配根因与开源机制对比.md)／[需求](PRD/CR-120-模型指纹基准与归因改造.md)／[改造方案R6-v1](LLD/LLD-CR120-模型指纹基准与归因改造方案.md)。现行状态以上方2026-12-04条目为准。

> **2026-12-01 工作台侧栏浏览器调研与方案，待评审**：[STORY-130／FEAT-021](Plan/Story/STORY-130-工作台侧栏浏览器调研与方案.md)。已核对固定参考源码、官方浏览器行为和本项目右栏／工具循环，建议统一侧栏工具容器＋Windows WebView2 同页控制＋DOM 操作＋截图入模型＋测试证据。Tauri 多 WebView 需 unstable 特性，原生挂载／遮挡／截图须先验证；现有 browser 类型为占位，平台工具回填仍有图片缺口。仅调研／方案，无本次编码授权、原生实验或新版可视稿。[完整调研](调研/RESEARCH-017-侧栏浏览器控制与自动验证调研.md)／[推荐方案与验收门槛](LLD/LLD-FEAT-021-侧栏工具与浏览器方案.md)。

> **2026-12-01 BUG-023，源码已修复，核心验证通过**：[STORY-037／FEAT-001](Plan/Story/STORY-037-项目工作区与集成验证.md#bug-023打开项目加载与整个平台未响应2026-12-01)。按用户授权先调研后方案，已实现按需首次挂载／保活、docs限定读取、有界后台与需求短锁原子投影。原现场全树12,465项9,112ms期间ping／项目／会话14／18／20ms，docs685项109ms；真实IPC13项、Rust50项、前端20项通过。完整成对视觉及全区域滚动未齐，保持验证中、未用户验收；独立侧栏测试已结束，未操作安装版。[最终报告／未验范围](Test/REPORT-BUG023-修复集成验证.md)／[选定方案](LLD/LLD-BUG023-打开项目全局阻塞诊断与修复方案.md#6-正式授权后的选定方案2026-12-01)。

> **2026-12-02 BUG-022 v4外链图表保存修复已交付，待用户验收**。四份实际报错 PPTX 通过修改、签名保存和重开，图表缓存、原 Excel 连接及受影响嵌入工作簿保持。HTTP 样件保存和重开通过，探针收到零请求。实测程序另名放在原便携目录 `NestCraft-Office保存修复版.exe`。[验证和启动位置](Test/REPORT-BUG022-v4-外链图表离线验证.md)／[Story及AC](Plan/Story/STORY-014-服务器列表与知识库三栏阅读.md#bug-022office文档受限提示2026-12-01)。

> **2026-12-02 BUG-022 v3嵌入文档修复记录**。空 `embeddings/` 目录、普通嵌入 OpenXML 及包内图表工作簿的读写通过验证。29 项定向 Rust、1 项 CAS 和真实内核 22/22 通过。Word／PPT 图表实际编辑保存及重开，工作簿数据保持。[v3历史验证](Test/REPORT-BUG022-v3-嵌入文档打开与保存.md)。

> **2026-12-01 便携版 0.0.8 已按当前工作区再次重建并替换**：按用户指令构建 Windows x64 单文件免安装 exe（含工作区未提交改动），已替换 `D:\devlop\NestCraft_portable\NestCraft.exe`，50,574,336 字节、SHA-256 `657C3BDD…`、内置工具 38 个。被替换的上一版（`973AD16D…`）备份于 `D:\devlop\NestCraft_portable_backups\20261201-1043`；原 data 60,462 个文件的路径／大小／修改时间比较零差异，便携标记及说明保持不变。目录中另有的 `NestCraft-知识库修复版.exe`（05:27，`3B2D154A…`）本次未删除。TypeScript／Vite／Rust release 构建通过，隔离 MCP 初始化／ping／工具目录 3 项通过；GUI 启动与完整功能／视觉未执行。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261201-便携版重建与替换.md)。

> **2026-12-01 知识库五项修复已验证并交付，待用户启动和验收**：FEAT-009／STORY-014／CR-112 移除 Office 应用体积门槛、启动后台预热、PDF 独立读取、Markdown 连续排版；FEAT-008／STORY-009／BUG-021 恢复独立读写删，旧写删默认关闭、AI 不可自授权。同一 release 的阅读与 Office 滚动 33/33、大 DOCX 真实保存套件 15/15、独立授权桌面及 CLI 22/22，无页面异常。修复版已另名放入原便携目录，退出旧版再启动；运行中的旧版未强关或覆盖。下方旧 25MiB 限制及只读授权为历史基线。[交付与启动记录](Test/REPORT-20261201-知识库五项修复交付.md)／[工作包](Test/WORK-20261130-知识阅读与授权修复协调.md)／[设计总览](UI/文档/设计资源索引.html#cr112-reader)／[唯一原型](UI/仿真原型UI.html?design=knowledge-inline-markdown)。

## CR-121：任务编排与定时流程（2026-12-01，已实现，待验收）

用户要求增加任务编排：cron 定时、流程化执行（串行／并行／分支／汇聚，汇聚等全部上游完成）、评审节点多个 CLI 一起执行并讨论形成是否通过的结论；编码放任务侧栏菜单，办公位置由代理判断，并要求先调研 GitHub 同类实现。入口决策：编码为「任务」页二级菜单「编排」，办公为顶栏「编排」页签。[需求](PRD/CR-121-任务编排与定时流程.md)／[Epic](Plan/Epic/EPIC-010-任务编排与流程自动化.md)／[方案](LLD/LLD-CR121-任务编排实现方案.md)／[数据](DB/DB-CR121-任务编排数据设计.md)／[设计](UI/文档/UI-CR121-任务编排入口与画布.md)／[验证](Test/REPORT-CR121-任务编排设计验证.md)／[原型](UI/仿真原型UI.html?design=orchestration)／[调研](调研/RESEARCH-019-任务编排与多智能体评审调研.md)。已先读固定提交源码并完善LLD/DB/UI，再按FEAT-031/032独立工作包实现。Rust49项、原生主流程32项、原生UI/并发33项、实际Claude/Codex本地上游6项通过；组件27/16/28/14项及适用成对视觉通过。[47条AC与实际结果](Test/REPORT-CR121-任务编排实现与集成验证.md)。M1仅应用运行期间触发，未替换安装版，未用户验收。

2026-12-02 增量：项目编排执行默认授权，不需要先手动授权；显式撤销后阻止新的手动与 cron 执行并可恢复，授权状态与撤销／恢复入口移至编排模块栏常驻。UI-CR121-v3 设计6/6、0页面错误，后端定向52/52，正式组件29/29、0页面异常，`npm run build`通过；真实便携版GUI已核编辑／运行常驻入口、默认已授权状态及撤销对话框，未实际撤销或执行流程，用户验收未完成。便携版exe已替换并保留备份，详见[验证报告](Test/REPORT-CR121-任务编排实现与集成验证.md)§7。

## CR-118：模型路由组与自动切换（2026-12-01，已授权开发）

用户要求在「设置→模型管理」下配置引用已存在模型的路由组，按顺序／轮流／速度（流速）选用模型，在模型选择中以「路由组」供应商列出路由组，失败时注意保留上下文。用户已明确「授权你开发」。[范围与规则](PRD/CR-118-模型路由组与自动切换.md)／[STORY-128及AC](Plan/Story/STORY-128-模型路由组与上下文保持.md)／[实现方案](LLD/LLD-CR118-模型路由与上下文保持.md)／[数据设计](DB/DB-CR118-模型路由组配置.md)／[UI-CR118-v3](UI/文档/UI-CR118-模型路由组.md)／[唯一原型入口](UI/仿真原型UI.html?design=model-routing)。**已实现，核心技术验证通过，待用户验收**：正式模块24项、带v6清单的全宿主路由24项、真实Tauri／CLI到本地上游28项、设计23项、软件组件24项通过；TypeScript／Vite／Rust检查通过。首输出前实际TCP断开已阻止后续尝试，Claude默认思考适配已修；双协议平台多轮、实际Claude原生续聊同线程、Codex Responses及桌面重启回读已验证。详细结果、测试宿主清单处理和外部供应商未验边界见 [验证记录](Test/REPORT-CR118-模型路由组验证.md)。未发布、替换安装版或用户验收。

> **2026-12-01 CR-117：知识自动组织与图检索闭环已实现，核心技术验证通过，未验收**。P0-A 统一有界知识工具＋PDF/DOCX/PPTX/XLSX canonical 正文与定位；P0-B 可审阅知识编纂＋实体图 AI 查询＋跨文档 canonical 候选＋解释性相关度与社区线索；生产 UI 接入知识库“编纂审阅”。实测：`cargo check --lib` exit 0；知识库单元测试 **274 通过／0 失败／9 忽略**（串行）；编纂契约 **23/23**；`npm run build` exit 0；生产 UI 矩阵 **12/12、516 截图、72 条滚动记录、0 JS 错误**。**未验**：真实 Tauri 桌面/真实模型/真实 provider、复杂语义与跨文档对齐质量、安装版、用户验收；语义 Lint 与联网研究仍不可用。[需求](PRD/CR-117-知识自动组织与图检索闭环.md)／[分特性契约](LLD/LLD-CR117-分特性执行与接口契约.md)／[完整验证与失败保留](Test/REPORT-CR117-知识组织闭环验证.md)／[UI 准入](UI/文档/UI-CR117-知识编纂与维护.md)。

> **2026-11-30 便携版 0.0.8 已按当前工作区再次重建并替换**：按用户指令构建 Windows x64 单文件免安装 exe（含工作区未提交的 CR-112／113／114 等改动），已替换 `D:\devlop\NestCraft_portable\NestCraft.exe`，45,778,432 字节、SHA-256 `973AD16D…`。被替换的上一版（`DE3A9C4F…`）备份于 `D:\devlop\NestCraft_portable_backups\20261130-1724`；原 data 60,455 个文件的路径／大小／修改时间比较零差异，便携标记及说明保持不变。TypeScript／Vite／Rust release 构建通过，隔离 MCP 初始化／ping／工具目录 3 项通过；GUI 启动与完整功能／视觉未执行，以免自动迁移全局历史数据。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261130-2-便携版再次重建与替换.md)。

## CR-116：AI 会话布局与过程呈现优化（2026-11-30，已实现，验证通过，待用户验收）

工作台消息列、输入卡与统计行收敛为同一条聚焦列（默认 780px、最小 520px，原生滚动占位计入对齐），左右边界各自可拖动、方向键微调、双击或 Home 恢复自动布局；**原有轮次小条保持原外观与悬停摘要，仅从右侧移到消息区左侧**，中／窄档保留小条、只隐藏拖宽手柄；思考／子智能体／单工具／工具组统一 14px 线性图标与 20px 容器，过程摘要、详情缩进与正文间距重新分层。

用户已明确补正「之前是小条」，代理此前自行增加的常驻轮次摘要列表**作废**，由 UI-CR116-v2 恢复原小条；2026-12-03 用户反馈拖拽线贴文字并「授权修改」，现行版本为 UI-CR116-v3。已按 v3 落地 `src/modules/chat/`：`npx tsc --noEmit` 与 `npm run build` 均 exit 0；隔离预览（mock IPC、CDP 真实指针与键盘）**13/13、0 页面异常**——同宽同边缘、左右提示线到正文均 8px、左右各 48px 拖动、输入节点与草稿／焦点／选区保持、8／32／Home、滚动三帧、372px 侧栏隐藏手柄、左侧小条、20×20 容器与 14px 图标；设计原型 20/20。实现中修复四处缺陷：重置失效（React 样式变量被抹掉）、拖动抢焦点、滚动占位首帧为 0 导致右边缘错位、提示线原定位在内容边界内 1px 导致贴字（现外移并保持 8px，右留白下限调为 10px）。未替换安装版、未提交推送；**真实 Tauri／WebView2、逐像素设计对照、AC-07／08 全场景、系统输入法／撤销未验证**。

[需求与AC](PRD/CR-116-AI会话布局与过程呈现优化.md)／[UI-CR116-v3规格与指纹](UI/文档/UI-CR116-AI会话布局与过程呈现.md)／[LLD](LLD/LLD-CR116-AI会话阅读列与过程呈现.md)／[验证报告](Test/REPORT-CR116-AI会话布局设计验证.md)／唯一入口[仿真原型UI.html](UI/仿真原型UI.html)（工作台 →「布局样例」，独立合成会话）。

> **2026-11-30 CR-113（FEAT-028）主要源码已实现，验证中**：未配抽取模型也可本地构建目录／章节／显式引用三维关系；复用新鲜已存BGE向量显示有界「语义相近」，无方向、非事实且不进有向路径，不触发新推理。最终内嵌release `CC1926B8…331348` 隔离原生 **25/25、0页面异常、loopback模型请求0**；知识库Rust 218通过／0失败／8忽略。小模型复杂语义、真实BGE质量及完整成对视觉未验，VIS-113-01～03保留。未替换用户程序。[本地关系结果](Test/REPORT-CR113-本地关系与已存向量验证.md)／[集成版本与接续](Test/REPORT-CR112-CR113-知识库细节修复集成交接.md)。

> **2026-11-30 CR-112（FEAT-009）源码已实现，验证中**：移除软件LibreOffice依赖、下载/编辑入口和准备脚本，保留用户已有组件数据；Office统一ONLYOFFICE路径，超过25MiB明确受限。Markdown图片/异步双链与图片段内编辑已修，PDF前1024字节/末64KiB容错经合成对照验证。最终内嵌release `CC1926B8…331348` 在隔离WebView2 **20/20、0异常**：三Office缺失ONLYOFFICE、合法28MiB超限、受控图片、排版编辑、保存后重开逐字核对、兼容/损坏PDF、编辑滚动显隐；Markdown组件12/12、PDF样例2/2、设计11/11。真实已安装ONLYOFFICE内核、用户现场PDF及完整成对视觉未验。未替换用户程序。[范围](PRD/CR-112-知识库阅读与Office组件整合.md)／[结果与失败保留](Test/REPORT-CR112-知识库阅读与Office整合.md)。

## CR-114：会话统一 runtime 入口（2026-11-30，已实现，验证中）

本次复用 [FEAT-025](Plan/Feature/FEAT-025-平台主代理运行时.md)／[STORY-098 AC-CR114-01～12](Plan/Story/STORY-098-会话框顶部运行栏.md#cr-114统一-runtime-入口与平台默认)：取消左上 CLI／助理分段，灰帽分支／worktree 右对齐保留；底部原 CLI Logo 位置为唯一 runtime 菜单，平台项「栖造 NestCraft」用现有青绿色帆船。UI 每次新建显式 platform，首次空白手选 CLI 后首发尊重选择；后端 cli/platform、项目外默认、旧会话、有消息拒绝与运行锁保持。用户已授权开发并记录于需求；本轮只更新验证文档／记录，不改正式源码、原型资源或软件，不迁移、打包替换安装版或提交。

[CR-114 需求](PRD/CR-114-会话统一runtime入口与平台默认.md)／[UI-CR114-v1规格及验证记录](UI/文档/UI-CR114-会话统一runtime入口.md)／[完整执行包与逐AC文件／验证映射](LLD/LLD-CR114-统一runtime入口与新建默认执行包.md)／[设计资源登记](UI/文档/设计资源索引.html#cr114)。唯一入口仍 [仿真原型UI.html](UI/仿真原型UI.html)，默认 workbench-v4。公开入口项目 AI 侧栏／新会话／帆船运行时菜单的 1440×900 合成原型证据已采集（详见UI记录及`Test/cr114-browser/prototype-ai-chat.json`与PNG）；资源hash未实算。软件/设计成对视觉、滚动700ms／输入状态、AC完整分支及真实Tauri／runtime仍未验证；AC-06原型与软件拒绝文案有差异，详见Story与LLD。STORY-098继续验证中，不据局部原型证据宣布通过／完成。

## CR-115：平台主代理派发 CLI 子智能体（2026-12-01，核心验证通过，视觉与真实供应商仍有未通过项）

新增五个平台工具（归属 [FEAT-025](Plan/Feature/FEAT-025-平台主代理运行时.md)／[STORY-129](Plan/Story/STORY-129-平台主代理派发CLI子智能体.md)）：`subagent` 异步派发、`wait_subagent` 等待、`list_subagents` 查看、`stop_subagent` 停止、`send_message` 排队／原生续接。平台只启动 CLI、转发事件、回收结果，任务由 claude／codex／grok 子进程执行，cwd 固定项目根。模型优先采用平台「SDK 与 CLI」中各 CLI 的任务模型槽与兜底，只有兜底跟随时才继承父模型；端点和凭证由宿主注入。续接保持原供应商、模型、档位与独立线程目录。

**生命周期**：同会话最多 10 个同时运行；Windows 停止／超时回收进程树。完成结果按 `agentId:generation` 单独通知，模型请求成功后才确认，内部通知不写入持久用户消息。复用 CR-062 下拉、消息卡片、只读详情；修正内存卡片被快照刷新丢弃及“成功”误显“状态未知”。

**验证**：原工作区全目标检查和前端构建通过；隔离 Rust lib **686 通过／0 失败／12 忽略**，实际 Windows 子进程夹具 **7/7**，内嵌前端的原生桌面 **20/20、0 页面异常**。设计／软件滚动动态证据、320px 无横向溢出、草稿／选区及卡片已核验；既有说明条与时间线视觉差异仍保留。真实配置试跑中，Claude 因缺适用协议密钥被拦下；Codex／Grok 以平台选定模型启动后 70 秒超时，未取得真实模型回复及续接证据。**Story 保持验证中，不标完成，未替换安装版、未提交推送。** [需求](PRD/CR-115-平台主代理派发CLI子智能体.md)／[方案](LLD/LLD-CR115-平台主代理派发CLI子智能体.md)／[逐AC结果与限制](Test/REPORT-CR115-接续验证.md)。

> **2026-11-30 BUG-016：源码已修复，隔离回归通过，待桌面验收／未替换exe**。启动与保存统一增量队列、独立DB连接、源hash复核发布；批量64→4，关闭ORT高水位内存池，空闲回收Session并复用唯一Environment。隔离lib 671通过／0失败；最终真实模型语义17通过／0失败，独立资源探针1通过：68块约7.5秒，峰值提交120.50MiB／空闲私有22.83MiB。数据来自合成隔离进程，不等于完整GUI。真实GUI首启／重启和自动任务取消／进度仍未验，不标完整验收；未改用户数据或替换程序。[诊断、修复与真实验证](Test/REPORT-BUG016-升级启动卡顿与语义索引内存诊断.md#6-正式修复与隔离验证2026-11-30)／[Story逐项状态](Plan/Story/STORY-014-服务器列表与知识库三栏阅读.md#bug-016升级启动卡顿与语义索引高内存2026-11-30)。

> **2026-11-30 便携版 0.0.8 已重建并替换**：按用户指令将当前源码构建为 Windows x64 单文件免安装 exe，已替换 `D:\devlop\NestCraft_portable\NestCraft.exe`，45,519,360 字节、SHA-256 `DE3A9C4F…`。旧程序备份于 `D:\devlop\NestCraft_portable_backups\20261130-1033`；原 data 37,405 个文件的路径／大小／修改时间比较零差异，便携标记及说明保持不变。TypeScript／Vite／Rust release 构建通过，隔离 MCP 初始化／ping／工具目录 3 项通过；GUI 启动与完整功能／视觉未执行，以免自动迁移全局历史数据。[构建、替换及恢复记录](Test/REPORT-RELEASE-20261130-便携版重建与替换.md)。

> **2026-11-30 CR-111 正式实现**：六项知识库整理、全文／引用／实体同次发布及真实三维实体图已实现。Rust 198项通过、0失败、7忽略（排除 benchmark）；隔离桌面阅读75/75（73对）、更新与授权26/26（37对）、三维实体31/31，强制中断恢复与增量16/16。实际本机模型用无双链短句生成2实体／1有向关系，与全文共同发布；复杂语义质量、跨文档实体对齐、完整成对视觉及用户验收仍有缺项。未替换安装版。已有本地Windows独立程序，v5 连线采用低亮细线与沿线小三角，内嵌桌面回归67/67，覆盖三维旋转、原句定位与失效回退、六组管理滚动与真实更新状态，详见[独立桌面集成验证](Test/REPORT-CR111-独立桌面与集成验收.md)。[现行需求](PRD/CR-111-知识库导航精简与索引图谱联动.md)／[三维证据及验证](Test/REPORT-CR111-FEAT028-开发与验证.md)／[统一更新](Test/REPORT-CR111-FEAT008-开发与验证.md)／[阅读](Test/REPORT-CR111-FEAT009-正文与导航开发验证.md)。

> **2026-11-29 插件下载加速修复，待验收**：插件复用右上版本更新的加速镜像和代理，大包总时限按大小放宽；ONLYOFFICE主包916,210,008字节及解包工具完整实网下载、SHA-256通过，最终桌面63/63通过。新程序已放到`D:\unzip\NestCraft\NestCraft-download-fix.exe`，当前旧进程保留，保存并退出旧版后运行新程序生效。[修复、证据与交付](Test/REPORT-CR048-插件下载加速修复验证.md)。不关闭其它Office遗留。

> **历史：2026-11-29 CR-111 设计增量**：知识库目录只保留章节，文末显示引用来源；读编只高亮选中项；统一「更新知识库」联动全文与图谱，AI授权直接显示，移除库内设置／文件信息。归属FEAT-009／STORY-014 AC-29～32、FEAT-008／STORY-036 AC-21及STORY-009 AC-12，均为设计中／待设计验收，本增量未授权正式实现；历史实现记录保留。[六项范围](PRD/CR-111-知识库导航精简与索引图谱联动.md)／[当前可操作稿](UI/仿真原型UI.html?design=knowledge-inline-markdown)／[设计状态与版本](UI/文档/UI-CR111-知识库导航与统一更新.md)／[实际设计检查](Test/REPORT-CR111-知识库导航与统一更新设计验证.md)。


> **2026-11-29 便携版已重建并替换**：以当前工作区 0.0.7 源码构建 Windows x64 免安装 exe（`npx tauri build --no-bundle --ci`，Rust 1.95），已替换 `D:\unzip\NestCraft\NestCraft.exe`。新 exe 45,004,288 字节、SHA-256 `54F92699…`，旧版备份 `NestCraft.exe.bak-pre-20261129-220414`。启动冒烟通过（窗口「栖造 NestCraft」，`setup finished; window ready`）；知识库 v15.1 全量视觉与用户验收仍未完成。[构建与替换记录](Test/REPORT-RELEASE-20261129-便携版重建与替换.md)。

> **2026-11-29 ONLYOFFICE v15现行增量**：知识库正文内嵌本机编辑器，阅读/编辑双Tab，缺失在插件安装，不跳外部窗口。DOCX/XLSX/PPTX真实输入、签名写回、XML核对、切回只读 **39/39通过，0页面异常**。10格式阅读实测8种通过，DOC/DOT失败；旧组件暂保留可选。v15.1已改为原生导航并隐藏Office宿主目录，定向63/63通过（Word标题/Excel表签/PPT缩略图及MD/PDF恢复）。内核UI-SCROLL-001滚动、异常及全量视觉仍未完成，AC-25～27保持验证中；[真实结果与截图](Test/REPORT-CR048-KB-阅读编辑与连续阅读实现验证.md#v15-onlyoffice-内嵌实测)。该验证轮次未替换安装版；2026-11-29 22:04 已按当前工作区重建替换，见置顶记录。下面v14及更早记录属于各自历史版本。

> **2026-11-29知识库v14历史实现**：FEAT-009／STORY-014 AC-22～24采用UI-CR048-KB-v14。左侧「目录／管理／插件」、真实图谱及节点打开、左上全文索引发布/检索、统一插件详情/下载/卸载、CSV/TSV单元格写回、十种Office格式本机副本显式提交均已实现。设计19/19；桌面工作区154/154（64样件）、Office矩阵71/71、绘图25/25、索引/卸载/滚动定向通过。[当前验证、截图与遗留](Test/REPORT-CR048-KB-阅读编辑与连续阅读实现验证.md#v14-正式实现与收尾验证)。最新Office解包遇C盘空间不足，原生编辑器键鼠及完整逐状态视觉仍未验；开发版待验收，未替换安装版。下方v7～v13为各批历史记录，其只读/仅设计/未下载结论不覆盖本段现行增量。

> 2026-11-28知识库左侧三栏工作区设计：UI-CR048-KB-v13 将目录／管理／插件移到最左侧活动栏，管理主区提供知识谱图与全文索引，插件主区提供 Office／本地模型详情和下载／卸载。历史设计检查16/16、0 JS异常；[设计结果与截图](Test/cr048-kb-workspace-v13-results.json)。本轮只更新可操作设计，未修改正式软件。



> 2026-11-28知识库增加「插件」Tab，集中管理Office预览组件与本地语义模型；授权、索引和文件信息仍在「管理」。UI-CR048-KB-v12设计13/13、真实隔离Tauri IPC22/22通过，Office真实下载和模型安装未触发；[截图、结论与未验项](Test/REPORT-CR048-KB-阅读编辑与连续阅读实现验证.md#插件卡片统一样式v12)，安装版未替换。

> 2026-11-28右栏分Tab：STORY-014 AC-20／UI-CR048-KB-v10已实现，默认目录，AI授权／全文索引／模型及文件信息进入管理。设计26/26、真实隔离IPC 142/142，0 JS异常；[截图、状态和验证边界](Test/REPORT-CR048-KB-阅读编辑与连续阅读实现验证.md#目录与管理分tab增量)。待视觉复核及用户验收，安装版未替换。

> 2026-11-28顶部栏贯通增量：STORY-014 AC-19／UI-CR048-KB-v9已实现，导航、文件名及操作横跨正文和右侧目录，目录下移。设计23/23及原型回归42/42；真实隔离IPC 162/162、0 JS异常，[截图、滚动序列与验收边界](Test/REPORT-CR048-KB-阅读编辑与连续阅读实现验证.md#顶部栏贯通增量)。待完整视觉及用户验收。

## 知识库统一阅读／编辑模式（2026-11-28，已实现，技术验证通过；待视觉复核及用户验收）

[可操作设计](UI/仿真原型UI.html?design=knowledge-inline-markdown)：所有格式统一44px精简顶栏和常驻「阅读／编辑」Tab；Markdown／HTML就地排版编辑、脑图／流程图复用画布编辑器，其余当前只读格式保持阅读模式并禁用编辑，专用Viewer操作不变。Office与PDF连续纵向阅读；右侧目录只列真实章节、幻灯片标题、工作表或PDF书签，无书签时留空说明，不以页码伪装。继承[CR-048](PRD/CR-048-文档自动保存与预览内编辑.md)与STORY-014 AC-15～18；[格式能力映射](UI/文档/UI-CR048-文档自动保存与预览内编辑.md#51-跨格式外壳统一ui-cr048-kb-v6)／[方案](LLD/LLD-FEAT-009-知识资料编辑与绘图方案.md#feat-009-执行包2026-11-28)／[设计验证](Test/REPORT-CR048-KB-Markdown就地编辑设计验证.md#v7-连续阅读)／[目录动态实现报告与截图](Test/REPORT-CR048-KB-阅读编辑与连续阅读实现验证.md#真实章节目录增量)。真实Tauri隔离文件样件、格式模式、Markdown／HTML写入、绘图只读锁及Office/PDF连续滚动已验证；目录增量逐格式隔离IPC70／70通过，扩展阅读／编辑回归123／123通过。完整成对视觉对照仍未齐，待验收。CSV、Office及其它只读格式仍未新增写回能力。

## CR-110：本地文件统一查看（2026-11-28，已实现，技术验证通过；部分视觉验收仍在验证）

上传只是复制入口，所有本地文件共用Reader，不再有只能下载的查看分支。本轮增加旧Office、CSV／TSV表格、SVG／BMP／ICO／TIFF、原文／源字节、ZIP内部内容及Draw.io只读画布。真实Tauri主矩阵46样件全部完成内容／预期异常检查与原件不变，另18种代码／配置格式逐一截图；动态滚动复核9／9，其他滚动区域31／31，组件23／23。未替换安装版。详见[范围](PRD/CR-110-知识库本地文件与CSV查看.md)／[方案](LLD/LLD-CR110-知识库本地文件查看.md)／[逐格式报告与截图](Test/REPORT-CR110-知识库本地文件查看验证.md)／[唯一设计入口](UI/仿真原型UI.html?design=knowledge-attachments)。未知格式提供源字节，不表示所有格式都有专用内容解析；完整权限状态视觉对照尚未验证。

## 知识库阅读区精简（2026-11-27，已实现，待验收）

所有文档移除截图红框中的路径／操作栏、常驻草稿说明和重复预览标题，翻页／缩放保留，辅助操作进入更多。[唯一设计入口 → 阅读区精简](UI/仿真原型UI.html?design=knowledge-clean-header)／[STORY-114 HEAD 范围](Plan/Story/STORY-114-知识库阅读与文件交互修正.md#head-增量所有文档移除重复信息2026-11-27)／[设计验证](Test/REPORT-CR097-HEAD-阅读区精简设计验证.md)。开发版已实现；真实桌面 IPC 逐一打开 37 类文件，[逐格式截图与验证结果](Test/REPORT-CR097-HEAD-阅读区精简实现与验证.md)。未替换安装版。

## STORY-118：知识库 Office 与绘图开源选型（2026-11-27，方案待评审）

[推荐方案](LLD/LLD-FEAT-009-知识资料编辑与绘图方案.md)／[GitHub 源码、许可与候选对照](调研/RESEARCH-014-知识库Office与绘图开源选型.md)／[Story](Plan/Story/STORY-118-知识库编辑与绘图技术调研.md)／[31 格式 IPC 实测矩阵](Test/REPORT-KNOWLEDGE-Office全格式IPC矩阵.md)。补充核实确认线上参考产品确实使用 ONLYOFFICE 在线编辑 DOCX／XLSX／PPTX 等文件；但当前 GitHub 固定快照没有对应的配置、JWT、文件访问和保存回调完整链路，不能整套直接复制。修订结论为：脑图、流程图库内离线编辑；Office 首版本机编辑受管副本，确有工作台内原格式编辑需求时再启用可选自托管文档服务；另列模板、引用、批注、剪藏、OCR 等扩展优先级。该 Story 的范围仍是调研方案待评审；之后另行授权的绘图实现见 STORY-119。

## STORY-119：知识库绘图编辑（2026-11-27，已实现，验证中，待验收）

[STORY](Plan/Story/STORY-119-知识库绘图编辑.md)／[实现与验证报告](Test/REPORT-STORY119-知识库绘图实现与验证.md)／[唯一设计入口](UI/仿真原型UI.html?design=knowledge-diagrams)。受管知识目录新增绘图创建入口，支持 `.mind.json` 脑图与 `.flow.json` 流程图的编辑、保存、冲突保护、重开及 PNG/SVG 导出；脑图和流程图不互转。前端 `npm run build`、隔离 Rust 桌面构建、浏览器组件 16 组及真实 Tauri/WebView2 24 项主流程验证通过。AC-06 完整工作台的成对视觉核验未完成，AC-07 滚动区域验证不完整；未发布或替换安装版。Office 等后续范围不在此 Story。

## BUG-007／BUG-008：图片预览不显示与浮层无法关闭（2026-11-27，已修复，技术验证通过，待验收）

用户原话「图片预览没有显示，安装位置 D:\unzip\NestCraft，会话 id: sess-aa018137d3ba44b7b9ae1f5a9fdc47e0」「他干的有问题，图片浮层关不掉」。**BUG-007 根因**：Markdown 把 Windows 绝对路径编码成 `D:%5C...`，DOMPurify 默认 URI 白名单把 `D:` 当未知协议删除 `<img src>`，随后触发空路径失败占位。**BUG-008 根因**：只读图片预览错误继承了文字输入法的组合态守卫，组合态 Esc 只让原生 dialog 隐藏而 React 残留隐藏实例；关闭按钮 click 被吞，正文图片无可聚焦属性导致关闭后停在 `BODY`。**修复**：DOMPurify 仅额外放行「盘符＋路径分隔符／`%5C`」；新增 `imageSource.ts` 还原编码路径并以 `convertFileSrc()` 加载；预览增加顶层窗口捕获 Esc、去掉只读预览的组合守卫、同步原生 `close` 状态、保留菜单分层关闭，并给正文图片 `tabIndex=-1` 以支持程序化回焦。**验证**：最终安装版（含失败占位可读路径小修）重新部署后复跑路径单测 9/9、净化与安全 13/13、真实安装版图片 5/5、真实安装版关闭与回焦 8/8（含鼠标、遮罩、普通 Esc、组合态 Esc、组合态键盘关闭、菜单分层、无残留、回原图）；`npm run build` 与 `tauri build --no-bundle --ci` exit 0。**未验证**：系统级中文 IME、系统级物理键盘、完整视觉矩阵与用户目视验收；`UI-SCROLL-001` 本次不适用（未新增／修改滚动容器）。安装版已替换为 SHA-256 `445D3C74…`，替换前备份 `NestCraft.exe.bak-final-20261127-144647`。

[BUG-007](PRD/BUG-007-本地图片预览不显示.md)／[BUG-008](PRD/BUG-008-图片预览浮层无法关闭.md)／[LLD-BUG007](LLD/LLD-BUG007-本地图片路径与净化白名单修复.md)／[LLD-BUG008](LLD/LLD-BUG008-图片预览关闭路径修复.md)／[BUG-007 验证](Test/REPORT-BUG007-本地图片预览修复验证.md)／[BUG-008 验证](Test/REPORT-BUG008-图片预览关闭修复验证.md)／[需求汇总](需求汇总.md)

## CR-105：AI 服务器连接工具补全（2026-11-27，已实现，技术验证通过，待验收）

用户反馈「服务器命令缺失，ai 现在不能访问到服务器内……补全一下服务器的相关工具」：AI 工具目录只有 `ssh_exec`，其前置「主机已在服务器工作台连接」无 AI 侧入口，AI 无法自主访问服务器。本次新增 `ssh_connect`／`ssh_disconnect`（凭据只走受管密钥文件，AI 不经手密码/私钥；连接/未连接均幂等），`list_servers` 附 `connected`，`ssh_exec` 描述补「先连接」指引；TOOL_COUNT 34→36、设置·工具目录、server 工具组、前端步骤标签同步；审批模型不变。**实现**：`servers.rs`（`connect_ai_command_blocking`／`disconnect_ai_command_blocking`，`host_auth` 抽出共享 `host_auth_from`）／`ai_tools.rs`／`capabilities.rs`／`tool_groups.rs`／`sessionRuntime.ts`。`cargo check --lib`、`cargo test --lib`（629 通过 0 失败）、`tsc` exit 0。**待验收**：真实远程主机端到端（connect → exec → 审批 → disconnect）。证据 [REPORT-CR105](Test/REPORT-CR105-服务器连接工具验证.md)。

[需求](PRD/CR-105-AI服务器连接工具.md)／[方案](LLD/LLD-CR105-服务器连接工具.md)／[验证](Test/REPORT-CR105-服务器连接工具验证.md)／[需求汇总](需求汇总.md)

## CR-103：待发队列面板单行紧凑化＋可折叠（2026-11-26，已实现，技术验证通过，待验收）

用户附截图反馈「待发队列太高了，需要更折叠后的高度一样」，澄清确认采用「每条消息单行紧凑」；同日追加「待发队列也需要可以折叠」，并明确「授权开发」后实现。每条排队消息固定单行截断省略（完整内容悬浮 title），「编辑／立即发送／删除」收进行内；引用/附件紧凑小标内联；编辑态仅该条目展开；列表限高约 5 行（待确认）自身滚动，按 UI-SCROLL-001 按需显示滚动条（真实共享机制 scrollbar.ts，滚动显示、停止 700ms 隐藏）；头部 ▾／▸ 可折叠，折叠仅保留头部一行（实测 32.5px），队列与暂停状态不受影响，默认展开、`SessionRuntime.queueFolded` 会话内记忆；面板总高不随消息长度变化（实测 90.0px 恒定）。**实现**：`ChatPanel.tsx`（`ChatQueuePanel`）／`chat-actions.css`／`sessionRuntime.ts`；`tsc` 与 `npm run build` exit 0，软件真实组件 **16/16**、0 JS 异常，设计稿（sha256 前16 74ca6be079d0eddc，v2）浅／深／窄 390 成对对照无未解决偏离。**待验收**：真实 Tauri/WebView2 全应用呈现、跨会话折叠记忆实机、悬浮 title 实机。证据 [REPORT-CR103](Test/REPORT-CR103-待发队列单行紧凑与折叠.md)；AC-CR103-01～06 挂 [STORY-062 CR-103 增量](Plan/Story/STORY-062-会话答复呈现与文件定位.md#cr-103增量待发队列面板单行紧凑化)。

[需求与 AC](PRD/CR-103-待发队列单行紧凑.md)／[UI](UI/文档/UI-CR103-待发队列单行紧凑.md)／[设计稿](UI/cr103-queue-compact/index.html)／[需求汇总](需求汇总.md)

## CR-101：会话统计空态显隐与生成中实时流速（2026-11-26，已实现，技术验证通过，待验收）

用户两条反馈：①「ai 会话底部的会话统计、token统计等，没有数据的时候不要显示，有数据了再显示」；②「ai 侧栏会话统计，没有数据显示，轮次，步数，实时流速 全部是空的」。**定位（代码事实）**：`StatsBar.tsx` 的 `empty` 要求 `rounds===0 && msgs===0`，真实空会话多为 `rounds=null`，因此照样渲染「— 轮 — 步 · — tok/s」三组；`chat.css` 的空态只做 `visibility:hidden`，仍占 `padding:8px` 与 `min-height` 的空白。侧栏三项同时为空另有**数据缺口**：`rounds`／`steps` 依赖 DSH 权威闭合步骤（CLI 通道不上报），`tps` 仅在整会话完整覆盖时给值。**同轮三项选择**：空态＝整条不渲染／不占位／无入口；部分已知＝只显示已知片段、未知不写「—」；TPS＝新增生成中实时计算并刷新。**实现（用户同轮「授权修改代码」后）**：`StatsBar.tsx` 新增 `statsView` 组级可见＋字段级省略、空态返回 `null`；`sessionRuntime.ts` 新增 `priorTokens`／`StreamingRateSampler`／`noteLiveDelta`／`noteLiveToolArgs`／`tickLiveRate`／`liveTps`；`ChatPanel.tsx` 统计正文／思考／工具参数并按 **1s 节拍**采样；统计条缓存项按追加要求写两字「缓存」。**实时流速算法**（用户「按这个算法重写实时流速」）：调研确认 DSH 官方核心无生成中实时值（流式中显示 `—`），用户所见来自 desktop profile 已启用的 `dsh-token-total` 插件，已按其口径重写——码点密度估算（非 ASCII 0.6／ASCII 0.3）＋会话校准因子（0.5～2）、有界滑动窗口 200–2000ms、积压帧重锚（1.5 tok/ms）、一阶低通平滑；实时值统一带 `~`。**验证**：`tsc` 与 `npm run build` exit 0；定向回归 **27/27**、软件真实组件 **10/10**、设计 **20/20**，均 0 JS 异常；空态在真实布局实测 **0px**（与不挂载基准相等，不是隐藏占位），有数据 57px。**未验证**：真实上游下密度与校准因子的收敛、真实流式节奏、真实 Tauri／WebView2、CLI 通道轮／步缺口、合并态防闪烁。既有 `docs/Test/cr074-design-check.mjs` 在改动前版本同样于第 60 行失败（已用 `git stash` 对照归因，非本 CR 回归）。编号说明：PRD 现有最大 CR-100，本项用 CR-101；不新增 Story／Feature。

[需求与 AC](PRD/CR-101-会话统计空态显隐与生成中实时流速.md)／[UI](UI/文档/UI-CR101-会话统计空态与实时流速.md)／[方案](LLD/LLD-CR101-会话统计空态与实时流速实现.md)／[设计验证](Test/REPORT-CR101-会话统计空态与实时流速设计验证.md)／[实现与验证](Test/REPORT-CR101-实现与验证.md)／[唯一原型](UI/仿真原型UI.html)

## BUG-006：拖动侧栏分隔条偶发出现蓝色焦点框（2026-11-26，已修复，技术验证通过，待验收）

用户附图反馈「偶发移动侧栏出现这个蓝色框，需要修复」，同轮澄清明确「正式软件／拖动分隔条改宽度／授权正式编码」。**定位**：截图为 `#4170F0` 的 14px 宽全高竖框，几何恰是 6px `.pane-handle` + 2px 握把线 + 2px 焦点环；`src/theme/base.css:33` 全局 `:focus-visible` 覆盖了 `src/components/pane-resize.css:4` 的 `outline:none`，而 `pane-resize.tsx:270` 在 `pointerdown` 里程序化 `focus()`，键鼠启发式造成「偶发」。改前软件侧复现出 `outline=solid 2px rgb(43,108,246) 1px` 与 3 条贯穿 887px 的蓝线；设计侧 11/11 通过、本来无框，属软件偏离有效设计。**修复**：先登记 [UI-BUG006-v1](UI/文档/UI-BUG006-拖动侧栏分隔条无蓝色焦点框.md) 并更新唯一原型资源，再把 `.pane-handle:focus, .pane-handle:focus-visible { outline: none; }` 写入软件 CSS；不删全局 `:focus-visible`，键盘焦点仍由 2px 主色握把线指示。**验证**：`scripts/verify-bug006.mjs` 设计／软件 × 浅／深 × 四状态共 5 轮各 11/11 通过（改前软件 1 轮 4 项失败即复现证据）；`npm run build`（含 `tsc --noEmit`）exit 0；`UI-SCROLL-001` 本次无受影响滚动区域。**未验证**：真实 Tauri WebView2、各宽度档／其余复用页面逐页截图、用户目视视觉对照与验收，故状态为待验收。编号说明：PRD 现有 BUG-003/004/005，本项用 BUG-006；新增 STORY-116，归 FEAT-001。

[缺陷与 AC](PRD/BUG-006-拖动侧栏分隔条偶发出现蓝色焦点框.md)／[Story](Plan/Story/STORY-116-拖动侧栏分隔条蓝色框修复.md)／[方案与义务清单](LLD/LLD-BUG006-拖动侧栏分隔条蓝色框修复.md)／[UI-BUG006-v1](UI/文档/UI-BUG006-拖动侧栏分隔条无蓝色焦点框.md)／[验证报告](Test/REPORT-BUG006-拖动侧栏分隔条蓝色框修复验证.md)／[唯一原型](UI/仿真原型UI.html)

## MEM-FIX-001：个人／项目记忆范围与落盘修复（2026-11-26）

用户要求个人通用、项目隔离、个人进入个人知识库。已补可信scope路由、逐条抽取分类、global Markdown/索引、列表画像统计范围切换、编辑删除同步；存量project不自动提升个人。真实便携exe未替换，实际验证见报告，不沿用旧607测试的泛化通过结论。

[修复方案](LLD/LLD-FEAT-026-记忆范围与落盘修复.md)／[修复验证](Test/REPORT-MEMFIX001-记忆范围与落盘修复.md)／[唯一设计入口](UI/仿真原型UI.html?design=memory-scopes)／[FEAT-026](Plan/Feature/FEAT-026-个人记忆层.md)

## CR-100：AI 工具调用报错与侧栏窄容器适配（2026-11-26，已实现，技术验证通过，待验收）

用户附三张截图反馈 AI 报错（含「累计工具调用超过 24 次」），并指出「AI 侧栏模式下样式会被积压」，随后回复「授权编码」。**定位**：24 次是应用自身安全上限（8 轮／单轮 8／累计 24），被拒与重复调用也计数；`unsupported call` 不是应用文案，但存在「system 按静态分组列全量工具、实际 tools 还经启停过滤」的口径差异；`invalid_request` 为供应商透传，已确认 OpenAI 分支会原样回放空/非法工具参数这一可疑路径。**实现**：system 目录与本轮 tools 同源；两种协议统一净化参数；空 `tool_calls` 不再回放；同工具同参数连续失败与连续整轮全错提前止损；超限先闭合工具交换再标注未完成；回放跳过被拒调用的孤儿结果。侧栏以 `.chat-panel` 容器查询适配 320/372/480/620，运行栏、缩进、轮次刻度与浮层随面板收窄。**验证**：`cargo test --lib` 613 通过／0 失败／11 ignored；`tsc` 与 `npm run build` 通过；设计 38/38、软件 40/40，均 0 JS 异常。**未验证**：`invalid_request` 实际成因、止损阈值的真实多轮夹具、真实 Tauri/WebView2 与模型端到端。编号说明：原计划 CR-099 已被同批「设置中心评审二轮」占用，本 CR 改用 CR-100。

[需求与 AC](PRD/CR-100-AI工具调用报错与侧栏窄容器适配.md)／[方案](LLD/LLD-CR100-AI工具调用报错与侧栏窄容器适配.md)／[Story](Plan/Story/STORY-115-AI工具调用报错与侧栏窄容器适配.md)／[UI](UI/文档/UI-CR100-AI侧栏窄容器适配.md)／[验证](Test/REPORT-CR100-AI工具调用报错与侧栏窄容器适配验证.md)／[唯一原型](UI/仿真原型UI.html)

## BUG-005：生图报「密钥值不可用」——密钥读取路径未随 CR-081 数据根迁移（2026-11-26，已修复，待验收）

用户让平台 AI 生图报「api 密钥不可用」，但密钥在其他平台可用。实证（便携版数据根 `D:\devlop\NestCraft_portable\data`，只读核对、未输出明文）：DB 中 `mlgb7/gpt-image-2.5` 供应商与密钥均正常启用，密钥值实际在 `data/secrets/secrets.json`；而 `image_gen.rs::provider_access` 仍读数据根旧路径 `data/secrets.json`（已不存在），故必然报「密钥值不可用」。根因：[CR-081](PRD/CR-081-本地数据统一存储.md) 把受管密钥迁到 `secrets/` 子目录时其余读取方均已同步，唯独 image_gen.rs 漏改；0.0.5/0.0.6 均带此缺陷。**用户 2026-11-26「修复」授权后已修复**：改读 `storage_layout::category("secrets")/secrets.json`，错误文案区分「缺少条目」与笼统「密钥值不可用」，并新增回归单测 `provider_access_reads_secrets_from_category_dir`。**验证：`cargo check` 通过；`cargo test --lib` 621 通过 / 0 失败 / 11 ignored**（首轮偶发 3 项为既有 `db::cr078` 并行竞态，重跑全过）。**未验证：真实生图端到端（待用户验收）。**

[缺陷与修复记录](PRD/BUG-005-生图密钥读取路径未随数据根迁移.md)／[关联 Story](Plan/Story/STORY-076-模型配置评审调整.md)

## CR-099：设置中心评审二轮与能力管理合并（2026-11-26，设计已就绪，待验收设计稿；无编码授权）

用户 2026-11-26 列出 9 组设置界面反馈并定界三项：身份模拟为全局开关＋Codex／Claude 二选一、权限挡位按参考 GUI 已验证的按 CLI 定义、能力管理合并为一项＋四个 tab。共 11 条 AC：通用页粘附条穿模修复、模拟客户端身份、新增供应商移到列表下方（沿用既有文字按钮与新建动作）、停用供应商折叠（在用列表→折叠→新增，停用卡沿用原卡片原开关）、端点输入框左缘对齐、检测中提示移除、指纹归因改为纯文本接在不通过项之后、CLI 模型空态给出原因、权限档位去未核验灰项、左栏五项与能力管理四 tab。**用户 2026-11-26「需要实现」授权后已落地正式软件。** 设计侧 18 项断言通过、0 页面异常，逐图核对。逐轮验收共修正 6 处偏差：新增入口自造表单、停用卡与新增混排且改样式、归因成块、新卡位置跑上面、**未保存就写入数据**（改为草稿，保存后才进列表）、**「存在不通过项」整段移除**（只显示归因到哪个模型）、**草稿卡补齐模型配置页签**。**实现与验证**：`tsc`/`npm run build`/`cargo check` 通过，`cargo test --lib` 626 通过 0 失败；软件侧隔离预览 15 项断言通过、0 页面异常；权限白名单与启动参数映射同批放开。**未验证**：真实网关身份头效果、真实 CLI 的 auto/full 行为、真实数据库落库、真实 Tauri WebView2、预览中逐针圆点（依赖 Channel）。编号说明：CR-095 已被「平台提示分层与工具按需」占用，本轮为 CR-099。

[需求与决定](PRD/CR-099-设置中心评审二轮与能力管理合并.md)／[UI-CR099-v2 与场景覆盖](UI/文档/UI-CR099-设置评审二轮与能力管理.md)／[唯一原型入口 → 设置](UI/仿真原型UI.html)／[设计验证](Test/REPORT-CR099-设置评审二轮设计验证.md)／[截图](Test/screenshots/cr099-design/)／Story 增量：[STORY-023](Plan/Story/STORY-023-设置中心弹框与菜单重组.md#cr-099增量) · [STORY-075](Plan/Story/STORY-075-设置模型检测十九针探针.md#cr-099增量) · [STORY-076](Plan/Story/STORY-076-模型配置评审调整.md#cr-099增量) · [STORY-077](Plan/Story/STORY-077-CLI与SDK管理评审调整.md#cr-099增量) · [STORY-078](Plan/Story/STORY-078-能力管理评审调整.md#cr-099增量)。

## CR-097：知识库阅读与文件交互五项修正（2026-11-26，已实现，待验收）

用户五条反馈：① 左侧顶部不要放「上传」按钮；② PDF／Word／PPT 仍不能预览，提示「未找到本机 Office 转换组件」；③ 本地语义模型没有放到统一位置的 `data` 中；④ 图片现在只是预览，需要能自己放大缩小等查看；⑤ md 右上角操作悬浮框永远弹出，且文档无法向下滑动只能看第一屏。用户 2026-11-26 授权「按设计稿实现」，Office 选「首次使用联网下载受管组件」、图片选「单图缩放＋同目录多图切换」。已落地： [CR-097](PRD/CR-097-知识库阅读与文件交互五项修正.md)／[STORY-114](Plan/Story/STORY-114-知识库阅读与文件交互修正.md) AC-01～12／[UI-CR097-v1](UI/文档/UI-CR097-知识库阅读与文件交互修正.md)／[可操作设计稿](UI/knowledge-fix-cr097/index.html)／[设计验证](Test/REPORT-CR097-知识库修正设计验证.md)。诊断确认：Office 缺的是本机转换组件部署（`kb_preview.rs` 的 `soffice()` 找不到 LibreOffice），PDF 本不需要转换；模型安装在 `app_data_dir()/semantic-model` 而非数据根；图片只有 300／560px 二态；操作组无悬停规则且 `.kw-scroll` 祖先缺高度传递导致正文被裁。**验证：`tsc`／`npm run build`／`cargo check --all-targets` exit 0；软件隔离预览 20/20、0 JS 异常；设计 17/17、15 张截图**。未验证：真实 Tauri/WebView2、真实 Office 下载解包与转换、真实 PDF、真实多图目录、旧模型迁移实测、Rust 全量单测。附 [实现与验证](Test/REPORT-CR097-知识库修正实现与验证.md)／[方案](LLD/LLD-CR097-知识库阅读与文件交互修正.md)。编号说明：`CR-096` 已被同批「AI 会话字号与聊天区视觉校正」占用，本 CR 改用 CR-097，不复用。

## CR-095：平台提示分层与工具按需（2026-11-26，已实现，待验收）

用户要求「分层、按需、区分编码/办公、画像记忆别硬塞，平衡体验与 token」。P0：新增工具分组与按项目类型默认集（`tool_groups`）、平台只按默认组注入 schema（`platform_tool_defs_scoped`）、`system` 改为「角色+一行画像+默认工具组目录+技能清单+指引」并移除 TopK 记忆预注入、`memory_save` 纳入副作用去重。**技术验证通过**：`cargo check --all-targets` exit 0、`cargo test --lib` 607 通过/0 失败。真实端到端与 P1 动态加载未做。

[需求](PRD/CR-095-平台提示分层与工具按需.md)／[方案](LLD/LLD-CR095-平台提示分层实现.md)／[验证](Test/REPORT-CR095-平台提示分层验证.md)。2026-11-30 [BUG-017 已授权修复](Plan/Story/STORY-090-平台工具调用循环与自干边界.md#bug-017所有项目统一供给平台内置工具2026-11-30)：用户要求全部项目可用平台工具，已取消按类型裁剪，保留总开关/单项停用及原权限；实际目录与提示同源、适配导入生图技能工具名。相关隔离回归81项通过、全目标编译通过，待用户验收，**未替换便携exe、未实测真实生图**。上方11月26日默认组结果为历史，[本轮逐项验证](Test/REPORT-CR095-平台提示分层验证.md#bug-017所有项目统一工具供给修复2026-11-30)。

## CR-092：个人记忆层与默认个人记忆库（2026-11-25，已实现，待验收）

用户「按照推荐执行全部执行，一次做完，需要开子代理并行开发」= 正式编码授权，D1～D5 取推荐（内置独立记忆库 / 会话结束抽取+手动兜底 / 平台当前模型 / 全局个人为主 / 默认开启注入）。新增 EPIC-009／FEAT-026／STORY-104～109：内置「个人记忆库」、`memory_item`/`memory_profile` 派生表、对话抽取→合并→画像、新会话注入、5 个 `memory_*` 工具、记忆管理界面。**技术验证通过**：`cargo check --all-targets` exit 0、`cargo test --lib` 607 通过/0 失败、`npm run build` exit 0；平台与 CLI 会话自动抽取均已接线，CLI 自动注入、真实 Tauri 端到端与设计稿视觉对照未完成。

[需求](PRD/CR-092-个人记忆层与默认记忆库.md)／[方案](LLD/LLD-FEAT-026-个人记忆层实现.md)／[数据](DB/DB-FEAT-026-个人记忆数据设计.md)／[UI](UI/文档/UI-FEAT-026-记忆管理界面.md)／[验证](Test/REPORT-FEAT-026-个人记忆层验证.md)／[方案调研](调研/RESEARCH-008-个人记忆层与默认个人知识库方案建议.md)

## CR-093：AI 本地与联网搜索工具（2026-11-26，已实现，技术验证通过，待验收）

用户授权开发。为 AI 新增 4 个内置工具：本地 `fs_grep`/`fs_glob`（项目授权目录、ripgrep 的 ignore/globset/regex 库、路径防穿越、结果/大小上限）与联网 `web_search`（默认免 key 抓 DuckDuckGo、Bing 备用，设置可配 Tavily、失败回退）/`web_fetch`（HTML→Markdown via htmd，SSRF 防内网）。设置·搜索页管理联网后端与本地授权目录；密钥存受管文件。**验证：`cargo check --lib` exit 0；`cargo test --lib` 603 通过／0 失败／11 ignored（含 search_tools 5 项）；`npm run build` exit 0。未验证：真实联网抓取（DDG/Bing/Tavily 结果页结构）、真实 Tauri 窗口与 AI 会话端到端、SSRF DNS 重绑定。附带修复 knowledge.links/graph 补登记进内置工具注册表。**

[需求](PRD/CR-093-AI本地与联网搜索工具.md)／[方案](LLD/LLD-CR093-AI搜索工具.md)／[UI](UI/文档/UI-CR093-设置搜索.md)／[调研](调研/RESEARCH-009-AI本地搜索工具与代码检索.md)／[验证](Test/REPORT-CR093-AI搜索工具验证.md)

## CR-104：本地搜索授权会话化（2026-11-26，已实现，技术验证通过，待验收）

用户反馈「本地搜索工具应按会话上的授权来，而不是单独授权」，并指定只读调研 PI-Desktop／ZCode／DSH Desktop。三个参考项目都默认以会话工作区为范围、只在越界时按会话授权，设置页没有搜索目录白名单。实现改为：`fs_grep`/`fs_glob` 默认搜索会话项目根（零配置）；额外目录存 `session:<id>` 作用域、仅本会话有效；`plan` 档位只搜项目根；越界返回可读错误并指向 AI 侧栏「搜索授权」；设置·搜索删除「本地搜索授权目录」整卡；`session.permissionMode` 持久化。**验证：`cargo check --lib` exit 0；`cargo test --lib` 629 通过／0 失败／11 ignored；搜索工具定向 7/7；`npm run build` exit 0。未验证：真实 Tauri 窗口、真实 CLI/平台会话内工具调用、真实库迁移与视觉对照。**

[需求](PRD/CR-104-本地搜索授权会话化.md)／[方案](LLD/LLD-CR093-AI搜索工具.md)／[UI](UI/文档/UI-CR104-搜索授权会话化.md)／[数据](DB/DB-CR104-会话搜索授权与权限档位.md)／[调研](调研/RESEARCH-010-本地搜索工具授权机制对照.md)／[验证](Test/REPORT-CR104-本地搜索会话级授权验证.md)

## CR-089：知识库知识图谱与本地语义（2026-11-25，已实现，待验收）

用户确认「都做一下」：不对外暴露、本地小模型、图谱局部+总览、首启后台建索引。实现：图谱页签（canvas 力导向、筛选、截断、空态）、5 个内置知识工具（授权+预算）、本地 bge-small-zh int8 语义（CLS+L2、RRF 混合、缺失降级）、保存增量与首启后台建索引。**Rust 24 项 + 图谱组件 19 项通过，`cargo check`/`npm run build` exit 0**。体积 model 24MB + onnxruntime.dll 17.3MB ≈ 41.3MB，超 30MB 预算待确认；真实 Tauri 端到端与 Reader 语义徽标未做。

[需求](PRD/CR-089-知识库图谱与本地语义.md)／[方案](LLD/LLD-CR089-知识库图谱与语义实现.md)／[数据](DB/DB-CR089-知识库语义向量索引.md)／[UI](UI/文档/UI-CR089-知识库图谱.md)／[验证](Test/REPORT-CR089-正式实现与验证.md)

## CR-091：设置 → 通用 布局重排（2026-11-25，已实现，待验收）

用户：「重新设计一下，设置->通用 的整体布局，该分类分组的分类分组，该补充的补充，现在这里非常混乱，需要梳理」，随后「实现吧，」授权落地。诊断出 13 项现状问题并重排为六组：个人资料／外观与显示／会话与行为／新建主机默认值／数据与存储／关于；头像作为独立字段行（小头像入口，点开既有「更换头像」弹窗），补界面主题（跟随系统/浅色/深色）、界面密度、完成通知、启动恢复、位置分类、版本与检查更新；保存改为单一草稿＋顶部粘附条＋内联校验＋关闭保护；主题扩展为三态并跟随系统。**验证：设计 38/38、隔离预览 20/20、`npx tsc --noEmit` 与 `npm run build` 通过**；随本轮修复 BUG-CR091-01（设置内打开头像弹窗被 dialog 遮挡）。**未验证：真实 Tauri 窗口、真实数据迁移与更新检查、通知/启动恢复消费点。**

[需求与 AC](PRD/CR-091-设置通用页布局重排.md)／[可操作原型 → 设置→通用](UI/仿真原型UI.html?settings=general)／[UI 与场景覆盖](UI/文档/UI-CR091-设置通用页重排.md)／[方案与键表](LLD/LLD-CR091-设置通用页重排方案.md)／[执行包](LLD/LLD-CR091-正式开发授权与执行包.md)／[设计验证](Test/REPORT-CR091-通用页布局设计验证.md)／[实现验证](Test/REPORT-CR091-通用页正式实现验证.md)／[Story 增量](Plan/Story/STORY-023-设置中心弹框与菜单重组.md#cr-091增量)。

## CR-088：知识库改为 Obsidian 式本地文件交互（2026-11-25，已实现，待验收）

用户要求知识库"更像 Obsidian 的本地文件库，不是在线文档"。已调研官方模型（库=普通文件夹、只有 md 是正文、附件=普通文件、`[[wikilink]]` 重命名自动改链接）。三项决定：**Office 维持库内转换预览**、**本轮做 wikilink＋反向链接**、**附件跟随上传目录**。实现：`[[wikilink]]` 解析四级优先级、反链/出链/解析/重建命令、重命名自动改链接、右侧三页签、未解析点击新建、歧义候选。验证：Rust 5/5、组件 10/10、`npm run build` exit 0。**未做**：悬停预览、自定义重命名对话框、自锚点/块锚点、真实 Tauri 端到端。

[唯一原型入口 → 知识库](UI/仿真原型UI.html?design=cr088-vault)／[需求](PRD/CR-088-知识库Obsidian式本地文件交互.md)／[Story 增量](Plan/Story/STORY-014-服务器列表与知识库三栏阅读.md#cr-088-obsidian-式链接与反链)／[UI](UI/文档/UI-CR088-Obsidian式知识库交互.md)／[方案](LLD/LLD-CR088-知识库链接与反链实现.md)／[数据](DB/DB-CR088-知识库链接索引.md)／[设计验证](Test/REPORT-CR088-知识库链接设计验证.md)。

## CR-087：顶部面包屑第一段改为小房子图标（2026-11-25，已实现，待验收）

用户要求把顶栏面包屑里固定的「个人工作台」换成一个小房子图标。设计先行：唯一原型 `.chip-workspace` 由 `grid` 图标＋文字改为 `home` 图标（14px、`aria-label`／`title`＝个人工作台）；随后同步软件 `.nc-context` 第一段，并修掉图标被 `.nc-context > span` 降为 `--muted` 的问题。面包屑第二段、分隔符与响应式隐藏规则均未改。`npm run build` exit 0；软件隔离预览 9/9、0 JS 异常（首页／项目／深色／390）。

[需求](PRD/CR-087-面包屑小房子图标.md)／[界面](UI/文档/UI-CR087-面包屑小房子图标.md)／[验证](Test/REPORT-CR087-面包屑小房子图标验证.md)／[截图](Test/screenshots/cr087-software/)

## CR-086：平台能力统一供给（2026-11-25，已实现，技术验证通过，待验收）

2026-12-02，BUG-038 已修复。普通 Codex 会话可按来源核对工具。真实 CLI 在空资源列表下核对 45 项工作台工具，停用生图后原线程续接核对 44 项。独立修复包已交付，待验收。[诊断与验证](Test/REPORT-BUG038-Codex会话漏报工作台工具.md)

用户唯一要求：平台内部的 skill／mcp／tool 可以直接给 CLI 或自己的 runtime 用。实现：平台 runtime 取消固定 13 项白名单，直接使用工作台工具目录全部启用项（含 `generate_image` 等写类）；新增 `read_skill` 工具由 CLI（workbench MCP）与平台共用，平台系统提示列出技能清单、正文按需读取；平台 runtime 接入已启用 MCP 服务器的发现缓存工具（`mcp__server__tool`，stdio 独立短会话 / HTTP 复用会话）。CLI 工具数 22→23。**验证：**`cargo test --lib` 542 通过／0 失败／8 ignored，`tsc` 与 `npm run build` exit 0；真实二进制 MCP 探针 23 项、`read_skill` 正文读取通过；真实模型端到端与平台侧 MCP 调用未验证。

[需求与 AC](PRD/CR-086-平台能力统一供给.md)／[方案](LLD/LLD-CR086-平台能力统一供给.md)／[验证记录](Test/REPORT-CR086-平台能力统一供给验证.md)／[Story](Plan/Story/STORY-089-平台主代理会话与模型调用.md)。

## BUG-003：AI 会话一轮后提示「上下文待确认重建」（2026-11-25，已实现，技术验证通过，待验收）

用户反馈「一轮后提示上下文待确认重建／原因：引用缺失（历史无原生绑定）」。定位：`derive_view` 只按「普通会话＋有消息＋无原生引用」判定，不区分 `runner`。**平台通道会话必然命中**（平台不写 `nativeThreadRef`，首轮结束即被判待重建，本机库有只发一轮的真实样本）；CLI 首轮在结算前中断时同样命中，但根因不同（无 `execution_session_turn`）。提示本身是 CR-068 J11 的防静默 fresh 保护，缺陷在于原因不可区分且平台会话被锁输入。已修：`derive_view` 按 `runner` 分流（平台返回 `None`，前端兜底）+ 新增 `REF_NOT_ESTABLISHED` 原因码区分首轮未完成；设计先行 UI-BUG003-v1（SC-069-08／09）。**验证：**后端定向 18/18、全量 lib 541 通过／0 失败／8 ignored（干净基线 worktree，因既有 `kb_preview.rs` 未提交改动阻塞工作区编译）、`tsc` 与 `npm run build` exit 0、前后端契约 9/9；**真实平台连发两轮与窗口视觉未验证**。

[缺陷与 AC](PRD/BUG-003-会话被误判为待重建上下文.md)／[修复方案](LLD/LLD-BUG003-会话绑定判定修复.md)／[诊断与验证记录](Test/REPORT-BUG003-会话绑定误判诊断.md)／[设计稿](UI/chat-binding-bug003/index.html)／[平台通道 Story](Plan/Story/STORY-089-平台主代理会话与模型调用.md)／[CLI 续接 Story](Plan/Story/STORY-032-AI会话正式实现.md#bug-003-增量首轮未结算的原因区分2026-11-25仅定位与设计)。

## BUG-004：CLI 首轮「进行中／失败」仍被误判待重建（2026-11-26，已实现，技术验证通过，待验收）

用户截图反馈「派发子代理，还是有问题，没修复好吗？」。只读核对证实：该轮发出后仍在运行（codex 沙箱日志 13:56–14:00 持续写工具调用），库里只有 1 条 user、0 条 assistant、无引用、无 turn；但 `derive_view` 不看运行态、首轮 create 失败也不写 turn 证据，会话因此被判「上下文待确认重建」并锁输入，重发也被拒。已修：运行中不派生绑定（`chat_status` 参与 `session_row` 派生）、首轮 create 失败写 `CREATE_FAILED` 证据并放行直接重发、运行中禁止 `confirm_fresh`；设计先行 **UI-BUG004-v1**（SC-069-10／11）。**验证：**后端定向 20/20、`tsc` 与 `npm run build` exit 0、前后端契约 17/17、设计稿 12/12；**真实 Tauri 窗口与真实 CLI 端到端未验证**。

[缺陷与 AC](PRD/BUG-004-首轮运行中与首轮失败被误判待重建.md)／[修复方案](LLD/LLD-BUG004-首轮运行态与失败证据.md)／[验证记录](Test/REPORT-BUG004-首轮运行态与失败重试验证.md)／[设计稿](UI/chat-binding-bug004/index.html)／[UI 说明](UI/文档/UI-BUG004-CLI首轮运行态与失败重试.md)／[Story 增量](Plan/Story/STORY-032-AI会话正式实现.md#bug-004-增量首轮运行中与首轮失败2026-11-26已实现待验收)。

## CR-085：设置中心精简与交互补正（2026-11-25，已实现，待验收）

覆盖本轮全部27组诉求：设置及子页说明精简、模型管理13项、模型检测2项、SDK与CLI6项、能力5项。用户 19:08「授权开发」后按 UI-CR085-v1 正式落地：供应商 ID 创建可指定/编辑置灰、Chat 与 Responses 持久区分、端点随时补填填即启用、密钥首尾掩码与主动复制明文、范围单入口显式保存、获取模型 28px 单行、固定 108px 检测六槽；逐 CLI 权限、兜底档位随模型、SDK 升级提示/合并按钮/终态锁/最近五次记录/刷新合并；Skill 副本编辑、MCP 结构化导入与验证、Tools 分类默认折叠。**验证：集成 34/34、Rust 定向 11/11、本批 TS 诊断 0；全库 build 被并行 MessageList 半成品阻塞，真实 Tauri/供应商/SDK/MCP 与系统剪贴板未验证。**

[唯一原型→设置](UI/仿真原型UI.html)／[完整需求与AC归属](PRD/CR-085-设置中心精简与配置交互补正.md)／[UI版本与场景](UI/文档/UI-CR085-设置中心精简与交互补正.md)／[正式执行包](LLD/LLD-CR085-正式开发授权与执行包.md)／[数据方案](DB/DB-CR085-FEAT014-供应商模式与排序.md)／[正式实现验证](Test/REPORT-CR085-正式实现验证.md)／[设计验证](Test/REPORT-CR085-设置中心设计验证.md)。

## CR-084：知识库文件预览与完整阅读（2026-11-25，已实现，待验收）

修复：PDF／Word／PPT 现可在库内分页只读预览（本地 pdf.js＋本机受管转换器，不经在线服务）；Markdown 超排版预算时不再止于前半篇，自动转完整原文并按 UTF-16 安全分段，提示与覆盖范围一致。后端 8/8、预览界面 24/24、Markdown 22/22、`vite build` exit 0（联编 tsc 受并行 CR-085 未同步夹具影响）。**未验证：真实 Tauri 窗口／WebView2 端到端、ZyDocEditor 编辑器级草稿回归、xlsx 端到端、真实加密 PDF；旧 `.doc/.ppt/.xls` 明确不支持。** Office 预览需 `node scripts/prepare-office-runtime.mjs` 准备本机转换器。

[唯一原型入口 → 文件阅读](UI/仿真原型UI.html?design=cr084-preview)／[需求](PRD/CR-084-知识库多格式预览与完整阅读.md)／[Story](Plan/Story/STORY-014-服务器列表与知识库三栏阅读.md#cr-084多格式预览与完整阅读)／[UI版本](UI/文档/UI-CR084-知识库文件预览与完整阅读.md)／[方案](LLD/LLD-CR084-知识库文件预览与完整阅读.md)／[实现与验证](Test/REPORT-CR084-正式实现与验证.md)。

## CR-083：内置演示样例项目（2026-11-25，代码已实现，待重建验证）

用户指出“软件与设计稿不一致”。核对确认运行中的便携版已含 CR-072 改动（其数据库 `project` 表已有 owner/description/tagsJson 列），不一致来自**真实项目这些字段为空、无演示进度**。用户选择「预置设计稿的 4 个演示样例项目」，并要求只改仓库、不重建便携版。新增 `src-tauri/src/commands/demo_seed.rs`：首次启动一次性幂等预置 预约服务/运维控制台/市场研究资料/品牌与官网（含负责人/描述/标签/图标配色与需求进度 3/11、2/4、1/3、2/2），并重建需求索引；不伪造运行数、不覆盖同名、不复活。`cargo check --offline` 通过。**未验证：真实启动注入与界面呈现（本轮未重建便携版）。**

[需求](PRD/CR-083-内置演示样例项目.md)／[Story](Plan/Story/STORY-100-内置演示样例项目.md)。

## CR-082：工作台页签改为电脑图标 + 文字「工作台」（2026-11-25，已实现，待验收）

用户 2026-11-25 要求项目内工作台页签由纯图标改为「电脑图标 + 工作台三个字」，并作为本次正式编码授权。设计先行：唯一原型新增 `monitor` 显示器符号，页签渲染为「显示器图标 16px + 『工作台』13px、间距 6px」，页签高度／下划线／CR-052 溢出下拉不变；随后同步软件 `Workspace.tsx`／`workbench.css`／`icons.tsx`／`icon-sprite.svg` 并改判 smoke 与原型自检断言。验证：`tsc`／`npm run build` exit 0；软件隔离预览 10/10、0 JS 异常；设计稿探针通过；真实 Tauri 窗口未截取。

[需求](PRD/CR-082-工作台页签电脑图标与文字.md)／[界面](UI/文档/UI-CR082-工作台页签电脑图标与文字.md)／[方案修订](LLD/LLD-CR054-会话中心工作台实现.md)／[Story 增量](Plan/Story/STORY-071-工作台页签与三栏布局.md#cr-082增量)／[验证](Test/REPORT-CR082-工作台页签图标与文字验证.md)／[截图](Test/screenshots/cr082-software/)

## CR-078：主菜单更名「概览」并重建为日程 / 用量（2026-11-26，v11 待验收，仅限本轮已核查场景）

**v11 / v10 / v9 当前增量（2026-11-26）**：用户先后反馈「概览用量样式混乱了，特别是标题，底部的来源描述和栖造标识不要，默认查看今天的数据」「token 不要图例，太多了多导致挤占」「按模型不需要 CLI / 平台来源标记，序号和图标没有居中，命中率曲线太生硬」，问答确认「设计+软件一起做（推荐）」；范围仅用量 Tab。① 卡片标题与右侧图例或「N 个」计数同一行、统一 46px 卡片头与下分隔线——根因是软件基础层缺 `.card-h`，已在 `overview.css` 以 `.ov-panel > .card-h` 补齐；② 移除底部来源说明与「栖造 · NestCraft」品牌条；③ 默认周期改「今日」；④ 趋势卡不再显示模型图例（模型名过长会挤占标题行），模型识别改由悬停浮层承担；⑤ 排行去掉 CLI / 平台主代理 / 子智能体 / 供应商文字标签（来源由图标表达），序号与图标整行垂直居中并统一 20px 居中列；⑥ 命中率由折线段改 Catmull-Rom 平滑曲线（24 点 23 段，控制点夹在 0–100 不出界）。采用 UI-CR078-v11、AC-28～34；设计 111/111（31 图）、软件 59/59（21 图），均 0 异常，`tsc --noEmit` / `npm run build` exit 0。真实 Tauri 外观、原生触控、全量算法 / 72 节气与 SQLite 落库仍未验证，不等于 Story 已完成或用户已验收。详见 [Story](Plan/Story/STORY-097-概览页日程与用量.md) / [报告 §0g](Test/REPORT-CR078-概览页日程与用量设计验证.md)。

**v8 历史增量（2026-11-25；108/108、55/55 不作 v9 证据）**：用户已明确「授权，设计+软件一起做」；采用 UI-CR078-v8。移除前端天气，右侧从 96px 固定高 222px 的宜忌双竖列（超长文字在列内竖排折行，不撑高头部） + 公历大日数 / 农历 / 干支生肖的日期头开始，保留日期、值日、节日、调休说明及日程 / 待办列表。只去掉右侧「+新增」，月历标题新建 / 日期格 +、列表编辑 / 删除 / +N 查看全部与待办功能保留；选中格用不拦截点击的独立伪元素描边覆盖事件条带。无 DB / 迁移 / 后端天气变更。AC-23～27、设计先行准入、同选中日 2026-11-24 配对视觉、算法 15 项 / 72 节气及 UI-SCROLL-001 动态与输入保持均按 [Story](Plan/Story/STORY-097-概览页日程与用量.md) / [报告](Test/REPORT-CR078-概览页日程与用量设计验证.md) 留证；本轮设计 108/108（31 图）、软件 55/55（21 图），均 0 异常；≤520px 标题新建裁切已两侧修复并重跑。待验收仅限本轮已核查 1440×900 / 1100×520 / 390×844、浅 / 深、11-24 场景；15 项算法样本通过，但全量算法 / 72 节气独立矩阵、原生触控 / 拖滑块、真实 Tauri / SQLite 未验证，不等于 Story 已完成或用户已验收。

**v1～v5 历史记录（非 v8 结论）**：用户要求主菜单「工作台」更名「概览」、内容删除重设、图标调整；首页改为两个 Tab——「日程」（月历 + 法定节日 / 传统节日 / 节气 / 农历 / 2025–2027 调休、可创建跨天日程、点击日期右侧出黄历与待办）与「用量」（统计本平台全部 token 含 CLI / 平台主代理 / 子智能体；周期切换、六指标卡、活跃热力图、小时趋势、模型 / 供应商排行）。**本轮只做需求 / 设计 / 方案 / 数据设计与设计稿验证，未改正式软件，无编码授权。** 晚间按用户三条反馈升 v2：详情栏「日程 / 待办」两个页签可切换、右栏与月历等高同顶、热力图完整矩阵（空位白框、严格对齐）。深夜 v3：详情栏顶部蓝条改为当前位置天气（农历干支不重复），合成夹具不联网；天气来源已决策（Open-Meteo / 系统定位 + IP 兜底 / 仅天气联网），五个状态含降级态已设计并截图。v4：活跃热力图改固定 28 列铺满、最新日期固定最右，并修同行卡片等高（差 0）。v5：按小时 Token 趋势改**按显示名称聚合的模型堆叠** + 悬停浮层详情，模型颜色与「按模型」排行统一到平台色板，供应商不再用自造彩虹色，热力图数据窗口固定近 28 周（切「近 7 天」也不再只剩两列）。设计侧 96/96 断言、20 张截图通过；软件侧 37/37 断言、8 张截图（浅 / 深 / 390 / 浮层）通过，`cargo test usage_stats` 4/4。农历 / 节气 / 干支算法已核对 2025–2027 全部节气与权威日历一致。设计过程中修复 29 个真实缺陷（农历递归、节气系数、`.term` 样式冲突、月历网格错位、热力图格宽与数据窗口、趋势堆叠维度与配色、浮层越界等），见报告。**待验收**。

**v7 历史（2026-11-25 三次反馈；110/110、49/49 不作 v8 证据）**：月 / 年切换按钮重做为 4 个独立单向箭头（« ‹ › »，28×28 描边圆角），「YYYY年M月」改为可点击并弹出年月快速选择（年步进 + 12 月网格，点月直接跳转），「本月」改「今天」；设计 110/110、软件隔离预览 49/49 断言通过（[报告](Test/REPORT-CR078-概览页日程与用量设计验证.md)）。**待验收**。

**v6（2026-11-25 二次反馈）**：选中日期底色与蓝色日程条带撞色（软件 `.ov-band.c-blue` 与 `.ov-cell.selected` 同为 `--primary-soft`）→ 选中态改「中性浅底 + 主色描边」；日程可编辑（详情栏「编辑」/点月历条带，弹窗回填、同 id 更新不新增）；待办可编辑（行内编辑标题，Enter / 失焦保存、Esc 取消）；设计 103/103、软件隔离预览 43/43 断言通过（[报告](Test/REPORT-CR078-概览页日程与用量设计验证.md)）。**待验收**。

[需求](PRD/CR-078-概览页日程与用量.md)／[界面](UI/文档/UI-CR078-概览页日程与用量.md)／[方案](LLD/LLD-CR078-概览页日程与用量实现.md)／[数据](DB/DB-CR078-日程表与用量聚合.md)／[Story](Plan/Story/STORY-097-概览页日程与用量.md)／[设计验证](Test/REPORT-CR078-概览页日程与用量设计验证.md)／[唯一原型](UI/仿真原型UI.html)。

## CR-080：知识库文件类型彩色图标（2026-11-24，已实现，待验收）

用户要求「设计一版文件类型标识的图标，要彩色的；类型看知识库支持什么类型的」。按知识库格式矩阵确定 **14 类**（目录、Markdown、富文本 HTML、纯文本、JSON、CSV、图片、PDF、Word、Excel、演示文稿、图纸、压缩包、未知），每类一张彩色纸 + 折角 + 白色内容符号，给出浅／深两套类型色令牌（`--ftc-*`）。两个变体共用同一套 24×24 symbol：**A 实底**（≥20px，文档头／图例）与 **B 淡底描边**（14–16px 文件树），推荐混用。相对现行 CR-051 单色线稿，新增 html／drawio／zip，收窄编码类扩展名，`pos` 归未知。设计稿自包含可直接打开，浅／深主题与 96px／16px 已截图检查。**用户选定 B 淡底描边变体并授权后已落地**：新增 `src/components/file-type-icon.tsx` 与 `src/theme/cr080-file-icons.css`，替换知识库文件树／阅读器与办公项目文件树的文件图标（编码项目树未改）；`tsc --noEmit` 与 `vite build` 通过，组件 14 类彩色与映射 13/13、办公项目文件树真实渲染已截图。**未验证：知识库树（隔离预览夹具缺 `kb_list_children` 命令）、真实 Tauri WebView2、深色真实树。**

[设计稿](UI/file-type-icons/index.html)／[界面说明与实现记录](UI/文档/UI-CR080-知识库文件类型彩色图标.md)／[设计截图](Test/screenshots/cr080/)／[组件渲染](Test/screenshots/cr080/component-light.png)／[办公项目文件树](Test/screenshots/cr080/app-office-tree.png)

## CR-079：会话框顶部运行栏（CLI／助理 · 分支 · worktree）（2026-11-24 设计，2026-11-25 已实现，待验收）

以下为首版历史记录；普通会话 Worktree 从 [CR-145](PRD/CR-145-AI会话独立Worktree.md) 起有真实执行。

会话框顶部浅灰“帽子”与输入区**同一张圆角卡片**：左侧 CLI／助理分段切换（助理为星芒 sparkles 图标；2026-11-25 用户要求由「大管家」更名）；右侧当前 git 分支（无仓库不显示，点击可查看本地分支）；最右 worktree 复选框。CLI 模式显示 CLI 切换与 CLI 权限；助理**隐藏 CLI 切换**、只显示平台专属权限（只读／受限／完全访问）。**已实现到正式软件**：`ComposerHat.tsx`／`composer-hat.css`／`Composer.tsx`／`ModelPicker.tsx`／`ChatPanel.tsx`；`tsc`、`npm run build` 通过，隔离预览 9 项检查通过、0 JS 异常、6 张截图。**未验证：真实 Tauri、真实 git/worktree 执行（worktree 仅开关与提示）、完整成对视觉。**

[需求](PRD/CR-079-会话框顶部运行栏.md)／[UI 设计稿](UI/文档/UI-CR079-会话框顶部运行栏.md)／[Story](Plan/Story/STORY-098-会话框顶部运行栏.md)／[唯一原型](UI/仿真原型UI.html)／[验证](Test/REPORT-CR079-会话框顶部运行栏.md)／[软件截图](Test/screenshots/cr079-software/)。

## CR-081：本地数据统一存储与目录分类（2026-11-24，已实现，待验收；2026-11-25 修复 BUG-001）

本项目持久数据统一到设置选定数据根（默认安装目录 `data`），按类别分目录：`db`／`chat`／`knowledge`／`recycle`／`index`／`skills`／`secrets`／`avatar`／`logs`／`editor`／`git`／`office`／`generated-images`／`examples`。启动时从旧应用目录与上次数据根幂等迁入，不覆盖既有文件；运行中改位置需重启生效，避免连接与写入分叉。不改第三方 CLI 家目录与用户项目。`cargo test --lib` 510 通过／0 失败（含迁移单测 2 项）；`tsc` 通过。**未验证：打包环境一次性迁移与改根重启实测。**

BUG-001（[STORY-099](Plan/Story/STORY-099-首启数据迁移不阻塞启动.md)）：便携版 0.0.5 首启把 3.5 GB `chat/*-profiles` 跨盘同步复制，窗口被 Windows 判「未响应」（WER `AppHangB1`，2026-11-25 14:27:22，用户点「关闭程序」中断），且原「目标目录存在即整目录跳过」使半份 `codex-profiles` 永不补齐。修复：启动同步只迁核心数据（含数据库），会话存储改为后台续传；迁移改为逐文件合并（缺失补齐、已有不覆盖）；新增 `<root>/logs/startup.log`。`cargo test --lib storage_layout` 4/4 通过。方案见 [LLD §BUG-001](LLD/LLD-CR081-本地数据统一存储.md)，证据见 [REPORT-BUG-001](Test/REPORT-BUG-001-首启迁移未响应修复验证.md)。

[需求](PRD/CR-081-本地数据统一存储.md)／[界面](UI/文档/UI-CR081-本地数据统一存储界面.md)／[方案](LLD/LLD-CR081-本地数据统一存储.md)／[设计验证](Test/cr081-design-baseline.json)

## CR-077：知识库文档操作（2026-11-24，已实现，待验收）

用户授权先改知识库文档操作，再回填需求与设计。左侧目录补齐新建、导入、上传附件、重命名、复制、迁移、回收站和设置。导入只把 MD／ZIP 变成文档；上传附件不限类型，Word、PPT、PDF、图片等按原件放入目录。索引、工具和 AI 授权未改。`tsc` 通过；文档操作单测通过。真实窗口视觉未验收。

[需求](PRD/CR-077-知识库文档操作.md)／[界面](UI/文档/UI-CR077-知识库文档操作.md)／[方案](LLD/LLD-CR077-知识库文档操作.md)

## CR-076 会话输入、答复、任务与目标（2026-11-24，验证中）

2026-11-25 用户四图反馈后，再次按明确授权先改消息代码，后反向回填：[消息呈现纠正](Test/REPORT-CR076-消息呈现纠正.md)。当前已工作总栏、查阅／命令／修改语义摘要、脑形思考及紧凑子智能体行替换旧紫轨道和彩标签；宽区18／16、窄区16／14阅读层级、原始执行信息及嵌套滚动通过当前组件和App核验。主要截图：[过程](Test/screenshots/cr076/r13-final-process-wide.png)／[答复](Test/screenshots/cr076/r13-final-answer-wide.png)／[智能体](Test/screenshots/cr076/r13-final-agents-wide.png)。完整像素、代码／表格工具栏和原生环境仍未签署，保持验证中。

按用户明确授权先调整软件，再回填需求、可操作原型与实现方案。任务面板从会话计划恢复进度，工具命令和输出留在消息流。目标条、输入浮层、图片与答复交互分别在两条 Story 下验收。晚间复核：修复软件清除目标后的焦点，保留非空草稿/选区；原型 MCP 展开/搜索、图片 Escape、FIFO 通过；两端任务滚动三帧已核查。第1轮正式MCP搜索/键盘导航/Enter插入通过，去除原型重复留白后同栏宽任务列表一致，原生滚轮与hover限定对照通过。第2轮实际消息组件确认交错输出原位、各一次，修复命令其他参数遗漏并验证嵌套计时/草稿选区。第3轮合成图片真实下载字节、PNG剪贴板像素核验通过，修复预览初始/重绘后焦点并复测深色窄屏。第4轮去掉单工具重复折叠、保留连续组及全部参数/时序，实际两端夹具通过；资料索引保留原文后恢复HTML结构及CR-076入口。第5轮当前正式main/App隔离数据验证双布局同实例、目标/草稿隔离、菜单及图片重开通过，修复草稿外框含边框60px，390深色输入发送可达。第6轮按可读参考核实修正任务16px/目标12px圆角及动作padding0，900字符长目标创建/编辑/滚动和选区回归通过。第7轮真实CLI接本机合成API取得Read样本并纳入内存SQLite回归，最终30条会话测试通过；原生隔离启动风险已查清，Task/TODO和模型图片输入仍未验证。第8轮组合保护、Chromium输入引擎/撤销及附件错误保留通过；真实Codex两张RGB合成图进入本机API载荷并散列一致，非系统IME或真实模型读图验收。第9轮参考构件内嵌源已定位，状态图标环形/实心点和旧背景污染修复，浅深局部对照及长任务滚动通过；全卡面和预览仍未签。第10轮预览主体/蒙层/关闭精确图标与卡面阴影解析对齐，复制保存改上下文入口并保留字节像素/焦点；宽窄深浅局部对照通过，原生和完整输入排布仍未签。第11轮目录loading/error/empty/disabled状态保持草稿和无发送，28px输入表面/plus28/send34限定回归通过；[完整验收清单](Test/CR076-验收清单.md)明确剩余字号/高度/分组/动作/原生门槛。第12轮14/24与36/336、模型发送右组整体换行已回归；最终tail-copy降级15个真实组件场景通过，完整reply动作仍缺契约。最新构建通过；冷启动测试服务已停止，当前组件改用静态包复测。输入排布、完整参考视觉与原生/滚动矩阵仍未解决，状态为验证中。

[需求](PRD/CR-076-会话任务与目标置顶.md)／[唯一原型](UI/仿真原型UI.html)／[设计资源](UI/文档/设计资源索引.html#cr076)／[方案](LLD/LLD-CR076-会话任务与目标置顶实现.md)／[验证](Test/REPORT-CR076-会话任务与目标置顶验证.md)

## CR-073：项目管理、需求工作区与设计预览界面修正（2026-11-24，已实现，待验收）

用户十项反馈：图标弹窗过长、编辑页名称与图标不同行且不可改、负责人/描述提示未接入存储、移除成员、页签长名换行、需求页签应横贯正文与目录、导图不能平移且修改需弹窗、树/目录开关位置与底部清理、设计页显示源码、设计左轨冗余入口。四项形态已问答确认（锚定悬浮层＋限高 420px、名称同行＋点图标可改、页签横贯正文＋目录、空白拖拽平移＋Ctrl 滚轮缩放）。**已按用户「修改代码」授权实现**：`tsc`/`vite build` 通过，软件侧隔离预览断言 ALL PASS，12 张软件截图。**未验证：真实 Tauri 端到端、导图面板写回真实文件、成对视觉对照结论。**

[需求](PRD/CR-073-项目管理与需求工作区界面修正.md)／[UI 基线](UI/文档/UI-CR073-项目管理与需求工作区修正.md)／[方案](LLD/LLD-CR073-项目管理与需求工作区界面修正实现.md)／[Story](Plan/Story/STORY-096-项目管理与需求工作区界面修正.md)／[设计验证](Test/REPORT-CR073-界面修正设计验证.md)／[软件验证](Test/REPORT-CR073-界面修正软件验证.md)／[测试方案](Test/TEST-CR073-项目管理与需求工作区修正验证.md)。

## CR-075：服务器列表与主机表单重构（2026-11-24，已实现，待验收）

用户五项反馈：编辑弹窗下半空白；新增／编辑排列需重做；服务器图标改用连接系统的官方 logo 且不可配置；去掉连接／断开，进入工作台自动连接、关闭断开，新增／编辑提供测试连接；删除说明文字。

实现：列表改为官方系统标识＋主机信息＋最近采样，无连接开关；弹窗 520px 按内容高度、底栏固定、短视口只滚正文，字段级错误；底部「测试连接」支持进行中／成功（显示系统）／失败；打开工作台自动连接、关闭页签断开，失败仅重试；16 个官方标识由 `os` 派生，未知中性占位。后端新增一次性 `server_test_connection`（不落库、不改连接状态），并把检测系统写入现有 `server_host.os`（无结构变更）。**设计侧 24/24、软件侧隔离预览 23/23 断言，0 JS 异常，`cargo check --all-targets` 与 `vite build` 通过；真实 SSH、真实 Tauri 窗口与屏幕阅读器未验证。**

[唯一原型](UI/仿真原型UI.html)（服务器管理）／[需求](PRD/CR-075-服务器列表与主机表单重构.md)／[UI 与版本](UI/文档/UI-CR075-服务器列表与主机表单.md)／[方案](LLD/LLD-CR075-服务器图标与自动连接实现.md)／[Story](Plan/Story/STORY-035-服务器管理正式实现.md#cr-075增量)／[验证](Test/REPORT-CR075-服务器列表与主机表单验证.md)／[设计指纹](Test/cr075-design-baseline.json)／[软件指纹](Test/cr075-software-baseline.json)。

## CR-074：AI 侧栏／工作台正式修复（2026-11-24，已修改代码，集成通过，仍有统计缺口）

用户已明确授权修改正式软件。每项目唯一持久会话宿主、输入无内框与14px工作标识、发送旁模型与语义档位、公共历史菜单与搜索、三统计展示已落盘。**六项功能代码全部落盘；tsc／cargo check／npm run build通过，统计按 DSH 规则接通平台真实闭合步骤（chat_stats 单测6/6），整应用隔离IPC集成16项通过、8张截图。** 仍未验证：真实Tauri桌面端到端、真实收费上游、系统IME、CLI内部步骤（协议无）及完整运行/视觉矩阵。此前仅设计17项记录保留为历史。

[正式修复与未验报告](Test/REPORT-CR074-正式软件修复.md)／[平台统计桥接](Test/REPORT-CR074-FEAT012-平台统计桥接.md)／[DSH统计](Test/REPORT-CR074-DSH统计.md)／[编码执行包](LLD/LLD-CR074-正式执行与义务清单.md)／[需求](PRD/CR-074-AI会话双布局统一与交互校正.md)／[UI基线](UI/文档/UI-CR074-AI会话双布局统一.md)／[唯一原型](UI/仿真原型UI.html)。

## CR-072：项目管理／知识库／服务器管理三页对齐设计稿与数据接入（2026-11-24，已实现，待验收）

用户提供软件截图与设计稿指出三页不一致并要求调整，选择**完整数据接入**并授权正式编码。三页按 `workbench-v4` 设计稿对齐：项目卡补 描述/标签/运行数/需求进度条/负责人；知识库改单列卡片 + 描述·负责人；服务器展示 CPU/内存/磁盘/系统/采样时间。后端新增 `project(owner/description/tagsJson)` + 派生需求进度与运行数、`knowledge_library(owner/description)`、`server_host(os/lastSeenAt/cpuPct/memPct/diskPct)`，`db.rs` 幂等迁移 `migrate_cr072`。`tsc`、`npm run build`、`cargo test --lib`（**504 passed / 0 failed / 8 ignored**）通过；隔离预览 1440×900 三页截图对照。**未验证：真实 Tauri WebView2、真实 SSH 采样、深色/窄屏/滚动条动态证据、真实库写入。**

[需求](PRD/CR-072-三页管理界面设计与数据接入.md)／[UI 基线](UI/文档/UI-CR072-三页管理界面设计对齐.md)／[方案](LLD/LLD-CR072-三页管理界面数据接入实现.md)／[数据](DB/DB-CR072-项目知识库服务器扩展字段.md)／[Story](Plan/Story/STORY-095-三页管理界面数据接入与设计对齐.md)／[验证](Test/REPORT-CR072-三页管理界面验证.md)。

## CR-070：主界面导航精简与项目/知识库图标悬浮层（2026-12-22，已实现，待验收）

用户三项调整基础上补充：左下头像悬停不再出现相机图标，底部整行仅打开设置，更换头像统一在设置内完成。正式软件已按 UI-CR070-v1.1 移除该按钮；`npm run build` 通过。真实 Tauri 端到端、完整视觉对照与用户验收仍待执行。

[需求](PRD/CR-070-主界面导航精简与图标悬浮层.md)／[UI 基线](UI/文档/UI-CR070-导航精简与图标悬浮层.md)／[方案](LLD/LLD-CR070-导航精简与图标悬浮层实现.md)／[Story](Plan/Story/STORY-092-主界面导航精简与图标悬浮层.md)／[验证记录](Test/REPORT-CR070-导航精简与图标悬浮层.md)。

## IPC 全量仿真测试（2026-11-24，真实 CLI／SSH／双协议／token 统计）

用户要求「启动 IPC 进行测试，所有场景仿真，所有功能与按钮都要执行到，记录测试并附截图证据」，重点点名自由 runtime 调各 CLI、一个供应商配多端点跨协议、子 CLI token 统计。本轮**仅测试与证据记录 + 修复测试夹具缺陷**，未扩大业务范围。

**结果**：`cargo test --lib` **457 通过/0 失败/8 ignored**、`tsc` exit 0、`npm run build` 通过、IPC 冒烟 **164/164 全绿**、真实 CLI 矩阵 **3/3**（claude anthropic tokens=25067／codex openai／grok openai）、**双协议单供应商 3/3**（同一供应商 openai+anthropic 双端点，claude 走 anthropic、codex/grok 走 openai）、**子 CLI token 统计 3/3**（claude in=13447／codex in=6878 cache=4352／grok in=12960，均落库 `message.metaJson.usage`）、真实 SSH instabox **10/10**（连接/exec/`/proc` 采样/终端/审批门禁/SFTP 如实报错）。

**修复的测试缺陷**：mock 网关不认 `/v1/messages?beta=true` query 串（404 → CLI 报模型不可用）、grok mock 仍输出旧 `{text}` 帧（产品已改 `streaming-json`）、`tool_list` 断言 6 实为 22、`kb_tree` 断言受 CR-055 残留夹具影响、两处错误文案断言过时。

**未验证**：软件与设计稿成对视觉对照；UI 交互自检 35 项失败仅确认 3 项为选择器过时，其余待逐项核实（不作为产品缺陷结论）。

[完整报告](Test/REPORT-IPC-全量仿真测试-2026-11-24.md)（证据目录 `docs/Test/evidence-2026-11-24/` 含 164 项冒烟报告、专项报告、38 张真实应用截图；按 `.gitignore` 约定本地保留不入库）。

## HANDOFF：执行与同步 M0 交接（2026-11-23）

本批已完成执行账本／调度／恢复、G-PLAN、适配器与 worktree、审批记录、双向同步基线与差异、任务页与同步页只读界面；**完整正式实现未达成**。交接文档列出已验证范围、未完成项与继续方式：[HANDOFF](HANDOFF-执行与同步M0交接.md)／[阶段收口](Test/REPORT-STAGE-执行与同步M0收口.md)。

## CR-068：界面评审差异与会话可用性（已实现第一批，待验收）

2026-11-23 用户30项评审已登记到原17个Story／11个Feature（35条AC）。经「收缩一下，进入正式开发」「所有特性一起开发」授权，已并行实现十个Story：模型配置/检测/双协议选路（FEAT-014）、设置壳（FEAT-013）、CLI路由（FEAT-015）、首页贴底与短弹窗及项目图标（FEAT-001）、知识库（FEAT-008/009）、服务器（FEAT-016）、会话消息/工作台/续接与统计（FEAT-010/011/012/021）。`npx tsc --noEmit` exit 0、后端定向上百项测试通过、文档全量检查通过。**未验证：真实 Tauri 视觉、真实双协议上游、真实 SSH 分段耗时、第二轮发送根因、真实计量与后台 job 生命周期；不得据此称全部验收。**

[完整30项与归属](PRD/CR-068-界面评审差异与会话可用性补正.md)／[当前原型](UI/仿真原型UI.html)／[UI版本与覆盖](UI/文档/UI-CR068-界面评审差异与会话可用性.md)／[诊断与实现验证](Test/REPORT-CR068-界面评审诊断与设计验证.md)／[FEAT-014执行包](LLD/LLD-CR068-FEAT014-执行包.md)／[分特性工作包](LLD/LLD-CR068-分特性修复工作包.md)。

## CR-071：平台分层上下文与安全找回（2026-11-24）

唯一归属 FEAT-025，Story092/093。用户授权执行者完成需求设计、自评修订通过后直接开发；不含自动合并或发布。当前源码基线 `3661390`，完整历史／预算／摘要／恢复的义务清单见 [CR-071](PRD/CR-071-平台会话分层上下文与安全找回.md)、[施工方案](LLD/LLD-CR071-平台上下文压缩实现.md)、[数据](DB/DB-CR071-平台会话摘要与回放.md)、[UI状态](UI/文档/UI-CR071-长会话上下文设计.md)、[评审](Test/REVIEW-CR071-需求设计方案评审.md)、[测试](Test/TEST-CR071-平台上下文压缩验证.md)。本轮后端已实现、最终验证中，采用CR-071/LLD/DB-v2；原消息和CLI不变，真实用户库/收费上游未运行。结果见 [REPORT-CR071](Test/REPORT-CR071-执行与验证.md)，评审记录不代替实际验证，视觉验证受宿主拒绝仍未执行。

## CR-069：现行状态与历史设计基线

后端与 UI-v2 前端已合入 main（`0b39d40`），真实应用／视觉遗留仍待验收；平台长会话缺口转入 CR-071。下列原记录保留为2026-11-23建立时历史，不能据此认定当前“未实现／未授权”。

### CR-069 建立时记录（仅需求／设计，待确认）

用户 2026-11-23 指出「AI 侧栏／工作台都需要用户选择使用哪个 CLI，并且 CLI 不是所有协议都支持」，要求结合本项目出完整需求／设计／方案。本轮只做需求与设计：未改正式源码、依赖或运行配置。

**核心判断**：本项目模型、端点、密钥、Skill、知识与工具已由平台持有；真正的断点是普通对话仍被 CLI 绑定（`chat.rs:550`、`chat.rs:596-608`、`ChatPanel.tsx:823`）。因此新增平台会话通道 `runner=platform`，而不是再建网关或 CLI 认证管理。

方案要点：`session.runner` 默认 `cli`（旧行为不变）；平台双协议模型客户端；硬编码工具白名单作为唯一来源（三重上限＋每轮重读 `capability`）；`dispatch_work` 只创建 `queued` 记录，不含授权／领取／状态推进。

**建立时已知限制（历史记录）**：当时真实 worker 执行未接通（`execution.rs:1708-1710` 为 M0 模拟）；派发后任务停留 `queued`；UI 设计缺失，界面不得开发；52 条测试用例全部未执行。该段只描述 CR-069 建立时状态；当前受管 worker 已在 `execution_worker.rs` 中实现并由 `execution_worker_start/stop/status` 注册，现行状态以 CR-107/CR-125 分项报告为准。

[需求](PRD/CR-069-平台主代理运行时与受管执行接入.md)／[方案](LLD/LLD-CR069-平台主代理运行时实现.md)／[数据](DB/DB-CR069-会话运行通道与派发记录.md)／[测试设计](Test/TEST-CR069-平台主代理运行时验证.md)／[UI 准入](UI/文档/UI-CR069-平台主代理会话准入.md)／[Feature](Plan/Feature/FEAT-025-平台主代理运行时.md)／[STORY-089](Plan/Story/STORY-089-平台主代理会话与模型调用.md)／[STORY-090](Plan/Story/STORY-090-平台工具调用循环与自干边界.md)／[STORY-091](Plan/Story/STORY-091-主代理派发与受管执行接入.md)。

## UI-FEAT-004：同步批次（设计稿 v1，已接入只读）

2026-11-23 补任务页「同步」视图并接入：批次列表、目标对账、当前／提案两栏行级差异、冲突横幅；「重新对账」可用，「完成并发布基线」禁用。**1440 浅色／深色、390 窄屏与滚动条三帧已对照**，修复窄屏目标列表被压缩；真实 Tauri 数据、WebView2 与自动合并未验证。[设计稿](UI/sync-batches/index.html)／[版本与 hash](UI/文档/UI-FEAT-004-同步批次.md)／[接入验证](Test/REPORT-FEAT004-同步视图只读接入验证.md)

## UI-FEAT-019：任务执行状态（设计稿 v1，已接入只读）

2026-11-23 补任务页只读状态设计并接入：空态、批次／任务列表、任务详情与事件时间线、执行计划与授权、待审批与风险等级、旧 writer 阻塞、同步第三方冲突；`TasksPane` 读取 `execution_task_list`／`execution_event_list`／`execution_plan_task_status`／`execution_approval_pending`，控制操作仍不可用。**1440 浅色／深色、390 窄屏与滚动条三帧已对照**，已知差异为真实壳层、窄屏详情抽屉与事件描述换行；真实 Tauri 数据与 WebView2 表现未验证。[设计稿](UI/task-execution-status/index.html)／[版本与 hash](UI/文档/UI-FEAT-019-任务执行状态.md)／[接入验证](Test/REPORT-FEAT019-任务页只读接入验证.md)

## CR-047／FEAT-019：执行账本 M0、工作包义务与写入保护（已实现，待验收）

2026-11-23 用户「Office 先不做，其他的你完成一下」授权正式编码。已实现执行账本 M0：`execution_batch/task/step/attempt/dependency/event/checkpoint/work_package/work_package_story/obligation/obligation_mapping` 表、13 态状态机、活动任务唯一键、租约/fence CAS、依赖 gate、检查点与工作包确认门禁；`execution_*` 命令已注册，并新增 M0 调度循环 `dispatch_once`（依赖顺序、退避重试、重试耗尽，不 spawn CLI）。同时补双向同步最小安全底线：`read_requirement_doc` 返回 `documentHash`，`write_requirement_doc` 更新必须携带 `expectedDocumentHash`，缺失或过期拒绝覆盖；执行会话的 `featureId` 注入工作台 MCP，`write_requirement_doc` 拒绝跨 Feature 与无父项新建。**cargo test --lib 399 通过／0 失败／8 ignored，npm run build 通过**；真实环境 CLI 验证、UI 审批与能力验证、CLI 原生写入硬拦截、完整语义合并仍未实现（[验证记录](Test/REPORT-CR047-执行账本M0与写入保护验证.md)）。

[DB-FEAT-019](DB/DB-FEAT-019-任务执行数据设计.md)／[FEAT-019](Plan/Feature/FEAT-019-依赖调度与受管执行.md)／[STORY-068](Plan/Story/STORY-068-单特性执行会话与范围门禁.md)／[CR-047](PRD/CR-047-单特性执行与需求设计防遗漏.md)／[实现](../src-tauri/src/commands/execution.rs)／[阶段收口](Test/REPORT-STAGE-执行与同步M0收口.md)

## CR-032／FEAT-004：双向同步 M0（已实现，待验收）

2026-11-23 同批实现共同基线、同步批次与逐目标写入日志：`sync_baseline`／`sync_batch`／`sync_target_journal`，document/code 增量必须引用当前基线，recovery 禁止引用历史基线，第三方 hash 对账为冲突且不覆盖人工稿；批次状态机为 `prepared → applied_pending_reconcile → reconciled`，仅全部目标应用后才可发布新基线。`sync_target_write` 支持暂存内容在目标仍为 base 时条件写回，路径限制在项目根内。**sync 单测 14/14、全量 cargo test 395 通过／0 失败／8 ignored**；完整语义合并与逆向管线仍未实现（[验证记录](Test/REPORT-CR032-双向同步M0验证.md)）。

[DB-CR032](DB/DB-CR032-同步基线与语义追踪.md)／[FEAT-004](Plan/Feature/FEAT-004-设计评审与跨文档同步.md)／[CR-032](PRD/CR-032-需求设计与代码双向变更及高保真逆向.md)／[实现](../src-tauri/src/commands/sync.rs)

## CR-066：需求思维导图与阅读视图重构（已实现：正式软件，待验收）

用户 2026-11-23 三条指令＋追加要求：① 编码项目需求 Tab 的「愿景」改为 **Vision**，与下方 Epic／Feature／Story 对应；② 原思维导图「上面是导图、下面是内容」不是思维导图，要求**整块是标准思维导图**（Xmind／ProcessOn 式：愿景连史诗、史诗连特性、**有连线**、**有目录**、**点击节点在右侧出现悬浮框展示内容**），且**用户可在导图页直接添加史诗／特性／用户故事**；③ 左侧菜单已有「预览」和「思维导图」，**顶部不再重复**。追加：预览中移除左侧需求树（不同菜单各自独立），右侧目录树支持折叠子目录。实现：新增 `requirementMindmap.ts`（导图几何／连线／层级）与 `RequirementMindmapPane.tsx`（画布／目录／悬浮详情／页内新增／缩放折叠），`RequirementsReading.tsx` 改为三种阅读方式各自分离、预览按 Vision H2／Epic H3／Feature H4／Story H5 分级（目录因此具备真实父子层级）。**同日追加三点**：折叠控件移到连线连接处且默认隐藏、悬浮才显示（节点内只留新增下级／打开文档，不再与折叠图标冲突）；预览目录改为 **Vision→Epic→Feature→Story 四级需求菜单**，四类需求全量显示；**模型（项目 `docs/DB/` 设计文档）作为 Vision 下独立分支融入导图与预览**（虚线关联，不做 Story 第二父项）。**设计断言 34 项＋软件断言 38 项全部通过／npm run build 通过／UI-SCROLL-001 滚动条四帧通过／700px 窄屏详情回落通过**；真实 Tauri 端到端、深色主题软件截图与真实项目 Epic／模型归位显示未验证（[REPORT](Test/REPORT-CR066-需求思维导图与阅读视图验证.md)）。

[需求](PRD/CR-066-需求思维导图与阅读视图重构.md)／[UI 基线](UI/文档/UI-CR066-需求思维导图与阅读视图.md)／[实现方案](LLD/LLD-CR066-需求思维导图与阅读视图实现.md)／[Story](Plan/Story/STORY-010-需求树与详细文档预览.md#cr-066需求思维导图与阅读视图重构)／[Feature](Plan/Feature/FEAT-003-需求维护与交付验收.md)／[验证记录](Test/REPORT-CR066-需求思维导图与阅读视图验证.md)

## CR-065：会话历史状态标识与行操作（已实现，待验收）

用户 2026-11-22 要求会话历史列表不再写「已读/未读/当前」：选中只用背景高亮、无边框；运行中显示 loading，成功未读绿点、失败红点、待处理橘点，已读留空；移除新增会话入口与底部栏；「全部」改为「重置」；行 hover 出现「…」，菜单含复制会话 ID、分叉会话、置顶、重命名、删除，重命名在行内原位编辑、不弹框。已完成 [CR-065](PRD/CR-065-会话历史状态标识与行操作.md)、[STORY-084](Plan/Story/STORY-084-会话历史状态标识与行操作.md)、[UI-CR065-v1](UI/文档/UI-CR065-会话历史状态标识与行操作.md)（9 张设计截图 + 11 项断言）、[LLD-CR065](LLD/LLD-CR065-会话历史状态标识与行操作实现.md)（分叉/置顶命令与游标扩展）、[DB-CR065](DB/DB-CR065-会话置顶字段与索引.md)（pinnedAt 字段与索引重建）。**cargo 255 通过／npm run build 通过／隔离预览 11 项行为通过**；真实 Tauri 端到端、剪贴板内容与深色软件截图未验证（[REPORT](Test/REPORT-CR065-会话历史状态标识与行操作验证.md)）。
## CR-063：会话历史分批加载与全项目搜索（已实现：正式软件，待验收）

用户 2026-11-22 指出 AI 侧栏历史会话变多后加载会出问题，要求默认加载最近 N 条、滚到末尾有「继续加载」**文字按钮**、再加载 N 条，并新增「所有」以搜索当前项目全部会话。评估确认现状为一次全量查询＋全量传输＋全量 DOM，且 `@` 引用与发送校验依赖内存全量列表；用户选定每批 **20** 条、全项目搜索模式、仅搜标题，并授权需求/设计/方案 → 两轮评审 → 开发 → 测试 → 交付。实现：`chat_sessions_page` 游标分页（updatedAt+id）与标题 LIKE 搜索、三个作用域索引；前端 20 条/批、搜索行、「全部」回首页、当前会话钉住、加载/搜索中/失败重试、行删除确认；`@` 候选按需查询、发送校验改读会话元信息；窄屏全宽抽屉覆盖内联宽度。**cargo test 248 通过（CR-063 6 项）／npm run build 通过／隔离预览行为 9 项通过／滚动条四帧／390 全宽**；真实 Tauri 端到端、`@` 发送链路与深色软件截图未验证。

[需求](PRD/CR-063-会话历史分批加载与全项目搜索.md)／[UI 基线](UI/文档/UI-CR063-会话历史分批加载与全项目搜索.md)／[实现方案](LLD/LLD-CR063-会话历史分批加载与全项目搜索实现.md)／[数据](DB/DB-CR063-会话历史分页索引.md)／[Story](Plan/Story/STORY-082-会话历史分批加载与搜索.md)／[Feature](Plan/Feature/FEAT-011-会话历史与后台任务.md)／[验证记录](Test/REPORT-CR063-会话历史分批加载与搜索验证.md)
## CR-064：修正 grok CLI 适配器（已实现：正式软件，待验收）

用户指出 grok 支持 MCP 注入。实机核对 grok 1.0.77 后确认是**我方实现缺陷且更严重**：原 `--print --json` 是无效参数（报 `unexpected argument '--json'`），grok 会话此前**根本无法启动**；MCP 注入与思考档位均未实现；认证误用 `OPENAI_API_KEY`（grok 认 `XAI_API_KEY`）。已修正：`--output-format streaming-json` + stdin prompt、`--reasoning-effort`、MCP 注入、`XAI_API_KEY`。MCP 采用 `GROK_HOME` 按会话隔离目录（实测项目级配置因需文件夹信任会被静默忽略，已否决）。真机 `grok mcp doctor`：`✓ server started / ✓ handshake OK / ✓ 12 tools discovered`。`cargo test` 257 通过、`npm run build` 通过；grok `streaming-json` 事件结构对齐待真实账号验证。

[需求](PRD/CR-064-修正grok-CLI适配器.md)／[方案](LLD/LLD-CR064-修正grok-CLI适配器实现.md)／[Story](Plan/Story/STORY-083-修正grok-CLI适配器.md)

## CR-061：移除内置预置模型供应商（已实现：正式软件，待验收）

用户 2026-11-22 指令：「内置供应商移除，其他的先不要动」，追加「老用户不用管，用户自己会删除的」。取消首次启动写入本地的预置供应商「TierFlow（预置，需填密钥）」（`prov-tierflow-default`，anthropic 协议、两个端点、两个模型、不带密钥）；**老装库中遗留的预置行不做自动清理**，由用户在设置中自行删除（既有删除入口会连带清理其独占密钥），用户自己配置的供应商（含同名同协议）完整保留；冒烟链路由依赖预置改为自建供应商 `prov-smoke-tierflow`。内置 CLI SDK、内置示例项目与示例知识库均未改动。**cargo test 全量通过／npm run build 通过／进程级验证通过**（新装零供应商、遗留行原样保留、用户数据完好）；本机实际库仅含用户自建供应商，本次改动对其无影响。

[需求](PRD/CR-061-移除内置预置模型供应商.md)／[实现方案](LLD/LLD-CR061-移除内置预置模型供应商实现.md)／[Story](Plan/Story/STORY-081-移除内置预置模型供应商.md)

## CR-059：设置中心评审调整（r11，三个 Feature 均已实现，验证中待验收）

用户 2026-11-22 对设置中心逐项评审（附三张参考图），第二轮决策落定：**兜底实时跟随、权限文案统一（自动审核/完全访问）、AI 必须可以使用工具、知识库核查上游（npm 2.6.7 与 GitHub main 均无更新）**。按默认工作边界只更新需求与可操作设计稿：供应商拖动排序/协议联动端点/密钥协议下拉与模型卡片点选/移除 Gemini 与高级配置；获取模型只拉清单不阻塞能力字段、自动获取思考等级（供应商信号→本地 MIT 知识库）、默认跟随记忆；CLI 移除任务难度改任务模型路由（r5：单行折叠、标签样式统一、模型标签悬浮 × 删除而兜底不可删、兜底含思考等级）、权限中文挡位与 AI 侧栏一致、Grok 标志居中（2026-11-23 修正画布空白导致的偏左）、缓存先行快速加载；SDK 按图2重构、版本下拉最新 10 稳定版＋当前补入；Skill/MCP 文件夹添加与跨 agent 扫描导入（受管副本）、MCP 图3表单、Tools 树形按提供方分组。**18 场景浏览器断言通过、滚动条核心时间行为通过。2026-11-23 按用户「漏实现的需求你需要补实现」完成 FEAT-015（CLI/SDK）与 FEAT-013（能力管理）的正式软件实现，并修复 BUG-CR059-01（6 项内置工具真实注入，工具目录 13→19）；`tsc`／`vite build`／`cargo test --lib -- --test-threads=1`（329 通过）／映射断言通过，GUI 视觉、真实 registry 联网与真机审批闭环未验证**。BUG-CR059-01（内置 6 项工具未注入会话）修复方向已定案为真正注入：复用并行 CR-060 的 workbench MCP 通道扩展 6 工具（契约见 LLD-CR059-FEAT013，ssh-exec 保持审批门禁）；设计稿 r2 按目标态呈现并如实标「待实现」；r5 标签统一与悬浮 × 已更新设计稿并浏览器断言通过。CR-060 源码注释误标 CR-059 待集成修正。

[需求](PRD/CR-059-设置中心评审调整.md)／[UI 基线 v5](UI/文档/UI-CR059-设置中心评审调整.md)／[工具注入契约](LLD/LLD-CR059-FEAT013-能力管理与工具注入.md)／[模型配置与生图方案](LLD/LLD-CR059-FEAT014-模型配置与生图实现.md)／[设计验证](Test/REPORT-CR059-设置中心评审设计验证.md)／[STORY-076](Plan/Story/STORY-076-模型配置评审调整.md)／[STORY-077](Plan/Story/STORY-077-CLI与SDK管理评审调整.md)／[STORY-078](Plan/Story/STORY-078-能力管理评审调整.md)／[补实现验证](Test/REPORT-CR059-补实现验证.md)／[不一致清单](Test/REPORT-CR059-不一致清单.md)

## CR-060：AI 内置工作台工具集（已实现：正式软件，待验收）

用户 2026-11-22 指令：项目自身要提供一系列 MCP／tool 给 AI 使用（创建项目／史诗／特性／用户故事／知识库／服务器等配置），在 AI 侧栏一句话即可让 AI 在软件中完成操作；需求／设计／编码一体授权，按推荐方案执行。方案：应用自身以 `--app-mcp-stdio` 启动为内置 MCP stdio 服务器（服务名 `workbench`），复用既有派发层 MCP 注入通道（claude `--mcp-config`+`--allowedTools mcp__workbench`；codex `mcp_servers.workbench` TOML），与主应用共用同一 SQLite。提供 12 个 `workbench_*` 工具，全部复用 UI 命令的校验与存储逻辑；不暴露删除类、知识内容写入类与密钥配置类工具。设置-工具页新增 12 行内置工具与全局总闸（`aiTools.enabled`），AI 侧栏工具名按 UI-CR060 映射为中文。**cargo test 242 通过／npm run build 通过／MCP 进程级验证 14 项通过／映射一致性 5 项通过**；真实模型端到端演示（AC-10）待用户验收。

[需求](PRD/CR-060-AI内置工作台工具集.md)／[UI 基线](UI/文档/UI-CR060-AI侧栏工具调用呈现.md)／[实现方案](LLD/LLD-CR060-AI内置工作台工具集实现.md)／[Story](Plan/Story/STORY-079-AI内置工作台工具集.md)／[Feature](Plan/Feature/FEAT-023-AI内置工作台工具集.md)／[进程级验证脚本](../scripts/verify-ai-tools.mjs)／[UI 映射验证脚本](../scripts/verify-ai-tools-ui.mjs)

## CR-062：AI 侧栏子智能体只读详情（已实现，待验收）

用户 2026-11-22 要求复用 AI 侧栏查看子智能体：点开子智能体后侧栏直接显示其过程，顶部“n 子智能体／n 后台任务”换成面包屑「主会话 / 子任务名」，左侧历史图标换成返回图标；确认**只读**且面包屑第一级固定“主会话”，授权需求／设计／编码同批完成。实现：`ChatPanel` 视图栈隐藏主会话而不卸载（草稿/运行/滚动保留），新增只读 `SubagentPanel` 与顶部下拉行、消息卡片两个入口；后端按 `parent_tool_use_id` 上报子代理事件且不并入主会话正文、工具与用量。**`tsc --noEmit`／`npm run build`／`cargo check` 通过**；软件侧视觉对照、滚动动态证据与真实 CLI 子代理格式未验证，保持待验收。

[需求](PRD/CR-062-AI侧栏子智能体只读详情.md)／[UI 基线](UI/文档/UI-CR062-AI侧栏子智能体只读详情.md)／[实现方案](LLD/LLD-CR062-子智能体只读详情实现.md)／[Story](Plan/Story/STORY-080-子智能体只读详情.md)／[Feature](Plan/Feature/FEAT-012-子智能体进展与会话用量.md)／[验证记录](Test/REPORT-023-CR062子智能体只读详情验证.md)

## BUG-001：软件更新报「拉取更新清单失败」（2026-11-22 已修复，待发版验证）

用户报更新检查失败。实测本机直连 GitHub Release 清单在 302 跳到 `release-assets.githubusercontent.com` 时被连接重置（`http=000`），而后端只有单一直连地址、下载也只认清单 `url`／`mirrors`，没有加速兜底——即确实未配置加速。已改为「直连 + 10 个 GitHub 加速镜像」逐级候选（清单与安装包同规则），清单探测 6s／12s 超时 + 45s 总预算，下载加慢源判定（30s 内不足 512KiB 即切源）与 600s 单源兜底，并支持 `NESTCRAFT_UPDATE_PROXY`／系统代理环境变量。实网验证：清单取到 v0.0.2、坏源自动回退命中加速器、整包 23,085,056 字节下载后 SHA-256 与清单一致；`cargo test --lib` 11 通过、`cargo check --all-targets` 通过。**已安装的 0.0.2 仍是旧逻辑，需发布新版本后才能自更新**；GUI 端到端与安装版链路未验证。

[实现方案 §2.2.1](LLD/LLD-CR046-右上角软件更新入口实现.md)／[修复验证](Test/REPORT-CR046-右上角更新入口验证.md)／[需求变更记录](PRD/CR-046-右上角软件更新入口.md)

## CR-056：AI 侧栏全面重构（正式实现中）

用户 2026-11-21 要求基于现有参考实现全面重做 AI 侧栏，范围覆盖 `+`、目标/任务/步骤、`@`/`/` 输入、CLI/权限、用户/AI/多 Agent 消息身份和模型/思考档位。已建立 CR-056 需求、UI-CR056-v1 与 LLD-CR056，并先更新可查看的 `workbench-v4` AI 侧栏设计资源；正式软件已接入目标/任务状态、稳定子代理身份、权限模式选择和 Claude/Codex 参数映射，前端构建与 Rust `cargo check --offline` 通过。完整桌面视觉对照、真实审批通道和 Rust 测试链接阶段仍待收敛，详见后续验证记录。

[需求](PRD/CR-056-AI侧栏全面重构.md)／[UI 基线](UI/文档/UI-CR056-AI侧栏全面重构.md)／[实现方案](LLD/LLD-CR056-AI侧栏全面重构.md)

## RESEARCH-004：任务派发与子智能体闭环（r3方案独立评审通过，未编码）

2026-11-21按用户要求核对本项目代码，并研究固定版本t3code、同类工程及三篇论文。当前可复用CLI桥、普通会话续接和单Feature身份；受管runner／DAG／结果消费／验证交付仍未接通。建议沿既有CR-031的M0→M1→M2先交付单CLI真实闭环，再以同任务、同预算比较协作收益；不新增业务层级、不改变原AC或状态、不修改正式软件。

[完整研究、源码证据与外部来源](调研/RESEARCH-004-任务派发与子智能体闭环调研.md)／[调度方案摘要](LLD/LLD-FEAT-019-依赖调度与受管执行.md#9-2026-11-21调研后的实施优先级与效果验证建议)。用户追加“完善设计并开子智能体进行方案评审，直到通过”，已形成[闭环实施细化](LLD/LLD-R004-调度闭环实施细化.md)、[工作包／检查点数据](DB/DB-CR047-工作包义务与检查点.md)、[30组故障与效果评估设计](Test/TEST-R004-调度闭环故障与效果评估.md)，[两路独立评审](Test/REPORT-R004-调度闭环方案评审.md)经r1／r2修订后于r3均通过，A01～A09、B01～B06全部设计修订关闭。软件、真实CLI／OS、UI补稿及效果试验均未执行，原AC状态不变。

## CR-055：大规模编码与知识库性能（验证中，未整体验收）

**2026-11-23最后缓存修复也已集成：**批量fresh READ_DATA仍核即时DACL、持有实体/可信seal/全集/完整源proof与最终撤权fence，cold/forget有失效编号。两项缓存缺陷及可写mapping补证通过[独立终审](Test/REVIEW-CR055-缓存热路径终审.md)。正式总派生大组633.422→153.378MB，原件+派生901.858→421.815MB；最后三样本中文human33.432ms／AI731.513ms，构建改善很小且部分查询仍慢SQLite，真实负结果也列[完整报告](Test/REPORT-CR055-正式适配集成验证.md)。最终ROOT debug/release均341/0/8ignored、普通release构建和类型检查exit0，完整67MB原件/primary/只读网关probeexit0；**本批后端闭环完成待验收**，整个CR仍未验收。

**2026-11-23正式适配已集成，不再只是实验：**独立R1～R8及最后R4恢复增量PASS后，Tantivy0.26.0新代与SQLite任务/授权/定位/CAS接通；旧代保留可读与显式SQLite回退，可信seal、metadata最终复检、AI游标签发revision、安全目录实体GC阶段及不变文件零decode均有真实故障回归。当前ROOT完整测试/构建和同语料实测结果见[正式集成报告](Test/REPORT-CR055-正式适配集成验证.md)／[终审](Test/REVIEW-CR055-正式适配终审.md)／[持久协议](DB/DB-CR055-正式引擎持久协议.md)。未发布/操作私人库，不称GB/P95/16GiB/WebView/断电或整应用验收；下方数字保留为历史实验，不能套到当前受检版本。

最新引擎隔离对照：同67.216437MB原件，SQLite索引162.861056MB、Tantivy18.581377MB；同268.436250MB原件，639.496192MB、74.231189MB。两侧setup/校验/线程不同，不能把构建数写严格生产提速率；内存代价与高重复语料限制已列。独立审查结论“实验支持继续适配，不准立即生产”。原正式源码/Cargo/权限不变，仍以SQLite为默认；当前没有把整体Story/CR标完成。

[引擎实测与独立审查](Test/REPORT-CR055-检索引擎对照与独立审查.md)／[审后字节与查询样本复算](Test/cr055-engine-reviewed-summary.json)／[候选实验与后续适配门禁](LLD/LLD-CR055-FEAT008-引擎候选实验与适配门禁.md)。下一阶段须补tokenizer/Meta/单字Unicode、真实授权CAS取消与资源/旧代/迁移，不能只凭压缩与查询收益默认切换。


2026-11-22补记：用户授权继续优化并允许调整方案，要求真实单位。已完成相同完整文件集的受检before/after：67.216437MB原件构建阶段60.498→48.392秒，索引162.861056MB不变；268.436250MB原件245.014→208.835秒，索引639.496192MB不变。单文件补丁独立CLI复审通过，集成debug/release均216/0/2 ignored。**速度有改善，空间本批未减；不代表10GiB/GB/Tauri/16GiB性能验收。**旧“2倍批准线”和“理论下限”缺实证已撤回。

[完整数据与性能标准](Test/REPORT-CR055-完整配对优化与性能标准.md)／[原始数据](Test/cr055-paired-results.json)／[现行增量方案](LLD/LLD-CR055-FEAT008-配对优化.md)／[开源同场景与是否继续优化的取舍](调研/RESEARCH-005-大规模检索开源实现与性能取舍.md)。下面保留原开发与设计历史，不覆盖新测量。

2026-11-21 15:35用户明确“执行吧，进行开发”，并选择持续可搜的索引快照及GB单文件首期只读窗口/搜索/原件操作；暂停同库检索路线不采用。FEAT007/008/009由独立执行子智能体负责，受影响UI已先设计并登记后实施，正式测试和最终代码审查进行中，尚未完成性能验收。[现行v3协议](LLD/LLD-CR055-v3-执行授权与快照语义.md)／[实施与集成验证](Test/REPORT-CR055-正式实施与集成验证.md)。下段保留此前v2评审历史，不覆盖本次授权。

用户2026-11-21要求先方案再决定，后续要求落实并开子智能体评审。已保留原技术栈并细化3个Feature的5个工作包、16条AC草案、目录/快照/保存/取消协议、双路径FTS发布与资源账本。两位独立评审首轮不通过，经修订，需求验收二审及增量复核通过、架构三审通过，10项问题全部关闭。**仅需求／设计，未改正式软件、未压测；产品决定、可操作UI、编码授权和吞吐冻结门禁未通过**。GB旧源失效或影子构建期间任意旧源失效可能使同库全文暂不可用，是新增G-SEARCH待决，不能静默采用。

[需求与决策门禁](PRD/CR-055-大规模编码与知识库性能.md)／[主方案与预算](LLD/LLD-CR055-大规模编码与知识库性能方案.md)／[工作包与接口契约](LLD/LLD-CR055-工作包与接口契约.md)／[数据增量](DB/DB-CR055-性能目录与索引发布设计.md)／[测试设计](Test/TEST-CR055-性能基准与故障验收.md)／[独立评审记录](Test/REPORT-CR055-方案独立评审.md)。

## CR-054：项目会话中心工作台（正式软件已实现，验证中）

用户 2026-11-21 提出编码模式下的会话中心工作台：需求页签前新增工作台页签，左历史会话、中当前会话、右辅助栏（默认关闭，可预览文件/需求），并要求整个项目共用一套 AI 会话、历史全显、执行中会话跨页面不中断且不新建。主代理分析后拆分，用户回复「可以」；2026-11-22 追加「办公和编码可能都需要这个界面」并要求合并到主 UI 入口，现已并入唯一业务原型；同日用户逐条确认：**① 两类项目默认进入工作台；② 右栏由 AI 请求开栏（如验证 UI 预览、调用浏览器类工具，不需人工确认）或用户点击会话链接（需求/史诗/特性/文件/文件行）开栏定位；③ 工作台页签为纯图标「坐在电脑前的小人」、不显示文字；④ 左栏会话列表、会话框与输入区复用 AI 侧栏近期改版；⑤ 纯图标页签与文字页签视觉对齐**。新增 [FEAT-021](Plan/Feature/FEAT-021-会话中心工作台.md)（EPIC-001）与 [STORY-071](Plan/Story/STORY-071-工作台页签与三栏布局.md)～[STORY-073](Plan/Story/STORY-073-AI请求面板与工具可视化.md)。编码页签「工作台·需求·设计·任务·编码」、办公页签「工作台·文档·成果」，三栏（左栏历史、会话消息与步骤、输入区均复用 AI 侧栏现行结构与样式）＋默认关闭的只读辅助栏；会话与右侧 AI 栏同源、进入工作台收起 AI 栏避免双实例、切页签不新建不换会话；AI 可请求开栏且不需人工确认，用户关闭后同轮不重开；960 以下改覆盖式抽屉，滚动条按需显示。原型自检 **22/22 通过、0 JS 异常**，CR-036 回归前后同为 14/13 无新增失败，见 [设计验证报告](Test/REPORT-CR054-会话中心工作台设计验证.md)。**2026-11-23 已获编码授权并实现到正式软件**：`npm run build`（含 tsc）通过、`cargo test --offline --lib` 270/270 通过；界面实机验证因环境限制未执行，见 [正式实现验证](Test/REPORT-CR054-正式软件实现.md)。浏览器内核独立立项。

[需求](PRD/CR-054-会话中心工作台.md)／[Feature](Plan/Feature/FEAT-021-会话中心工作台.md)／[UI 版本与场景](UI/文档/UI-CR054-会话中心工作台.md)／[唯一原型](UI/仿真原型UI.html)／[独立评审稿](UI/session-workbench-design/index.html)／[自检脚本](Test/cr054-prototype-check.mjs)／[实现方案](LLD/LLD-CR054-会话中心工作台实现.md)／[正式实现验证](Test/REPORT-CR054-正式软件实现.md)。

## CR-053：CLI 命令工具（Shell）选择（已实现：正式软件，待验收）

用户 2026-11-21 问能否指定 CLI 使用本机 PowerShell 7 等命令工具，先确认「只调整需求和设计」（设计稿与 8 张渲染图、LLD 方案）；同日用户更正需求与设计并授权「对照进行开发和调整」＝正式编码授权（范围仅 CR-053 照 LLD 实现）。正式软件：`commands/shell.rs`（固定位置+PATH 探测、WindowsApps 排除、3 秒超时、保存服务端复核、`cli.shell.<cliId>` 存 `setting_default`）、`chat.rs` 启动前复检（失效阻止启动并提示改选「自动」）与注入（claude：`CLAUDE_CODE_USE_POWERSHELL_TOOL`／`CLAUDE_CODE_GIT_BASH_PATH`；codex 未实测不注入；grok 不提供保存入口）、`SettingsSdk.tsx` 命令工具分组（能力分层标注、aria-busy／role=alert、fieldset+原生 radio）。cargo test 82/82、`npm run build` exit 0、TAURI_SMOKE 冒烟 **106/106 通过**（含真实 claude+tierflow 对话、真实工具调用、失效路径阻止启动）；设计—软件成对截图 10 张。**待用户验收**；390 窄屏设置弹窗壳层布局为存量缺口（前序 pane-resize 引入），见报告偏离记录。

[设计稿](UI/cli-shell-design/index.html)／[需求](PRD/CR-053-CLI命令工具可选.md)／[设计说明与 hash](UI/文档/UI-CR053-CLI命令工具选择.md)／[方案](LLD/LLD-CR053-CLI命令工具选择实现.md)／[正式实现验证](Test/REPORT-CR053-正式软件实现.md)／[设计层验证](Test/REPORT-CR053-CLI命令工具设计验证.md)／[冒烟报告](Test/smoke-report-cr053.md)／[软件截图](Test/screenshots/cr053-sw/)／[唯一业务原型（未改）](UI/仿真原型UI.html)。

## CR-051：图标、色卡与头像（r2～r6已实施，待验收）

项目与知识库共用50图标，10整块无文字方形色卡；旧项目不批量改动。默认B头像，支持200KB图片、更换头像固定680×660弹窗、常驻取景框、拖动／缩放与实时预览、应用／取消／恢复默认／重新编辑现有头像。用户「调整吧，同意执行」授权编码，接手后修复头像预览、路径加载、锁重入与组合部分更新。

前端构建、桌面编译通过，Rust125/125，React生产预览13组检查通过；**原生WebView2启动错误0x8007139F，原生端到端未验证，待用户验收**。详情：[接手收尾报告](Test/REPORT-CR051-R6-接手收尾.md)／[设计基线](UI/文档/UI-CR051-内置图标与头像风格.md)／[STORY-069](Plan/Story/STORY-069-内置图标与用户头像风格.md)。历史r1证据保留于[原实现报告](Test/REPORT-CR051-正式软件实现.md)。

## CR-050：窗口页签条（方案 E 已确认，原型已实现）

用户指出只有「首页」一个页签时，40px 页签条全空且与白蓝语言冲突。五版候选后选定 **E（按需胶囊）**：仅首页时不渲染条带，打开对象后在内容区顶部出现 40px 页签条（首页 + 对象 + 「全部窗口」），侧栏仅在对象窗口隐藏。选中态按用户两次反馈最终定为**纯文字/图标高亮，无底色、无边框、无下划线**。**仿真原型已实现并自检通过，正式软件未改、未进入开发**；设计稿与原型同视口对照、900 宽 6 页签、1024 窄屏与深色均已验证，720 以下窄屏、下拉方向键与 CR-052 入口合并仍待做。

[方案说明与实现](UI/文档/UI-CR050-窗口页签条候选设计.md)／[五版对照与交互稿](UI/tab-redesign/index.html)／[设计稿 vs 原型](Test/screenshots/cr050-02-objects-design-vs-proto.png)／[验证记录](Test/REPORT-CR050-窗口页签条设计验证.md)／[唯一业务原型](UI/仿真原型UI.html)。

## CR-049：滚动条按需显示与AI必读规则（正式软件已实现，待验收）

滚动条仅在实际滚动时显示，停止700ms后隐藏，保留原生滚动与正文宽度。**UI-SCROLL-001已写入项目AGENTS开篇／§6.3.3**：任何UI开发必须读取规范，将适用场景列入工作包、子代理派发、恢复及动态验收；遗漏／未验证不算完成。复用STORY-064 AC-40～43／FEAT-001，不新增业务层级。2026-11-21 用户明确编码授权后实现到正式软件：共享 `src/components/scrollbar.ts` + `src/theme/base.css` 基准样式，UI-CR049-v1 原样采用；UI 冒烟 5/5 通过（静止隐藏、滚动显示、连续重置、嵌套隔离、textarea 保持），动态截图浅／深 × 1440/390 与设计成对对照一致；触控／键盘滚动／滑块拖动与 WebView2 内截图未验证，**待用户验收**，不承诺模型永久零遗漏或执行引擎已硬拦截。

[唯一原型](UI/仿真原型UI.html)／[需求](PRD/CR-049-滚动条仅在滚动时显示.md)／[开发必读规范](UI/文档/UI-CR049-滚动条按需显示.md)／[规则入口](../AGENTS.md#633-滚动条按需显示与显式识别ui-scroll-001强制)／[设计验证](Test/REPORT-CR049-滚动条设计验证.md)／[正式实现验证](Test/REPORT-CR049-正式软件实现.md)。

## CR-052：页签紧凑与溢出下拉（正式软件已实现，待验收）

2026-11-20 用户指出需求内部页签过高、信息过多，随后明确「页面不能出现横线滚动条，页签过多在末尾出现图标悬浮下拉，所有有页面的地方都是这个逻辑」。复用 [STORY-064 AC-44～47](Plan/Story/STORY-064-主界面按评审意见重构.md#cr-052页签紧凑与溢出下拉)／FEAT-001。设计 UI-CR052-v1（28px 单行紧凑、92–196px 宽、末尾 26px 下箭头「更多」悬浮下拉列出全部页签、选中页签恒可见、四条页签条共用同一规则）。2026-11-21 经用户编码授权实现到正式软件：共享 `src/components/tab-overflow.tsx`/`tab-overflow.css`，对象窗口／项目／需求内部／办公打开文件／编码文件五条页签条接入同一规则；UI 冒烟 5/5 通过，动态序列浅／深 × 1440/390 与设计成对对照一致；390 视口无设计基线成对图，**待用户验收**。

[需求](PRD/CR-052-页签紧凑与溢出下拉.md)／[UI规范](UI/文档/UI-CR052-页签紧凑与溢出下拉.md)／[原型方案](LLD/LLD-FEAT-001-仿真原型.md#cr-052页签紧凑与溢出下拉仅当前原型)／[设计验证](Test/REPORT-CR052-页签设计验证.md)／[正式实现验证](Test/REPORT-CR052-正式软件实现.md)／[唯一原型（未改）](UI/仿真原型UI.html)。


## 0.0.1 发布：Windows x64 免安装 exe（GitHub Actions）

2026-11-20 用户要求版本调整为 0.0.1、发布到 GitHub、经 CI 检测并触发构建，现阶段只触发 win amd64 免安装 exe。三处版本号（`package.json`／`tauri.conf.json`／`Cargo.toml`）统一为 0.0.1；新增 [CI](../.github/workflows/ci.yml)（push／PR：前端类型检查与构建、`cargo check --all-targets`、`cargo test --lib`）与 [Windows 免安装发布](../.github/workflows/release-windows.yml)（手动或 `v*` 标签：`npx tauri build --no-bundle --target x86_64-pc-windows-msvc` 构建单文件 exe，发布包写入 `portable.marker`，生成 `nestcraft-win64.json` 更新清单并创建 Release；当前不构建安装包）。更新清单格式沿用 [LLD-CR046](LLD/LLD-CR046-右上角软件更新入口实现.md#22-更新源与清单)。

**实际结果（2026-11-20）**：已发布 [Release v0.0.1](https://github.com/GaoHu1997/NestCraft/releases/tag/v0.0.1)：`NestCraft_0.0.1_x64_portable.exe`（19,922,944 字节）、含 `NestCraft.exe`／`portable.marker` 的 zip、`.sha256`、`nestcraft-win64.json`。实测 `releases/latest/download/nestcraft-win64.json` 可读，按清单下载 exe 的 SHA-256 与清单一致（`25f48998…`），exe 版本信息 0.0.1，启动后窗口「栖造 NestCraft」正常。CI 最终在 [run 44770443847](https://github.com/GaoHu1997/NestCraft/actions/runs/44770443847)（`a6fed11`）全绿；期间三次修复：`adebbf3` 修 `package-lock.json` 中 tauri 平台包空条目（npm ci 报 `Invalid Version`）、`b6a1ce6` 修 runner `%TEMP%` 短名导致的夹具路径校验、`a6fed11` 让「父目录替换」用例兼容未阻止 rename 且复用 `creation_time` 的 runner 卷。**已知验证缺口**：该 runner 卷上「父目录被替换后拒绝」断言只记录日志、不判失败（符号链接替换断言仍生效）；安装包、代码签名与真实自更新链路仍未验证。

## CR-048：文档自动保存与所见即所得（仅设计）

本轮只修需求与可操作原型：代码及可编辑文档取消日常保存按钮，Markdown直接在排版内输入并自动保存；知识库保留只读阅读防误改／排版编辑双视图，不是源码恢复。编码、需求正文、设计、知识及办公均登记；13条增量AC复用6个Story，未新增业务层级。正式软件未在本轮修改，磁盘持久化与完整格式兼容不以原型操作冒充。

[当前原型](UI/仿真原型UI.html)／[需求](PRD/CR-048-文档自动保存与预览内编辑.md)／[UI-CR048-v2](UI/文档/UI-CR048-文档自动保存与预览内编辑.md)／[保存契约](LLD/LLD-CR048-文档编辑与保存契约.md)／[实际设计验证](Test/REPORT-CR048-文档编辑设计验证.md)。设计待用户评审，无正式编码授权。


## CR-047：单特性执行（会话侧已实现，其余待续）

本轮沿用既有“按特性派发”入口，把原则落到执行会话身份：会话创建绑定唯一Feature（校验项目、类型、父Epic），绑定后更新接口不可改；发送前复检Feature源hash，源变化拒绝发送；普通聊天保持不绑定。UI-CR047-v1原型已制作并实际检查，软件在隔离预览同步创建执行会话并在header/历史显示归属。

[cargo test --offline --lib 62/62]（含Feature正向/负向与增量迁移）、npm run build通过。**仍未实现**：工作包义务清单、跨Feature子代理硬拦截、限定集成、外部检查点，STORY-068 AC02/04/05/06与054/055/059增量未通过；真实Tauri数据目录、真实发送及完整视觉未验证，不记用户验收。[需求](PRD/CR-047-单特性执行与需求设计防遗漏.md)／[方案](LLD/LLD-CR047-单特性工作包与覆盖门禁.md)／[UI](UI/文档/UI-CR047-单特性执行会话与范围提示.md)／[测试设计](Test/TEST-CR047-单特性与防遗漏门禁.md)／[研究](Test/REPORT-CR047-防遗漏根因与研究.md)。

## CR-046：右上角软件更新入口（源码已实现、待验收）

2026-11-20用户要求有更新时出现「更新」、下载完成后出现「重启」，参考已有桌面自更新实践，注意安装版与免安装版，当前只要右上角入口，并明确先需求／设计再改代码。复用 [STORY-064](Plan/Story/STORY-064-主界面按评审意见重构.md#cr-046右上角软件更新入口)／唯一父项 FEAT-001，新增AC-35～39、5条AC，不新建Story／Feature／Epic。**需求、UI-CR046-v1.2 五态设计（含浅深、1440／1100／390截图）与LLD已建立，软件随后实现**：2026-11-20 追加调整——删除顶栏搜索框（保留 Ctrl+K）、更新入口移至主题按钮左侧：后端 `src-tauri/src/updater.rs` 与 5 个命令，前端 `src/modules/update/`；`cargo test --offline --lib` 59 passed、`npm run build` 通过，五态、深色、1100 与 390 软件截图已与设计对照（色值令牌一致）。**真实升级链路（更新源联调、下载与 SHA-256 失败回退、免安装替换、安装版 `/S`／UAC）未验证**，故为待验收，不记AC通过；Q-046-02（安装器界面接受度）与Q-046-03（免安装构建脚本本轮不做）仍开放。[范围与边界](PRD/CR-046-右上角软件更新入口.md)／[UI与资源登记](UI/文档/UI-CR046-右上角更新入口.md)／[方案与命令契约](LLD/LLD-CR046-右上角软件更新入口实现.md)／[设计资源索引](UI/文档/设计资源索引.html#cr046)／[验证记录](Test/REPORT-CR046-右上角更新入口验证.md)。

## CR-045：文档工作区与可调侧栏（源码已实现、验证中）

2026-11-20用户六项明确要求「先改需求/设计再改代码，最后验证代码和设计」：三配置浮层贴各自按钮、四页极窄轨道、默认愿景与内部文档Tab／贯通阅读、全文预览／导图、编码MD默认阅读、知识无新建模态的文件管理与真实格式边界、全类内容左右栏可调。本轮复用7个Story及原父项，新增27条AC，不新增Story／Epic；[父项、编号与状态表](需求汇总.md#cr-045文档工作区与可调侧栏)。STORY-034唯一父项为FEAT-007，知识原件与阅读分别仍属FEAT-008／009。

[范围与保护](PRD/CR-045-文档工作区与可调侧栏.md)／[UI-CR045-v1.1](UI/文档/UI-CR045-文档工作区与可调栏.md)／[方案](LLD/LLD-CR045-文档工作区与侧栏实现.md)／[设计资源登记](UI/文档/设计资源索引.html#cr045)。**已先制作设计、三审3:0、登记17资源，再实现正式源码；当前验证中、待技术验证收敛，未用户验收。** SC05轨道设计失败后先修复、复验并登记v1.1才编码，其他场景继承v1、initial指纹保历史。各Story已登记需求阅读／源清单、CodeArea、知识Reader／受限文件接口、chat浮层及共享pane-resize／App的实际位置。`npm run build`（含类型检查）及`cargo test --offline --lib` 50/50通过（14既有warning）；有限AI软件GUI通过三浮层gap6／clamp、CLI切换／外点／模型Escape／provider筛选，其他GUI集成进行中，保存竞争修复／最终回归待收敛。完整视觉因provider不支持图像输入未验证，nativepicker未验证；新增AC不记全部通过，实际结果以[REPORT-CR045](Test/REPORT-CR045-文档工作区与侧栏验证.md)为准。本任务仅文档收尾、不改软件／原型脚本／配置、不运行软件。旧需求整宽单树／阅读模态转历史，原确认与验收保留；Office原生读写、CR-030解析／FTS5、模型分支接口及Task／Run核心不计本轮通过。

此前文档阶段静态核验（2026-11-20，保留历史）：17个指定文件的1063条本地引用、27条新增AC连续性／唯一性及7组Story—Feature双向链接通过；`git diff --check`通过。全量`design-docs-check.mjs`检出范围外STORY-062引用的`docs/Test/REPORT-062-正式软件实现.md`缺失，本任务不改该Story或新建报告，交主代理收敛；层级输出仍为1愿景／8 Epic／20 Feature／67 Story、95条父子关系。以上仅静态文档结果，不代表设计交互或软件验证通过。

本次最终回归补记：保存竞争修复初次53条中49通过、4失败；修正独占打开的读写标记后，全量53/53、知识19/19、前端构建及桌面编译通过。正常保存与三个外部竞争用例均有隔离证据；日志和未验证边界以REPORT-CR045为准。已撤销STORY-062对未生成报告的链接，改指现有实际验证记录，没有伪造补建报告；最新全量文档检查通过（248文档、3794链接、95父子关系）。原失败记录保留历史。

并行变更提示：最后一次全量文档复跑新增CR-046后为249文档／3805引用，因CR-046方案／UI／报告文件未齐及父项链接错误失败；CR-045未接管该并行任务、未覆盖其文件。上述248文档通过是较早批次，不代表目前全仓检查通过；最新日志见REPORT-CR045。

本次文档收尾核验（2026-11-20）：既有`node --check docs/Test/design-docs-check.mjs`通过；全量文档检查实跑失败，248份Markdown／3794条本地引用／95条父子关系，仅检出上述REPORT-062缺失，保留范围外边界、不创建空证据。指定17文件空白检查通过；当前摘要统一验证中，历史AC／确认及阶段进展保留，软件实际验证仍以REPORT-CR045为准。

## CR-044：窗口融合、图标规范与详情 Tab（设计先行）

用户明确要求先调整需求／原型再代码：透明无框界面Logo、独立有底系统图标、平台仅替换不合适的现有图标；整套样例只存放于 [UI规范资料](UI/文档/UI-ICON-001-图标样例.html)，不提供平台或业务原型的图库入口／展示弹窗。用户已纠正此前误加范围，相关展示代码已移除；透明Logo、官方CLI图形及导航／窗口调整保留；尺寸／颜色／分割线／对齐、管理列表不新开Tab、详情隐藏全局菜单且首页最左、同对象唯一。采用用户首选导航，不混用第二套窄图标轨道。三份独立评审3:0接受，附状态／关闭／原生权限／资产来源条件。[CR-044需求](PRD/CR-044-窗口融合图标与Tab导航.md)／[UI-CR044](UI/文档/UI-CR044-窗口图标与导航规范.md)／[平台图标基准](UI/文档/UI-ICON-001-平台图标与组件基准.md)；复用STORY-061／064新增9条AC。已先更新并实际打开原型、锁定32项设计资源，再让软件采用；导航、透明UI品牌、系统有底图标和公共113图标／官方CLI图形已落地，类型与构建通过，Rust32条回归通过。实际结果见 [REPORT-CR044](Test/REPORT-CR044-窗口图标与导航调整.md)，仍待用户验收，原生窗口／完整视觉测试边界明确保留。

## 2026-11-20：全量设计对齐复核（BUG-013）

用户指出新品牌与 AI 侧栏未按稿，并扩大检查到全部页面。实际核对确认正式软件仍有旧壳、旧输入区及缺失行为。下文此前“已实现／通过”汇总**不代表现行设计全量验收**；过宽结论已撤回，权威差异与重新验证见 [REPORT-BUG013](Test/REPORT-BUG013-全量设计对齐.md)，实施方案见 [LLD-FEAT-002 §0](LLD/LLD-FEAT-002-Tauri正式实现方案.md)，锁定资源见 [本次设计基线](Test/bug013-design-baseline.json)。现行可视原型26项资源保持未改；本轮各模块修复已写入，TypeScript／前端构建通过、Rust21条单测通过，更新桌面窗口已启动为「栖造 NestCraft」。这是部分修复交付，原生窗口、Task／Run、Office往返、知识多格式索引等仍未实现；完整视觉验收未通过，不能称全软件一致。

## CR-043：办公文件树、统一AI与业务样例（设计已实现到正式软件）

用户要求办公项目左侧为可新建文件夹的树，右侧完全复用编码AI，整体风格一致并填充业务仿真内容。本批编号固定为CR-043，避开并行CR-041需求评审与CR-042公共AI调整。复用FEAT-006，STORY-065新增4条、STORY-066新增3条AC，不新建业务层级。

[唯一原型](UI/仿真原型UI.html) → 项目管理 → 办公 → 市场研究资料／品牌与官网。左侧多级树可创建目录和文件；右侧为同一公共AI渲染器与当前交互控件，数据按项目＋会话隔离；报告、台账、汇报与会话同源合成。[需求](PRD/CR-043-办公文件树与统一AI侧栏.md)／[UI设计](UI/文档/UI-CR043-办公文件树与统一侧栏.md)／[设计验证](Test/REPORT-CR043-办公文件树与统一侧栏.md)。2026-11-20 用户明确编码授权后，正式软件已实现（内存树/查看器/统一侧栏/预置样例，边界见 [LLD-FEAT-006 §6bis](LLD/LLD-FEAT-006-办公项目文档协作.md)），软件侧验证见 [REPORT-CR043-正式软件实现](Test/REPORT-CR043-正式软件实现.md)；待用户验收。


## CR-041：需求评审与闭环补正（仅文档）

[评审清单、7项补正与待决](PRD/CR-041-需求评审与闭环补正.md)／[本次验证](Test/REPORT-CR041-需求评审闭环验证.md)：补齐子返工身份、分类型审查、答复并发与消息补读、等待超期聚合、派发去重、双向同步准入、无模型办公创建，并修层级／链接／旧状态。未改正式软件或可视原型，新增回归仅编制；原11/11等历史结果不覆盖本次新边界。

现行层级以源文档为准：1愿景、8 Epic、20 Feature、67 Story。父删除规则、跨Story协调展示等待决与并行CR-040编号问题见评审清单；不把文档修订说成功能已完成或用户已验收。

## CR-042：AI 侧栏交互细节调整（设计已实现到正式软件）

**按用户 5 项要求收敛 AI 侧栏交互**：顶部子智能体／后台任务改为按钮下方下拉悬浮框；历史会话改为覆盖在侧栏左侧的浮层（不挤占布局、点击外部收起），删除右侧重复历史图标并重做图标；模型列表末尾依次显示上下文大小／视觉／思考并过滤生图模型；会话统计／Token／上下文移到输入框下方，弹层右对齐各自控件并贴住；分步骤执行显示与消息区等宽的折叠框，区分执行中／已完成／未开始／失败。复用 FEAT-010／011／012／014 与 STORY-021／022／024／062，新增 9 条 AC。

[打开唯一原型](UI/仿真原型UI.html) → 预约服务 → AI 侧栏。[需求与边界](PRD/CR-042-AI侧栏交互细节调整.md)／[UI-CR042-v1](UI/文档/UI-CR042-AI侧栏交互细节.md)／[测试](Test/TEST-CR042-AI侧栏交互细节验证.md)／[实际验证](Test/REPORT-CR042-AI侧栏交互细节验证.md)：21/21 通过、22 张截图、0 JS 异常、CR-036 回归 27/27（设计资源）。2026-11-20 用户明确编码授权后，五项调整已实现到正式软件（[UI-CR042 §6 实现注记](UI/文档/UI-CR042-AI侧栏交互细节.md)），软件侧验证见 [REPORT-CR042-正式软件实现](Test/REPORT-CR042-正式软件实现.md)；待用户验收。

## CR-039：任务页派发树（仅设计）

**任务页改为「一次派发一棵树」**：根是协调者（大管家）那一次派发，二级是它调用的各 CLI 工作代理，一眼看清谁派的、调了哪些 CLI、各自做了什么。复用 FEAT-018／[STORY-039](Plan/Story/STORY-039-项目任务工作区与追溯.md#cr-039-派发树视图) AC-09～12。

根节点显示派发目标与协调者职责，下方「本次派发的子任务」逐项列出 CLI、任务、状态与进度，可点进子任务；子任务详情有「所属派发」面包屑可返回。支持折叠、展开全部／收起子项；单层派发保留为只有根的树。

[打开唯一原型](UI/仿真原型UI.html) → 预约服务 → 任务。[需求与边界](PRD/CR-039-任务页派发树与协调视图.md)／[UI-CR039-v1](UI/文档/UI-CR039-任务派发树设计.md)／[测试](Test/TEST-CR039-任务派发树验证.md)／[实际验证](Test/REPORT-CR039-任务派发树验证.md)：11/11 通过、6 张截图、CR-036 回归 27/27。只改设计资源，正式软件未修改／运行／构建；问答与决策标记、三层树未做，视觉待评审。

## CR-038：办公类型项目的文档协作（仅需求／设计）

**用户明确只调整“项目类型为办公”的项目内部**，不新增全局办公模式，不改变Code项目。办公入口直接进入文档／成果：资料阅读与分格式编辑、项目内AI解读／生成、来源定位、逐项审阅、防覆盖保存、版本与导出检查。复用EPIC-003／FEAT-006，新增STORY-065～067／16条AC。

[打开唯一原型](UI/仿真原型UI.html) → 项目管理 → 办公 → 市场研究资料（PRJ-1018）／品牌与官网（PRJ-1009）。[完整需求](PRD/CR-038-办公类型项目文档协作.md)／[UI版本与场景](UI/文档/UI-CR038-办公项目文档协作.md)／[方案](LLD/LLD-FEAT-006-办公项目文档协作.md)／[数据](DB/DB-FEAT-006-办公文件与提案版本.md)／[实际报告](Test/REPORT-CR038-办公项目设计验证.md)。设计待评审；原型只用合成数据，Office导出无引擎不假下载。本批不修改正式软件、不安装依赖、不调用真实模型，不代表格式保真或软件视觉验收通过。

## CR-037：主代理协调与答疑（侧栏续接已实现；受管协调仍为设计）

大管家转发 A 的候选产物引用。B 发现问题时附证据，runner 找到产出者并在兼容的原 CLI 会话里返工。**普通 AI 侧栏原生续接已于 2026-11-21 按 [STORY-032 AC-05～06](Plan/Story/STORY-032-AI会话正式实现.md#cr-037-普通侧栏原生续接) 实现**：绑定 CAS / 稳定线程存储 / 断点卡与阻塞横幅 / fresh 确认，真实 claude·codex 续接实测通过，见 [实现报告](Test/REPORT-CR037-侧栏原生续接实现.md) 与 [三态设计稿](UI/chat-resume-design/index.html)；grok 登记不支持（其适配器对真实 CLI 的既有缺陷一并登记）。受管派发／答疑／返工（STORY-046 AC-09～12、STORY-042 AC-11～12）因 runner 引擎不存在仍为设计阻塞。

协调者派发子工作须经范围／能力／预算／写冲突校验；工作代理遇阻提问，协调者依据已确认资料答复技术问题，涉及需求、验收标准、权限、成本时转用户决定；候选产物由验证流程按证据判定技术交付，定向返工受预算限制并触发失效重验。**业务验收归使用者或事前授权的客观规则**。消息与决策持久化，支持补读去重与续行，协调者离线或决策超期最终明确阻塞。

[需求与边界](PRD/CR-037-主代理协调与答疑.md)／[协作契约](LLD/LLD-CR037-主代理协作契约.md)／[消息与决策数据](DB/DB-CR037-协作消息与决策记录.md)／[测试映射](Test/TEST-CR037-主代理协调与答疑.md)／[UI覆盖与准入](UI/文档/UI-CR037-协作场景覆盖.md)／[本批核验](Test/REPORT-CR037-协作需求与设计核验.md)／[侧栏续接实现与验证](Test/REPORT-CR037-侧栏原生续接实现.md)。侧栏续接部分已实现并验证（待用户验收）；受管协调部分只需求／设计，未实现。

## CR-036：主界面按评审意见重构（仅设计）

**按用户 16 页 PDF 修改意见重做唯一仿真原型**：新增默认「工作台」；项目改卡片＋目录选择；需求树整宽＋行尾菜单＋固定尺寸弹窗；设计左中右一体；任务行首 CLI 标识；编码三栏＋Git 面板；AI 侧栏可拖拽、无标题、历史栏、`@`/`/` 浮层、CLI／权限／模型选择、会话统计；知识库多格式树与授权多选；服务器满高三栏；设置固定 1040×700 弹窗（模型多密钥多端点、SDK 与 CLI 双 tab、能力添加导入）。"所有操作都要实现"：按钮均产生状态变化或打开可提交弹窗。复用 FEAT-001／EPIC-001，新增 [STORY-064](Plan/Story/STORY-064-主界面按评审意见重构.md) 共 25 条 AC（v2：页签置顶与单面一体化；v3：模型卡片内联、账户合并；v4：获取模型/自动配置、SDK 卡片、嵌套弹窗、密钥悬停操作、AI 弹层固定）。

[打开唯一原型](UI/仿真原型UI.html) → 工作台／项目／知识库／服务器／设置。[需求与意见对照](PRD/CR-036-主界面按评审意见重构.md)／[UI-CR036-v4](UI/文档/UI-CR036-主界面重构设计.md)／[实际验证](Test/REPORT-CR036-主界面按意见重构验证.md)：离线浏览器 27/27 通过、33 张截图、0 JS 异常。CR-035 的设计与验证保留为历史；正式软件未修改／运行／构建，真实 SSH／CLI／Git／模型未接入，视觉待用户评审。

## CR-035：主界面重构与仿真样例补全（仅设计，已由 CR-036 按意见继续）

**按用户「UI 重做、样例数据要全、要仿真」的指令，以 CR-014 白蓝研发管理参考风重构唯一仿真原型**：固定管理首页＋独立窗口；项目需求／设计／任务／编码、知识库三栏、服务器终端与设置七类、AI 侧栏全部可操作；4 个项目、11+4+3+2 条需求、7 条运行、12 篇知识文档等夹具跨页自洽。复用 FEAT-001／EPIC-001，新增 [STORY-063](Plan/Story/STORY-063-主界面视觉重构与仿真样例补全.md) 共 10 条 AC。

[打开唯一原型](UI/仿真原型UI.html) → 项目管理 → 打开项目／知识库／服务器／设置。[需求与边界](PRD/CR-035-主界面重构与仿真样例补全.md)／[UI-CR035-v1](UI/文档/UI-CR035-主界面重构设计.md)／[实际验证](Test/REPORT-CR035-主界面重构验证.md)：离线浏览器 18/18 通过、19 张截图、无 JS 异常。旧 `task-workbench/` 原位保留为历史资源；正式软件未修改／运行／构建，真实 CLI／SSH／Git／模型未接入，视觉待用户评审。

## CR-033：固定管理首页与独立窗口导航（仅设计）

**管理首页固定；项目／知识库／服务器在独立窗口打开；同一对象再次打开只聚焦原窗口并保留页签、笔记、主机与草稿；详情不再需要返回按钮。** 复用 FEAT-001／EPIC-001，新增 [STORY-061](Plan/Story/STORY-061-固定首页与独立窗口导航.md) 共8条AC。

[打开唯一原型](UI/仿真原型UI.html) → 管理首页 → 打开项目／知识库／服务器。[需求与边界](PRD/CR-033-固定首页与独立窗口导航.md)／[UI-CR033-v1](UI/文档/UI-CR033-固定首页与独立窗口.md)／[窗口与状态隔离方案](LLD/LLD-CR033-窗口导航与状态隔离.md)／[本批验证](Test/REPORT-021-固定首页与独立窗口设计验证.md)。仅需求／可操作设计与验证，正式软件未修改／运行／构建；系统级多窗口、真实后台任务与同仓库并发未实现。CR-021 返回导航由 [STORY-051](Plan/Story/STORY-051-管理页与详情工作区导航设计.md#cr-033-替代说明) 历史保留。

## CR-032：文档与代码双向变更及高保真逆向（仅需求／方案）

**[完整需求与恢复精度边界](PRD/CR-032-需求设计与代码双向变更及高保真逆向.md)**：手工修改Epic／Feature／Story、PRD、方案、数据库设计均应能形成代码变更；代码变化应能局部逆向回填。用户2026-11-19 18:26确认恢复端“只有代码”，目标是层级／规则／AC／设计语义一致；测试、独立schema、语义包、归档、历史和缓存排除，不向源码隐藏原文／追踪信息。此前增强模式建议撤下，量化门槛待试测；不能保证唯一反推出未编码的原意图。

[技术方案与实施包](LLD/LLD-CR032-双向变更与高保真逆向.md)／[同步基线与追踪数据](DB/DB-CR032-同步基线与语义追踪.md)／[13条AC和需求汇总](需求汇总.md#cr-032文档与代码双向变更及高保真逆向)／[往返盲测设计](Test/TEST-CR032-双向变更与逆向保真验证.md)／[UI覆盖缺口](UI/文档/UI-CR032-双向变更与还原场景覆盖.md)／[实际文档核验](Test/REPORT-CR032-双向变更与逆向设计核验.md)。只复用STORY-017/018/019原归属，无新平台。纯源码和语义目标已确认，新正式能力未实现，UI新状态缺可视版本，软件／逆向精度测试未执行。本批不修改正式源码、配置、依赖、可视原型或真实库，不删除任何过程文件；需求设计确认不授权代码执行。

## CR-030：本地知识索引与按需引用（P0 已实现，待用户验收）

**[原件仍存本地文件，确定性解析＋SQLite FTS5派生索引，AI按授权读取有界片段](PRD/CR-030-本地知识索引与按需引用.md)**。复用既有EPIC-005／FEAT-008/009与STORY-009/014/036，不新增授权源或新任务层级。无云服务、模型、OCR、向量库或额外用户安装。**CR-030-D1 P0 已按用户 2026-11-21 编码授权实现（技术验证通过、待用户验收）**：md/markdown/txt/log/text/json/csv 切片正文检索＋其它格式 metadata-only（文件名/路径可搜），检索只查派生索引不读原件（IPC 冒烟三断言「AI 走派生、人读走原件」通过），gateway_read 有界片段+游标，chat 注入同轮去重，惰性回填实测 120 文件 813ms。逐格式解析器（Office/PDF 文本层/导图）、向量、每轮累计预算、监控等仍未实施。

- [完整范围与状态](PRD/PRD-001-个人Agent界面需求.md#cr-030本地知识索引与按需引用)／[STORY-036原件解析与索引（含 AC-18-EXT 格式集合变更）](Plan/Story/STORY-036-知识库正式实现.md#cr-030本地知识索引与按需引用)／[STORY-009检索与权限](Plan/Story/STORY-009-知识库项目授权与AI检索.md#cr-030本地知识索引与按需引用)／[STORY-014定位与状态](Plan/Story/STORY-014-服务器列表与知识库三栏阅读.md#cr-030本地知识索引与按需引用)。
- [LLD索引／检索协议（§11 P0 实现记录）](LLD/LLD-FEAT-008-本地知识索引与按需检索.md)／[DB原件、切片和FTS（§8 落地记录）](DB/DB-FEAT-008-知识原件切片与全文索引.md)／[TEST-CR030](Test/TEST-CR030-本地知识索引闭环验证.md)／[P0 实现报告](Test/REPORT-CR030-D1-切片与全文索引实现.md)／[IPC 冒烟报告](Test/smoke-report-cr030-d1.md)／[实际设计验证](Test/REPORT-CR030-知识索引设计验证.md)。
- [同一原型中的UI-CR030-v1](UI/仿真原型UI.html)／[UI规范](UI/文档/UI-CR030-知识索引与按需引用.md)。P0 未新增可见界面状态（前端零改动）；完整视觉对照与真实库 GUI 手验未执行。

## CR-029：Code需求全量预览与思维导图（仅设计）

[打开唯一原型](UI/仿真原型UI.html) → Code项目需求 → **预览／思维导图**：全量分级正文不受折叠、选择或派发资格影响；五类节点可点选，右主区阅读全文／模型全字段，AI保留。需求正文／模型关系为明确合成评审夹具与同源状态字段，真实AC正文缺项标待补充，不冒充实际项目MD。

[需求范围](PRD/CR-029-需求全量预览与思维导图.md)／[STORY-010新增AC-11～17](Plan/Story/STORY-010-需求树与详细文档预览.md#cr-029全量分级预览与思维导图)／[UI版本与场景](UI/文档/UI-CR029-需求预览与思维导图.md)／[方案](LLD/LLD-CR029-需求阅读投影.md)／[设计验证](Test/REPORT-020-需求预览与思维导图设计验证.md)。本批只需求、可操作设计与验证，正式软件未修改／运行／构建，视觉待评审；多项目顶部标签仅给调研结论，不新增对应功能或编码授权。

## CR-031：受管执行可靠性（需求细化＋可执行方案）

**[先读完整分类与实施分解](PRD/CR-031-受管执行可靠性需求与实施分解.md)**：r2依据需求设计审查修订，保留7个Story/14条AC编号，补12条回归场景。明确普通sessionTurn完整身份、同Task子共享父Attempt/独立代次、暂停保activeKey、真实G-PLAN前置、M1宿主MCP→Tauri人工审批及静止/投递分离。按M0契约fake→M1单CLI/单Story/单writer→M2子并行/多CLI/集成分别验证；首CLI路线仅设计选择，未核验能力或缺可视稿不得放行。

[执行契约](LLD/LLD-CR031-受管执行可靠性契约.md)／[数据与迁移恢复设计](DB/DB-CR031-事件审批与产物记录.md)／[14条AC测试映射](Test/TEST-CR031-受管执行可靠性验证.md)／[UI覆盖与补稿前置](UI/文档/UI-CR031-执行可靠性场景覆盖.md)／[需求汇总](需求汇总.md#cr-031受管执行可靠性方案为主需求细化)／[文档核验](Test/REPORT-CR031-执行可靠性文档核验.md)／[r1历史审查](Test/REPORT-CR031-需求设计审查.md)／[r2修订与复核](Test/REPORT-CR031-r2修订核验.md)。继承CR-026计划单源/冻结、CR-027按需读取、CR-028文件与DB职责；不改可视原型、源码、依赖、配置或真实数据库。新增正式能力仍设计中／测试未执行，文档可审阅不等于已编码或已验收；受影响UI缺专属可视版本先补稿。

## CR-027：Code设计资料四入口与AI按需读取（仅设计）

**[打开同一仿真原型](UI/仿真原型UI.html) → 设计**：子菜单顺序为PRD、UI、方案、数据库设计。PRD/方案默认MD阅读，可切编辑；右文档/模型菜单在主区，不占AI。UI直接合成项目入口；模型方案采用同一SQLite版本化设计记录，当前仍本机DEMO。

AI先用拟议`project_design_list`获取标题/位置/摘要/版本，再`project_design_read`读必要片段；不是整包注入，未注册真实工具。[需求](PRD/CR-027-Code项目设计资料与按需加载.md) / [UI版本与场景](UI/文档/UI-CR027-设计资料四入口.md) / [按需工具契约](LLD/LLD-CR027-设计资料与按需工具契约.md) / [DB设计](DB/DB-CR027-设计资料索引与模型记录.md) / [实际验证](Test/REPORT-019-设计资料四入口与按需加载验证.md)。离线交互14/14、AI纯模型32/32，视觉待用户评审；未修改/运行/构建正式软件，真实DB/HTML托管/AI工具尚未实现。并行执行计划使用CR-026，本批顺延CR-027，不覆盖他人内容。


## CR-028：按数据职责选择文件与数据库（仅设计）

**不是所有数据都存库**：已核查需求／知识 Markdown 从文件读取，SQLite 管索引、授权、配置和会话；目前知识库只绑定目录并扫描 `.md`，不代表已实现 PDF／Office 原件上传保管。用户要求的现行分工为完整 PRD、UI 资源、方案、上传原件及完整报告用文件，数据库用来管理结构化状态、索引、摘要与受检引用；解析／索引不能替代原件，不强迫合理的结构化模型／会话状态改存文件。

[存储原则、代码事实与本批核查](PRD/CR-028-文件与数据库按职责存储.md)／[ADR](LLD/ADR-001-文档正文与统一能力网关.md#cr-028完整设计文档和知识原件的存储边界)／[方案与恢复](LLD/LLD-FEAT-002-Tauri正式实现方案.md#cr-028文件与数据库分工设计未实现增量)／[数据字段](DB/DB-FEAT-001-知识授权与工作台数据设计.md#cr-028文件与数据库分工现行增量)。复用 [STORY-010](Plan/Story/STORY-010-需求树与详细文档预览.md#cr-028完整文档的文件权威)（08～10）与 [STORY-036](Plan/Story/STORY-036-知识库正式实现.md#cr-028知识原件与派生索引边界)（04～07）；共7条新增AC，设计待评审、正式能力未实现。只更新文档，不修改软件／可视原型或迁移真实数据，上传格式／容量／界面另行细化。

## CR-025：AI顶部后台任务下拉（仅设计，待视觉验收）

[打开唯一当前原型](UI/仿真原型UI.html)，项目详情AI侧栏中选择“后台任务混合DEMO”或“11条已结束后台DEMO”→载入；入口紧邻子智能体，无后台记录隐藏。列表按运行／结束分组、展开完整命令与输出，清空仅结束展示，不终止任务。所有记录为合成DEMO，未接真实CLI／job服务，也未修改正式软件。

[需求](PRD/CR-025-AI侧栏后台任务下拉设计.md) / [UI-CR025-v1](UI/文档/UI-CR025-后台任务下拉设计.md) / [实际验证与边界](Test/REPORT-017-后台任务下拉设计验证.md) / [顶部预览](Test/screenshots/cr025-02-mixed-crop.png)。沿用STORY-021／FEAT-011，不另建任务体系。


## CR-024：UI目录外层唯一仿真入口

**[直接打开仿真原型UI.html](UI/仿真原型UI.html)** — UI最外层只保留此普通文件，其余为目录；规范／原型说明统一在 [文档](UI/文档/原型使用说明.md)，[设计资源索引](UI/文档/设计资源索引.html)仅查资料，不作为第二原型入口。

用户本次只授权目录／文档／设计路径归类，不修改正式软件或原可视／业务交互。主代理选定保留内部运行页、公开入口直接打开当前原型，以维持资源基址及浏览器快照来源；无iframe／第二份状态，绝不跳历史稿。CR-022旧固定路径及历史验证保留，当前公开位置以 [CR-024](PRD/CR-024-UI目录整理与唯一入口.md) 一次继承优先，此后固定新入口。复用 [STORY-053 AC-06～08](Plan/Story/STORY-053-固定原型入口与可信样例.md#cr-024一次目录归类与公开入口继承)，当前本批目录整理完成、待查看：[REPORT-018](Test/REPORT-018-UI目录整理验证.md)记录UI外层仅一个入口、10原文档归类、本批目录/链接检查及入口3/3、原导航9/9、智能体14/14、纯模型95/95；不把并行后台报告和其它新增Story未就绪算成本批通过，也不代表软件视觉验收。

## CR-023：实例智能体管理（设计待验收）

[打开唯一当前稿](UI/仿真原型UI.html)：设置→智能体管理→CLI/SDK两tabs；顶部零子代理隐藏。按用户图和指定源码派生样式，主复验14/25/18浏览器、95模型组合通过；[UI-CR023](UI/文档/UI-CR023-智能体管理实例设计.md)/[REPORT-016](Test/REPORT-016-智能体管理与子目录实例验证.md)。仅设计，不修改或运行正式软件/SDK/CLI。


## CR-022：保护新设计的回填、固定入口与Agent思想

**原型位置永久沿用 [唯一当前仿真工作台](UI/仿真原型UI.html)**，资源目录仍为 [设计图总览](UI/文档/设计资源索引.html)。本批只需求／设计，正式软件未授权修改、运行或构建；不把补稿当全量软件视觉一致。

- [本批范围／来源](PRD/CR-022-存量设计回填与Agent思想承接.md)：用户新设计优先，普通供应商／SDK／能力、知识管理授权、主机配置补稿；CR-017/018/019/021及栖造品牌保留。
- [设计版本与场景](UI/文档/UI-CR022-存量回填与固定入口.md)／[固定入口和可信样例](Plan/Story/STORY-053-固定原型入口与可信样例.md)：来源、情景夹具、仿真运行和未知实测分层；不采集生产数据，不自动覆盖草稿，统计同源。
- [Agent工作包](Plan/Story/STORY-054-Agent规则与分层授权工作包.md)／[视觉证据门禁](Plan/Story/STORY-055-设计覆盖与视觉证据门禁.md)／[契约](LLD/LLD-CR022-Agent规则与设计回填契约.md)：复用已有任务体系，把适用规则／分层授权、逐场景设计覆盖与成对视觉证据补入需求。正式门禁未实现，专属字段可视稿／DB结构仍待细化，不据文档直接放行开发。
- [本批实际结果](Test/REPORT-015-存量设计回填与Agent需求验证.md)：纯模型95/95、专属设计22/22、原任务18/18、完整AI25/25、导航9/9通过，6个源hash／摘录和同源统计核验通过；4条Story／21条AC的层级／链接检查通过。设计维护待验收，正式门禁设计中。72个已登记正式文件中有1个共享hash变化，未由本次写入、原样保留；严格全量不变检查如实记失败，不说整个源码不变或软件视觉一致。

- 并行CR-023智能体管理新稿原样保留，SDK已按其有效新设计改为原AI的单一库存，不恢复旧独立演示区。本会话只读补验当前整合范围 **9/9通过**，资源齐备／使用期间hash稳定，供应商／知识／主机与新SDK候选同源可操作；记录在同一[实际报告](Test/REPORT-015-存量设计回填与Agent需求验证.md)。CR-023完整视觉／AC及STORY-056父项／汇总登记仍由原任务完成，不把本次有限核查说成全部新需求验收。

## CR-021：管理／详情导航设计与编码授权边界

**本轮只调整需求、设计和研发规则，未修改正式软件。** 用户未明确要求写代码时一律按需求／设计调整；确认稿件或一般“继续／执行”不授权编码，规则已写入 [AGENTS](../AGENTS.md)。

- [当前设计稿](UI/仿真原型UI.html)：三个管理页保留左栏，进入具体项目／知识库／服务器隐藏管理栏和占位，左上角返回所属管理页后恢复；窄屏详情隐藏模块菜单，知识库管理与库内阅读分层。
- [本轮实际验证](Test/REPORT-014-管理与详情导航设计验证.md)：导航设计9/9、原设计18/18、AI设计25/25通过，视觉待设计评审。本会话未写正式源码；共享目录另有5个非本会话写入哈希差异，已如实保留，不能宣称工作区源码整体不变。
- [STORY-051](Plan/Story/STORY-051-管理页与详情工作区导航设计.md) / [PRD-001 CR-021](PRD/PRD-001-个人Agent界面需求.md#cr-021管理页与详情工作区导航设计) / [UI-CR021-v1](UI/文档/UI-CR021-管理页与详情工作区导航设计.md)。正式软件实现待另行明确编码授权；既有软件和全量视觉缺口不因本轮消失。


## CR-020：设计先行与视觉一致性核对

**界面改动先更新可查看的 UI 设计及版本/覆盖，再修改软件；没有成对视觉对照证据，不得称视觉一致。** 规则见 [AGENTS](../AGENTS.md#631-设计先行与视觉一致性界面开发强制准入)；本轮 [STORY-050](Plan/Story/STORY-050-设计先行规则与一致性核对.md) 只修规则、核对并登记差异，不直接改软件。

- [设计基线适用与 6 项核实差异](UI/文档/UI-BASELINE-001-设计与实现覆盖核对.md)：当前统一稿遗漏供应商/SDK、知识管理/授权、主机表单等存量界面，软件也有偏离既有基线的部分；全量设计补齐与软件视觉对齐**尚未完成**。
- [PRD-001 CR-020](PRD/PRD-001-个人Agent界面需求.md#cr-020设计先行与视觉一致性约束) / [本次检查记录](Test/REPORT-012-设计先行规则与一致性核对.md)。现有 UI 15/15 是入口/表单验证，**不是设计与软件视觉一致的证明**。
- 唯一当前交互稿仍为下方入口；CR-014 未被替代的需求/视觉约束继续有效，历史原型冻结不等于取消存量要求。CR-017/018 的新设计仍待正式承接，不把仅设计交付说成软件已实现。

## CR-015 正式实现记录（视觉未验收）

个人 Agent 工作台。**v0.1 Tauri 正式实现（CR-015，2026-11-19）：开发完成，IPC 85/85 + UI 15/15 实测通过，待用户验收**。8 个模块（项目/需求、AI 会话、Git、编码区、服务器、知识库、设置中心、SDK）已在 Tauri 2 桌面应用落地，并经真实 CLI、真实 SSH 主机（含终端与 /proc 监控）、真实 git 仓库、真实 MCP 进程验证；方案见 [LLD-FEAT-002](LLD/LLD-FEAT-002-Tauri正式实现方案.md)，实测与缺陷修复记录见 [REPORT-008](Test/REPORT-008-Tauri正式实现验证.md)。HTML 仿真原型转为历史评审资料。

## 当前设计：CR-017统一工作台与CR-019完整AI会话

- **CR-019设计待验收**：[完整七项需求](PRD/CR-019-AI会话完整控制与统计设计.md) / [UI-CR019-v1与10场景](UI/文档/UI-CR019-AI会话完整交互设计.md) / [CLI权限与计量契约](LLD/LLD-CR019-AI会话与权限设计契约.md) / [测试映射](Test/TEST-CR019-AI会话完整设计验证.md)。补齐任务目标、外侧历史/子智能体、三统计、模型/思考、已安装CLI和权限设计；只改设计稿，不改正式软件或宣称真实CLI权限生效。

- **CR-018**：[AI侧栏样式与开关](PRD/CR-018-统一设计稿AI侧栏与输入菜单.md) / [STORY-047](Plan/Story/STORY-047-统一设计稿AI侧栏与输入菜单.md) / [实际验证](Test/REPORT-011-AI侧栏样式与开关验证.md)。沿用已有会话结构，输入框与同宽弹层按参考图调整；顶栏可开关，关闭扩展主区，设计页UI/模型均补齐侧栏。本轮仅当前设计稿，视觉待验收。

**[打开唯一当前交互设计稿](UI/仿真原型UI.html)**：项目管理、需求/设计/任务/编码、知识库、服务器及设置在同一壳内；Tab只名称，任务行开头显示实际CLI Logo。需求派发→运行/等待→原Run重试/评论→评审退回→验收→父项状态汇总→交付追溯同源联动，不再用孤立补充稿评审任务。

- [CR-017范围与契约](PRD/CR-017-统一设计入口与需求任务闭环.md) / [PRD-002现行补充](PRD/PRD-002-需求派发与自主执行.md) / [需求汇总](需求汇总.md)：任务相关9个Story、72条AC；正式能力仍设计中。
- [UI交互设计](UI/文档/UI-FEAT-018-任务工作台交互设计.md) / [单一主入口设计总览](UI/文档/设计资源索引.html) / [闭环测试方案](Test/TEST-FEAT-018-任务系统设计验证.md) / [本轮实际验证](Test/REPORT-010-统一入口与任务闭环设计验证.md)。
- 设计页面的验收、规则、运行和配置修复均为DEMO，不创建宿主定时任务，不接真实CLI/DB/Git/发布；旧原型和正式应用代码保持本轮不编辑，其他工作变更保留。

## CR-016任务系统首版（历史设计基线）

本轮新增 **3 个 Feature、6 个 Story、48 条 AC**，归属现有 EPIC-002。正式任务引擎仍为设计中，不将仿真测试视为真实 CLI / runner / Git 集成已经完成。

- **[打开任务工作台可操作评审稿](UI/仿真原型UI.html)**：浏览器直接打开，无服务器或安装；需求 → 设计 → 任务 → 编码，需求内按 Story/Feature/Epic/全部合格范围一次派发。任务页看依赖/资源等待、暂停取消、有限重试/返工、产物与交付报告。
- [本轮 PRD](PRD/PRD-002-需求派发与自主执行.md) / [CR-016 范围与边界](PRD/CR-016-需求派发与自主研发任务系统.md) / [需求汇总](需求汇总.md)：默认自动技术交付后待验收；客观自动验收需预授权，无生产发布。
- [UI 交互设计](UI/文档/UI-FEAT-018-任务工作台交互设计.md) / [设计图总览](UI/文档/设计资源索引.html) / [评审稿操作和场景](UI/文档/原型使用说明.md)。
- [派发与追踪方案](LLD/LLD-FEAT-018-需求派发与任务追踪.md) / [调度与受管执行方案](LLD/LLD-FEAT-019-依赖调度与受管执行.md) / [验证与交付方案](LLD/LLD-FEAT-020-自动验证与交付.md)。
- [任务数据设计](DB/DB-FEAT-019-任务执行数据设计.md) / [关键决策](LLD/ADR-003-任务执行权威与调度边界.md) / [测试方案](Test/TEST-FEAT-018-任务系统设计验证.md) / [实际验证记录](Test/REPORT-009-任务系统设计评审验证.md)。

评审稿仅使用 DEMO 内存／本机快照：关页停止仿真，恢复后只有页面计时器，不是后台 daemon；不调用真实 CLI、AI、Git 或网络、不迁移正式数据库。正式应用和冻结历史原型不由本轮修改。其他工作对正式文件的并行变化单独保留与记录。

## 品牌方案（2026-11-19，组合已选定）

- **[打开已调整的唯一主设计稿](UI/仿真原型UI.html)**：公共壳、页面标题/favicon已采用 **栖造 / NestCraft＋03 青绿色帆船纯图形**（UI-BRAND-001-v2），中英文名称与Logo独立排版。品牌专属浏览器验证12/12通过，浅深与窄屏截图见[设计记录](UI/文档/UI-BRAND-001-名称与图形标志候选.md)。[原候选资料](UI/brand-candidates-v1/index.html)仅供追溯；正式软件名称、图标与配色尚未替换，不表示软件视觉一致。
- [UI-BRAND-001 设计与检查记录](UI/文档/UI-BRAND-001-名称与图形标志候选.md) / [设计图总览](UI/文档/设计资源索引.html#brand)。名称商标与重名检索、矢量和应用图标精修尚未执行。

## 运行正式应用

环境要求：Node 24+、Rust 1.99+（MSVC）、git、WebView2。

```text
npm install
npm run tauri dev     # 开发运行（首次需编译 Rust）
npm run build         # 仅前端构建
cargo build --manifest-path src-tauri/Cargo.toml   # 仅后端构建
```

按 [CR-081](PRD/CR-081-本地数据统一存储.md)，SQLite 默认在可执行文件所在目录的 `data/db/workbench.db`，旧 `%APPDATA%/com.agentworkbench.app/workbench.db` 是迁移来源；设置已保存的自定义数据根优先。CLI SDK 经设置安装后可用于会话。

**应用内自检**（不影响正式数据，使用独立库）：

```bash
PATH="$PWD/mockbin:$PATH" TAURI_SMOKE=1 SMOKE_MOCKBIN="$PWD/mockbin"   ./src-tauri/target/debug/agent-workbench.exe
# 报告输出到 %APPDATA%/com.agentworkbench.app/smoke-report.md

```

## 现行范围与状态

| 编号 | 内容 | 状态 |
| --- | --- | --- |
| [CR-015](PRD/CR-015-启动Tauri正式实现.md) / [LLD-FEAT-002](LLD/LLD-FEAT-002-Tauri正式实现方案.md) / [ADR-002](LLD/ADR-002-Tauri技术栈选型.md) | 正式实现启动：技术栈与 8 个参考项目移植映射 | 开发完成，验证见 [REPORT-008](Test/REPORT-008-Tauri正式实现验证.md) |
| [STORY-027](Plan/Story/STORY-027-Tauri骨架与主题.md)～[STORY-037](Plan/Story/STORY-037-项目工作区与集成验证.md) | 骨架/数据层/模型/SDK/能力/会话/Git/编码/服务器/知识/集成 | 待验收（IPC 85/85 + UI 15/15 实测通过） |
| [STORY-026](Plan/Story/STORY-026-工作台界面与导航调整.md) / [CR-014](PRD/CR-014-工作台界面调整.md) | 白蓝视觉与界面规格基线 | 由 Tauri 实现承接，视觉待用户验收 |
| [STORY-016](Plan/Story/STORY-016-局部导航与项目设计工作区.md)～[018](Plan/Story/STORY-018-设计模型与需求一致调整.md) | 提交调整/差异提案正式实现 | 后续故事（本轮未实现） |
| [STORY-019](Plan/Story/STORY-019-项目位置与AI逆向补全.md) | 逆向补全正式实现 | 后续故事（本轮未实现） |

## 设计、数据与验证

- [PRD-001](PRD/PRD-001-个人Agent界面需求.md)：现行范围、用户指令、CR 历史（CR-001～015）。
- [LLD-FEAT-001](LLD/LLD-FEAT-001-仿真原型.md)：仿真阶段设计基线；[LLD-FEAT-002](LLD/LLD-FEAT-002-Tauri正式实现方案.md)：正式实现架构、模块与命令清单、关键机制。
- [ADR-001](LLD/ADR-001-文档正文与统一能力网关.md)（Markdown 正文 + SQLite）与 [ADR-002](LLD/ADR-002-Tauri技术栈选型.md)（Tauri 技术栈）。
- [DB-FEAT-001](DB/DB-FEAT-001-知识授权与工作台数据设计.md)：数据设计（Tauri 版建表已落地，见 src-tauri/src/db.rs）。
- [UI-FEAT-001](UI/文档/UI-FEAT-001-界面设计.md) 与 [UI/prototype](UI/prototype/index.html)：历史设计资料（不再演进）。
- [TEST-FEAT-001](Test/TEST-FEAT-001-统一工作台设计验证.md) / [REPORT-001](Test/REPORT-001-仿真原型验证记录.md)～[REPORT-008](Test/REPORT-008-Tauri正式实现验证.md)：验证记录。

## 参考项目

8 个 CR-015 参考项目源码与许可证登记在 `docs/参考/README.md`（本地专用，不入库）。分析过程文件在 `docs/tmp/`。

## 历史与后续

仿真阶段（v2.2～v3.1，CR-001～014）的需求、设计、验证历史全部保留，见下方原文与 [需求汇总](需求汇总.md)；其结论对正式实现的约束以现行 PRD 为准。

---

# 以下为仿真阶段历史导航（v3.1 及更早，保留不修订）



### CR-019-r3最新验证

[七项完整AI设计](UI/仿真原型UI.html)已完成设计资源制作；模型32/32、侧栏25/25、原状态机63/63、工作台18/18通过，[REPORT-013](Test/REPORT-013-AI会话完整设计验证.md)登记最终截图/AC与边界。只设计，软件未开发，视觉待用户验收。


## CR-026本轮设计闭环交付

[研究与差异](调研/RESEARCH-001-Multica执行闭环与差异.md) / [现行需求](PRD/CR-026-统一任务执行计划与能力闭环.md) / [执行计划方案](LLD/LLD-CR026-有效执行计划与能力编译.md) / [UI与操作](UI/文档/UI-CR026-任务执行配置闭环.md) / [验证报告](Test/REPORT-CR026-执行计划闭环设计验证.md)。

[唯一原型](UI/仿真原型UI.html)→打开预约项目→需求派发预检→明确载入闭环DEMO目录→逐任务配置确认；设置智能体管理补能力默认。42模型/13原入口E2E/95原模型状态机通过，设计待视觉评审。保留CR033固定首页/窗口、知识索引与其它并行设计。正式软件/CLI未运行。

### CR026当前原型承接补记

当前[唯一原型](UI/仿真原型UI.html)已为CR035新壳，本轮计划闭环已接入该壳的既有设置/任务对象，采用UI-CR026-v4，当前12/12端到端和42模型通过。旧13/95为历史回归记录，不能代替新壳。[最终报告](Test/REPORT-CR026-执行计划闭环设计验证.md)给当前操作与截图。只设计，真实CLI未调用。




2026-11-29：UI-CR048-KB-v14为本轮实现基线（替代v13），已先补齐任务隔离与索引恢复、设置真实字段、CSV编辑/冲突及Office受管副本交互；可操作设计检查19/19通过，资源hash与截图见 docs/Test/cr048-kb-workspace-v14-results.json。浅深主题、1280/900/390与UI-SCROLL-001继续覆盖；进入FEAT-009正式开发及真实IPC验证，未宣称用户验收。


## 历史：CR-111补充（2026-11-29设计阶段）

[EPIC-005](Plan/Epic/EPIC-005-知识阅读与项目授权.md)新增[FEAT-028](Plan/Feature/FEAT-028-知识实体与关系图谱.md)／[STORY-123](Plan/Story/STORY-123-正文实体与关系抽取及溯源.md)，6条AC，设计中／待设计验收、无正式编码授权。UI-CR111-v2默认实体关系，原文档引用图改作次视图；无双链正文也能有实体关系并查看原句证据。既有BGE仅是embedding模型，真实抽取模型／费用和数据授权未决定。全文＋文档引用联动初稿在实体图谱范围被本补充扩展，不再把显式链接作为所有图谱数据的前提。[现行需求](PRD/CR-111-知识库导航精简与索引图谱联动.md#补充真正的知识图谱2026-11-29现行范围优先)／[UI版本](UI/文档/UI-CR111-知识库导航与统一更新.md)／[DB草案](DB/DB-FEAT-028-实体关系与证据派生设计.md)／[实际检查](Test/REPORT-CR111-知识库导航与统一更新设计验证.md)。



## BUG-024：会话停止后连续性（2026-12-01，开发中）

用户授权修复停止后线程绑定丢失，并取消技术重建横幅/弹窗。归属 STORY-032 / FEAT-011。[需求](PRD/BUG-024-首轮停止后线程绑定遗失.md)／[方案](LLD/LLD-BUG024-会话停止后连续性.md)／[当前设计](UI/仿真原型UI.html?design=chat-continuity)／[验证](Test/REPORT-BUG024-会话连续性修复.md)。
