---
id: STORY-141
type: Story
parent: FEAT-019
status: 验证中
---
# STORY-141：跨批次与跨特性前置产物消费

- 唯一所属：[FEAT-019](../Feature/FEAT-019-依赖调度与受管执行.md)。依据 [CR-125](../../PRD/CR-125-Agent能力补全与真实链路验收.md)，跨批冻结输入依赖 [STORY-140](STORY-140-跨批次产物发布与持久复用.md)。
- 来源：2026-11-29 用户「把需要补全的能力补全」，承接「可以，就这么干，授权你开发」。开发授权有效；原设计资源保留为基线；本轮另有隔离后端源码修复授权，不含正式源码集成或软件 UI。
- 负责人：FEAT019独立执行代理；P0；状态验证中。真实固定CLI消费与产物查询已有通过证据；跨批次消费界面仍需新正式App四配置成对图、真实查询错误状态复验及完整动态滚动证据；协作标识 NestCraft@D:/work/NestCraft + FEAT-019，不是运行数据库projectId。
- 目标：明确选择并冻结同项目其他批次或特性的已发布输入，在生产工作树清理后仍消费准确文件，失效时停止而不偷偷换版。
- 包含：源依赖解析、选择/历史确认、包/计划/授权绑定、真实安装读取、撤销/损坏/未知恢复、旧同批兼容。跨Feature只读导出文件，保持consumer单Feature及完整Story/AC分母。
- 不包含：跨项目、自动latest、producer重跑、AI自批、producer完整源码授权、020发布服务实现。

## 验收标准（唯一事实源）

| 编号 | 给定／当／则 | 验证 |
| --- | --- | --- |
| AC-STORY-141-01 | 完整源声明前置输入；宿主唯一解析producer归属/输出，区分本批同Feature实时边与显式发布输入。缺选、重复、额外、跨项目、输出歧义、revision不符均拒绝；外部Story不进execute集合。 | 正式派发正反回归 |
| AC-STORY-141-02 | 多候选不默认latest。精确publication/hash/revision选择才可准备；historical须明确确认，revoked/corrupt/unavailable不能被勾选覆盖。 | UI＋领域服务 |
| AC-STORY-141-03 | 完整选择/历史确认进入request digest、dependency manifest、包revision和plan hash；换版/声明变必须新包/计划/授权。原幂等键同payload回原事实、异payload冲突。 | SQLite/变更注入 |
| AC-STORY-141-04 | 发布是持久因果叶，不写为等待producer当前任务的execution_dependency；producer新attempt/临时树清理/原授权自然到期不丢历史快照。 | 账本＋重启 |
| AC-STORY-141-05 | worker合并旧实时/新发布输入；发布字节从020受管CAS取得，create_new、路径/普通文件/链接/reparse/junction/ADS/hash/bytes防护、64MiB单文件/256MiB总量/2048项、readonly和运行读句柄保持。 | 真实文件/进程读取 |
| AC-STORY-141-06 | 安装manifest绑定project/task/attempt/fence/plan、输入类型及发布全身份；启动/运行/结束复核源/授权/发布/本地副本。遗漏/换输入、旧fence、hash错阻断。 | 三阶段篡改 |
| AC-STORY-141-07 | 运行中撤销/损坏/撤权经既有轮询停止进程树，保原run/原因；副作用不明进入unknown，不自动换版、换引擎、重跑producer。 | 撤销/停止/unknown |
| AC-STORY-141-08 | 刷新/桌面重启/回执丢失从持久原请求/选择/计划核对，保未知锁、不重复spawn，迟到回调不替换新草稿或冻结绑定。 | 重启/迟到注入 |
| AC-STORY-141-09 | 预检/计划/实际输入显示producer Story/Feature/batch/task、publication/hash/revision/大小/技术等级/历史原因、实际副本路径/核验；完整标识可展开，夹具与真实分开。 | 浅深宽窄对照 |
| AC-STORY-141-10 | 其他Story处置、全AC/场景分母和会话边界保留；导出内容仅数据，不提升其中指令权限、不加载producer完整源码/知识/历史。 | 分母/权限探针 |
| AC-STORY-141-11 | 验证限当前声明输入与可达实时图，不随全项目历史任务无限增大，不因另批合法消费使producer包失效；节点/边/深度预算和端点核验保留。 | >2048历史任务 |
| AC-STORY-141-12 | 旧无依赖/同批v1兼容；v2不可降级无依赖。迁移幂等、不回填假发布、失败无半包；回退停新能力保历史只读。 | 新旧DB/回退 |
| AC-STORY-141-13 | 所有溢出列表/正文/弹窗/编辑区按UI-SCROLL-001：初始/hover/focus隐藏，scroll显示，连续raw距首≥700ms距末<700ms，末次700ms后隐藏；保宽<1px及草稿/焦点/选区/嵌套。设计/软件分开动态证据并逐图。 | 动态图与原生对照 |

