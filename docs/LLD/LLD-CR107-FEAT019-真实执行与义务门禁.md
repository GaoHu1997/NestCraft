# LLD-CR107-FEAT019：真实执行与义务门禁

- 项目执行身份：`NestCraft@D:/work/NestCraft + FEAT-019`，执行上下文 `execute_feat019`。基线 HEAD `232b00094bcb82e4574e42cada5d6eb89f810438`；开始时 execution.rs / dispatch.rs 无未提交差异，其他域已有差异全部保留。
- 来源：[CR-107](../PRD/CR-107-Agent能力闭环开发授权与范围.md)，2026-11-27 用户原话「可以，就这么干，授权你开发」。本包仅正式实现 FEAT-019；不把先前设计确认当编码授权。
- 关联：[STORY-041](../Plan/Story/STORY-041-CLI隔离执行与故障恢复.md)、[STORY-058](../Plan/Story/STORY-058-任务能力白名单编译与实时复检.md)、[STORY-059](../Plan/Story/STORY-059-冻结执行计划的重试与交接追溯.md)、[STORY-068](../Plan/Story/STORY-068-单特性执行会话与范围门禁.md)；依赖完整需求编译物与 FEAT-020 交付证据。
- 状态：方案冻结、实施中，所有新增验证未执行；不代表历史全部 AC 通过。

## 1. 本次范围与最小交付

沿用既有批次/任务/步骤/attempt/lease/fence/工作包/计划/事件/checkpoint。新增真实 worker 的启动意图、进程身份、停止状态和封存产物记录；不创建第二套业务 Run 或同步状态机。已排队不表示已执行；CLI exit 0 只表示进程退出并进入 `verifying`，业务状态与用户验收不写成完成。

真实组合首版按能力失败关闭：只允许当前注册、同哈希可执行程序和冻结计划允许的受管 CLI；使用独立 Git worktree、私有原生配置与确定的 sandbox 参数，不继承用户 MCP/插件/任意全局配置。不能提供所需通道限制/整树停止的组合返回明确 blocker，禁止绕开审批或提升沙箱。启动接口不接受 AI 自报可执行文件、参数、权限、授权或源码路径。

## 2. 接口与依赖

1. 权威清单由项目服务从磁盘独立编译：Feature、Story、所有 AC/场景及链接源的版本。正式工作包创建/确认复检全集、源 hash、归属、适用性、方法与任务映射，缺一项即拒绝；不能只检查提交者自报清单。
2. worker 启动根据可信 `projectId/taskId` 获取当前已确认包和计划授权，冻结启动请求摘要。重复 request 返回原事实；同 request 不同摘要拒绝。
3. claim + 启动意图先持久化，再建 worktree，再起进程；spawn 前再次核权、复检源/HEAD/可执行hash。运行期间持有资源，心跳/撤权/源失效触发停止。启动后无法登记时立刻停止整树；停止未知保留锁及 unknown，不能自动重放。
4. stdout/stderr 用有界文件/流读取而非 pipe 不消费；最终封存差异、未跟踪制品及 hash。只读查询返回 task/attempt/plan/worker/status/artifact/blockedReasons，可追到原有事件。
5. 恢复重读包/源/计划/检查点、执行宿主/旧进程/作用状态；无客观停止证明或结果未知不能用任意字符串恢复。新 worker 不自动承接未知副作用。

## 3. 数据与兼容

复用 [DB-CR047](../DB/DB-CR047-工作包义务与检查点.md) 与 [DB-FEAT019](../DB/DB-FEAT-019-任务执行数据设计.md) 主表。增量表由 execution 的幂等 ensure_schema 建立，旧表/旧 M0 数据不重写。新增 worker receipt 绑定 task/attempt/fence/plan/package/source/executable/HEAD 与启动摘要、进程/终态/产物，唯一键防重复启动；重启后的启动中/运行中记录默认需对账，不以 PID 字符串复用进程。

原 M0 内部 fake adapter 保留给纯状态机测试，生产入口不能通过 simulate 参数当真实执行。旧测试快照不是正式工作包权威证明；新生产入口无编译证明应拒绝。

## 4. 文件白名单与 UI 准入

允许 `src-tauri/src/commands/execution.rs`、新增 `execution_authority.rs` / `execution_worker.rs`（必要 process helper）、`dispatch.rs` 必要受管配置过滤区，以及本 Feature 的 Story/LLD/DB/验证记录。`ai_tools.rs`、chat/runtime、知识/服务器实现归其他 Feature，不修改。共享 Tauri 注册仅提出精确清单由主协调串行集成。

本包不增加或更改可见页面/文案/控件/交互，不假称任务工作台历史可视缺口已补齐；新增后台 API 通过既有事件和原有 verifying/blocked/cancelled 状态表达。UI-SCROLL-001 不适用于本包源码范围：无滚动容器或渲染变更；未来界面接线仍须先读取现行规范、设计覆盖和动态证据。

## 5. 必需义务清单

| 义务 | 关联与要求 | 实现与验证 |
| --- | --- | --- |
| CR107-E19-01 | 068-01/06、059-09/10：正式包从独立全集编译，漏 AC/场景、换源、跨 Feature 和旧 checkpoint 拒绝 | authority 模块；临时源故障注入 |
| CR107-E19-02 | 058-01/02/05/07：真实启动只用当前可信授权/确定组合，不接收任意程序/权限，不继承用户配置 | worker preflight、命令参数与授权负向测试 |
| CR107-E19-03 | 040-02/04/07、041：启动意图/claim/资源互斥/二次检查，重复请求不启动两次 | 临时 DB、双请求及撤权夹具 |
| CR107-E19-04 | 041、059-04：真实子进程/输出排空/超时/停止整树、未知不释放资源 | 本机 fixture 进程；记录平台限制 |
| CR107-E19-05 | 059-09/10、068-06：持久 checkpoint、源变与旧 writer/未知结果阻断恢复 | 临时 DB/文件与恢复故障注入 |
| CR107-E19-06 | 040-03、交付依赖：exit0转 verifying，封存实际文件/差异及sha256，未验不算业务成功 | fixture改文件、查询及篡改测试 |
| CR107-E19-07 | 边界：不调用真实付费CLI/模型、不推送/合并/发布、不读取个人凭据 | 最终差异及实际执行记录 |

## 6. 验证与交付边界

先隔离单元测试和本机进程/临时 Git 仓库 fixture，再 cargo 检查及主协调全量集成回归。原生 CLI、真实外部模型、各 OS sandbox、Tauri 全应用及历史 UI 覆盖不可由 fixture替代。实际结果逐项写验证记录；失败/未执行不标通过，技术交付保持待验收。

## 7. fresh_feat019 恢复与独立审查修复（2026-11-27）

执行身份为同一FEAT-019的受检续接；旧writer均已中断，保留他域差异。恢复实际全NUL的authority源，未用空模块或重置规避。正式包独立编译完整Feature Story/AC/场景，逐项复核归属/sourceHash/itemHash/适用性，全包摘要绑定方法与处置，不能漏项、降级必需义务或复用旧源。宿主启动先取得操作系统独占文件句柄，之后才恢复旧receipt并持有身份；普通数据库迁移不恢复活worker，根串行接initialize_host并移除db迁移恢复。非Windows继续可开工作台，但受管worker明确unsupported。

独立审查 AUDIT-DLV-01/04/05：模拟dispatch和task claim/任意transition/checkpoint注入的Tauri wrapper只允许TAURI_SMOKE=1且主库为workbench-smoke.db；生产worker使用内部可信流程。运行前写真实检查点，恢复要求相同包与源；未知收据不重放/不释放activeKey。生产日志每路预算8MiB，持续排空、计算实际总字节/hash，记录truncated/readError/output-integrity；不完整则blocked。进程树已确定结束但证据门禁拒绝时，先封存物理退出与产物，保持blocked，不误变成未知进程。只读任务报告明确存储评估为历史，并每次调用真实delivery重新核验当前源/制品/证据。

测试计划增加：完整清单删项/方法篡改/跨Feature/缺场景/设计换源；普通schema打开不动活worker、真实重启unknown；host锁竞争；真实Windows JobObject停止子孙；重复request/活writer互斥；输出溢出与读错误。无新增UI/滚动容器，UI-SCROLL-001不适用。本包不把独立工作树等同OS沙箱，首版CLI仍仅登记版本0.166.0/Windows验证组合，实际供应商请求、隔离逃逸红队与完整生产端到端未执行，保持未验证。

## 8. finish_feat019_runtime：冻结入口与最终启动门禁

同一授权、同一 FEAT-019 和原文件白名单下续接。新增可信主窗口后台入口，以 `projectId/taskId/providerId/modelRef/effort` 选择已登记组合；宿主从最新已确认工作包、完整源和 Git 基线计算计划及运行绑定，不需要先建立占位计划。先冻结后由既有用户授权入口单独授权；调用 freeze 不发起执行、不给授权。冻结摘要绑定工作包版本及内容、模型/端点、密钥记录身份、实际可执行路径与哈希，启动和最终放行前核对。既有 M0 计划保留可读，正式 worker 只接受由当前规则编译的计划。

工作树必须以冻结 commit 创建并校验实际 HEAD；进程先以 suspended 状态加入受管 Job，登记进程身份后在与停止/撤权相同的 DB 串行区复检，成功才恢复执行。已停止或授权已撤销不得再恢复启动；整树终止后至结果封存再次检查停止和当前授权。验证用本机无模型子进程和临时 Git/DB；缺验证宿主的通用命令仍保持关闭，Job Object 仅证明过程整树停止。

Windows 的普通 SDK 注册可返回 npm 包装器路径。仅从固定 npm 安装结构定位与登记版本一致的原生二进制并绑定其哈希，包装器不被启动；CLI 配置按已采用组合的 `.git` 项目根和系统配置检查，私有配置不读取 AppData 祖先的个人 `.codex`。实际主机的模型及 CLI 沙箱未独立验证。

验证中：正式 crate 执行回归 58 通过、0 失败；无模型本机 worker 完成冻结、授权、固定基线、文件执行、封存及 verifying，撤权或停止在 suspended 阶段会阻止用户指令执行。实测和未覆盖项见 [验证记录](../Test/REPORT-CR107-FEAT019-受管执行验证.md)。

## 9. task_design_rerun：任务页执行操作设计（软件未接线）

同一 `NestCraft@D:/work/NestCraft + FEAT-019`，本阶段只设计／验证，不修改 `src`、后端、依赖或配置。采用 [UI-FEAT-019-v2](../UI/文档/UI-CR107-FEAT019-任务页执行操作.md)；保留 v1.3 派发树与详情、CR-026 冻结和权限边界。工作包预览/确认、供应商模型选择/冻结、独立授权/启动分别执行，停止中与已停止由宿主事实区分，unknown 保锁且禁止立即重跑，进程退出仅待验证。当前任务页缺动作的状态不因设计交付改变。

必需义务：`E19-UI-01` 覆盖任务列表空/加载失败、工作包全集/未执行 Story 原因/新旧版/缺源方法权限、登记组合缺失、计划/授权/运行/停止/unknown/verifying；`E19-UI-02` 采用 UI-CR049-v1（规范 hash `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`），覆盖列表、详情、弹窗正文和嵌套义务的浅深宽窄滚动、连续/停止 700ms、无悬停唤醒、保宽/焦点/选区和表单选择草稿；`E19-UI-03` 不用合成进程／授权作软件证据。实际结果见 [设计验证](../Test/REPORT-CR107-FEAT019-任务页操作设计验证.md)。

后续软件文件预计为 `src/modules/projects/Workspace.tsx`、任务操作组件/样式与 `src/api/index.ts`；若需任务级预览投影，受管执行模块对应增加可信查询。**尚缺 task-scoped 工作包读取/预检契约及完整数据**：不能从前端卡片拼造权威包，不能把缩减的 `PackageView` 视为含全集正文/处置原因。精确已有接口和拟议投影见 UI 文档「软件接线约束」。数据库继续复用 DB-CR047 的包、源、义务、映射和运行 receipt；设计层无迁移。

进入接线前需将预览契约、可信用户 actor 来源、动作失败与源变化的实际状态覆盖及文件责任登记；再按同视口/主题/数据逐状态保存设计／软件证据，复跑 UI-SCROLL-001。浏览器稿技术验证仅支持设计待评审，不证明 Tauri/WebView2 或真实模型、沙箱和验收链。

## 10. 任务级工作包与计划授权接口

本次续接身份 `feat019_finish_from_draft`（`NestCraft@D:/work/NestCraft + FEAT-019`），沿用 CR-107 正式开发授权。复用 E19-01／02／05 与 E19-UI-01 的数据要求；本步范围是 `execution.rs`、`execution_worker.rs`、FEAT-019 专属冒烟契约与测试，Tauri 注册由协调层处理。没有新增数据表或改变交互；本步 UI-SCROLL-001 不适用。

- 只读预览按项目、批次、Feature、Story 找包，`prepared`／`confirmed` 中必须恰好有一个当前项；零项或歧义不允许确认、冻结、启动。历史展示序号只在当前任务范围内解析，不能代替包 ID、实际修订或指纹。后端校验不依赖前端的预览状态：确认时重新校验当前任务、包 ID／修订／指纹、完整源和义务。历史元数据可显示，原件变化后不拿当前正文补旧快照。
- 授权仍独立于冻结和启动，只收项目与计划及可选过期时刻，拒绝自报 actor/source/scope；宿主记录本地用户、用户操作、单任务。没有身份服务，稳定身份只用于本机审计，不宣称实名认证。
- 本步不从任意排队记录造包；普通派发若尚未保存可信的 Story 处置与验证方法，明确保留缺包/缺方法阻断。验证覆盖完整投影、跨项目、歧义/旧包、源变化/漏项、授权来源与字段拒绝。

## 11. cr107_feat019_task_page：正式任务页执行接线工作包

执行身份 `NestCraft@D:/work/NestCraft + FEAT-019`；沿用 CR-107 明确开发授权。承接 §5 的 CR107-E19-01～07、§9 的 E19-UI-01～03，范围是任务页、任务专用组件/CSS、任务 TS 接口和 `execution.rs`／`execution_worker.rs` 对应宿主投影及动作校验。同步页、重跑、生产验证与其他 Feature 不纳入。数据继续用 DB-CR047 和既有执行账本，无新增表。

- 采用已登记并实查通过的 UI-FEAT-019-v2（HTML `A2DB5822…`、CSS `3509E68E…`、JS `5ABDA2FB…`，见设计验证）。UI-SCROLL-001 采用 UI-CR049-v1，规范 hash `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`、CR-049 `FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`。列表、详情、预览正文及义务列表维持原生滚动和固定占位。验证同视口、主题、状态成对取证，真实滚动才显、连续滚动续期、停止 700ms 后隐藏、嵌套隔离与焦点/选择保持。缺成对证据时保持未验收。
- 预览从 `execution_task_package_preview` 读取历史序号、Story正文及义务。确认传任务 ID、服务端包修订和指纹；已确认包必须当前且无源/义务阻断才开放冻结。模型组合只允许已登记可用条目，实际能力由宿主复核。计划状态附冻结时的宿主组合，并区分从未授权、失效与已撤回；独立授权只提交当前选中计划 ID，由宿主核对和登记。
- 启动只提交当前任务、所见冻结计划指纹和单次幂等键；停止只提交当前任务和所见受管回执身份。宿主拒绝换计划或偷换停止目标。任务详情按切换拆分状态和顺序读取，attempt/fence 不匹配的回执不代替当前状态；未知响应不自动重放。退出后的展示使用当前交付查询，历史评估不能升级到成功。

正式接线已进入验证中。Edge 中加载正式 React 任务详情和本机合成 IPC 的稳定轮 62 项通过，8 组动态滚动、0 未捕获 JS 异常；完成 1280×720 浅色与 390×844 深色的实际组件取证。模型供应商、工作包、计划、运行回执为隔离测试样本，不能替代完整桌面、真实 CLI 或用户验收。普通派发目前没有从可信来源保存完整处置与验证映射的建包通路；无包仍明确阻断，不自动填充。见 [任务页执行验证](../Test/REPORT-CR107-FEAT019-任务页执行验证.md)。