## 方案与准入

[LLD](../../LLD/LLD-CR111-FEAT019-跨批次与跨特性前置消费.md)／[DB](../../DB/DB-CR111-FEAT019-冻结发布输入.md)／[UI](../../UI/文档/UI-CR111-FEAT019-前置产物选择与冻结.md)／[TEST](../../Test/TEST-CR111-FEAT019-跨批次与跨特性前置消费.md)。内部可操作资源 docs/UI/artifact-consumption-cr111/；根接唯一公开入口/总览后才源码准入。

受影响：派发选择/历史确认/缺选/加载/权限/撤销/损坏/并发变化/未知、包/计划预览、实际输入核验。浅深1280×720/390×844。采用版本/hash和实际设计证据见UI。拟源码 execution_dispatch_preparation.rs、execution.rs、execution_worker.rs、新消费模块/测试、RequirementsDispatch.tsx/TaskExecutionDetail.tsx最小挂载、新PublishedArtifactInputs.tsx/scoped CSS/本域API；共享文件分时独占，020不越域。

2026-11-29：恢复中断任务，建立规格与独立设计。正式13AC均未执行，软件未写、未验收、无提交/PR/发布。设计验证不能替代软件对照。

## 2026-11-29：隔离后端续修交接

本轮授权仅在 integration 的本域提案、LLD/DB/Test/Story/Feature 写入，正式软件仍冻结。已按根 `diagnostic-v1` 编译日志修正重复 Tauri 模块及适配类型，补齐发布选择从预检、建批、冻结计划到 worker 实际安装、全程复核和停止的调用。后端目标、补丁、基线及 020 合同指纹见 `docs/tmp/CR111-feat019-source-proposal/handoff-diagnostic-v2.md`；原 13 条 AC 原文不变，软件结果逐项登记在相邻 `work-package-story124.md`。

本批只通过 Rust 格式解析和补丁适用性检查；根组合编译、真实 Windows 用例、软件界面/动态对照、外部模型及用户验收未执行。交付图按任务裁切的跨域缺口 `CR111-019-C01` 已登记给根，AC11 仍阻塞，Story 不晋级。

## 2026-11-29：正式源应用与定向回归

根已将 `CR111-feat019-source-proposal-v4` 的 8 个目标精确应用到集成树，并完成正式 `cargo +1.95.0 test --offline --locked --lib --no-run` 编译。应用清单为 `docs/tmp/CR111-root-consumer-v4-source-applied.json`，8 个目标逐 SHA256 匹配；正式测试二进制 SHA256 为 `25BF7FD36CCAC29843F371DFB1FED4FF7A0DD2654EFA89AAC962773EB5675FF5`。

已通过的正式源定向回归：

- 发布输入与冻结账本：13 passed、0 failed、1 ignored（网络 updater 测试按环境忽略），证据 `docs/tmp/CR111-root-consumer-v4-published-tests-result.json`。
- worker 跨批／跨特性消费：4 passed、0 failed，证据 `docs/tmp/CR111-root-consumer-v4-worker-tests-result.json`。覆盖生产者工作树清理后精确读取封存字节、冻结 claim、撤销／损坏／取消停止，以及无关 terminal 历史隔离。