## 12. 可信需求派发准备（FEAT-019 宿主工作包）

2026-11-27，隔离目录 `D:/work/NestCraft-cr107-integration`，同一 CR-107 编码授权。承接 CR107-E19-01/02/03/07 与 STORY-068 AC-01/03/04、STORY-059 AC-01。只修改执行账本事务复用、权威派发模块、受管启动基线复核与定向测试；共享 IPC 注册由协调层登记。复用 DB-CR047 与既有批次、任务、工作包、义务映射表，无新增数据表。本包不改页面：设计 CR026 v4 与任务页 v2 缺少普通派发逐 Story 处置、验证方法缺项与准备回执的可操作覆盖，先提供后端可验证合同。UI-SCROLL-001 本后端无受影响容器；正式页面接线前仍须先完成并登记有效稿。

- 主窗口只读预检按项目与单 Feature 重读权威清单及当前干净 Git 基线；逐 Story 返回源指纹及 AC／场景覆盖，列出缺失或不唯一的方法。源 `scenario.verification.method` 必须直接声明交付域的 `review:`、`manual:`、`visual:`、`dynamicVisual:` 或 `command:sha256:` 引用；自然语言不自动升级，AC 由覆盖场景提供唯一一致的方法。只编译引用，不执行任何命令；滚动义务只接受动态视觉。故事的源、方法、执行处置及原因冻结在正式工作包。
- 用户提交只包含项目／Feature、刚审阅的源与 Git 指纹、每条 Story 的处置及依据、请求键。宿主独立重查全分母，跨项目、旧版本、缺失、换基线、无正式方法或不完整映射即拒绝。保存以一次 SQLite immediate 事务写入批次、任务、未确认工作包与完整验证映射；同请求键和同摘要幂等，不跨项目。写入前后二次复核正式源和 Git 事实；回滚不留孤儿批次。不产生执行计划、授权、进程或通过证据。
- 新派发批次的任务已绑定正式 Git commit；冻结、启动时若当前基线变化返回边界错误，不替用户换基线。先测试真实临时仓库与正式源：完整准备、重投、换源／换基线／跨项目、漏处置／方法、映射写入失败回滚、无授权和执行记录。普通页面、真实模型和用户验收单列未验证。

### 12.1 派发准备受检续接

执行身份 `feat019_dispatch_backend_recovery`，仍为 `NestCraft@D:/work/NestCraft + FEAT-019`，承接 §12 的原授权、源版本和文件边界。编译器只接受正式源中明确登记的方法：相同 AC 覆盖于不同场景时必须采用一致方法；明示 `UI-SCROLL-001` 或直接引用该规范的场景必须采用动态视觉。验证引用仍不等同于证据或可运行命令。需要依赖产物的任务仍须在实际依赖来源、映射和消费约束具备后验证；本增量不从自然语言猜测任务依赖，也不实现替代任务或恢复流程。

宿主额外核对已编译源是否属于所见 Git 提交，防止忽略或暂不追踪的文件被误当作执行基线。SQLite immediate 事务内先检查同一项目／Story 的活动锁，不能靠新 HEAD 给仍待对账的任务生成第二次派发；完整重确认和替代关系仍按 DB-CR047 处理。幂等重投只返回已写回执，逐项核对实际任务和验证映射；同时封闭旧通用 IPC 对受管包身份和映射的写入。任务页确认与受管启动读取包时复核相同映射。没有新增表、正式页面或需要检验的滚动容器。

正式 Rust `commands::execution::` 回归实测 68 通过，其中新增宿主派发 5 项；结果及覆盖边界见 [可信派发准备验证](../Test/REPORT-CR107-FEAT019-可信派发准备验证.md)。普通需求页、真实模型、依赖产物与用户验收保留未验证。

### 12.2 可信派发 D1 正式前端接线工作包

2026-11-27，执行身份 `NestCraft@D:/work/NestCraft + FEAT-019 / feat019_ui_clean`，沿用 CR-107 明确开发授权与持久工作包 `CR107-dispatch-software-next-task.md`。仅允许需求派发弹窗、需求至任务定位、专用组件与样式、派发 TS 契约及本 Feature 的验证记录；不修改 Rust、共享壳、其他 Feature、依赖或桌面发布产物。工作树 `D:/work/NestCraft-cr107-integration`，基线 HEAD `232b00094bcb82e4574e42cada5d6eb89f810438`；旧前端写者均已停止，宿主来源修复由独立 FEAT-019 子包负责。复用 DB-CR047，无数据库变更。

| 义务 | 来源与版本 | 实现文件与验证计划 |
| --- | --- | --- |
| E19-D1-01 | STORY-068 AC-01、03～04、06；UI-FEAT-019-D1 SC-D01～03 | `Workspace.tsx`、`RequirementsDispatch.tsx`；宿主全分母预检、单 Feature／单 Story、每条处置、只读义务及方法、草稿与已阅失效；保留旧特性会话入口。真实组件正负向测试。 |
| E19-D1-02 | STORY-059 AC-01、09～10；D1 SC-D04～06、宿主 §12 | 相同组件与专用状态模块；稳定完整请求仅提交一次、成功显示真实回执并定位真实任务。未知保存原请求，关闭重开／换范围不能解锁；核对后任何拒绝仍不能证明原提交未落账。真实组件合成 IPC 回归，不执行真实 CLI。 |
| E19-D1-03 | D1 设计资源：HTML `63474E591331A215EFA86F0B6622ABF57982BEE77CC6544CBE2B3E1B93320C44`、CSS `1890122ED84E56AEB6687279B0C25FF1793E8126802BFC8A8174BF9A0D2E663B`、JS `2BA1C9E175A8A0783DC93F912875CA6D0262033D0D82C351444C2BF8B9847259`；唯一入口 `仿真原型UI.html?design=cr107-dispatch-preparation` | 采用已登记并打开验证的设计，不改底层需求布局、无软件演示控制器；专用 CSS，浅／深 × 1280×720／390×844 同条件成对截图与目视，差异如实登记。 |
| UI-SCROLL-001 | UI-CR049-v1，规范 hash `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`；CR-049 hash `FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2` | 弹窗正文／内嵌义务列表，复用 `src/components/scrollbar.ts`，浅深宽窄八组动态：初始／悬停隐藏、实际滚动显示、连续续期、700ms停止、嵌套隔离、保宽及输入选区草稿；截图序列，不以 class／构建代视觉结论。 |

准入核对：D1 可操作稿和场景已登记，覆盖读取／错误／未选择／未就绪／源或基线阻断／缺方法／准备中／成功／未知；软件接线后普通需求路径和真实 WebView2 由协调层集成检查。已知独立审查的同键源变化不能证明原提交未落账，前端核对分支必须保持未知并锁住旧请求。技术检查不代表 Story 全 AC 或用户验收。

2026-11-27 接线结果：[报告](../Test/REPORT-CR107-FEAT019-可信派发界面接线验证.md)。隔离 Edge 组件/IPC 夹具 28 项通过，浅深宽窄同条件截图成对；React/主题样式/`scrollbar.ts` 实际来源，IPC 和项目清单为合成测试数据。真实桌面 Tauri/WebView2、普通需求路径与重启未知请求尚待协调层验证。

### 12.2 源全集与原请求回执修复工作包（2026-11-27）

执行身份 `feat019_source_repair`，唯一 `NestCraft@D:/work/NestCraft + FEAT-019`，沿用 CR-107 用户正式开发授权。旧后端 writer 已停止；本包仅修改 `execution_dispatch_preparation.rs` 与本域 Story/LLD/验证，不修改前端、需求编译器、其他 Feature 或共享注册。关联 CR107-E19-01/03/05、STORY-068 AC-01/04/06、STORY-059 AC-01。

- `E19-SOURCE-01`：派发预检、准备和提交前复检必须把基线 Git 树中的整个正式 `docs/Plan` Markdown 路径集与磁盘权威枚举逐项核对。稀疏检出、skip-worktree、非当前特性的元信息变动均不能缩小完整分母。每个源须为普通文件、路径和字节属于所见提交，目录枚举/路径编码/容量未知即阻断。Git 命令输出有界，不接受“Git clean”独自证明全集。
- `E19-RECEIPT-01`：同请求键存在时，在一个只读数据库快照内核对原项目、Feature、源/Git 指纹、范围、完整 Story 处置、包内容指纹和映射，再返回已持久化事实。该核对不从当前文件重新编译、不重建批次、不改变包/任务/映射或授权；源变化后“已经建账”和“当前仍可执行”分别成立，后者由任务页/启动门禁继续复核。原键冲突或记录损坏保持错误/未知，不能改成未执行。
- `E19-DEPENDENCY-01`：现行正式场景模型只有 Given/When/Then、设计引用、实现引用和验证，未定义可权威编译的任务依赖及逻辑产物键。因此本包不能从自然语言生成依赖，不声称 `dependencies=[]` 已覆盖依赖验收；STORY-068 AC-04 的外部产物消费继续未验证。
- 验证：临时 Git/SQLite 中正常完整准备；同提交稀疏省略任意已提交 Story/Plan 原件（Git clean）拒绝且无新增账；隐藏的非当前 Story 所属变更拒绝；成功后改源/HEAD仍只读取得同回执；请求参数冲突/映射篡改拒绝。复跑正式执行模块与全 targets。此后端包没有 UI/滚动区域或数据表变更，UI-SCROLL-001 不适用，D1 普通页面与完整桌面由协调层另验。

本节为实施前方案，实际结果后续写入报告；当前不登记新 AC 通过。

### 12.2 实测结果与交接