上述结果证明本地正式源的后端消费链路已进入验证中；不替代 AC-11 的大历史图裁切、UI-SCROLL-001 成对动态视觉证据、真实外部模型／远程主机和用户验收。AC-09、AC-13 及 AC-11 继续保持未完成，Story 不标为已完成。

全库复验为 973 passed、42 failed、11 ignored；执行域宽回归为 116 passed、42 failed，失败集合一致。缺少 `execution_batch` 的旧 fixture 与依赖环错误码兼容正在责任 Feature 归因修复。对应记录保留在 `docs/tmp/CR111-root-consumer-v4-full-tests-result.json`；在修复重验前不签后端整体验证通过。


### 2026-11-30 执行修复与查询集成

019环码与020可达图/fixture四目标已正式应用，新正式执行修复组合全库1027/0/11，140份Rust源/Cargo输入无漂移。其后部署组合1098/2/11是另一精确版本，两失败保留；最新019只读lookup/持久binding/准备冻结安装状态/副本有界读已正式应用并编译，新main WebView IPC六项与旧集成探针通过。此前candidate统计不签最新全库；前端v2接线、执行scope窄读、完整AC/视觉/恢复及用户验收仍待，状态开发中。详[正式集成报告](../../Test/REPORT-CR111-正式集成与剩余能力-v3.md)。

### 2026-11-30 窄读复验与设计v2.1

正式旧EXE `D348533B…74E1` 在短隔离根实跑窄读9/0/0，原6/3与1455记录保留；同版含撤权、伪scope/原attempt/fence、坏证明、跨项目、只读重开及返回前授权重核。消费UI-v2.1五资源已登记并通过唯一入口浅宽/深窄10项检查、实际查看2原图。软件十目标尚未准入，文件行/壳/选区余差和真实WebView2对照未解决；025/019/023受管三工具链仍未接通，不标CLI可调用或故事完成。

### 2026-11-30 当前实证与验证边界