2026-11-27，本包新增3个源全集/回执用例与原5个派发用例共8通过，正式 `commands::execution::` 模块71通过、0失败；`cargo +1.95 check --all-targets` 通过。首轮夹具未规范化 Windows temp 路径造成3项Root mismatch，修正仅夹具路径后完整复验，记录保留。见 [可信派发准备验证](../Test/REPORT-CR107-FEAT019-可信派发准备验证.md#源全集与原请求回执修复实测2026-11-27)。源/Git变后同键仍可核对原持久化回执，但当前包确认/启动继续拒绝旧源；不是新包有效性或自动授权。源依赖schema、任务替代/取消、普通需求页、最终桌面全链与用户验收保持未验证。

### 12.3 D1 原请求持久恢复工作包（2026-11-27）

执行身份 `feat019_dispatch_restart`，唯一 `NestCraft@D:/work/NestCraft + FEAT-019`，CR-107 编码／本地测试授权不变。修复 FIND-DISPATCH-03：宿主账本未丢，原请求只在模块 Map 导致新 WebView/PID 无法核对。文件限 `RequirementsDispatch.tsx`、本域持久层及测试、D1 设计与本域记录；不改 Rust、IPC/schema、共享探针或构建发布配置。DB-CR047 原账本继续复用，无 SQL 迁移。

| 义务 | 源／采用版本 | 实现与验证计划 |
| --- | --- | --- |
| E19-D1-R01 | STORY-059 AC-09/10；SC-107-E19-D06；UI-FEAT-019-D1 v2（hash 见 UI 说明） | 完整原快照及稳定键先在 WebView 所属 IndexedDB `nestcraft-managed-dispatch` v1 的 `pending` store 以 strict durability 事务提交，完成回读才发 IPC。按项目唯一；无存储保证则拒绝发送。 |
| E19-D1-R02 | STORY-068 范围约束；原请求项目、Feature、Story、源/Git | 结构及字段白名单、版本与项目归属核验。读取错误／不兼容保留原记录、禁新提交／重放；每项目 Web Lock 覆盖保存→发送→回执清理，第二视图不可并发；其他项目独立。快照只含原请求、执行 Story、Feature 标题，不存凭证和额外正文。 |
| E19-D1-R03 | SC-D04～06；现有宿主回执合同 | 无自动 IPC；用户主动核对只发完整原输入。回执验证项目／Feature／批次／包及执行任务集合；只有有效回执或首次事务前明确拒绝可按同键 CAS 清理；拒绝／断链／异常回执仍保留。重启不恢复“首次”身份。 |
| E19-D1-R04 | UI-SCROLL-001，UI-CR049-v1 `B614AE94…F0F7B67E`；CR-049 `FA02FFC6…A6FBEE2` | 沿用弹窗正文／嵌套义务，浅深宽窄、初始／悬停／滚动／连续／700ms隐藏／嵌套隔离／输入选区；D1 v2 设计 90/90，8 组动态。正式组件复验与成对图，真实新 PID 同资料目录由协调层重建后验收。 |

存储兼容：v1 单项目保留原记录直至经核对清理；未知 DB/记录版本、受损和错误项目字段不迁移或删除，不作命令或解锁依据。IndexedDB 属于应用 WebView2 origin 与用户资料目录；必须使用同目录恢复，用户删除该目录不在本机原请求恢复保证内。未使用 localStorage/sessionStorage 作为生产账本，原纯内存 Map 没有可迁移的落盘历史。构建、真实模型和用户验收结论分别记录。

本包实际结果：[原请求重启恢复验证](../Test/REPORT-CR107-FEAT019-原请求重启恢复验证.md)。正式组件恢复14/14、同稿浏览器／动态回归28/28、旧组件回归28/28，设计唯一入口90/90（8动态组／46图）、类型检查通过；没有把浏览器新 PID 代替真实 Tauri 新 PID。生产源 `RequirementsDispatch.tsx` `A6204199…`、`dispatchRecovery.ts` `D8194067…`；本包 writer 已交接停止。真实数据库／宿主桥丢响应／重启后原批核对和最终用户验收仍由协调层继续。

成对目视续接（约20:00）：协调层明确未接受纵向间距例外，重新进入同包独占 D1 UI 文件。同主题／视口／数据／状态 computed 证实：软件全局 h3 为14px/1.4，而有效设计的范围 h3 为14px/1.6，分组 h3 使用浏览器1.17em/1.6；软件 p 为1.7、设计提示div为1.6。窄屏首 Story 上移3.90625px、宽屏5.109375px，不是允许差异。保持设计稿不变，本域 CSS 显式采用有效设计的字号、粗细及行高，原恢复行为／共享全局样式不改。先收集改前 computed 和成对图，再验相同条件坐标／高度并目视／动态复验；真实候选由协调层锁新hash重建。

同续接补齐原生 D1 显示缺口（E19-D1-R05，SC-D03/D04/D06）：先更新并核查 UI-FEAT-019-D1-v3（HTML `EF71C4D4…`／JS `60C394B2…`／CSS `1EB074B5…`），再由本域 `dispatchPresentation.ts` 只投影权威数据。来源摘要仅用同 manifest 对照到的相对 URI，不猜文件名；原 URI／行号和完整原文在原生details内保持可读。AC去重复的本编号／定义前缀，SC用正式结构标题，无对应结构／来源时保留原文／原路径，不能把 JSON 或自制标题倒灌为需求。输入草稿、已阅和持久原请求不因展开改变；恢复层仍沿用原版本。完整UUID、回执修订／任务／映射计数与控件順序先在稿中覆盖，不缩短真实身份来模拟一致。

当前最终结果见 [D1视觉差异补修](../Test/REPORT-CR107-FEAT019-D1视觉差异补修.md)：16行为项、44成对／动态项、94设计项通过；四配置10个锚点坐标／宽高差异0，明确的4px差异已修，新增展开内容也有实际连续／停止滚动与保输入证据。正式源 `RequirementsDispatch.tsx` `7117953F…`、CSS `AB87E2E2…`、presentation `C16F05FF…`、恢复层 `D8194067…`。本域writer已再次交接停止，真实原生新候选由协调层按新hash构建并让只读视觉包复验，未签用户／Story全量验收。

### 12.3 结构化场景依赖接线工作包

工作包：`docs/tmp/CR107-FEAT019-dependency-dispatch-work-package.md`。本段只定义 FEAT-019 的消费责任；依赖字段及其语义由 FEAT-003 源模型唯一确定，不从自然语言抽取依赖。FEAT-003 已交接稳定 API `RequirementScenario.artifact_dependencies: Vec<ScenarioArtifactDependency>`，包含前置 Story、逻辑产物键及可选 `expected_revision`；原字段缺失由权威 parser 明确编译为空集合。FEAT-020 未冻结逻辑修订标识，非空 expectedRevision 在源解析时明确返回 `SCENARIO_DEPENDENCY_REVISION_UNRESOLVED`，规范文件 SHA-256 也不当作已知逻辑修订。FEAT-019 仅消费完整且 ready 的编译结果，不丢掉这些阻断。

- 完整 `compile_feature_manifest` 是本机宿主权威来源。每个场景的显式空依赖与未声明/未编译依赖须可区分；所有场景依赖参与 manifest/item hash、prepared request digest 和正式 `CreateBatchInput`。预览与 prepare 分别从本地权威源重新编译，IPC 不接受调用方自报边。
- 对每个显式依赖复核前置 Story 存在、同项目且所属范围有效；拒绝自依赖、重复边、回路、非法逻辑产物键，以及后置 Story 被处置为 execute 而前置被 deferred/cancelled/notReady 的情况。完整声明图和任务子集映射分别校验：缺依赖或把前置排除于本批次不得被静默删边。
- 当前账本 `CreateBatchInput.dependencies` 仅支持同批次 predecessor Story 到 task 的映射。若权威图含跨批次/跨 Feature 前置，而无已验证的持久权威 task 映射，FEAT-019 必须阻断该执行范围，不能以空依赖批次继续。`gateState` 前置完成只证明任务状态门禁；在 FEAT-020 的逻辑键到实际产物 revision 绑定通过前，不声称下游已消费正确产物。
- request digest 绑定规范化的完整依赖图；相同请求重投只读取原回执并逐项对照，不重建依赖、不依当前新源篡改历史。确认/启动仍复核当前源与基线，旧工作包不会因重投而变成当前有效。
- 验证将覆盖完整同批拓扑、显式空依赖、依赖缺失/重复、自依赖/回路、前置不存在或非同范围、前置被弃置、遗漏或伪造 IPC 边、同键图漂移、跨批/跨 Feature 映射缺失及 FEAT-020 revision 未验证的失败关闭。范围严格限 `execution_dispatch_preparation.rs` 私有测试及本 Feature LLD/Story/临时报告；不修改执行账本公共接口或数据库。

状态：权威依赖图编译和失败关闭已接线，验证中。`derive_dependencies` 对所有 Story 场景编译完整图，并按本批处置派生规范化 `DependencyInput`；即使后继被延期，源声明的回路、重复或范围外前置也不能被隐藏。前置被 deferred/cancelled/notReady 而后继执行会拒绝；带 expectedRevision 的可执行依赖显式拒绝，未丢弃该约束。

FEAT-020 本轮交接仅有逻辑产物绑定提案，当前没有 producer 的权威输出声明、verified revision 查询或消费者快照存储。现行账本领取仅观察前置 task 的 `succeeded`，因此非空依赖图一律以 `DISPATCH_ARTIFACT_REVISION_GATE_UNAVAILABLE` 在任何持久写入前拒绝，不能保存一个日后会被不足门禁放行的 queued 后继。完整同批拓扑能被编译，但尚未开放真实派发；空集合也必须先由完整权威编译证明，生产代码不再直接写 `dependencies: vec![]`。manifest/场景 item hash 及 package/request digest 已绑定源声明；当前没有非空图回执，非空图及消费快照的专用摘要版本须随 FEAT-020 门禁开放一起冻结，不能先把未验证图写入旧回执。

当前受管回执核对、工作包确认与启动沿用 `validate_managed_mappings`，增加对账本依赖行的直接查询；任何额外、跨项目标记或损坏投影的依赖行均拒绝，不让 `read_batch` 忽略坏行后当作空图。历史源/Git 变更后依然只读核对原回执，而当前执行继续复核源。STORY-040 AC-01 的结构化图校验仅覆盖本次用例；AC-03／STORY-068 AC-04 的实际产物消费仍未验证。

本包无前端/渲染/滚动容器变更，UI-SCROLL-001 不适用；依赖预览若需新增可见 UI 仍须另有适用可操作设计覆盖。实际正式源码检查与测试结果记在本节交接记录，不把编译或临时夹具当作真实消费、用户验收或软件完成。

### 12.3 本包实际验证（2026-11-27）

正式库已由 Rust 1.95 编译。原测试 EXE 初次直接启动出现环境已有的 `0xc0000139`，依仓库既有方式仅对临时 EXE 副本嵌入 Common Controls v6 manifest；未改生产配置、原 EXE 或测试断言。

- `commands::execution::dispatch_preparation::tests`：**14 通过、0 失败**，其中本包新增6项。覆盖完整合法同批图的精确三字段派生及写前修订门禁、范围外前置、前置弃置、完整图循环、跨场景重复、expectedRevision 原件阻断、未就绪清单不得作为空图、调用方不许自报边，以及回执/确认拒绝注入额外边且不重写原账本。原8项源全集、同键历史回执、映射与事务回滚回归全部通过。
- 完整 `commands::execution::` 中间候选：77通过、3失败；失败均在 FEAT-020 新增用例 `consumption_is_authorized_source_bound_and_immutable`、`logical_revision_requires_real_declared_file_and_current_delivery`、`output_seal_empty_stale_attempt_and_unknown_are_never_verified`，夹具把尚未受 FEAT-003 接纳的 `artifactOutputs` 放进场景对象，权威 parser 报未知字段。本包不修改另一 Feature 测试来取得泛化通过，完整执行模块仍待接口集成复验。
- 本文件源码 `rustfmt +1.95 --edition 2021 --check` 与限定 `git diff --check` 通过；本包对应 all-targets 检查通过，保留仓库已有 warnings。更早整库通过数不作为此次跨 Feature 新候选证明。

首轮新增注入夹具用自依赖行，被 SQLite 本身的 CHECK 约束拒绝，结果13通过/1失败；修正为两个真实任务间的额外边后重编译，最终14项通过。该失败属于测试夹具、未曾计入通过。当前生产非空依赖派发仍在修订门禁缺失时失败关闭；合法图编译测试不代表实际产物消费、跨 Feature 执行、真实 CLI 或用户验收通过。

### 12.4 可信修订领取与实际消费（实施工作包）

执行身份 `NestCraft@D:/work/NestCraft + FEAT-019 / feat019_dependency_worker`，沿用 CR-107 明确开发授权；工作树 `D:/work/NestCraft-cr107-integration`。允许文件仅为 `execution_dispatch_preparation.rs`、`execution.rs` 的依赖迁移/模型/领取及测试、`execution_worker.rs` 的消费/复核/封存及本域文档。采用 FEAT-003 typed 输出/依赖及 FEAT-020 已交接的 `resolve_verified_artifact` / `freeze_artifact_consumption`，不复制其核验权威。关联 STORY-040 AC-01/03/07、STORY-059 AC-01/09/10、STORY-068 AC-04/06。无界面/滚动区域变化，UI-SCROLL-001 不适用。

| 义务 | 实现与验证 |
| --- | --- |
| E19-CONSUME-01 | 宿主编译完整依赖图并精确匹配生产声明；同批、同 Feature，拒绝缺键、弃置前置、循环、重复、跨域及 IPC 自报边。新 v2 派发摘要绑定规范图和 expectedRevision；历史 v1 仅可保留空图。定向派发与回执篡改测试。 |
| E19-CONSUME-02 | 领取短事务内逐边调用可信修订服务，消费者授权/源/计划与实际 revision 同事务冻结；只有 succeeded 不足放行。无依赖不新增授权要求；旧有未声明逻辑依赖失败关闭。正向临时 Git/DB/真实文件及撤权/旧计划/改文件负向验证。 |
| E19-CONSUME-03 | 独立工作树中使用专用 `.nestcraft-dependencies`，不覆盖业务路径；普通文件/路径/hash/bytes/总量核验，完成前不启动进程。冻结映射包含生产者、逻辑键、修订和消费路径；写入 prompt、宿主 manifest 及 receipt。运行边界/心跳/结束逐项重核原修订和副本。 |
| E19-CONSUME-04 | 部分复制/元数据错误、链接/穿越、撤权、源变化、旧 fence 和 unknown 均阻断；不偷偷替换修订。临时本机进程夹具证明准备失败不运行。真实模型、跨批/跨 Feature、自动技术结算/集成和用户验收不由夹具替代。 |

数据迁移与兼容见 [DB-FEAT019 的 CR-107 消费增量](../DB/DB-FEAT-019-任务执行数据设计.md#cr-107可信依赖消费增量)。本节是实施前方案，实际测试结果另记；不把计划记为通过。

### 12.5 可信技术结算续接方案（2026-11-27，实施前）

唯一执行身份 `NestCraft@D:/work/NestCraft + FEAT-019 / feat019_consumption_settlement`，原消费 writer 断线已停止。授权沿用 CR-107，工作树仅 `D:/work/NestCraft-cr107-integration`；源码限本域 execution/worker/dispatch，不并改 FEAT-020 的交付与验证器、共享注册或 UI。关联 E19-CONSUME-02/03/04、STORY-040 AC-03、STORY-068 AC-04/06。此包无新增页面或滚动容器，UI-SCROLL-001 不适用；后续主窗口入口及可操作设计由 FEAT-020 接线工作包承担。

worker 的物理进程结束和制品封存仍进入 `verifying`，它不自动签署业务验收。增加仅可信宿主可调用的 `settle_verified_task`：调用者必须持有由真实主窗口创建的 `TrustedMain` 类型；输入只接受项目、任务及预期 worker 回执、attempt/fence、plan、交付 binding，不接受 actor/outcome/技术通过自报。AI 目录不暴露该写入口。

结算在一个 `BEGIN IMMEDIATE` 短事务内执行：独立读取最新 sealed worker 回执和当前任务，拒绝 stop/unknown/finalBlocked、旧回执/attempt/fence/plan；复核完整依赖文件；调用 FEAT-020 的不可由 JSON 构造的 `prepare_technical_settlement`，从现行完整源、制品及可信证据独立得到当前技术通过证明。只有完整 assessment 通过且绑定吻合时，复用本域状态机的事务内 CAS 将 `verifying` 转为技术 `succeeded`，更新受管回执的当前 assessment 并追加 `task.technical_settled` 事件。提交前再次核验当前证据，任何更新或事件失败整体回滚。事务不运行 worker 或验证命令，只进行现有受限原件/Git 状态核验，不把历史报告当当前证据。

幂等重提仍复检当前来源/授权/制品；仅已存在相同 attempt/fence/plan/回执/交付绑定的可信结算事件时返回当前终态，不再写事件或释放新的执行权。直接注入 `succeeded` 但缺该可信事件不能借重提补签。旧/失败/未知和换源不重放；结算只解除本任务技术活动锁，不写正式 Story 为已完成、不确认用户验收。复用 DB-FEAT-019 的任务/事件与 worker 回执，无新 SQL 表或迁移。

验证计划：既有真实本机 producer worker → 当前封存 → 可信完整 review → 本服务技术结算 → consumer 领取、精确复制并实际读取；保留伪终态缺证据拒绝的独立负例。覆盖缺证据、旧输入、撤权/未知/换源、事务事件失败回滚、同当前绑定重复幂等与制品变化后的拒绝。实际模型、完整主窗口及外部环境由集成另验，本节不记录未经执行的通过结论。

### 12.5 可信技术结算与消费实测（2026-11-27）

受检续接 `feat019_settlement_finish_v3` 沿用原授权和本域白名单；两个旧 writer 已停止，三个本域源码没有在本续接重写。正式 Rust 原生链 1/1 实测通过（23.00 秒）：producer 真实封存后 `verifying`，完整当前 review 经不可由 JSON 构造的可信证书和短事务技术结算，consumer 随后冻结实际 verified revision、精确复制并由本机进程读文件。缺证据、伪终态、旧绑定、unknown、撤权/换源、事件失败和提交期间状态变化均拒绝/回滚；相同当前证明重提幂等，源/制品失效后仍拒绝。

同一测试 EXE 的 FEAT-019 范围 authority 3、dispatch 15、账本状态机 36、worker 12，共66通过/0失败；精确原生链包含于这66项内。当前全targets、限定rustfmt（skip_children）、diff检查通过。完整 execution 测试快照93通过/2失败，剩余两项属于FEAT-020的撤权终态和慢重核监督；其源在测试EXE之后继续更新，必须由责任包/主协调用新候选复验，不能说整个执行模块已通过。初次0项筛选、测试环境11项失败和跨域scope_rule编译失败均保留并区分于最终本域结果。

实际源码指纹、命令、逐项证据和未验证边界见 [可信结算与依赖消费报告](../Test/REPORT-CR107-FEAT019-可信技术结算与依赖消费.md)。同批/同Feature的本机消费已验证，跨批/跨Feature、集成基线、真实模型、完整主窗口及用户验收仍未验证；本包UI-SCROLL-001不适用。数据库沿已登记nullable列和append-only账本兼容策略，无本续接新增迁移，不把技术succeeded写成业务验收完成。

### 12.6 D1 来源指纹格式补修工作包（2026-11-27）

唯一执行身份 `NestCraft@D:/work/NestCraft + FEAT-019 / feat019_dispatch_hash_repair`，沿用 CR-107 开发和隔离本地验证授权；可写树仅 `D:/work/NestCraft-cr107-integration`。原 D1、execution／worker writer 已停止。只修改 `dispatchRecovery.ts` 的来源指纹校验、本域测试与合成设计夹具、D1 说明和本方案；`RequirementsDispatch.tsx` 仅确有必要才局部修改。本包不改 Rust、后端摘要、原请求、共享组件、IPC/schema、依赖、配置或桌面发布产物。数据库复用原 IndexedDB v1 strict durability 记录和 DB-CR047，不迁移已有存储。

根的真实 Tauri 诊断已确认 secure context、Web Lock、IndexedDB 和 strict durability 均可用，宿主 `manifestHash` 为 `sha256:` 加 64 位十六进制摘要，Git 基线为裸 40 位提交。恢复层只接受裸 64 位来源摘要，导致首次持久保存前错误拒绝，尚未发 IPC。这是 `isSnapshot` 与现行可信来源契约的格式错配；旧组件的裸摘要夹具未覆盖该边界。

| 义务 | 源与处理／验证 |
| --- | --- |
| E19-D1-H01 | STORY-059 AC-09/10、STORY-068 AC-04/06，SC-107-E19-D01/04/06：接受精确小写 `sha256:` 前缀和 64 位十六进制值；保留 v1 合法裸 64 位值兼容。仅检查格式，不剥前缀、不转换大小写、不修改原输入／请求键。真实宿主格式的持久回读和首次 IPC 前保存验证。 |
| E19-D1-H02 | 同一原请求的恢复和清理 CAS：不同格式或大小写仍是不同原值。新浏览器进程／同 profile 恢复同键同输入，错误格式不落盘、不发准备 IPC；前缀改写的清理拒绝且原记录完整保留。 |
| E19-D1-H03 | 先更新并实查 UI-FEAT-019-D1-v3.1 合成来源指纹和说明、准确 hash 及共享总览登记，再软件。SC-D01/05 指纹显示与重核、D04/06 回执／未知交互继续采用 v3；保留完整字段和原视觉。 |
| UI-SCROLL-001 | UI-CR049-v1，规范 SHA-256 `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`，CR-049 `FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`。来源文本增加前缀后复核浅深宽窄折行、正文／义务嵌套实际滚动／连续／700ms 停止隐藏、保宽／草稿／输入焦点与选区，保存成对动态证据。 |

实际结果见 [D1 哈希格式补修报告](../Test/REPORT-CR107-FEAT019-D1哈希格式补修.md)：真实前缀输入／恢复正向和12种畸形格式不落盘／不发 IPC、原 D1恢复16/16、设计94/94、浅深宽窄成对／动态44/44、间距锚点40/40、`npx tsc --noEmit` 与 `git diff --check` 均通过，0浏览器异常。恢复 TS 唯一生产文件 SHA-256 `9443472CDABCE521054AED3DCC934D918750197781CE95B01799084F75C7EDC1`；D1组件／CSS／presentation沿用已报告的同一指纹。实际 Tauri 新 PID 跨重启整链尚未由本包执行，需根锁定当前源码和UI hash重建验证；不把浏览器新进程等同于真实桌面重启，也不签整个 Story 或用户验收。

## FEAT-020 阶段证据面板挂载（2026-11-27）

本次执行身份为 `NestCraft@D:/work/NestCraft + FEAT-019 / feat019_phase_mount_v1`，授权沿用 CR-107「可以，就这么干，授权你开发」及继续完成的范围。源码白名单仅 `src/modules/projects/TaskExecutionDetail.tsx`；本节与独立交接负责设计准入及验证，不修改 FEAT-020 组件、协议、业务状态、依赖或其他任务流程。关联现有 STORY-041 AC-09～10、STORY-059 AC-07／09～10 和 STORY-068 AC-04／06；挂载不直接满足这些条目的完整验收。

采用[阶段证据 PHASE-EMBED-v2 准入](../UI/文档/UI-CR107-FEAT020-阶段证据计划.md#当前嵌入准入2026-11-27)及[任务详情有效基线](../UI/文档/UI-CR107-FEAT019-任务页执行操作.md)。根已登记唯一公开入口 `design=cr107-evidence-phase-embedded` 和总览，实际查看浅宽准备、浅窄确认及深窄冻结源。嵌入设计 SHA-256：index `EEC64484D9D1326EA5C90B5F8F6DE0816B060D1B8C08F120133D52AC9D5826FC`；JS `70B3BCB4A26FA9874DB4BA7525C81DDD5CAA5FAB81936036AE7885A5DF91A4BE`；嵌入 CSS `B4E087EA82D5B0F91594A1ABFEF8278886D6069962C6E4578DDC70E99359B555`。动手前任务详情 SHA-256 为 `C14135E206AA8D270D267B70828FE185D4E040F6DCFF5E88C8838F47456FE368`。

实现只新增 named import `TaskEvidencePhase`，在原独立验证 `TaskVerification` 前增加同层组件，传入既有 `scope` key、`projectId`、`taskId` 和 `active`。阶段审查在无 worker 或未封存 artifacts 时同样可以读取当前任务，不放在 `worker?.artifacts` 条件里；原验证的条件、回调、事件时间线和父页面其余结构保持现行逻辑。数据与权限由 FEAT-020 真实接口取得，不向父页面增加演示夹具或客户端业务状态。复用现有持久设计，无新增 DB／迁移。

| 义务 | 实现与验证 |
| --- | --- |
| E19-PHASE-MOUNT-01 | 组件是任务详情根 JSX 下原验证前的直接兄弟，任何封存前状态可达；使用 TypeScript AST 检查条件层级和顺序。 |
| E19-PHASE-MOUNT-02 | `projectId`／`taskId`／`active` 原样传入，`key={scope}` 隔离切换任务；TypeScript 检查与 AST 属性核对，不生成演示值。 |
| E19-PHASE-MOUNT-03 | 原验证仍仅在 worker artifacts 存在时显示且原 props／回调不变；最终 diff 仅两行源码增量，重建验证由根统一候选执行。 |
| UI-SCROLL-001 | 已全文读取[UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)及[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)，hash 分别为 `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`／`FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`。父任务详情及动态挂载后的内列表／弹窗／输入继续实际滚动显示、末次滚动700ms隐藏、hover/focus不唤醒、保宽／草稿／选区／嵌套；本挂载不修改滚动样式或共享机制。实际动态和同条件设计／软件成对目视由根锁定最终候选后与 FEAT-020 联合验证，静态挂载检查不能代替该门槛。 |

回退方式仅删除本次 import 和挂载 JSX 两行，不删除原证据、Task 或其他数据。最终源码指纹、静态检查和未验证项登记在本次挂载交接中；仍不得据局部接线宣称完整 Story、阶段面板功能、真实 IPC 或视觉验收完成。

本次接线验证：TypeScript `npx tsc --noEmit` 退出0；AST五项核验通过（唯一挂载、任务详情直接兄弟、精确参数/key、位于原验证前、原验证仍带 artifacts 条件）。从最终源码精确去掉新增两行后，字节摘要与动手前一致，确认没有额外父组件改动；最终 TaskExecutionDetail SHA-256 `D6C9CA3250C7DBFE0D677678C43479E48C0511572C632E646D10FB516BC0DB50`，`git diff --check` 通过。最终 FEAT-020 源码仍在独立补全，本结果不替代后续同候选整应用构建、真实 IPC 或 UI-SCROLL-001 动态／成对视觉；这些保持未验证，由根集成。交接见 `docs/tmp/CR107-FEAT019-phase-mount-handoff.md`，本 writer 已停止。

### 12.7 D1 提交后来源／Git 变化拒绝投影补修（2026-11-28）

授权沿用CR-107明确开发授权及用户持续完成要求；执行身份FEAT-019 / d1_changed_fix_v1，源码只允许`RequirementsDispatch.tsx`和必要的本域CSS，本包不改宿主、恢复存储、设计、其他Feature或共享导航。关联SC-107-E19-D05、STORY-068 AC-01/06与STORY-059 AC-09/10的准备入口子范围。最终原生v2的自动检查通过后，实际目视发现：首次提交后宿主明确返回来源／Git变化拒绝，软件自动刷新并保留整表单，与有效D1 `changed` 状态不符。

采用[现行D1 v3.1](../UI/文档/UI-CR107-FEAT019-可信需求派发预检.md)既有可操作SC-D05（HTML `EF71C4D43D754A57EDB45891645259656BD5C484191F7EBF5725BCC587ED6AD5`、JS `5C18142C63D4623F51A66DFAD5E76EB8C0511A2E7EBA1BD1DB544FAA1263A9B3`、CSS `1EB074B5BE42E4C6C81CF7156BBA83C015296E49F9B3062D5ACB8FAC5705974E`）。开发前已实际查看浅1280及深390 changed状态；设计覆盖已存在，不变更设计版本，不以软件现状覆盖稿。

方案：新增瞬时来源变化拒绝投影，仅首次明确在写前拒绝的源／Git变更进入；显示现行单条“本次未准备批次”提示和关闭／主操作重新预检，不呈现旧表单或回执。该状态不自动读取新版来源，不开放新提交。重新预检由用户触发，清旧已阅但保留仍属当前范围的草稿处置和依据，再依据新源补齐失效项。回执未知及原请求核对仍保存原UUID及完整快照，不因来源变化解锁；其他宿主错误按已有分类保留。

DB复用原IndexedDB原请求及DB-FEAT-019账本，无新增结构/迁移。UI-SCROLL-001采用UI-CR049-v1，SHA `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`及CR-049 `FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`。拒绝短态无溢出不制造滑块；重新预检后的正文／义务嵌套需实际滚动、连续续期、末次700ms隐藏、hover/focus不唤醒、保宽/草稿/焦点/选区/嵌套隔离及同条件成对动态目视。专项拒绝/重预检/原请求恢复与tsc后，根按新候选复验真实宿主；在结果落盘前本节不记通过。

### 12.8 D1 告警边框视觉补修准入（2026-11-28）

本包为 FEAT-019 / d1_notice_border_finish_v3，承接断线的同域 writer，沿 CR-107「可以，就这么干，授权你开发」及持续完成授权。只允许正式源 `src/modules/projects/requirements-dispatch.css` 的告警边框属性；不改派发状态、恢复逻辑、文案、共享 token、滚动实现、后端或设计。关联 SC-107-E19-D05 changed 和 SC-107-E19-D04 原请求 unknown，以及 STORY-068 AC-01/06、STORY-059 AC-09/10 的 D1 子范围。原生核图发现产品告警边框与有效稿不同，不据此改设计。

沿用 D1 v3.1：HTML `EF71C4D43D754A57EDB45891645259656BD5C484191F7EBF5725BCC587ED6AD5`、JS `5C18142C63D4623F51A66DFAD5E76EB8C0511A2E7EBA1BD1DB544FAA1263A9B3`、CSS `1EB074B5BE42E4C6C81CF7156BBA83C015296E49F9B3062D5ACB8FAC5705974E`，任务样式 `ABA41DC8667C51BA4936014BE17D7A3F021792667FB983B3D919885A894E5E23`。准入前已实际查看浅深 1280×720／390×844 的 changed、unknown 八组成对原生历史图，标题、告警正文、按钮仍采用有效设计；差异为产品告警边框浅 `#f0ddba`／深 `#4a3a1e`，稿实际浅 `#e6e8eb`／深 `#32373f`。设计 token 没有 `--warn-line`，稿的 `.notice.warn` 回退到 `--line`；产品 token 定义了不同告警边框。方案只拆出 `.rd-message.warning { border-color: var(--line); }`，等待徽标继续沿原告警色，不扩大影响范围。

DB 不适用：仅一个本域颜色属性，不新增或改变持久化数据。UI-SCROLL-001 采用 UI-CR049-v1（规范 SHA `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`／CR-049 `FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`）。changed 短态与正常单请求 unknown 无溢出，不制造滑块；正文／长 unknown 若天然溢出，以真实滚轮两次间隔小于700ms验证连续续期、最后滚动后隐藏、保宽/草稿/焦点/选区/嵌套隔离，并保留成对动态图。重预检后的正文和义务列表复核继承机制，不修改共享滚动源。

验证：四配置 changed／unknown 真实组件对独立设计页面，保持同样主题、视口、DPI 与聚焦／滚动条件，记录色值/几何和全部新图实际目视；正常及反向样式加载顺序检查；沿既有状态与恢复测试验证不改原请求；tsc 与前端构建。根在本 writer 停写后统一新桌面候选并做受影响原生复验，本局部组件结果不替代最终 Tauri 候选或用户验收。回退仅撤回本告警边框局部属性，不删原请求或账本。

补修实际结果：唯一CSS最终 `A931CD0CD504AAF1BC0F40A5FE64E4307EA47A7E1CC38E13DAEB83D32EE0D90A`，组件仍BBF5DEC…；本域41检查／8静态对／20动态组全部通过，0浏览器异常。18张1:1 PNG联系图覆盖96最终原图全部实际view_image核看，边框和适用滚动行为符合现行稿。真实两scroll间隔405～435.1ms，自首764.2～793.4ms但自末357.6～372.7ms仍显示，末次820ms后隐藏；草稿/焦点/选区/宽度/嵌套保留。原组件28和恢复16回归通过；tsc、前端build通过。全工作区diff-check受非本包索引末尾空行exit2，已交根，不写全局通过。完整[补修报告](../Test/REPORT-CR107-FEAT019-D1告警边框补修-v3.md)及[最终核对](../Test/cr107-d1-notice-border-v3-final-check.json)已落；writer停止正式源写入，根统一构建新candidate并完成受影响原生复验，不能据本域浏览器结论称旧v10已修或Story/用户验收完成。

### 12.9 D1 文本输入选区样式补修准入（2026-11-28）

执行身份 `FEAT-019 / d1_selection_cause_v18`，承接原生图审发现的 `EVIDENCE-D1-V12-FOCUS-COLOR-01`。用户 CR-107「可以，就这么干，授权你开发」及持续完成授权继续适用；本增量先核设计与方案，只有主协调明确开放本域源白名单后进入编码。唯一写树为隔离集成树；其他域、可操作设计、依赖、构建输入和 v12 候选清单保持冻结。

有效基准为[现行 D1 v3.1](../UI/文档/UI-CR107-FEAT019-可信需求派发预检.md)，通过[唯一入口](../UI/仿真原型UI.html?design=cr107-dispatch-preparation)映射到 `task-execution-status/dispatch/index.html`。该 HTML 直接引入 `workbench-v4/base.css`，其中现有 `::selection { background: rgba(43, 108, 246, .18); }` 对本弹窗文本输入生效。设计未变：HTML SHA-256 `EF71C4D43D754A57EDB45891645259656BD5C484191F7EBF5725BCC587ED6AD5`，JS `5C18142C63D4623F51A66DFAD5E76EB8C0511A2E7EBA1BD1DB544FAA1263A9B3`，专用 CSS `1EB074B5BE42E4C6C81CF7156BBA83C015296E49F9B3062D5ACB8FAC5705974E`，基础 CSS `E712B690942DC67AF55C3908AF6C6F7A844CC7867CF02D7F098347DBD8149E9A`。该规则早已属于有效设计，不修改正确稿迎合软件，也不创建并列设计入口。

事实：四配置同一原生进程、同一顶层 WebView2／CDP target 顺序采集，主题、视口、输入值、1..7 选区、焦点、字体及几何一致；软件选区呈系统蓝色，设计呈淡色。逐项计算样式为软件 `rgba(0, 0, 0, 0)`、设计 `rgba(43, 108, 246, 0.18)`。正式 `RequirementsDispatch.tsx` 直接引入 `requirements-dispatch.css`，实际文本控件为 `.rd-reason input[type="text"]`；软件共享基础层和本域样式均没有对应 author selection 规则。这是已证的样式漏实现，不能继续仅凭猜测归因操作系统焦点；具体新图颜色仍以补修后的同条件原生图为准，不以计算样式代替视觉通过。

方案只在 `src/modules/projects/requirements-dispatch.css` 新增 `.rd-dialog input[type="text"]::selection { background: rgba(43, 108, 246, .18); }`，不显式设置字体、文字颜色、焦点环、宽高或 overflow。D1 当前没有 textarea，不扩大到不存在的控件；不修改 `task-execution.css`，因它是其他任务页的样式，且不是 D1 独立引入路径。既有草稿、选区、提交、恢复、权限和 IndexedDB／SQL 均不变，无数据结构或迁移需求。

| 义务 | 本次范围与验证 |
| --- | --- |
| E19-D1-SELECT-01 | SC-107-E19-D02／D03、STORY-068 AC-01／06、STORY-059 AC-09／10的输入保持子范围；浅／深 × 1280×720／390×844，真实文本输入、原值与1..7选区保留、focus-visible、同字体及几何误差小于1px。新候选逐配置保存原帧／完整弹窗／输入局部图并全部实际目视；旧蓝色差异及失败诊断保留，不回写旧结果为通过。 |
| E19-D1-SELECT-02 | 编码前后核源与有效设计 SHA，只允许上述独立 CSS 一条新规则，其他源保持候选指纹；TypeScript／前端构建由主协调统一新候选执行，不能将 v12 EXE 图冒充修后结果。 |
| UI-SCROLL-001 | 采用 UI-CR049-v1，规范 SHA `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`／CR-049 `FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`。本次仅选区背景，正文 `.rd-main` 和嵌套 `.rd-obligations` 的滚动算法／CSS不变；原真实12组动态依据精确源与影响范围继承，明确保留原候选名称。补图过程复核焦点／选区不使无位移容器唤醒，输入值、布局和自然滚动曝光保持；若发生位移，仍按末次700ms及嵌套独立规则检查，不以隐藏滚动条取代采集。 |

修复只影响本 D1 文本选区，不重跑无关 Rust／知识／服务器全矩阵。主协调统一构建新候选并核精确继承；D1真实选区四配置目视、源／设计／二进制指纹与最终独审齐备前，颜色缺口保持未关闭。回退只删除新增规则，不删除请求、草稿、回执或已有证据。当前本节为实施前准入和已证原因，不表示已编码、通过原生或用户验收。

准入后的实际结果：主协调于2026-11-28 21:15:57（Asia/Shanghai）开放唯一`requirements-dispatch.css`白名单，writer仅增加上列一条规则后停写。342份源逐SHA核对仅该文件从`A931CD0CD504AAF1BC0F40A5FE64E4307EA47A7E1CC38E13DAEB83D32EE0D90A`变为`5961C344C845F1A93DFBF94FCB2967E6BBE0F4C8D01313D74CD8A00EA68E832F`，删除该行精确恢复旧字节摘要。根统一v13完整构建/smoke/MCP/verifier通过后，21:26本域实际执行同window四配置4图对／24原图，0漂移；4联系全实际view，选区背景与有效设计相同、字体/前景/焦点/选区1..7/几何保持。E19-D1-SELECT-01/02及颜色缺口已由真实新图闭合，见[最终原生报告§2.4](../Test/REPORT-CR107-FEAT019-D1最终原生验证-v5.md#24-v13修后四配置补图与全图实审2026-11-28执行)。原完整功能/12组动态/真实新PID恢复按v11/v12原候选和精确影响继承，不冒v13全部重跑；本批D1技术/规定视觉通过，待用户验收。