四目标生产启动传输候选已进入隔离组合，旧冻结 `no-mcp` 不升级；真实 CLI 已解析唯一三读配置，worker 到 stdio 的真实授权及冻结原件读取仍未验。页面十目标经独审暂未准入：文件行/选区须按稿修复，整页同状态、新计划更换输入与 UI-SCROLL-001 动态待验。 [正式集成报告§11](../../Test/REPORT-CR111-正式集成与剩余能力-v3.md#11-当前已验范围与剩余能力)。

### 2026-11-30 v8 受管传输组合

生产启动候选修复读取安装宿主后，隔离 v8 编译，受管身份 5 通过／1 失败／1 忽略，真实票据接入通过，重启子链同 EXE 单跑通过，原预览校验失败保留。未执行真实 worker 通过 stdio 读取发布原件，消费界面候选仍未准入。[正式集成报告§12](../../Test/REPORT-CR111-正式集成与剩余能力-v3.md#12-v8-组合复验与正式夹具修复)。

### 2026-11-30 v11 宿主三读与 v2.2 可操作设计

隔离 v11 真实 worker Job／Lease 启动应用 stdio 三读，冻结原件逐字节相同且 DB 只读；CLI 为本地测试驱动。旧冻结无票据、停用 CLI 与启动前停止也已验证；在线停用、撤权及启动后停止三项失败，继续诊断，不能签 AC04～08。v5 隔离样式候选完成文件行和文本选区修正；[v2.2 可操作设计](../../UI/文档/UI-CR111-FEAT019-前置产物选择与冻结.md#v22从原任务输入开始新计划2026-11-30)从已结束原任务进入新预检，不改原冻结，原请求未知仍锁定。正式软件接线、同条件 WebView2 及 UI-SCROLL-001 动态、同版真实 CLI 和验收待完成。[正式集成报告§15](../../Test/REPORT-CR111-正式集成与剩余能力-v3.md#15-v11-同版实跑与剩余能力)。

### 2026-11-30 v6 界面合入与 v12 worker 复验

v6 十一目标已应用；根核对全部正式SHA等于候选，6个新增路径准确、其他240源不变，正式TypeScript/Vite构建通过。此应用发生在完整准入登记/视觉核查完成之前，`sourceGO=false`，保留过程缺口，不据浏览器74行为/82路由/248滚动检查宣称完整原生验收。新预检设计与软件样例和滚动状态不一致，独立同源图对补证中。

v12 worker仍4／3／2；在线控制三项未触达宿主，child报动作文件发布 sharing violation 32，v13仅测试握手候选独立修复中。真实CLI、原生/完整AC及用户验收继续未完成，状态不晋级。[现行报告§16](../../Test/REPORT-CR111-正式集成与剩余能力-v3.md#16-v12-审批复验前置输入合入与真实-linux-ssh2026-11-30)。

### 2026-11-30 真实 Codex 首轮三读与正式接线

真实 Codex 0.166.0 + 固定正式 App 子进程 + 本地合成 Responses 已通过单例1／0：首轮 namespace 含且仅含三读，23 B归档分段读取与安装原字节一致，生产者工作树已删除；不是外部模型质量测试。根因是可选 MCP 首轮不等待目录，受管 consumer 必需且 catalog 就绪后再发首轮；未改变 lease/票据/三读。证据 `docs/tmp/CR111-feat019-ready-root-v20/{real.log,real-result.json}`。同 EXE 七场景6／1／3，其中撤权场景在发布预览fixture的PUBLICATION_PREVIEW_CHANGED前置失败，未测到撤权行为，不能签通过。

此前正式树没有受管 transport/release 和worker launch-mode接线，不能继承lab验证。现已受检合入v21六目标，保护正式既有改动，普通dispatch路径保持，受管模式隔离环境MCP与token；v11编译成功、无源漂移，定向实跑继续。原生前置消费、矩阵和最终用户验收未完成，Story仍验证中。


### 2026-12-01 §20.15 续接

v21真实prepared/frozen/installation查询errors=[]且installation valid；GUI full-r2完整40次34通过6驱动失败，旧原件保留。v62以可见需求树展开及任务身份复用补验窄屏，不放宽版本未自动选择和只读守卫，尚未签完整GUI或用户验收。[集成现行记录§20.15](../../Test/REPORT-CR111-正式集成与剩余能力-v3.md#2015-完整工具矩阵结束消费与发布驱动纠错2026-12-01)。

### 2026-12-02 查询错误态驱动恢复与证据保护

FEAT-019 的 `run.mjs` 中状态查询错误场景会把合成项目类型临时改为不支持状态，以触发真实只读IPC拒绝。恢复函数此前声明在 `try` 内，`finally` 位于外层，失败清理无法访问该函数。已将恢复状态和函数移至外层词法作用域，成功路径仍恢复，异常路径也会在停止App前恢复；node语法检查通过。本次未执行新App矩阵：v22 native pin与当前前端源码不一致，需在合并剩余本域前端修复后统一构建。验收输出准备函数也改为只允许空目录，不删除旧结果；已有任何图、run及operations日志都会触发拒写保护。状态仍验证中，AC-STORY-141-09及13不据此签通过。

真实Tauri/WebView2 App在light1280一次实际运行；合成SQLite/CAS让只读状态IPC拒绝，软件显示`PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED`并禁用“以新计划更换输入”，运行后App已关闭。软件图SHA-256 `CE6FEEE9C2359ED474CD671C149E8B7CF4B3A44B947F234B7B41009779D5C344`。该次仅单场景通过，未取得其它配置原生证据。更正“缺同态设计”描述：UI-CONS-v2.1 可操作稿的 `query.js` 已有 `statusError` 分支（“未能核对原任务，当前不能更换输入”）和“重新读取”，UI说明 SC-CONS-04/07也覆盖状态失败；当时缺的是同条件设计/软件图对与图审证据，并非设计场景不存在。

### 2026-12-02 当前正式组件错误状态定向复验

以当前正式 `PublishedArtifactInputsStatus.tsx`、API封装、共享滚动监听器和主题/业务CSS在 Microsoft Edge 做内存转译组件验证；真实Tauri/WebView2单场景证据继续保留，上述两个层级不合并。浅/深主题×1280/390四配置共 **37/37通过、0页面异常**：精确保留真实正式API封装收到的受控状态查询错误 `PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED`，不渲染伪造的旧输入状态，错误时禁用且强制点击也不会路由到“以新计划更换输入”；重查错误保持可见；切项目时丢弃迟到错误；仅发起只读状态IPC。每配置截图与正式源/CSS/UI-SCROLL两规范hash在 `docs/tmp/CR111-feat019-status-error-current-r4/result.json`，复测脚本为 `docs/Test/cr111-feat019-status-error-current.mjs`。失败错误态文案在此短状态下四配置均无纵横溢出，不产生滚动需求，因此状态内 `UI-SCROLL-001` 不适用；SC-CONS-07所列候选/原件等长内容区域的滚动义务仍适用，未由本轮代签。新图是组件图而非完整工作台与可操作设计的成对图，不签视觉一致。

本轮未运行cargo、Tauri或原生App，未访问真实数据库，未调用发布/撤销，未改软件源或设计。状态错误服务行为的本轮结果限受控API拒绝响应与React隔离；后端错误码的桌面实际拒绝仅由上项light1280运行证明。Story/AC-STORY-141其余原生四配置、同状态逐图设计对照、完整13AC、其他滚动容器和用户验收仍开放，保持“验证中”。执行中产生的两个失败驱动结果目录 `docs/tmp/CR111-feat019-status-error-current-r1/`、`...-r2/`各仅有一个中间JSON，但执行环境拒绝本轮删除操作；保留原件，不改用其它删除方式。

### 2026-12-02 查询失败说明的局部设计偏离修复

F019-VIS-STATUS-ORDER-01：根实看四配置成对图后确认软件错误码位于禁用原因之前、原因使用淡色，与 UI-CONS-v2.3 `query.js` 原因置顶/正文色不一致。先在本域LLD登记准入及UI-SCROLL-001双规范/无迁移结论，再由独立 `NestCraft + FEAT-019` 执行包按有效设计修 `PublishedArtifactInputsStatus.tsx` 和局部CSS。授权依据为本对话「可以，就这么干，授权你开发」「把需要补全的能力补全」，不是新增业务范围；未改正确设计、逻辑/权限/回执/网络或运行配置。

原37项保留，新增四配置原因先于错误及12px正文色/零外边距8项，当前正式React/受控IPC在Edge **45/45通过、0页面异常**；`npx tsc --noEmit` exit 0。两源SHA和精确差异、4张新软件图及8份未变设计资源指纹在 `docs/tmp/CR111-feat019-status-order-current-r5/{result,visual-pairs}.json`；4对图由本域实际查看，局部顺序/颜色差异已修复。软件图背景为隔离组件，设计背景为原合成项目；整窗高度约2px差异未在本包关闭，所以不签完整工作台或原生视觉AC。短错误态仍四配置无溢出，相关UI-SCROLL-001动态不适用，其它长内容区义务保持开放。本轮无npm build/Cargo/Tauri/native/安装包，无发布/撤销与用户验收，Story保持验证中。交接：[局部修复结果](../../tmp/CR111-resume-dec02/feat019-status-order-result.md)。

### 2026-12-02 当前四配置原生读取与错误恢复

完整任务详情 WebView2 的定向用例 58/58、0 页面异常。真实只读 IPC 从合成的已安装 CAS 读取 FEAT-001 封存给 FEAT-002 的 23 字节原件，错误清除旧状态并禁用更换，恢复时读取原冻结版本。四配置正文动态取证保持焦点、选区和宽度。实审四个错误态的设计/软件对图，原因在错误码前，可见控件顺序与设计一致。完整同数据工作台、发布与消费的组合流程及其余 AC 仍需验证。 [集成验收 §20.37](../../Test/REPORT-CR111-正式集成与剩余能力-v3.md#cr111-current-20261202-20-37)
